import { useCallback, useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { SonaButton } from '@/components/ui/SonaButton'
import { SonaInput } from '@/components/ui/SonaInput'
import {
  fetchDaojuBalance,
  parseDaojuCredentialsFromInput,
  scanDaojuStore,
  type DaojuItemCategory,
  type DaojuPayType,
  type DaojuScanResult,
  type ParsedStoreItem,
} from '@/lib/daoju-store'
import {
  ensureAutoDaojuCredentials,
  getBuyerState,
  getDaojuSession,
  hasCompleteDaojuCreds,
  isBuyerRunning,
  refreshClientDaojuLogin,
  refreshDaojuFreeChest,
  resetBuyerLogs,
  startBatchBuy,
  stopBatchBuy,
  subscribeBuyerState,
  subscribeDaojuSession,
  updateDaojuCredentials,
  type BuyerTaskState,
  type DaojuSessionSnapshot,
} from '@/lib/features/store-buyer'
import '@/styles/StoreAssistantModal.css'

export interface StoreAssistantModalProps {
  open: boolean
  onClose: () => void
}

type StoreTab = 'blue' | 'orange' | 'mythic' | 'discount'

const BLUE_CATEGORY_FILTERS: Array<{ key: 'all' | DaojuItemCategory; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'colorSkin', label: '炫彩' },
  { key: 'skin', label: '精粹皮肤' },
  { key: 'hero', label: '英雄' },
  { key: 'icon', label: '图标' },
  { key: 'eye', label: '守卫' },
  { key: 'expression', label: '表情' },
  { key: 'runePage', label: '符文页' },
  { key: 'flag', label: '旗帜' },
  { key: 'title', label: '头衔' },
]

function formatDiscountLabel(percent: number): string {
  const fold = percent / 10
  return Number.isInteger(fold) ? `${fold}折` : `${fold.toFixed(1)}折`
}

function StoreAssistantPanel({ active }: { active: boolean }) {
  const [tab, setTab] = useState<StoreTab>('blue')
  const [categoryFilter, setCategoryFilter] = useState<'all' | DaojuItemCategory>('all')
  const [priceFilter, setPriceFilter] = useState<number | 'all'>('all')
  const [keyword, setKeyword] = useState('')

  const [scanResult, setScanResult] = useState<DaojuScanResult | null>(null)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')

  const [session, setSession] = useState<DaojuSessionSnapshot>(() => getDaojuSession())
  const [buyer, setBuyer] = useState<BuyerTaskState>(() => getBuyerState())

  const [credInput, setCredInput] = useState('')
  const [credsExpanded, setCredsExpanded] = useState(false)
  const [credStatus, setCredStatus] = useState('')
  const [verifyingCreds, setVerifyingCreds] = useState(false)

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const [confirmPending, setConfirmPending] = useState(false)
  const [rescanOnCredsTried, setRescanOnCredsTried] = useState(false)

  useEffect(() => {
    const unsubSession = subscribeDaojuSession(setSession)
    const unsubBuyer = subscribeBuyerState(setBuyer)
    return () => {
      unsubSession()
      unsubBuyer()
    }
  }, [])

  const runScan = useCallback(async (forceRefresh = false) => {
    setScanning(true)
    setScanError('')
    setConfirmPending(false)
    try {
      const autoCreds = await ensureAutoDaojuCredentials()
      const curSession = getDaojuSession()
      const creds = hasCompleteDaojuCreds(curSession.creds) ? curSession.creds : autoCreds
      const result = await scanDaojuStore(creds, { forceRefresh })
      setScanResult(result)
      setSelectedIds(new Set())
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err))
    } finally {
      setScanning(false)
    }
  }, [])

  const handleRefreshClientLogin = async () => {
    setVerifyingCreds(true)
    setCredStatus('')
    try {
      await refreshClientDaojuLogin()
      const cur = getDaojuSession().creds
      if (!hasCompleteDaojuCreds(cur)) {
        setCredStatus('⚠️ 暂未检测到客户端账号大区信息，请先切到客户端「主页」或「商城」加载一次再试')
        return
      }
      const bal = await fetchDaojuBalance(cur)
      setCredStatus(
        `✅ 登录态已刷新：点券 ${bal.dq} · 蓝精粹 ${bal.jb.toLocaleString()} · 橙精粹 ${bal.jb2.toLocaleString()} · 神话精粹 ${bal.jb3}`,
      )
      setCredsExpanded(false)
      void runScan(false)
    } catch (err) {
      setCredStatus(`❌ ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setVerifyingCreds(false)
    }
  }

  const credsReady = hasCompleteDaojuCreds(session.creds)

  useEffect(() => {
    if (active && !scanResult && !scanning) {
      void runScan(false)
    }
  }, [active, scanResult, scanning, runScan])

  useEffect(() => {
    if (active && credsReady && scanResult && scanResult.dqWallet == null && !scanning && !rescanOnCredsTried) {
      setRescanOnCredsTried(true)
      void runScan(false)
    }
  }, [active, credsReady, scanResult, scanning, rescanOnCredsTried, runScan])

  const handleParseAndVerifyCreds = async () => {
    const parsed = parseDaojuCredentialsFromInput(credInput)
    const nextCreds = {
      ...session.creds,
      ...parsed,
    }
    if (!hasCompleteDaojuCreds(nextCreds)) {
      updateDaojuCredentials(parsed)
      setCredStatus('⚠️ 未解析到完整凭据，请确认粘贴的链接包含 openid、access_token、areaid、roleid')
      return
    }

    setVerifyingCreds(true)
    setCredStatus('')
    try {
      updateDaojuCredentials(nextCreds)
      const bal = await fetchDaojuBalance(nextCreds)
      setCredStatus(
        `✅ 凭据有效：点券 ${bal.dq} · 蓝精粹 ${bal.jb.toLocaleString()} · 橙精粹 ${bal.jb2.toLocaleString()} · 神话精粹 ${bal.jb3}`,
      )
      setCredInput('')
      setCredsExpanded(false)
      void refreshDaojuFreeChest()
      void runScan(false)
    } catch (err) {
      setCredStatus(`❌ ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setVerifyingCreds(false)
    }
  }

  // 当前 tab 的原始未拥有（剔除本次已购）清单
  const tabBaseItems = useMemo(() => {
    if (!scanResult) return []
    const purchased = buyer.purchasedGoodsIds
    const source =
      tab === 'blue'
        ? scanResult.blueEssenceItems
        : tab === 'orange'
          ? scanResult.orangeEssenceItems
          : tab === 'mythic'
            ? scanResult.mythicEssenceItems
            : scanResult.discountItems
    return source.filter((item) => !purchased.has(item.iGoodsId))
  }, [scanResult, tab, buyer.purchasedGoodsIds])

  // 蓝精粹 tab 下的可选单价档位
  const availablePriceTiers = useMemo(() => {
    if (tab !== 'blue') return []
    const set = new Set<number>()
    for (const item of tabBaseItems) {
      if (categoryFilter === 'all' || item.category === categoryFilter) {
        set.add(item.bePrice)
      }
    }
    return Array.from(set).sort((a, b) => a - b)
  }, [tab, tabBaseItems, categoryFilter])

  const visibleItems = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return tabBaseItems.filter((item) => {
      if (tab === 'blue') {
        if (categoryFilter !== 'all' && item.category !== categoryFilter) return false
        if (priceFilter !== 'all' && item.bePrice !== priceFilter) return false
      }
      if (q && !item.name.toLowerCase().includes(q) && !item.categoryLabel.toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [tabBaseItems, tab, categoryFilter, priceFilter, keyword])

  const currentPayType: Exclude<DaojuPayType, 8> | null =
    tab === 'blue' ? 3 : tab === 'orange' ? 5 : tab === 'mythic' ? 10 : null

  const getItemCost = useCallback(
    (item: ParsedStoreItem) => {
      if (tab === 'blue') return item.bePrice
      if (tab === 'orange') return item.orangePrice
      if (tab === 'mythic') return item.mythicPrice
      return item.dqPrice
    },
    [tab],
  )

  const selectedItems = useMemo(
    () => visibleItems.filter((item) => selectedIds.has(item.iGoodsId)),
    [visibleItems, selectedIds],
  )

  const selectedTotalCost = useMemo(
    () => selectedItems.reduce((sum, item) => sum + getItemCost(item), 0),
    [selectedItems, getItemCost],
  )

  const currentWalletForTab = useMemo(() => {
    if (!scanResult) return null
    if (tab === 'blue') return scanResult.blueEssenceWallet
    if (tab === 'orange') return scanResult.orangeEssenceWallet
    if (tab === 'mythic') return scanResult.mythicEssenceWallet
    return scanResult.dqWallet
  }, [scanResult, tab])

  const currencyLabel =
    tab === 'blue' ? '蓝精粹' : tab === 'orange' ? '橙色精粹' : tab === 'mythic' ? '神话精粹' : '点券'

  const toggleItem = (goodsId: number) => {
    if (tab === 'discount' || isBuyerRunning()) return
    setConfirmPending(false)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(goodsId)) next.delete(goodsId)
      else next.add(goodsId)
      return next
    })
  }

  const toggleSelectAllVisible = () => {
    if (tab === 'discount' || isBuyerRunning()) return
    setConfirmPending(false)
    const allVisibleSelected = visibleItems.length > 0 && visibleItems.every((i) => selectedIds.has(i.iGoodsId))
    if (allVisibleSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        visibleItems.forEach((i) => next.delete(i.iGoodsId))
        return next
      })
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        visibleItems.forEach((i) => next.add(i.iGoodsId))
        return next
      })
    }
  }

  const handleConfirmStartBuy = async () => {
    if (!scanResult || !currentPayType || selectedItems.length === 0) return
    setConfirmPending(false)
    try {
      await startBatchBuy(selectedItems, scanResult.sfileMD5, currentPayType, 450)
      setSelectedIds(new Set())
      void runScan(false)
    } catch (err) {
      setCredsExpanded(true)
      setCredStatus(`⚠️ ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const running = isBuyerRunning()
  const showProgressBox = running || buyer.logs.length > 0 || Boolean(buyer.errorMessage)
  const progressPct = buyer.total > 0 ? Math.round((buyer.completed / buyer.total) * 100) : 0

  return (
    <div className="sona-store-modal">
      <div className="sona-store-header">
          <h3 className="sona-store-title">国服商城扫货与折扣助手</h3>
          <div className="sona-store-wallets">
            {scanResult && (
              <>
                <span className="sona-store-wallet-chip">
                  蓝精粹: {scanResult.blueEssenceWallet.toLocaleString()}
                </span>
                {scanResult.orangeEssenceWallet != null && (
                  <span className="sona-store-wallet-chip">
                    橙精粹: {scanResult.orangeEssenceWallet.toLocaleString()}
                  </span>
                )}
                {scanResult.mythicEssenceWallet != null && (
                  <span className="sona-store-wallet-chip">神话精粹: {scanResult.mythicEssenceWallet}</span>
                )}
                {scanResult.dqWallet != null && (
                  <span className="sona-store-wallet-chip">点券: {scanResult.dqWallet.toLocaleString()}</span>
                )}
              </>
            )}
            <button
              type="button"
              className={`sona-store-chip${credsReady ? ' sona-store-chip--active' : ''}`}
              onClick={() => setCredsExpanded((v) => !v)}
            >
              {credsReady
                ? session.creds.source === 'manual'
                  ? `✓ 手动凭据 (大区 ${session.creds.areaId})`
                  : `✓ 自动登录 (大区 ${session.creds.areaId})`
                : '登录态未就绪 (点击查看)'}
            </button>
          </div>
        </div>

        {/* 客户端登录态 / 高级手动覆盖区（默认收起） */}
        {credsExpanded && (
          <div className="sona-store-creds">
            <p className="sona-store-creds-hint">
              已启用免抓包自动鉴权：自动复用客户端登录态与 QQ/大区信息（无需手动填 token）。若提示登录态过期，可点下方「刷新登录态」；极端环境也可手动粘贴抓包 URL 覆盖。
            </p>
            <div className="sona-store-creds-row">
              <div style={{ flex: 1 }}>
                <SonaInput
                  value={credInput}
                  onChange={setCredInput}
                  placeholder="可选兜底：粘贴含 openid 和 access_token 的道聚城 URL..."
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleParseAndVerifyCreds()
                  }}
                />
              </div>
              <SonaButton variant="secondary" onClick={() => void handleRefreshClientLogin()} disabled={verifyingCreds}>
                {verifyingCreds ? '刷新中...' : '刷新登录态'}
              </SonaButton>
              <SonaButton onClick={() => void handleParseAndVerifyCreds()} disabled={verifyingCreds || !credInput.trim()}>
                {verifyingCreds ? '验证中...' : '解析并覆盖'}
              </SonaButton>
            </div>
            {(credStatus || credsReady) && (
              <div className="sona-store-creds-meta">
                <span>
                  {credStatus ||
                    `当前模式：${session.creds.source === 'manual' ? '手动覆盖' : '客户端自动鉴权'} · 大区 ${session.creds.areaId} · QQ ${session.creds.roleId}`}
                </span>
                {credsExpanded && (
                  <button type="button" className="sona-store-chip" onClick={() => setCredsExpanded(false)}>
                    收起
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* 运行进度 / 结果框 */}
        {showProgressBox && (
          <div className="sona-store-progress-box">
            <div className="sona-store-progress-head">
              <span>
                {buyer.status === 'running' && `⏳ 正在购买：${buyer.currentItemName} (${buyer.completed}/${buyer.total})`}
                {buyer.status === 'stopping' && `🛑 正在停止，等待当前订单完成 (${buyer.completed}/${buyer.total})`}
                {buyer.status === 'stopped' && `⏹ 已手动停止：成功 ${buyer.okCount} / 失败 ${buyer.failedCount}`}
                {buyer.status === 'completed' && `✅ 批量购买完成：成功 ${buyer.okCount} / 失败 ${buyer.failedCount}`}
                {buyer.status === 'error' && `⚠️ ${buyer.errorMessage}`}
                {buyer.spentTotal > 0 && ` · 已消耗 ${buyer.spentTotal.toLocaleString()}`}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                {running ? (
                  <button type="button" className="sona-store-danger-btn" onClick={stopBatchBuy} disabled={buyer.status === 'stopping'}>
                    {buyer.status === 'stopping' ? '停止中...' : '停止购买'}
                  </button>
                ) : (
                  <button type="button" className="sona-store-chip" onClick={resetBuyerLogs}>
                    清除记录
                  </button>
                )}
              </div>
            </div>
            <div className="sona-store-progress-track">
              <div className="sona-store-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
            {buyer.logs.length > 0 && (
              <div className="sona-store-logs">
                {buyer.logs.map((entry) => (
                  <div key={entry.id} className={entry.ok ? 'sona-store-log-ok' : 'sona-store-log-err'}>
                    {entry.ok ? '✅' : '❌'} {entry.name} ({entry.price}) - {entry.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 标签切换与刷新 */}
        <div className="sona-store-tabs">
          <div className="sona-store-tab-group">
            <button
              type="button"
              className={`sona-store-tab${tab === 'blue' ? ' sona-store-tab--active' : ''}`}
              onClick={() => {
                setTab('blue')
                setSelectedIds(new Set())
                setConfirmPending(false)
              }}
            >
              蓝精粹扫货 ({scanResult?.blueEssenceItems.length ?? '-'})
            </button>
            <button
              type="button"
              className={`sona-store-tab${tab === 'orange' ? ' sona-store-tab--active' : ''}`}
              onClick={() => {
                setTab('orange')
                setSelectedIds(new Set())
                setConfirmPending(false)
              }}
            >
              橙色精粹 ({scanResult?.orangeEssenceItems.length ?? '-'})
            </button>
            <button
              type="button"
              className={`sona-store-tab${tab === 'mythic' ? ' sona-store-tab--active' : ''}`}
              onClick={() => {
                setTab('mythic')
                setSelectedIds(new Set())
                setConfirmPending(false)
              }}
            >
              神话精粹 ({scanResult?.mythicEssenceItems.length ?? '-'})
            </button>
            <button
              type="button"
              className={`sona-store-tab${tab === 'discount' ? ' sona-store-tab--active' : ''}`}
              onClick={() => {
                setTab('discount')
                setSelectedIds(new Set())
                setConfirmPending(false)
              }}
            >
              全场真打折 ({scanResult?.discountItems.length ?? '-'})
            </button>
          </div>
          <SonaButton variant="secondary" onClick={() => void runScan(true)} disabled={scanning || running}>
            {scanning ? '扫描中...' : '重新扫描'}
          </SonaButton>
        </div>

        {/* 过滤栏 */}
        <div className="sona-store-filters">
          <div style={{ width: 200 }}>
            <SonaInput value={keyword} onChange={setKeyword} placeholder="搜索名称 / 分类..." />
          </div>
          {tab === 'blue' &&
            BLUE_CATEGORY_FILTERS.map((cat) => (
              <button
                key={cat.key}
                type="button"
                className={`sona-store-chip${categoryFilter === cat.key ? ' sona-store-chip--active' : ''}`}
                onClick={() => {
                  setCategoryFilter(cat.key)
                  setPriceFilter('all')
                  setSelectedIds(new Set())
                }}
              >
                {cat.label}
              </button>
            ))}
          {tab === 'blue' && availablePriceTiers.length > 1 && (
            <>
              <button
                type="button"
                className={`sona-store-chip${priceFilter === 'all' ? ' sona-store-chip--active' : ''}`}
                onClick={() => setPriceFilter('all')}
              >
                全部价位
              </button>
              {availablePriceTiers.map((price) => (
                <button
                  key={price}
                  type="button"
                  className={`sona-store-chip${priceFilter === price ? ' sona-store-chip--active' : ''}`}
                  onClick={() => setPriceFilter(price)}
                >
                  {price}
                </button>
              ))}
            </>
          )}
        </div>

        {/* 列表主体 */}
        <div className="sona-store-body">
          {scanError && <p style={{ color: '#ff6b81', fontSize: 12 }}>❌ 扫描失败：{scanError}</p>}
          {scanning && !scanResult && <p style={{ color: '#a09b8c', fontSize: 12 }}>⏳ 正在加载道聚城商品清单与个人库存...</p>}
          {!scanning && scanResult && visibleItems.length === 0 && (
            <p style={{ color: '#a09b8c', fontSize: 12 }}>当前条件下没有可购或符合条件的商品。</p>
          )}
          <div className="sona-store-grid">
            {visibleItems.map((item) => {
              const isSelected = selectedIds.has(item.iGoodsId)
              const cost = getItemCost(item)
              return (
                <button
                  key={item.iGoodsId}
                  type="button"
                  className={`sona-store-item${isSelected ? ' sona-store-item--selected' : ''}${tab === 'discount' ? ' sona-store-item--readonly' : ''}`}
                  onClick={() => toggleItem(item.iGoodsId)}
                  title={`${item.name} (${item.categoryLabel})`}
                >
                  {item.picUrl && <img className="sona-store-thumb" src={item.picUrl} alt="" loading="lazy" />}
                  <div className="sona-store-item-info">
                    <span className="sona-store-item-name">{item.name}</span>
                    <div className="sona-store-item-sub">
                      <span>{item.categoryLabel}</span>
                      {tab === 'discount' ? (
                        <span className="sona-store-price sona-store-price--discount">
                          {cost}点券
                          <span className="sona-store-org-price">{item.dqOrgPrice}</span>
                        </span>
                      ) : (
                        <span
                          className={`sona-store-price${
                            tab === 'orange' ? ' sona-store-price--orange' : tab === 'mythic' ? ' sona-store-price--mythic' : ''
                          }`}
                        >
                          {cost.toLocaleString()} {currencyLabel}
                        </span>
                      )}
                    </div>
                    {tab === 'discount' && (
                      <div className="sona-store-item-sub">
                        <span className="sona-store-discount-badge">{formatDiscountLabel(item.discountPercent)}</span>
                        <span>{item.rushEnd ? `至 ${item.rushEnd.slice(5, 16)}` : ''}</span>
                      </div>
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* 买前二次确认条 */}
        {confirmPending && currentPayType && (
          <div className="sona-store-confirm-bar">
            <span>
              确认批量购买 <strong>{selectedItems.length}</strong> 件商品，预计消耗{' '}
              <strong>
                {selectedTotalCost.toLocaleString()} {currencyLabel}
              </strong>
              {currentWalletForTab != null &&
                `（买后剩余 ${(currentWalletForTab - selectedTotalCost).toLocaleString()} ${currencyLabel}）`}
              ？
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <SonaButton variant="secondary" onClick={() => setConfirmPending(false)}>
                再想想
              </SonaButton>
              <SonaButton onClick={() => void handleConfirmStartBuy()}>确认后台开买</SonaButton>
            </div>
          </div>
        )}

        {/* 底部汇总与操作栏 */}
        <div className="sona-store-footer">
          <div style={{ color: '#a09b8c' }}>
            {tab === 'discount' ? (
              <span>
                共 <strong>{visibleItems.length}</strong> 个在售打折道具（已自动过滤已拥有及缺前置英雄/皮肤项）
              </span>
            ) : (
              <span>
                当前列表 <strong>{visibleItems.length}</strong> 个（总计{' '}
                {visibleItems.reduce((s, x) => s + getItemCost(x), 0).toLocaleString()} {currencyLabel}）
                {selectedItems.length > 0 &&
                  ` · 已选 ${selectedItems.length} 个（${selectedTotalCost.toLocaleString()} ${currencyLabel}）`}
              </span>
            )}
          </div>

          {tab !== 'discount' && (
            <div style={{ display: 'flex', gap: 8 }}>
              <SonaButton variant="secondary" onClick={toggleSelectAllVisible} disabled={running || visibleItems.length === 0}>
                {visibleItems.length > 0 && visibleItems.every((i) => selectedIds.has(i.iGoodsId)) ? '取消全选' : '全选当前'}
              </SonaButton>
              <SonaButton
                onClick={() => {
                  if (!credsReady) {
                    void ensureAutoDaojuCredentials().then((resolved) => {
                      if (resolved) {
                        setConfirmPending(true)
                      } else {
                        setCredsExpanded(true)
                        setCredStatus('⚠️ 暂未检测到客户端账号/大区信息，请点「刷新登录态」或在客户端打开一次主页/商城')
                      }
                    })
                    return
                  }
                  setConfirmPending(true)
                }}
                disabled={running || selectedItems.length === 0}
              >
                {running ? '后台购买中...' : `批量购买所选 (${selectedItems.length})`}
              </SonaButton>
            </div>
          )}
        </div>
      </div>
  )
}

/** 独立侧边栏页面形态的商城助手 */
export function StoreAssistantPage() {
  return <StoreAssistantPanel active />
}

/** 独立弹窗形态的商城助手（保留兼容） */
export function StoreAssistantModal({ open, onClose }: StoreAssistantModalProps) {
  return (
    <Modal open={open} onClose={onClose} width={860} height={600}>
      <StoreAssistantPanel active={open} />
    </Modal>
  )
}
