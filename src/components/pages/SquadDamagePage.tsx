import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SonaButton } from '@/components/ui/SonaButton'
import { SonaInput } from '@/components/ui/SonaInput'
import { MatchDetailModal } from '@/components/ui/MatchDetailModal'
import { getChampIcon } from '@/lib/assets'
import {
  downloadSquadHtmlReport,
  getCnNaturalWeekRange,
  loadRecentSquadPresets,
  loadSquadCandidates,
  lookupSquadPlayerByRiotId,
  querySquadSharedDamage,
  saveRecentSquadPreset,
  type SquadDamageResult,
  type SquadGroupInfo,
  type SquadPlayer,
  type SquadPreset,
  type SquadQueryMode,
  type SquadQueueFilter,
  type SquadScanProgress,
} from '@/lib/squad-damage'
import '@/styles/SquadDamagePage.css'

type SummarySortKey = 'avgDamage' | 'totalDamage' | 'avgShare' | 'lowestCount'

const COUNT_PRESETS = [5, 10, 20, 30, 50]

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

function formatTime(timestamp: number): string {
  if (!timestamp) return ''
  return new Date(timestamp).toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

export function SquadDamagePage() {
  const [selfPlayer, setSelfPlayer] = useState<SquadPlayer | null>(null)
  const [candidates, setCandidates] = useState<SquadPlayer[]>([])
  const [groups, setGroups] = useState<SquadGroupInfo[]>([])
  const [groupFilter, setGroupFilter] = useState<string>('')
  const [presets, setPresets] = useState<SquadPreset[]>([])
  const [lobbyCount, setLobbyCount] = useState(0)
  const [playableQueues, setPlayableQueues] = useState<Array<{ id: number; name: string }>>([])
  const [loadingCandidates, setLoadingCandidates] = useState(false)

  const [selectedPlayers, setSelectedPlayers] = useState<SquadPlayer[]>([])
  const [pickerOpen, setPickerOpen] = useState(true)
  const [friendKeyword, setFriendKeyword] = useState('')
  const [manualInput, setManualInput] = useState('')
  const [addingManual, setAddingManual] = useState(false)
  const [manualError, setManualError] = useState('')

  const [queryMode, setQueryMode] = useState<SquadQueryMode>('count')
  const [weekOffset, setWeekOffset] = useState(0)
  const [targetCountInput, setTargetCountInput] = useState('10')
  const [queueFilter, setQueueFilter] = useState<SquadQueueFilter>('all')
  const [sameTeamOnly, setSameTeamOnly] = useState(false)
  const [excludeRemake, setExcludeRemake] = useState(true)

  const [querying, setQuerying] = useState(false)
  const [progress, setProgress] = useState<SquadScanProgress | null>(null)
  const [queryError, setQueryError] = useState('')
  const [result, setResult] = useState<SquadDamageResult | null>(null)
  const [sortBy, setSortBy] = useState<SummarySortKey>('avgDamage')
  const [detailGameId, setDetailGameId] = useState<number | null>(null)

  const abortRef = useRef<AbortController | null>(null)

  const refreshCandidates = useCallback(async (selectDefaultSelf = false) => {
    setLoadingCandidates(true)
    try {
      const data = await loadSquadCandidates()
      setSelfPlayer(data.self)
      setCandidates(data.candidates)
      setGroups(data.groups)
      setGroupFilter((prev) => {
        if (prev && (prev === 'all' || prev === 'online' || prev === 'recent' || data.groups.some((g) => g.name === prev))) {
          return prev
        }
        return data.groups[0]?.name ?? 'online'
      })
      setPresets(loadRecentSquadPresets())
      setLobbyCount(data.lobbyPuuids.size)
      setPlayableQueues(data.playableQueues)
      if (selectDefaultSelf) {
        setSelectedPlayers((prev) => (prev.length === 0 ? [data.self] : prev))
      }
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoadingCandidates(false)
    }
  }, [])

  useEffect(() => {
    void refreshCandidates(true)
    return () => {
      abortRef.current?.abort()
    }
  }, [refreshCandidates])

  const selectedSet = useMemo(
    () => new Set(selectedPlayers.map((p) => p.puuid.toLowerCase())),
    [selectedPlayers],
  )

  const togglePlayer = (player: SquadPlayer) => {
    const key = player.puuid.toLowerCase()
    setSelectedPlayers((prev) => {
      if (prev.some((p) => p.puuid.toLowerCase() === key)) {
        return prev.filter((p) => p.puuid.toLowerCase() !== key)
      }
      return [...prev, player]
    })
  }

  const handleImportLobby = () => {
    const lobbyMembers = candidates.filter((c) => c.inLobby)
    const next: SquadPlayer[] = []
    if (selfPlayer) next.push(selfPlayer)
    for (const member of lobbyMembers) {
      if (!next.some((p) => p.puuid.toLowerCase() === member.puuid.toLowerCase())) {
        next.push(member)
      }
    }
    if (next.length > 0) {
      setSelectedPlayers(next)
      setManualError('')
    }
  }

  const handleAddManualPlayer = async () => {
    setManualError('')
    setAddingManual(true)
    try {
      const player = await lookupSquadPlayerByRiotId(manualInput, selfPlayer?.tagLine || '')
      setSelectedPlayers((prev) => {
        if (prev.some((p) => p.puuid.toLowerCase() === player.puuid.toLowerCase())) return prev
        return [...prev, player]
      })
      setManualInput('')
    } catch (err) {
      setManualError(err instanceof Error ? err.message : String(err))
    } finally {
      setAddingManual(false)
    }
  }

  const currentWeekRange = useMemo(() => getCnNaturalWeekRange(weekOffset), [weekOffset])

  const executeQuery = async (overrideMode?: SquadQueryMode, overrideWeekOffset?: number) => {
    if (selectedPlayers.length < 2) {
      setQueryError('请至少选择 2 位玩家（例如「我 + 至少 1 位好友」）')
      setPickerOpen(true)
      return
    }

    const mode = overrideMode ?? queryMode
    const offset = overrideWeekOffset ?? weekOffset
    const weekRange = mode === 'week' ? getCnNaturalWeekRange(offset) : undefined
    const parsedCount = Math.max(1, Math.min(200, Number.parseInt(targetCountInput, 10) || 10))
    if (mode === 'count') {
      setTargetCountInput(String(parsedCount))
    }

    setQueryError('')
    setQuerying(true)
    setProgress({
      pages: 0,
      scannedGames: 0,
      matchedGames: 0,
      targetCount: mode === 'week' ? 0 : parsedCount,
    })

    const controller = new AbortController()
    abortRef.current = controller

    try {
      const data = await querySquadSharedDamage({
        players: selectedPlayers,
        queryMode: mode,
        targetCount: parsedCount,
        weekRange,
        queueFilter,
        sameTeamOnly,
        excludeRemake,
        signal: controller.signal,
        onProgress: setProgress,
      })
      setResult(data)
      if (data.matches.length > 0) {
        setPickerOpen(false)
        setPresets(saveRecentSquadPreset(selectedPlayers))
      }
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : String(err))
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
      }
      setQuerying(false)
    }
  }

  const handleStartQuery = async () => {
    if (querying) {
      abortRef.current?.abort()
      return
    }
    await executeQuery()
  }

  const handleSwitchWeek = (nextOffset: number) => {
    if (querying || nextOffset > 0) return
    setWeekOffset(nextOffset)
    if (selectedPlayers.length >= 2) {
      void executeQuery('week', nextOffset)
    }
  }

  const handleExportHtmlReport = () => {
    if (!result || result.matches.length === 0) return
    try {
      const filename = downloadSquadHtmlReport(result)
      if (typeof Toast !== 'undefined') Toast.success(`已导出战报：${filename}`)
    } catch (err) {
      if (typeof Toast !== 'undefined') Toast.error(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const recentCount = useMemo(() => candidates.filter((c) => c.isRecent).length, [candidates])
  const onlineCount = useMemo(
    () => candidates.filter((c) => c.availability === 'chat' || c.availability === 'dnd').length,
    [candidates],
  )

  const filteredCandidates = useMemo(() => {
    let list = candidates
    if (groupFilter === 'recent') {
      list = list.filter((c) => c.isRecent)
    } else if (groupFilter === 'online') {
      list = list.filter((c) => c.availability === 'chat' || c.availability === 'dnd')
    } else if (groupFilter && groupFilter !== 'all') {
      list = list.filter((c) => c.groupName === groupFilter)
    }

    const q = friendKeyword.trim().toLowerCase()
    if (!q) return list
    return list.filter(
      (c) =>
        c.displayName.toLowerCase().includes(q) ||
        c.gameName.toLowerCase().includes(q) ||
        (c.note && c.note.toLowerCase().includes(q)),
    )
  }, [candidates, groupFilter, friendKeyword])

  const sortedSummaries = useMemo(() => {
    if (!result) return []
    const list = [...result.summaries]
    list.sort((a, b) => {
      if (sortBy === 'totalDamage') return b.totalDamage - a.totalDamage
      if (sortBy === 'avgShare') return b.avgDamageShare - a.avgDamageShare
      if (sortBy === 'lowestCount') return b.lowestCount - a.lowestCount || a.avgDamage - b.avgDamage
      return b.avgDamage - a.avgDamage
    })
    return list
  }, [result, sortBy])

  const commonQueues = useMemo(() => {
    const seen = new Set<number>([450, 420, 440, 430])
    const extra = playableQueues.filter((q) => !seen.has(q.id))
    return extra
  }, [playableQueues])

  return (
    <div className="sona-squad-page">
      <div className="sona-squad-header">
        <h2 className="sona-squad-title">好友共同对局伤害对账</h2>
        <div className="sona-squad-header-actions">
          <SonaButton variant="secondary" onClick={() => void refreshCandidates(false)} disabled={loadingCandidates || querying}>
            {loadingCandidates ? '刷新中...' : '刷新好友'}
          </SonaButton>
          {lobbyCount > 1 && (
            <SonaButton variant="secondary" onClick={handleImportLobby} disabled={querying}>
              导入房间队友 ({lobbyCount})
            </SonaButton>
          )}
          {result && result.matches.length > 0 && (
            <SonaButton variant="secondary" onClick={handleExportHtmlReport}>
              导出 HTML 战报
            </SonaButton>
          )}
        </div>
      </div>

      {/* 成员选择与查询控制区 */}
      <div className="sona-squad-panel">
        <div className="sona-squad-selected-row">
          <span className="sona-squad-label">必须同时在场 ({selectedPlayers.length}人)：</span>
          {selectedPlayers.map((p) => (
            <span
              key={p.puuid}
              className={`sona-squad-pill${p.source === 'self' ? ' sona-squad-pill--self' : ''}`}
            >
              <span>{p.displayName}</span>
              <button
                type="button"
                className="sona-squad-pill-remove"
                onClick={() => togglePlayer(p)}
                disabled={querying}
                title="移除此成员"
              >
                ×
              </button>
            </span>
          ))}
          {selfPlayer && !selectedSet.has(selfPlayer.puuid.toLowerCase()) && (
            <button
              type="button"
              className="sona-squad-chip-btn"
              onClick={() => togglePlayer(selfPlayer)}
              disabled={querying}
            >
              + 加回我自己
            </button>
          )}
          <button
            type="button"
            className={`sona-squad-chip-btn${pickerOpen ? ' sona-squad-chip-btn--active' : ''}`}
            onClick={() => setPickerOpen((v) => !v)}
          >
            {pickerOpen ? '收起好友列表' : '+ 选择好友 / 输 ID'}
          </button>
        </div>

        {pickerOpen && (
          <div className="sona-squad-picker">
            <div className="sona-squad-picker-inputs">
              <div style={{ flex: 1, minWidth: 180 }}>
                <SonaInput value={friendKeyword} onChange={setFriendKeyword} placeholder="搜索好友昵称 / 备注..." />
              </div>
              <div style={{ flex: 1, minWidth: 200 }}>
                <SonaInput
                  value={manualInput}
                  onChange={setManualInput}
                  placeholder="手动添加不在好友里的：游戏名#标签"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleAddManualPlayer()
                  }}
                />
              </div>
              <SonaButton
                variant="secondary"
                onClick={() => void handleAddManualPlayer()}
                disabled={addingManual || !manualInput.trim() || querying}
              >
                {addingManual ? '查找中...' : '添加玩家'}
              </SonaButton>
            </div>
            {manualError && <div className="sona-squad-error">{manualError}</div>}

            {presets.length > 0 && (
              <div className="sona-squad-presets-row">
                <span className="sona-squad-label">常用车队:</span>
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="sona-squad-chip-btn"
                    onClick={() => {
                      setSelectedPlayers(preset.players)
                      setManualError('')
                    }}
                    disabled={querying}
                    title={preset.players.map((p) => p.displayName).join(' / ')}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            <div className="sona-squad-group-tabs">
              {groups.map((g) => (
                <button
                  key={g.name}
                  type="button"
                  className={`sona-squad-chip-btn${groupFilter === g.name ? ' sona-squad-chip-btn--active' : ''}`}
                  onClick={() => setGroupFilter(g.name)}
                >
                  {g.name} ({g.onlineCount}/{g.count})
                </button>
              ))}
              <button
                type="button"
                className={`sona-squad-chip-btn${groupFilter === 'online' ? ' sona-squad-chip-btn--active' : ''}`}
                onClick={() => setGroupFilter('online')}
              >
                在线 ({onlineCount})
              </button>
              <button
                type="button"
                className={`sona-squad-chip-btn${groupFilter === 'all' ? ' sona-squad-chip-btn--active' : ''}`}
                onClick={() => setGroupFilter('all')}
              >
                全部 ({candidates.length})
              </button>
              {recentCount > 0 && (
                <button
                  type="button"
                  className={`sona-squad-chip-btn${groupFilter === 'recent' ? ' sona-squad-chip-btn--active' : ''}`}
                  onClick={() => setGroupFilter('recent')}
                >
                  近期同玩 ({recentCount})
                </button>
              )}
            </div>

            <div className="sona-squad-friends-grid">
              {filteredCandidates.map((friend) => {
                const isSelected = selectedSet.has(friend.puuid.toLowerCase())
                const online = friend.availability === 'chat' || friend.availability === 'dnd'
                return (
                  <button
                    key={friend.puuid}
                    type="button"
                    className={`sona-squad-friend-item${isSelected ? ' sona-squad-friend-item--selected' : ''}`}
                    onClick={() => togglePlayer(friend)}
                    disabled={querying}
                    title={`${friend.gameName}${friend.tagLine ? '#' + friend.tagLine : ''}${friend.groupName ? ' · ' + friend.groupName : ''}`}
                  >
                    <img
                      className="sona-squad-friend-avatar"
                      src={`/lol-game-data/assets/v1/profile-icons/${friend.iconId ?? 29}.jpg`}
                      alt=""
                    />
                    <span className={`sona-squad-friend-dot${online ? ' sona-squad-friend-dot--online' : ''}`} />
                    <span className="sona-squad-friend-name">{friend.displayName}</span>
                    {friend.inLobby && <span className="sona-squad-lobby-tag">房间</span>}
                    {!friend.inLobby && friend.isRecent && <span className="sona-squad-recent-tag">近期</span>}
                  </button>
                )
              })}
              {filteredCandidates.length === 0 && (
                <span className="sona-squad-label" style={{ padding: 6 }}>
                  {loadingCandidates ? '加载好友列表中...' : '没有匹配的好友'}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="sona-squad-controls">
          <div className="sona-squad-control-group">
            <button
              type="button"
              className={`sona-squad-chip-btn${queryMode === 'count' ? ' sona-squad-chip-btn--active' : ''}`}
              onClick={() => setQueryMode('count')}
              disabled={querying}
            >
              按局数
            </button>
            <button
              type="button"
              className={`sona-squad-chip-btn${queryMode === 'week' ? ' sona-squad-chip-btn--active' : ''}`}
              onClick={() => setQueryMode('week')}
              disabled={querying}
              title="按中国日历自然周（周一 00:00 ~ 周日 23:59）统计"
            >
              自然周 (周一~周日)
            </button>

            {queryMode === 'count' ? (
              <>
                {COUNT_PRESETS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`sona-squad-chip-btn${Number(targetCountInput) === n ? ' sona-squad-chip-btn--active' : ''}`}
                    onClick={() => setTargetCountInput(String(n))}
                    disabled={querying}
                  >
                    {n}局
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={200}
                  className="sona-squad-count-input"
                  value={targetCountInput}
                  onChange={(e) => setTargetCountInput(e.target.value)}
                  disabled={querying}
                  title="自定义目标共同对局数量 (1-200)"
                />
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="sona-squad-chip-btn"
                  onClick={() => handleSwitchWeek(weekOffset - 1)}
                  disabled={querying}
                  title="查看上一自然周"
                >
                  ← 上一周
                </button>
                <span className="sona-squad-week-label">{currentWeekRange.label}</span>
                <button
                  type="button"
                  className="sona-squad-chip-btn"
                  onClick={() => handleSwitchWeek(weekOffset + 1)}
                  disabled={querying || weekOffset >= 0}
                  title="查看下一自然周"
                >
                  下一周 →
                </button>
                {weekOffset !== 0 && (
                  <button
                    type="button"
                    className="sona-squad-chip-btn"
                    onClick={() => handleSwitchWeek(0)}
                    disabled={querying}
                  >
                    回本周
                  </button>
                )}
              </>
            )}

            <select
              className="sona-squad-select"
              value={String(queueFilter)}
              onChange={(e) => {
                const v = e.target.value
                setQueueFilter(v === 'all' || v === 'kiwi' ? v : Number(v))
              }}
              disabled={querying}
            >
              <option value="all">全部模式</option>
              <option value="kiwi">海克斯大乱斗</option>
              <option value="450">极地大乱斗</option>
              <option value="420">排位赛 单排/双排</option>
              <option value="440">排位赛 灵活组排</option>
              <option value="430">匹配模式</option>
              {commonQueues.map((q) => (
                <option key={q.id} value={String(q.id)}>
                  {q.name}
                </option>
              ))}
            </select>

            <label className="sona-squad-checkbox-label" title="不勾选时，自定义内战或匹配撞车局也会一并统计">
              <input
                type="checkbox"
                checked={sameTeamOnly}
                onChange={(e) => setSameTeamOnly(e.target.checked)}
                disabled={querying}
              />
              仅限同队
            </label>
            <label className="sona-squad-checkbox-label">
              <input
                type="checkbox"
                checked={excludeRemake}
                onChange={(e) => setExcludeRemake(e.target.checked)}
                disabled={querying}
              />
              跳过重开
            </label>
          </div>

          <SonaButton onClick={() => void handleStartQuery()} disabled={!querying && selectedPlayers.length < 2}>
            {querying ? '停止扫描' : '查询共同伤害'}
          </SonaButton>
        </div>
      </div>

      {/* 进度与错误状态 */}
      {querying && progress && (
        <div className="sona-squad-status">
          ⏳ 正在翻查战绩（第 {progress.pages + 1} 页）：已扫描 {progress.scannedGames} 局，命中共同对局{' '}
          <strong>
            {progress.targetCount > 0 ? `${progress.matchedGames} / ${progress.targetCount}` : progress.matchedGames}
          </strong>{' '}
          局...
        </div>
      )}
      {queryError && <div className="sona-squad-error">❌ {queryError}</div>}

      {/* 查询结果展示区 */}
      <div className="sona-squad-body">
        {!result && !querying && (
          <div className="sona-squad-empty">
            <div>先勾上要一起对账的好友（支持多人交集，至少 2 人），设定想查的共同局数，点击「查询共同伤害」。</div>
            <div>会为你汇总每人的场均伤害、队内伤害占比、以及谁拿了最多「🔥 打火」和「🐑 小拇指」。</div>
          </div>
        )}

        {result && result.matches.length === 0 && !querying && (
          <div className="sona-squad-empty">
            <div>
              共扫描 {result.scannedGames} 局，没有找到指定 {result.players.length} 人同时在场的对局。
            </div>
            <div>可以尝试取消「仅限同队」或切换模式为「全部模式」。</div>
          </div>
        )}

        {result && result.matches.length > 0 && (
          <>
            <div>
              <div className="sona-squad-section-head">
                <span className="sona-squad-section-title">
                  伤害对账总榜（{result.queryMode === 'week' && result.weekRange ? `${result.weekRange.label} · ` : ''}命中{' '}
                  {result.matches.length} 场共同对局 · 共扫描 {result.scannedGames} 局
                  {result.aborted
                    ? ' · 已手动停止'
                    : result.queryMode === 'count' && result.matches.length < result.targetCount && result.reachedEnd
                      ? ' · 已到历史尽头'
                      : ''}
                  ）
                </span>
                <div className="sona-squad-control-group">
                  <button
                    type="button"
                    className={`sona-squad-chip-btn${sortBy === 'avgDamage' ? ' sona-squad-chip-btn--active' : ''}`}
                    onClick={() => setSortBy('avgDamage')}
                  >
                    场均伤害
                  </button>
                  <button
                    type="button"
                    className={`sona-squad-chip-btn${sortBy === 'avgShare' ? ' sona-squad-chip-btn--active' : ''}`}
                    onClick={() => setSortBy('avgShare')}
                  >
                    队内占比
                  </button>
                  <button
                    type="button"
                    className={`sona-squad-chip-btn${sortBy === 'totalDamage' ? ' sona-squad-chip-btn--active' : ''}`}
                    onClick={() => setSortBy('totalDamage')}
                  >
                    总伤害
                  </button>
                  <button
                    type="button"
                    className={`sona-squad-chip-btn${sortBy === 'lowestCount' ? ' sona-squad-chip-btn--active' : ''}`}
                    onClick={() => setSortBy('lowestCount')}
                  >
                    小拇指 🐑
                  </button>
                </div>
              </div>

              <table className="sona-squad-summary-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>玩家</th>
                    <th>胜率 / KDA</th>
                    <th>场均伤害</th>
                    <th>队内伤害占比</th>
                    <th>分均伤害</th>
                    <th>最高 / 最低单局</th>
                    <th>🔥打火 / 🐑小拇指</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedSummaries.map((s, idx) => (
                    <tr key={s.puuid}>
                      <td>{idx + 1}</td>
                      <td>
                        <div className="sona-squad-dmg-main">{s.displayName}</div>
                        <div className="sona-squad-dmg-sub">总伤害 {s.totalDamage.toLocaleString()}</div>
                      </td>
                      <td>
                        <div>
                          {s.wins}胜{s.games - s.wins}负 ({Math.round(s.winRate * 100)}%)
                        </div>
                        <div className="sona-squad-dmg-sub">KDA {s.kda.toFixed(2)}</div>
                      </td>
                      <td>
                        <span className="sona-squad-dmg-main">{s.avgDamage.toLocaleString()}</span>
                      </td>
                      <td>{(s.avgDamageShare * 100).toFixed(1)}%</td>
                      <td>{s.avgDpm.toLocaleString()}/分</td>
                      <td>
                        <div>
                          <button
                            type="button"
                            className="sona-squad-mini-btn"
                            onClick={() => setDetailGameId(s.maxDamageGameId)}
                            title="点击查看最高伤害对局详情"
                          >
                            ↑ {s.maxDamage.toLocaleString()}
                          </button>
                        </div>
                        <div style={{ marginTop: 3 }}>
                          <button
                            type="button"
                            className="sona-squad-mini-btn"
                            onClick={() => setDetailGameId(s.minDamageGameId)}
                            title="点击查看最低伤害对局详情"
                          >
                            ↓ {s.minDamage.toLocaleString()}
                          </button>
                        </div>
                      </td>
                      <td>
                        <span className="sona-squad-badge-top">🔥 {s.highestCount}</span>{' '}
                        <span className="sona-squad-badge-sheep">🐑 {s.lowestCount}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <div className="sona-squad-section-head">
                <span className="sona-squad-section-title">逐场共同对局明细（按对局时间倒序）</span>
              </div>
              <div className="sona-squad-matches">
                {result.matches.map((match) => {
                  const topDmg = Math.max(...match.players.map((p) => p.damage), 1)
                  const allWon = match.sameTeam ? match.players[0]?.win : null
                  return (
                    <div key={match.gameId} className="sona-squad-match-card">
                      <div className="sona-squad-match-head">
                        <div className="sona-squad-match-meta">
                          {match.sameTeam ? (
                            <span className={allWon ? 'sona-squad-result-win' : 'sona-squad-result-loss'}>
                              {allWon ? '胜利' : '失败'}
                            </span>
                          ) : (
                            <span className="sona-squad-result-civil">内战 / 对位</span>
                          )}
                          <span>{match.queueName}</span>
                          <span>时长 {formatDuration(match.durationSec)}</span>
                          <span>{formatTime(match.gameCreation)}</span>
                          <span>ID: {match.gameId}</span>
                        </div>
                        <button
                          type="button"
                          className="sona-squad-mini-btn"
                          onClick={() => setDetailGameId(match.gameId)}
                        >
                          查看10人详情
                        </button>
                      </div>

                      <div className="sona-squad-match-rows">
                        {match.players.map((mp) => {
                          const widthPct = Math.max(4, Math.round((mp.damage / topDmg) * 100))
                          return (
                            <div key={mp.puuid} className="sona-squad-match-row">
                              <div className="sona-squad-match-player">
                                <img
                                  className="sona-squad-champ-icon"
                                  src={mp.championIcon || getChampIcon(mp.championId)}
                                  alt={mp.championName}
                                />
                                <div className="sona-squad-player-text">
                                  <span className="sona-squad-player-name">
                                    {!match.sameTeam && `[${mp.teamId === 100 ? '蓝' : '红'}] `}
                                    {mp.displayName}
                                  </span>
                                  <span className="sona-squad-champ-name">{mp.championName}</span>
                                </div>
                              </div>
                              <div className="sona-squad-dmg-sub">
                                {mp.kills}/{mp.deaths}/{mp.assists}
                              </div>
                              <div className="sona-squad-bar-track">
                                <div
                                  className={`sona-squad-bar-fill${
                                    mp.isHighestInSquad
                                      ? ' sona-squad-bar-fill--top'
                                      : mp.isLowestInSquad
                                        ? ' sona-squad-bar-fill--sheep'
                                        : ''
                                  }`}
                                  style={{ width: `${widthPct}%` }}
                                />
                              </div>
                              <div className="sona-squad-dmg-cell">
                                <span className="sona-squad-dmg-main">{mp.damage.toLocaleString()}</span>{' '}
                                <span className="sona-squad-dmg-sub">({(mp.teamDamageShare * 100).toFixed(1)}%)</span>
                              </div>
                              <div style={{ textAlign: 'right' }}>
                                {mp.isHighestInSquad && <span className="sona-squad-badge-top">🔥 打火</span>}
                                {mp.isLowestInSquad && <span className="sona-squad-badge-sheep">🐑 小拇指</span>}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </>
        )}
      </div>

      <MatchDetailModal
        open={detailGameId !== null}
        onClose={() => setDetailGameId(null)}
        gameId={detailGameId}
        focusPuuid={selfPlayer?.puuid}
      />
    </div>
  )
}
