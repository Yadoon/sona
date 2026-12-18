import { useCallback, useEffect, useMemo, useState } from 'react'
import { SonaButton } from '@/components/ui/SonaButton'
import { SonaInput } from '@/components/ui/SonaInput'
import { SettingCard } from '@/components/ui/SettingCard'
import {
  getLootTaskState,
  isLootTaskRunning,
  RECOMBINE_SLOT_SIZE,
  resetLootTaskLogs,
  scanLoot,
  startLootProcess,
  stopLootTask,
  subscribeLootTask,
  type LootCategory,
  type LootEntry,
  type LootKind,
  type LootScanResult,
  type LootTaskState,
} from '@/lib/features/loot-craft'
import { logger } from '@/index'
import { store } from '@/lib/store'
import { useI18n } from '@/i18n'
import '@/styles/SettingsPage.css'
import '@/styles/LootCraftPage.css'

const KIND_LABEL_KEY: Record<LootKind, 'loot.kindShard' | 'loot.kindPermanent' | 'loot.kindEmote' | 'loot.kindWard' | 'loot.kindIcon'> = {
  shard: 'loot.kindShard',
  permanent: 'loot.kindPermanent',
  emote: 'loot.kindEmote',
  ward: 'loot.kindWard',
  icon: 'loot.kindIcon',
}

export function LootCraftPage() {
  const { t } = useI18n()

  const [category, setCategory] = useState<LootCategory>('champion')
  const [thresholdInput, setThresholdInput] = useState(() => String(store.get('lootRecombineThreshold')))
  const [threshold, setThreshold] = useState(() => store.get('lootRecombineThreshold'))

  const [scan, setScan] = useState<LootScanResult | null>(null)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [confirmPending, setConfirmPending] = useState(false)

  const [task, setTask] = useState<LootTaskState>(() => getLootTaskState())

  useEffect(() => subscribeLootTask(setTask), [])

  const isSkin = category === 'skin'
  const isCosmetic = category === 'cosmetic'

  const runScan = useCallback(async (value: number, targetCategory: LootCategory) => {
    setScanning(true)
    setScanError('')
    setConfirmPending(false)
    try {
      const result = await scanLoot(value, targetCategory)
      setScan(result)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      logger.warn('[LootCraft] 扫描失败: %s', msg)
      setScanError(msg)
    } finally {
      setScanning(false)
    }
  }, [])

  useEffect(() => {
    void runScan(threshold, category)
  }, [runScan, threshold, category])

  const switchCategory = (nextCategory: LootCategory) => {
    if (nextCategory === category || isLootTaskRunning()) return
    const nextThreshold = nextCategory === 'skin'
      ? store.get('skinRecombineThreshold')
      : nextCategory === 'champion'
        ? store.get('lootRecombineThreshold')
        : 0
    setScan(null)
    setScanError('')
    setConfirmPending(false)
    setCategory(nextCategory)
    setThreshold(nextThreshold)
    setThresholdInput(String(nextThreshold))
  }

  const applyThreshold = () => {
    const trimmed = thresholdInput.trim()
    const parsed = trimmed === '' ? NaN : Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 0) {
      setScanError(t('loot.invalidThreshold'))
      return
    }
    const next = Math.floor(parsed)
    setThresholdInput(String(next))
    store.set(isSkin ? 'skinRecombineThreshold' : 'lootRecombineThreshold', next)
    if (next === threshold) {
      void runScan(next, category)
      return
    }
    setThreshold(next)
  }

  // 左栏（主操作）：英雄/皮肤为合成，饰品为已拥有分解
  const primaryEntries = useMemo(
    () => (scan?.entries ?? []).filter((e) => e.action === (isCosmetic ? 'disenchant' : 'recombine')),
    [scan, isCosmetic],
  )
  // 右栏（次操作/保留）：英雄为分解，皮肤/饰品为保留
  const secondaryEntries = useMemo(
    () => (scan?.entries ?? []).filter((e) => e.action === (isSkin || isCosmetic ? 'keep' : 'disenchant')),
    [scan, isSkin, isCosmetic],
  )

  const running = isLootTaskRunning()
  const showProgress = running || task.logs.length > 0 || Boolean(task.errorMessage)
  const progressPct = task.total > 0 ? Math.round((task.completed / task.total) * 100) : 0
  const hasEntries = (scan?.entries.length ?? 0) > 0
  const hasActions = Boolean(
    scan && (
      isCosmetic
        ? scan.disenchantUnits > 0
        : isSkin
          ? scan.recombineTimes > 0
          : (scan.recombineTimes > 0 || scan.disenchantUnits > 0)
    ),
  )
  const thresholdDirty = !isCosmetic && thresholdInput.trim() !== String(threshold)

  const handleExecute = async () => {
    if (!scan) return
    setConfirmPending(false)
    try {
      await startLootProcess(scan)
      void runScan(threshold, category)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setScanError(msg)
      logger.warn('[LootCraft] 执行失败: %s', msg)
    }
  }

  const renderEntry = (entry: LootEntry) => {
    const unitText = isSkin
      ? t('loot.rpUnit')
      : entry.essenceKind === 'oe'
        ? t('loot.oeUnit')
        : 'BE'

    return (
      <div key={entry.lootId} className="sona-loot-entry" title={entry.name}>
        <div className="sona-loot-thumb">
          {entry.tilePath
            ? <img src={entry.tilePath} alt="" loading="lazy" />
            : <span className="sona-loot-thumb-ph" />}
          {entry.count > 1 && <span className="sona-loot-qty">{entry.count}</span>}
        </div>
        <div className="sona-loot-entry-main">
          <span className="sona-loot-name">{entry.name || entry.lootId}</span>
          <span className={`sona-loot-kind sona-loot-kind--${entry.kind}`}>
            {t(KIND_LABEL_KEY[entry.kind])}
          </span>
        </div>
        <span className="sona-loot-value">
          {entry.metricValue} <span className="sona-loot-be">{unitText}</span>
        </span>
        {!isCosmetic && entry.action !== 'recombine' && entry.metricValue <= threshold && !entry.recombineEligible && (
          <span className="sona-loot-warn" title={t('loot.notEligibleHint')}>!</span>
        )}
      </div>
    )
  }

  return (
    <div className="sona-settings sona-loot">
      <div className="sona-loot-header">
        <div className="sona-loot-header-left">
          <h2 className="sona-settings-title">{t('loot.title')}</h2>
          <div className="sona-loot-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={category === 'champion'}
              className={`sona-loot-tab${category === 'champion' ? ' sona-loot-tab--active' : ''}`}
              onClick={() => switchCategory('champion')}
              disabled={running}
            >
              {t('loot.tabChampion')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={category === 'skin'}
              className={`sona-loot-tab${category === 'skin' ? ' sona-loot-tab--active' : ''}`}
              onClick={() => switchCategory('skin')}
              disabled={running}
            >
              {t('loot.tabSkin')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={category === 'cosmetic'}
              className={`sona-loot-tab${category === 'cosmetic' ? ' sona-loot-tab--active' : ''}`}
              onClick={() => switchCategory('cosmetic')}
              disabled={running}
            >
              {t('loot.tabCosmetic')}
            </button>
          </div>
        </div>
        <button
          type="button"
          className="sona-loot-action-btn"
          onClick={() => void runScan(threshold, category)}
          disabled={running || scanning}
        >
          {scanning ? t('loot.scanning') : t('loot.refresh')}
        </button>
      </div>

      <SettingCard
        title={isCosmetic ? t('loot.cosmeticRuleTitle') : isSkin ? t('loot.skinRuleTitle') : t('loot.ruleTitle')}
        description={isCosmetic ? t('loot.cosmeticRuleDesc') : isSkin ? t('loot.skinRuleDesc') : t('loot.ruleDesc')}
      >
        {!isCosmetic && (
          <div className="sona-loot-threshold">
            <div className={`sona-loot-threshold-input${thresholdDirty ? ' sona-loot-threshold-input--dirty' : ''}`}>
              <SonaInput
                type="number"
                value={thresholdInput}
                onChange={setThresholdInput}
                placeholder={isSkin ? '4500' : '270'}
                onKeyDown={(e) => { if (e.key === 'Enter') applyThreshold() }}
              />
              <span className="sona-loot-unit">{isSkin ? t('loot.rpUnit') : 'BE'}</span>
            </div>
            <button
              type="button"
              className={`sona-loot-action-btn${thresholdDirty ? ' sona-loot-action-btn--highlight' : ''}`}
              onClick={applyThreshold}
              disabled={running || scanning}
            >
              {t('loot.apply')}
            </button>
          </div>
        )}
      </SettingCard>

      {scanError && <p className="sona-loot-error">⚠️ {scanError}</p>}

      {scan && scan.category === category && (
        <>
          {isCosmetic ? (
            <div className="sona-loot-summary">
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num">{scan.orangeEssence.toLocaleString()}</span>
                <span className="sona-loot-summary-label">{t('loot.cosmeticOrangeWallet')}</span>
              </div>
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num sona-loot-num--gold">{scan.disenchantUnits}</span>
                <span className="sona-loot-summary-label">{t('loot.cosmeticOwnedToDisenchant')}</span>
              </div>
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num sona-loot-num--gold">+{scan.expectedOrangeEssence.toLocaleString()}</span>
                <span className="sona-loot-summary-label">{t('loot.cosmeticExpectedOe')}</span>
              </div>
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num sona-loot-num--blue">{scan.keepUnits}</span>
                <span className="sona-loot-summary-label">{t('loot.cosmeticKeepUnowned')}</span>
              </div>
            </div>
          ) : isSkin ? (
            <div className="sona-loot-summary">
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num">{scan.recombineUnits}</span>
                <span className="sona-loot-summary-label">{t('loot.skinRecombineUnits')}</span>
              </div>
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num sona-loot-num--gold">{scan.recombineTimes}</span>
                <span className="sona-loot-summary-label">{t('loot.canRecombine')}</span>
              </div>
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num sona-loot-num--blue">{scan.keepUnits}</span>
                <span className="sona-loot-summary-label">{t('loot.skinKeepUnits')}</span>
              </div>
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num sona-loot-num--gold">{scan.recombineLeftover}</span>
                <span className="sona-loot-summary-label">{t('loot.skinLeftoverUnits')}</span>
              </div>
            </div>
          ) : (
            <div className="sona-loot-summary">
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num">{scan.blueEssence.toLocaleString()}</span>
                <span className="sona-loot-summary-label">{t('loot.wallet')}</span>
              </div>
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num sona-loot-num--gold">{scan.recombineTimes}</span>
                <span className="sona-loot-summary-label">{t('loot.canRecombine')}</span>
              </div>
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num sona-loot-num--blue">{scan.disenchantUnits}</span>
                <span className="sona-loot-summary-label">{t('loot.toDisenchant')}</span>
              </div>
              <div className="sona-loot-summary-item">
                <span className="sona-loot-summary-num sona-loot-num--blue">+{scan.expectedBlueEssence.toLocaleString()}</span>
                <span className="sona-loot-summary-label">{t('loot.expectedBe')}</span>
              </div>
            </div>
          )}

          {!hasEntries ? (
            <div className="sona-loot-empty">
              <p>{isCosmetic ? t('loot.cosmeticEmptyAll') : isSkin ? t('loot.skinEmptyAll') : t('loot.emptyAll')}</p>
            </div>
          ) : (
            <>
              {!isCosmetic && !scan.recombineRecipeName && (
                <p className="sona-loot-warning">⚠️ {isSkin ? t('loot.skinRecipeNotFound') : t('loot.recipeNotFound')}</p>
              )}
              {!isCosmetic && scan.recombineLeftover > 0 && (
                <p className="sona-loot-info">
                  ℹ️ {isSkin
                    ? t('loot.skinLeftoverHint', { count: scan.recombineLeftover })
                    : t('loot.leftoverHint', { count: scan.recombineLeftover })}
                </p>
              )}

              <div className="sona-loot-columns">
                <div className="sona-loot-column">
                  <div className="sona-loot-col-head">
                    <span className="sona-loot-col-title sona-loot-col-title--gold">
                      {isCosmetic ? t('loot.cosmeticDisenchantTitle') : isSkin ? t('loot.skinRecombineTitle') : t('loot.recombineTitle')}
                    </span>
                    <span className="sona-loot-col-count">{primaryEntries.length} {t('loot.kinds')}</span>
                  </div>
                  <div className="sona-loot-list">
                    {primaryEntries.length === 0 && <p className="sona-loot-empty-group">{t('loot.emptyGroup')}</p>}
                    {primaryEntries.map(renderEntry)}
                  </div>
                </div>
                <div className="sona-loot-column">
                  <div className="sona-loot-col-head">
                    <span className="sona-loot-col-title sona-loot-col-title--blue">
                      {isCosmetic ? t('loot.cosmeticKeepTitle') : isSkin ? t('loot.skinKeepTitle') : t('loot.disenchantTitle')}
                    </span>
                    <span className="sona-loot-col-count">{secondaryEntries.length} {t('loot.kinds')}</span>
                  </div>
                  <div className="sona-loot-list">
                    {secondaryEntries.length === 0 && <p className="sona-loot-empty-group">{t('loot.emptyGroup')}</p>}
                    {secondaryEntries.map(renderEntry)}
                  </div>
                </div>
              </div>
            </>
          )}

          {showProgress && (
            <div className="sona-loot-progress-box">
              <div className="sona-loot-progress-head">
                <span>
                  {task.status === 'running' && t('loot.running', { name: task.currentName, done: task.completed, total: task.total })}
                  {task.status === 'stopping' && t('loot.stopping')}
                  {task.status === 'stopped' && t('loot.stopped')}
                  {task.status === 'completed' && (
                    isCosmetic
                      ? t('loot.cosmeticCompleted', { disenchanted: task.disenchantedCount, oe: task.gainedOrangeEssence })
                      : isSkin
                        ? t('loot.skinCompleted', { recombined: task.recombinedCount })
                        : t('loot.completed', { recombined: task.recombinedCount, disenchanted: task.disenchantedCount, be: task.gainedBlueEssence })
                  )}
                  {task.status === 'error' && `⚠️ ${task.errorMessage}`}
                </span>
                {running
                  ? <button type="button" className="sona-loot-chip" onClick={stopLootTask} disabled={task.status === 'stopping'}>{t('loot.stop')}</button>
                  : <button type="button" className="sona-loot-chip" onClick={resetLootTaskLogs}>{t('loot.clearLogs')}</button>}
              </div>
              <div className="sona-loot-progress-track">
                <div className="sona-loot-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
              {task.logs.length > 0 && (
                <div className="sona-loot-logs">
                  {task.logs.map((log) => (
                    <div key={log.id} className={log.ok ? 'sona-loot-log-ok' : 'sona-loot-log-err'}>
                      {log.ok ? '✅' : '❌'} [{log.action === 'recombine' ? t('loot.recombineShort') : t('loot.disenchantShort')}] {log.name} — {log.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {hasEntries && (
            <div className={`sona-loot-footer${confirmPending ? ' sona-loot-footer--confirm' : ''}`}>
              {confirmPending ? (
                <>
                  <span className="sona-loot-confirm-text">
                    {isCosmetic
                      ? t('loot.cosmeticConfirmText', { disenchant: scan.disenchantUnits, oe: scan.expectedOrangeEssence })
                      : isSkin
                        ? t('loot.skinConfirmText', { recombine: scan.recombineTimes, consume: scan.recombineTimes * RECOMBINE_SLOT_SIZE })
                        : t('loot.confirmText', { recombine: scan.recombineTimes, disenchant: scan.disenchantUnits, be: scan.expectedBlueEssence })}
                  </span>
                  <div className="sona-loot-confirm-actions">
                    <button type="button" className="sona-loot-action-btn" onClick={() => setConfirmPending(false)}>
                      {t('loot.cancel')}
                    </button>
                    <SonaButton onClick={() => void handleExecute()}>{t('loot.confirmExecute')}</SonaButton>
                  </div>
                </>
              ) : (
                <>
                  <span className="sona-loot-footer-hint">
                    {isCosmetic ? t('loot.cosmeticFooterHint') : isSkin ? t('loot.skinFooterHint') : t('loot.footerHint')}
                  </span>
                  <SonaButton
                    onClick={() => setConfirmPending(true)}
                    disabled={running || scanning || !hasActions}
                  >
                    {running
                      ? t('loot.processing')
                      : isCosmetic
                        ? t('loot.cosmeticExecute')
                        : isSkin
                          ? t('loot.skinExecute')
                          : t('loot.execute')}
                  </SonaButton>
                </>
              )}
            </div>
          )}
        </>
      )}

      {scanning && !scan && <p className="sona-loot-hint">{t('loot.scanningFull')}</p>}
    </div>
  )
}
