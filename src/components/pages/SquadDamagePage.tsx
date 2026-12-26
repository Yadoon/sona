import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SonaButton } from '@/components/ui/SonaButton'
import { SonaInput } from '@/components/ui/SonaInput'
import { MatchDetailModal } from '@/components/ui/MatchDetailModal'
import { getChampIcon } from '@/lib/assets'
import {
  downloadSquadHtmlReport,
  formatGapDuration,
  getCnNaturalWeekRange,
  getSquadTimeRange,
  loadRecentSquadPresets,
  loadSquadCandidates,
  lookupSquadPlayerByRiotId,
  querySquadSharedDamage,
  saveRecentSquadPreset,
  splitMatchesIntoSessions,
  summarizeSquadMatches,
  type SquadDamageResult,
  type SquadGroupInfo,
  type SquadPlayer,
  type SquadPreset,
  type SquadQueryMode,
  type SquadQueueFilter,
  type SquadScanProgress,
  type SquadTimePreset,
} from '@/lib/squad-damage'
import '@/styles/SquadDamagePage.css'

type SummarySortKey = 'avgDamage' | 'totalDamage' | 'avgShare' | 'lowestCount'

const TIME_PRESETS: Array<{ value: SquadTimePreset; label: string }> = [
  { value: '24h', label: '最近 24h' },
  { value: 'today', label: '今天' },
  { value: '12h', label: '最近 12h' },
  { value: 'custom', label: '自定义时间段' },
]
const QUERY_MODES: Array<{ value: SquadQueryMode; label: string; title: string }> = [
  { value: 'session', label: '按车次', title: '自动回溯最近 14 天共同对局并按休息间隔切分车次，默认直出最近一车' },
  { value: 'time', label: '按时间', title: '按最近 24h / 今天 / 最近 12h / 自定义起止时间统计' },
  { value: 'week', label: '自然周', title: '按中国日历自然周（周一 00:00 ~ 周日 23:59）统计' },
  { value: 'count', label: '局数', title: '按指定共同对局数量（1~200局）统计' },
]
const SESSION_GAP_OPTIONS: Array<{ minutes: number; label: string }> = [
  { minutes: 60, label: '1 小时' },
  { minutes: 90, label: '1.5 小时' },
  { minutes: 120, label: '2 小时' },
  { minutes: 240, label: '4 小时' },
]

function toDateTimeLocalValue(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function parseDateTimeLocalValue(value: string): number | null {
  if (!value) return null
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? ms : null
}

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

  const [queryMode, setQueryMode] = useState<SquadQueryMode>('session')
  const [timePreset, setTimePreset] = useState<SquadTimePreset>('24h')
  const [customStartInput, setCustomStartInput] = useState(() => {
    const now = Date.now()
    return toDateTimeLocalValue(now - 12 * 3600_000)
  })
  const [customEndInput, setCustomEndInput] = useState(() => toDateTimeLocalValue(Date.now()))
  const [weekOffset, setWeekOffset] = useState(0)
  const [targetCountInput, setTargetCountInput] = useState('20')
  const [queueFilter, setQueueFilter] = useState<SquadQueueFilter>('all')
  const [sameTeamOnly, setSameTeamOnly] = useState(false)
  const [excludeRemake, setExcludeRemake] = useState(true)

  const [sessionGapMinutes, setSessionGapMinutes] = useState(90)
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[] | null>(null)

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
    let timeRange = undefined
    if (mode === 'time') {
      if (timePreset === 'custom') {
        const startMs = parseDateTimeLocalValue(customStartInput)
        const endMs = parseDateTimeLocalValue(customEndInput)
        if (startMs === null || endMs === null) {
          setQueryError('请选择有效的开始和结束时间')
          return
        }
        timeRange = getSquadTimeRange('custom', startMs, endMs)
      } else {
        timeRange = getSquadTimeRange(timePreset)
      }
    }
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
      targetCount: mode === 'count' ? parsedCount : 0,
    })

    const controller = new AbortController()
    abortRef.current = controller

    try {
      const data = await querySquadSharedDamage({
        players: selectedPlayers,
        queryMode: mode,
        targetCount: parsedCount,
        timeRange,
        weekRange,
        queueFilter,
        sameTeamOnly,
        excludeRemake,
        signal: controller.signal,
        onProgress: setProgress,
      })
      setResult(data)
      if (mode === 'session' && data.matches.length > 0) {
        const nextSessions = splitMatchesIntoSessions(data.matches, sessionGapMinutes)
        setSelectedSessionIds(nextSessions.length > 1 ? [nextSessions[0].id] : null)
      } else {
        setSelectedSessionIds(null)
      }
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

  const sessions = useMemo(() => {
    if (!result || result.matches.length === 0) return []
    return splitMatchesIntoSessions(result.matches, sessionGapMinutes)
  }, [result, sessionGapMinutes])

  const activeSessions = useMemo(() => {
    if (sessions.length === 0) return []
    if (!selectedSessionIds || selectedSessionIds.length === 0) return sessions
    const idSet = new Set(selectedSessionIds)
    const filtered = sessions.filter((s) => idSet.has(s.id))
    return filtered.length > 0 ? filtered : sessions
  }, [sessions, selectedSessionIds])

  const isFilteredBySession = selectedSessionIds !== null && activeSessions.length < sessions.length

  const activeMatches = useMemo(() => activeSessions.flatMap((s) => s.matches), [activeSessions])

  const activeSummaries = useMemo(() => {
    if (!result) return []
    if (!isFilteredBySession) return result.summaries
    return summarizeSquadMatches(result.players, activeMatches)
  }, [result, isFilteredBySession, activeMatches])

  const activeScopeSummaryLabel = useMemo(() => {
    if (!isFilteredBySession) return ''
    if (activeSessions.length === 1) {
      const only = activeSessions[0]
      return `${only.title} (${only.timeRangeLabel})`
    }
    return `已合并 ${activeSessions.length} 个车次 (${activeSessions.map((s) => s.title).join(' + ')})`
  }, [isFilteredBySession, activeSessions])

  const handleToggleSession = (sessionId: string) => {
    if (sessions.length <= 1) return
    setSelectedSessionIds((prev) => {
      if (prev === null) {
        return [sessionId]
      }
      if (prev.includes(sessionId)) {
        const next = prev.filter((id) => id !== sessionId)
        return next.length === 0 ? null : next
      }
      const next = [...prev, sessionId]
      return next.length >= sessions.length ? null : next
    })
  }

  const handleChangeGapMinutes = (minutes: number) => {
    setSessionGapMinutes(minutes)
    if (result && result.queryMode === 'session' && result.matches.length > 0) {
      const nextSessions = splitMatchesIntoSessions(result.matches, minutes)
      setSelectedSessionIds(nextSessions.length > 1 ? [nextSessions[0].id] : null)
    } else {
      setSelectedSessionIds(null)
    }
  }

  const handleExportHtmlReport = () => {
    if (!result || activeMatches.length === 0) return
    try {
      const exportPayload: SquadDamageResult = isFilteredBySession
        ? {
            ...result,
            matches: activeMatches,
            summaries: activeSummaries,
            customScopeLabel: activeScopeSummaryLabel || undefined,
            generatedAt: Date.now(),
          }
        : result
      const filename = downloadSquadHtmlReport(exportPayload)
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
    if (activeSummaries.length === 0) return []
    const list = [...activeSummaries]
    list.sort((a, b) => {
      if (sortBy === 'totalDamage') return b.totalDamage - a.totalDamage
      if (sortBy === 'avgShare') return b.avgDamageShare - a.avgDamageShare
      if (sortBy === 'lowestCount') return b.lowestCount - a.lowestCount || a.avgDamage - b.avgDamage
      return b.avgDamage - a.avgDamage
    })
    return list
  }, [activeSummaries, sortBy])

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
            <div className="sona-squad-segmented" role="tablist" aria-label="查询维度">
              {QUERY_MODES.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  role="tab"
                  aria-selected={queryMode === m.value}
                  className={`sona-squad-seg-btn${queryMode === m.value ? ' sona-squad-seg-btn--active' : ''}`}
                  onClick={() => {
                    setQueryMode(m.value)
                    if (m.value === 'time' && timePreset === 'custom') {
                      setCustomEndInput(toDateTimeLocalValue(Date.now()))
                    }
                  }}
                  disabled={querying}
                  title={m.title}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {queryMode === 'time' && (
              <select
                className="sona-squad-select sona-squad-select--compact"
                value={timePreset}
                onChange={(e) => {
                  const next = e.target.value as SquadTimePreset
                  setTimePreset(next)
                  if (next === 'custom') {
                    setCustomEndInput(toDateTimeLocalValue(Date.now()))
                  }
                }}
                disabled={querying}
                title="时间范围预设"
              >
                {TIME_PRESETS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            )}

            {queryMode === 'week' && (
              <div className="sona-squad-stepper">
                <button
                  type="button"
                  className="sona-squad-stepper-btn"
                  onClick={() => handleSwitchWeek(weekOffset - 1)}
                  disabled={querying}
                  title="上一自然周"
                >
                  ‹
                </button>
                <span className="sona-squad-stepper-text" title={currentWeekRange.label}>
                  {weekOffset === 0 ? `本周 ${currentWeekRange.shortRange}` : currentWeekRange.label}
                </span>
                <button
                  type="button"
                  className="sona-squad-stepper-btn"
                  onClick={() => handleSwitchWeek(weekOffset + 1)}
                  disabled={querying || weekOffset >= 0}
                  title="下一自然周"
                >
                  ›
                </button>
                {weekOffset !== 0 && (
                  <button
                    type="button"
                    className="sona-squad-stepper-btn sona-squad-stepper-btn--reset"
                    onClick={() => handleSwitchWeek(0)}
                    disabled={querying}
                    title="回到本周"
                  >
                    本周
                  </button>
                )}
              </div>
            )}

            {queryMode === 'count' && (
              <label className="sona-squad-inline-count" title="自定义目标共同对局数量 (1-200)">
                <span>最近</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  className="sona-squad-count-input"
                  value={targetCountInput}
                  onChange={(e) => setTargetCountInput(e.target.value)}
                  disabled={querying}
                />
                <span>局</span>
              </label>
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
              仅同队
            </label>
            <label className="sona-squad-checkbox-label">
              <input
                type="checkbox"
                checked={excludeRemake}
                onChange={(e) => setExcludeRemake(e.target.checked)}
                disabled={querying}
              />
              跳重开
            </label>
          </div>

          <SonaButton onClick={() => void handleStartQuery()} disabled={!querying && selectedPlayers.length < 2}>
            {querying ? '停止扫描' : queryMode === 'session' ? '查询车次' : '查询对账'}
          </SonaButton>
        </div>

        {queryMode === 'time' && timePreset === 'custom' && (
          <div className="sona-squad-custom-time-row">
            <span className="sona-squad-label">自定义时间段：</span>
            <input
              type="datetime-local"
              className="sona-squad-datetime-input"
              value={customStartInput}
              onChange={(e) => setCustomStartInput(e.target.value)}
              disabled={querying}
              title="开始时间"
            />
            <span className="sona-squad-label">~</span>
            <input
              type="datetime-local"
              className="sona-squad-datetime-input"
              value={customEndInput}
              onChange={(e) => setCustomEndInput(e.target.value)}
              disabled={querying}
              title="结束时间"
            />
          </div>
        )}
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
            <div>勾上一起开黑的好友（支持多人交集，至少 2 人），直接点击「查询车次」即可自动识别最近几波开黑并直出最近一车账单。</div>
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
            {/* 独立主角区：开黑车次卡片栏 */}
            {sessions.length > 0 && (result.queryMode === 'session' || sessions.length > 1) && (
              <div className="sona-squad-sessions-panel">
                <div className="sona-squad-sessions-head">
                  <div className="sona-squad-sessions-title-wrap">
                    <span className="sona-squad-section-title">开黑车次</span>
                    <span className="sona-squad-dmg-sub">
                      共识别 {sessions.length} 车 · {sessions.length > 1 ? '点击切换，可多选合并' : '当前仅 1 车'}
                    </span>
                  </div>
                  <label className="sona-squad-gap-select-wrap" title="相邻两局休息间隔超过此时间即自动切分为不同车次">
                    <span className="sona-squad-label">断档</span>
                    <select
                      className="sona-squad-select sona-squad-select--mini"
                      value={String(sessionGapMinutes)}
                      onChange={(e) => handleChangeGapMinutes(Number(e.target.value))}
                    >
                      {SESSION_GAP_OPTIONS.map((opt) => (
                        <option key={opt.minutes} value={String(opt.minutes)}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="sona-squad-sessions-grid">
                  {sessions.map((session) => {
                    const isSelected =
                      sessions.length === 1 ||
                      (selectedSessionIds !== null && selectedSessionIds.includes(session.id))
                    return (
                      <button
                        key={session.id}
                        type="button"
                        className={`sona-squad-session-card${isSelected ? ' sona-squad-session-card--active' : ''}`}
                        onClick={() => handleToggleSession(session.id)}
                        title={
                          sessions.length > 1
                            ? `点击切换「${session.title}」（支持多选合并相邻车次）`
                            : `${session.title} · ${session.timeRangeLabel}`
                        }
                      >
                        <div className="sona-squad-session-card-top">
                          <span className="sona-squad-session-card-title">{session.title}</span>
                          <span className="sona-squad-session-card-count">{session.matches.length} 局</span>
                        </div>
                        <div className="sona-squad-session-card-time">{session.timeRangeLabel}</div>
                      </button>
                    )
                  })}
                  {sessions.length > 1 && (
                    <button
                      type="button"
                      className={`sona-squad-session-card sona-squad-session-card--all${!isFilteredBySession ? ' sona-squad-session-card--active' : ''}`}
                      onClick={() => setSelectedSessionIds(null)}
                      title="合并查看本次扫描到的全部车次"
                    >
                      <div className="sona-squad-session-card-top">
                        <span className="sona-squad-session-card-title">全部合并</span>
                        <span className="sona-squad-session-card-count">{result.matches.length} 局</span>
                      </div>
                      <div className="sona-squad-session-card-time">共 {sessions.length} 车汇总</div>
                    </button>
                  )}
                </div>
              </div>
            )}

            <div>
              <div className="sona-squad-section-head">
                <div
                  className="sona-squad-section-title-group"
                  title={`共扫描 ${result.scannedGames} 局${result.aborted ? '（已手动停止）' : result.reachedEnd ? '（已到范围尽头）' : ''}`}
                >
                  <span className="sona-squad-section-title">伤害对账总榜</span>
                  <span className="sona-squad-section-sub">
                    {isFilteredBySession
                      ? `${activeSessions.length === 1 ? activeSessions[0].title : `已合并 ${activeSessions.length} 车`} · ${activeMatches.length} 场`
                      : result.queryMode === 'session'
                        ? `${sessions.length === 1 ? '最近一车' : `全部 ${sessions.length} 车`} · ${activeMatches.length} 场`
                        : result.queryMode === 'week' && result.weekRange
                          ? `${result.weekRange.label} · ${activeMatches.length} 场`
                          : result.queryMode === 'time' && result.timeRange
                            ? `${result.timeRange.label} · ${activeMatches.length} 场`
                            : `最近 ${activeMatches.length} 场`}
                    {result.aborted ? ' · 已停止' : ''}
                  </span>
                </div>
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
                <span className="sona-squad-section-title">
                  逐场共同对局明细（按对局时间倒序 · 当前展示 {activeMatches.length} 场）
                </span>
              </div>
              <div className="sona-squad-matches">
                {activeSessions.map((session, sIdx) => {
                  const prevSession = sIdx > 0 ? activeSessions[sIdx - 1] : null
                  const gapFromPrevMs =
                    prevSession && session.endMs > 0
                      ? Math.max(0, prevSession.startMs - session.endMs)
                      : null

                  return (
                    <div key={session.id} className="sona-squad-session-group">
                      {sIdx > 0 && gapFromPrevMs !== null && (
                        <div className="sona-squad-session-divider">
                          <span className="sona-squad-session-divider-pill">
                            ⏱ 间隔 {formatGapDuration(gapFromPrevMs)}
                          </span>
                        </div>
                      )}

                      {sessions.length > 1 && (
                        <div className="sona-squad-session-banner">
                          <div>
                            <span className="sona-squad-session-banner-title">{session.title}</span>
                            {' · '}
                            <span>{session.matches.length} 局</span>
                            {' · '}
                            <span>{session.timeRangeLabel}</span>
                          </div>
                          {(!isFilteredBySession || activeSessions.length > 1) && (
                            <button
                              type="button"
                              className="sona-squad-mini-btn"
                              onClick={() => setSelectedSessionIds([session.id])}
                            >
                              只看这车
                            </button>
                          )}
                        </div>
                      )}

                      {session.matches.map((match) => {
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
                                      <span className="sona-squad-dmg-sub">
                                        ({(mp.teamDamageShare * 100).toFixed(1)}%)
                                      </span>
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
