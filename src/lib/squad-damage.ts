/**
 * 好友共同对局伤害对比服务（开黑对账助手）
 *
 * 通过 SGP 战绩接口（失败自动回退 LCU）分页扫描指定成员列表同时在场的对局，
 * 收集到指定数量后停止翻页，按人汇总与逐局对比对英雄伤害、队内占比、分均伤害与最高/垫底次数。
 */

import { lcu, queueIdToTag } from '@/lib/lcu'
import {
  getChampIcon,
  getChampionById,
  getPlayableQueues,
  getQueueIdsByGameMode,
  getQueueName,
} from '@/lib/assets'
import { isHexMayhemGame } from '@/lib/hex-mayhem-score'
import type { ChatFriend, Lobby } from '@/types/lcu'
import type { SgpGameSummaryLol, SgpParticipantLol } from '@/types/sgp'

export type SquadPlayerSource = 'self' | 'lobby' | 'friend' | 'recent' | 'manual'

export interface SquadPlayer {
  puuid: string
  gameName: string
  tagLine: string
  note?: string
  displayName: string
  iconId?: number
  groupName?: string
  groupId?: number
  source: SquadPlayerSource
  inLobby?: boolean
  isRecent?: boolean
  availability?: string
}

export interface SquadGroupInfo {
  name: string
  groupId: number
  count: number
  onlineCount: number
}

export interface SquadPreset {
  id: string
  label: string
  players: SquadPlayer[]
  updatedAt: number
}

export type SquadQueueFilter = 'all' | 'kiwi' | number
export type SquadQueryMode = 'session' | 'time' | 'week' | 'count'
export type SquadTimePreset = 'today' | '12h' | '24h' | 'custom'

export interface SquadTimeRange {
  preset: SquadTimePreset
  startMs: number
  endMs: number
  label: string
}

export interface SquadWeekRange {
  weekOffset: number
  startMs: number
  endMs: number
  label: string
  shortRange: string
}

export interface SquadSession {
  index: number
  id: string
  title: string
  timeRangeLabel: string
  startMs: number
  endMs: number
  matches: SquadMatchRecord[]
  gapToOlderMs: number | null
}

export interface SquadQueryOptions {
  /** 需要同时在对局中出现的所有成员（至少 2 人） */
  players: SquadPlayer[]
  /** 查询模式：count=按指定局数；time=按时间范围；week=按中国日历自然周（周一~周日） */
  queryMode?: SquadQueryMode
  /** 目标收集的共同对局数量（queryMode='count' 时有效，1 - 200） */
  targetCount: number
  /** 时间范围（queryMode='time' 时有效） */
  timeRange?: SquadTimeRange
  /** 自然周范围（queryMode='week' 时有效） */
  weekRange?: SquadWeekRange
  /** 队列筛选：all=全部模式，kiwi=海克斯大乱斗，或具体 queueId */
  queueFilter: SquadQueueFilter
  /** 是否要求同队（false 则包含好友互相对位/内战局） */
  sameTeamOnly?: boolean
  /** 是否过滤重开局（<180s 或提前投降重开） */
  excludeRemake?: boolean
  signal?: AbortSignal
  onProgress?: (progress: SquadScanProgress) => void
}

export interface SquadScanProgress {
  pages: number
  scannedGames: number
  matchedGames: number
  targetCount: number
}

export interface SquadMatchPlayerStat {
  puuid: string
  displayName: string
  championId: number
  championName: string
  championIcon: string
  teamId: number
  win: boolean
  kills: number
  deaths: number
  assists: number
  damage: number
  physicalDamage: number
  magicDamage: number
  trueDamage: number
  damageTaken: number
  healAndShield: number
  teamDamageShare: number
  dpm: number
  isHighestInSquad: boolean
  isLowestInSquad: boolean
}

export interface SquadMatchRecord {
  gameId: number
  queueId: number
  queueName: string
  gameMode: string
  gameCreation: number
  durationSec: number
  sameTeam: boolean
  players: SquadMatchPlayerStat[]
}

export interface SquadPlayerSummary {
  puuid: string
  displayName: string
  games: number
  wins: number
  winRate: number
  totalDamage: number
  avgDamage: number
  maxDamage: number
  maxDamageChampionId: number
  maxDamageGameId: number
  minDamage: number
  minDamageChampionId: number
  minDamageGameId: number
  avgDamageShare: number
  avgDpm: number
  highestCount: number
  lowestCount: number
  totalKills: number
  totalDeaths: number
  totalAssists: number
  kda: number
}

export interface SquadDamageResult {
  players: SquadPlayer[]
  queryMode: SquadQueryMode
  timeRange?: SquadTimeRange
  weekRange?: SquadWeekRange
  customScopeLabel?: string
  queueFilter: SquadQueueFilter
  targetCount: number
  scannedGames: number
  reachedEnd: boolean
  aborted: boolean
  matches: SquadMatchRecord[]
  summaries: SquadPlayerSummary[]
  generatedAt: number
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatShortDateTime(ms: number, nowMs = Date.now()): string {
  const d = new Date(ms)
  const now = new Date(nowMs)
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const timeStr = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  if (sameDay) return `今天 ${timeStr}`

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  if (isYesterday) return `昨天 ${timeStr}`

  if (d.getFullYear() !== now.getFullYear()) {
    return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${timeStr}`
  }
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${timeStr}`
}

/**
 * 构造按时间查询的范围（今天 / 最近12小时 / 最近24小时 / 自定义时间段）
 */
export function getSquadTimeRange(
  preset: SquadTimePreset,
  customStartMs?: number,
  customEndMs?: number,
  nowMs = Date.now(),
): SquadTimeRange {
  const now = new Date(nowMs)

  if (preset === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime()
    return {
      preset,
      startMs: start,
      endMs: nowMs,
      label: `今天 (${pad2(now.getMonth() + 1)}/${pad2(now.getDate())} 00:00 ~ 现在)`,
    }
  }

  if (preset === '12h') {
    const startMs = nowMs - 12 * 3600_000
    return {
      preset,
      startMs,
      endMs: nowMs,
      label: `最近 12 小时 (${formatShortDateTime(startMs, nowMs)} ~ 现在)`,
    }
  }

  if (preset === '24h') {
    const startMs = nowMs - 24 * 3600_000
    return {
      preset,
      startMs,
      endMs: nowMs,
      label: `最近 24 小时 (${formatShortDateTime(startMs, nowMs)} ~ 现在)`,
    }
  }

  const startMs = Number.isFinite(customStartMs) ? (customStartMs as number) : nowMs - 12 * 3600_000
  const endMs = Number.isFinite(customEndMs) ? (customEndMs as number) : nowMs
  const normalizedStart = Math.min(startMs, endMs)
  const normalizedEnd = Math.max(startMs, endMs)
  return {
    preset: 'custom',
    startMs: normalizedStart,
    endMs: normalizedEnd,
    label: `自定义 (${formatShortDateTime(normalizedStart, nowMs)} ~ ${formatShortDateTime(normalizedEnd, nowMs)})`,
  }
}

/**
 * 将时间间隔（毫秒）格式化为人类可读文本，如「1小时35分」「2天3小时」
 */
export function formatGapDuration(gapMs: number): string {
  const totalMinutes = Math.max(1, Math.round(gapMs / 60_000))
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const mins = totalMinutes % 60

  if (days > 0) {
    return hours > 0 ? `${days}天${hours}小时` : `${days}天`
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}小时${mins}分` : `${hours}小时`
  }
  return `${mins}分钟`
}

function formatSessionTimeRange(startMs: number, endMs: number, nowMs = Date.now()): string {
  if (!startMs) return ''
  const s = new Date(startMs)
  const e = new Date(endMs || startMs)
  const sameDay = s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth() && s.getDate() === e.getDate()
  const startText = formatShortDateTime(startMs, nowMs)
  if (sameDay) {
    return `${startText} ~ ${pad2(e.getHours())}:${pad2(e.getMinutes())}`
  }
  return `${startText} ~ ${formatShortDateTime(endMs, nowMs)}`
}

/**
 * 按相邻对局的休息间隔自动切分为多个「开黑车次（Session）」
 * @param matches 共同对局列表（倒序：最新在前）
 * @param gapMinutes 判定为新开一车的间隔阈值（分钟，默认 90 分钟）
 */
export function splitMatchesIntoSessions(matches: SquadMatchRecord[], gapMinutes = 90): SquadSession[] {
  if (matches.length === 0) return []

  const sorted = [...matches].sort((a, b) => b.gameCreation - a.gameCreation)
  const thresholdMs = Math.max(1, gapMinutes) * 60_000

  const groups: Array<{ matches: SquadMatchRecord[]; gapToOlderMs: number | null }> = []
  let current: SquadMatchRecord[] = [sorted[0]]

  for (let i = 0; i < sorted.length - 1; i++) {
    const newer = sorted[i]
    const older = sorted[i + 1]
    const olderEndMs = older.gameCreation + Math.max(0, older.durationSec) * 1000
    const gapMs = Math.max(0, newer.gameCreation - olderEndMs)

    if (gapMs >= thresholdMs) {
      groups.push({ matches: current, gapToOlderMs: gapMs })
      current = [older]
    } else {
      current.push(older)
    }
  }
  groups.push({ matches: current, gapToOlderMs: null })

  const nowMs = Date.now()
  return groups.map((group, index) => {
    const newest = group.matches[0]
    const oldest = group.matches[group.matches.length - 1]
    const startMs = oldest.gameCreation
    const endMs = newest.gameCreation + Math.max(0, newest.durationSec) * 1000
    return {
      index,
      id: `${newest.gameId}-${oldest.gameId}`,
      title: index === 0 ? '最近一车' : `第 ${index + 1} 车`,
      timeRangeLabel: formatSessionTimeRange(startMs, endMs, nowMs),
      startMs,
      endMs,
      matches: group.matches,
      gapToOlderMs: group.gapToOlderMs,
    }
  })
}

/**
 * 纯函数：根据玩家列表与目标对局子集汇总伤害榜单（用于前端切换车次时零请求实时重算）
 */
export function summarizeSquadMatches(players: SquadPlayer[], matches: SquadMatchRecord[]): SquadPlayerSummary[] {
  const aggMap = new Map<string, SquadPlayerSummary>()
  for (const p of players) {
    aggMap.set(p.puuid.toLowerCase(), {
      puuid: p.puuid,
      displayName: p.displayName,
      games: 0,
      wins: 0,
      winRate: 0,
      totalDamage: 0,
      avgDamage: 0,
      maxDamage: 0,
      maxDamageChampionId: 0,
      maxDamageGameId: 0,
      minDamage: Number.MAX_SAFE_INTEGER,
      minDamageChampionId: 0,
      minDamageGameId: 0,
      avgDamageShare: 0,
      avgDpm: 0,
      highestCount: 0,
      lowestCount: 0,
      totalKills: 0,
      totalDeaths: 0,
      totalAssists: 0,
      kda: 0,
    })
  }

  for (const match of matches) {
    for (const stat of match.players) {
      const acc = aggMap.get(stat.puuid.toLowerCase())
      if (!acc) continue
      acc.games += 1
      if (stat.win) acc.wins += 1
      acc.totalDamage += stat.damage
      acc.avgDamageShare += stat.teamDamageShare
      acc.avgDpm += stat.dpm
      if (stat.isHighestInSquad) acc.highestCount += 1
      if (stat.isLowestInSquad) acc.lowestCount += 1
      if (stat.damage >= acc.maxDamage) {
        acc.maxDamage = stat.damage
        acc.maxDamageChampionId = stat.championId
        acc.maxDamageGameId = match.gameId
      }
      if (stat.damage < acc.minDamage) {
        acc.minDamage = stat.damage
        acc.minDamageChampionId = stat.championId
        acc.minDamageGameId = match.gameId
      }
      acc.totalKills += stat.kills
      acc.totalDeaths += stat.deaths
      acc.totalAssists += stat.assists
    }
  }

  const summaries: SquadPlayerSummary[] = Array.from(aggMap.values()).map((acc) => {
    if (acc.games === 0) {
      return { ...acc, minDamage: 0 }
    }
    return {
      ...acc,
      winRate: acc.wins / acc.games,
      avgDamage: Math.round(acc.totalDamage / acc.games),
      avgDamageShare: acc.avgDamageShare / acc.games,
      avgDpm: Math.round(acc.avgDpm / acc.games),
      kda: (acc.totalKills + acc.totalAssists) / Math.max(acc.totalDeaths, 1),
    }
  })

  summaries.sort((a, b) => b.avgDamage - a.avgDamage || b.totalDamage - a.totalDamage)
  return summaries
}

/**
 * 计算中国日历自然周（周一 00:00:00 ~ 周日 23:59:59.999）
 * @param weekOffset 0=本周, -1=上周, -2=前两周...
 */
export function getCnNaturalWeekRange(weekOffset = 0, nowMs = Date.now()): SquadWeekRange {
  const now = new Date(nowMs)
  const day = now.getDay()
  const diffToMonday = day === 0 ? -6 : 1 - day
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday + weekOffset * 7, 0, 0, 0, 0)
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6, 23, 59, 59, 999)

  const pad = (n: number) => String(n).padStart(2, '0')
  const curYear = now.getFullYear()
  const fmtDate = (d: Date) =>
    d.getFullYear() !== curYear
      ? `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
      : `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`

  const shortRange = `${fmtDate(monday)} - ${fmtDate(sunday)}`
  const prefix =
    weekOffset === 0
      ? '本周'
      : weekOffset === -1
        ? '上周'
        : weekOffset < -1
          ? `前${Math.abs(weekOffset)}周`
          : `未来${weekOffset}周`

  return {
    weekOffset,
    startMs: monday.getTime(),
    endMs: sunday.getTime(),
    shortRange,
    label: `${prefix} (${shortRange})`,
  }
}

const PAGE_SIZE = 100
const MAX_SCAN_PAGES = 30
const MIN_GAME_DURATION_SEC = 180
const SESSION_LOOKBACK_DAYS = 14
const SESSION_MAX_MATCHES = 100

function formatPlayerDisplayName(gameName: string, _tagLine: string, note?: string, isSelf = false): string {
  const cleanName = gameName.trim() || '未知召唤师'
  const cleanNote = note?.trim()
  if (isSelf) return `我 (${cleanName})`
  if (cleanNote && cleanNote.toLowerCase() !== cleanName.toLowerCase()) {
    return `${cleanNote} · ${cleanName}`
  }
  return cleanName
}

function normalizeFriendGroupName(raw?: string): string {
  const val = (raw ?? '').trim()
  if (!val || val === '**Default') return '综合'
  return val
}

const SQUAD_PRESETS_KEY = 'sona.squadDamage.presets.v1'

export function loadRecentSquadPresets(): SquadPreset[] {
  try {
    if (typeof DataStore === 'undefined') return []
    const raw = DataStore.get<SquadPreset[]>(SQUAD_PRESETS_KEY, [])
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

export function saveRecentSquadPreset(players: SquadPlayer[]): SquadPreset[] {
  const normalized = players.filter((p) => p.puuid)
  if (normalized.length < 2) return loadRecentSquadPresets()

  const id = normalized
    .map((p) => p.puuid.toLowerCase())
    .sort()
    .join('|')
  const label = normalized.map((p) => p.displayName).join(' + ')
  const nextEntry: SquadPreset = {
    id,
    label,
    players: normalized,
    updatedAt: Date.now(),
  }

  const existing = loadRecentSquadPresets().filter((item) => item.id !== id)
  const merged = [nextEntry, ...existing].slice(0, 4)
  try {
    if (typeof DataStore !== 'undefined') {
      DataStore.set(SQUAD_PRESETS_KEY, merged)
    }
  } catch {
    // ignore storage errors
  }
  return merged
}

function getAvailabilityOrder(availability?: string): number {
  switch (availability) {
    case 'dnd':
      return 0
    case 'chat':
      return 1
    case 'away':
      return 2
    case 'mobile':
      return 3
    default:
      return 4
  }
}

interface RecentlyPlayedItemLike {
  puuid?: string
  gameName?: string
  tagLine?: string
  summonerName?: string
  profileIconId?: number
}

/**
 * 加载可选玩家池（当前自己 + 房间内队友 + 客户端好友分组 + 最近一起玩过的召唤师）
 */
export async function loadSquadCandidates(): Promise<{
  self: SquadPlayer
  candidates: SquadPlayer[]
  groups: SquadGroupInfo[]
  lobbyPuuids: Set<string>
  playableQueues: Array<{ id: number; name: string }>
}> {
  const [me, friends, lobby, recentlyPlayedRaw] = await Promise.all([
    lcu.getSummonerInfo(),
    lcu.getFriends().catch((): ChatFriend[] => []),
    lcu.getLobby().catch((): Lobby | null => null),
    lcu.getRecentlyPlayedSummoners().catch(() => []),
  ])

  const selfPuuid = me.puuid.toLowerCase()
  const selfPlayer: SquadPlayer = {
    puuid: me.puuid,
    gameName: me.gameName || me.displayName,
    tagLine: me.tagLine || '',
    displayName: formatPlayerDisplayName(me.gameName || me.displayName, me.tagLine || '', undefined, true),
    iconId: me.profileIconId,
    source: 'self',
    inLobby: true,
    availability: 'chat',
  }

  const lobbyPuuids = new Set<string>()
  for (const member of lobby?.members ?? []) {
    if (member.puuid) lobbyPuuids.add(member.puuid.toLowerCase())
  }

  const recentList = Array.isArray(recentlyPlayedRaw) ? (recentlyPlayedRaw as RecentlyPlayedItemLike[]) : []
  const recentPuuidSet = new Set<string>()
  for (const item of recentList) {
    if (item.puuid) recentPuuidSet.add(item.puuid.toLowerCase())
  }

  const seen = new Set<string>([selfPuuid])
  const candidates: SquadPlayer[] = []

  // 先补全当前组队房间里（可能还不是好友）的队友
  for (const member of lobby?.members ?? []) {
    const key = member.puuid?.toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const f = friends.find((item) => item.puuid?.toLowerCase() === key)
    const gameName = f?.gameName || member.summonerName || '房间队友'
    const tagLine = f?.gameTag || ''
    candidates.push({
      puuid: member.puuid,
      gameName,
      tagLine,
      note: f?.note || undefined,
      displayName: formatPlayerDisplayName(gameName, tagLine, f?.note),
      iconId: f?.icon ?? member.summonerIconId,
      groupName: f ? normalizeFriendGroupName(f.displayGroupName || f.groupName) : '当前房间',
      groupId: f ? f.displayGroupId ?? f.groupId ?? 0 : -1,
      source: 'lobby',
      inLobby: true,
      isRecent: recentPuuidSet.has(key),
      availability: f?.availability ?? 'chat',
    })
  }

  for (const friend of friends) {
    const key = friend.puuid?.toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const gameName = friend.gameName || friend.name || '好友'
    const tagLine = friend.gameTag || ''
    candidates.push({
      puuid: friend.puuid,
      gameName,
      tagLine,
      note: friend.note || undefined,
      displayName: formatPlayerDisplayName(gameName, tagLine, friend.note),
      iconId: friend.icon,
      groupName: normalizeFriendGroupName(friend.displayGroupName || friend.groupName),
      groupId: friend.displayGroupId ?? friend.groupId ?? 0,
      source: 'friend',
      inLobby: lobbyPuuids.has(key),
      isRecent: recentPuuidSet.has(key),
      availability: friend.availability,
    })
  }

  // 把最近同玩过但不在好友列表的人也补充进来
  for (const item of recentList) {
    const key = item.puuid?.toLowerCase()
    if (!key || !item.puuid || seen.has(key)) continue
    seen.add(key)
    const gameName = item.gameName || item.summonerName || '近期同玩'
    const tagLine = item.tagLine || ''
    candidates.push({
      puuid: item.puuid,
      gameName,
      tagLine,
      displayName: formatPlayerDisplayName(gameName, tagLine),
      iconId: item.profileIconId,
      groupName: '近期同玩',
      groupId: 9999,
      source: 'recent',
      isRecent: true,
    })
  }

  candidates.sort((a, b) => {
    const lobbyDiff = Number(Boolean(b.inLobby)) - Number(Boolean(a.inLobby))
    if (lobbyDiff !== 0) return lobbyDiff
    const recentDiff = Number(Boolean(b.isRecent)) - Number(Boolean(a.isRecent))
    if (recentDiff !== 0) return recentDiff
    const availDiff = getAvailabilityOrder(a.availability) - getAvailabilityOrder(b.availability)
    if (availDiff !== 0) return availDiff
    return a.displayName.localeCompare(b.displayName, 'zh-CN')
  })

  // 汇总客户端好友分组（仅统计好友，自定义分组排在默认「综合」前面）
  const groupMap = new Map<string, SquadGroupInfo>()
  for (const c of candidates) {
    if (c.source !== 'friend') continue
    const gName = c.groupName || '综合'
    const existing = groupMap.get(gName)
    const isOnline = c.availability === 'chat' || c.availability === 'dnd'
    if (existing) {
      existing.count += 1
      if (isOnline) existing.onlineCount += 1
    } else {
      groupMap.set(gName, {
        name: gName,
        groupId: c.groupId ?? 0,
        count: 1,
        onlineCount: isOnline ? 1 : 0,
      })
    }
  }

  const groups = Array.from(groupMap.values()).sort((a, b) => {
    const aIsDefault = a.name === '综合' || a.name === '近期同玩'
    const bIsDefault = b.name === '综合' || b.name === '近期同玩'
    if (aIsDefault !== bIsDefault) return aIsDefault ? 1 : -1
    if (a.groupId !== b.groupId) return a.groupId - b.groupId
    return a.name.localeCompare(b.name, 'zh-CN')
  })

  return {
    self: selfPlayer,
    candidates,
    groups,
    lobbyPuuids,
    playableQueues: getPlayableQueues(),
  }
}

/**
 * 通过 Riot ID（游戏名#标签）手动添加玩家（支持跨区查找）
 */
export async function lookupSquadPlayerByRiotId(input: string, fallbackTag = ''): Promise<SquadPlayer> {
  const trimmed = input.trim()
  if (!trimmed) {
    throw new Error('请输入玩家名称（格式：游戏名#标签）')
  }

  const hashIdx = trimmed.indexOf('#')
  const gameName = (hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed).trim()
  const tagLine = (hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : fallbackTag).trim()

  if (!gameName || !tagLine) {
    throw new Error('请填写完整 Riot ID，格式如：召唤师名#12345')
  }

  const puuid = await lcu.resolveSummonerPuuidByRiotId(gameName, tagLine)
  if (!puuid) {
    throw new Error(`未找到玩家「${gameName}#${tagLine}」`)
  }

  const summoner = await lcu.getSummonerByPuuid(puuid).catch(() => null)
  const resolvedName = summoner?.gameName || gameName
  const resolvedTag = summoner?.tagLine || tagLine

  return {
    puuid,
    gameName: resolvedName,
    tagLine: resolvedTag,
    displayName: formatPlayerDisplayName(resolvedName, resolvedTag),
    iconId: summoner?.profileIconId,
    source: 'manual',
  }
}

function getChampionDisplayName(championId: number): string {
  const info = getChampionById(championId)
  return info?.name || info?.alias || `#${championId}`
}

function matchesQueueFilter(game: SgpGameSummaryLol, filter: SquadQueueFilter): boolean {
  if (filter === 'all') return (game.json.gameMode ?? '').toUpperCase() !== 'PRACTICETOOL'
  if (filter === 'kiwi') return isHexMayhemGame(game)
  return game.json.queueId === filter
}

/**
 * 按指定成员列表 + 目标数量分页查询共同对局与伤害统计
 */
export async function querySquadSharedDamage(options: SquadQueryOptions): Promise<SquadDamageResult> {
  const {
    players,
    queryMode = 'count',
    targetCount: rawTarget,
    timeRange,
    weekRange,
    queueFilter,
    sameTeamOnly = false,
    excludeRemake = true,
    signal,
    onProgress,
  } = options

  if (players.length < 2) {
    throw new Error('请至少选择 2 位玩家（例如「我 + 至少 1 位好友」）进行对比')
  }

  const isSessionMode = queryMode === 'session'
  const isWeekMode = queryMode === 'week' && Boolean(weekRange)
  const isTimeMode = queryMode === 'time' && Boolean(timeRange)
  const sessionWindow = isSessionMode
    ? { startMs: Date.now() - SESSION_LOOKBACK_DAYS * 24 * 3600_000, endMs: Date.now() }
    : undefined
  const activeRange = isWeekMode ? weekRange : isTimeMode ? timeRange : sessionWindow
  const targetCount = isSessionMode
    ? SESSION_MAX_MATCHES
    : isWeekMode || isTimeMode
      ? 500
      : Math.max(1, Math.min(200, Math.floor(rawTarget || 20)))
  const anchor = players.find((p) => p.source === 'self') ?? players[0]

  // 计算 SGP tag：单队列直接下推给接口提速；海斗模式仅当只有一个 KIWI 队列时直接下推
  let sgpTag: string | undefined
  if (typeof queueFilter === 'number' && queueFilter > 0) {
    sgpTag = queueIdToTag(queueFilter)
  } else if (queueFilter === 'kiwi') {
    const kiwiQueues = getQueueIdsByGameMode('KIWI')
    if (kiwiQueues.length === 1) {
      sgpTag = queueIdToTag(kiwiQueues[0])
    }
  }

  const matches: SquadMatchRecord[] = []
  const seenGameIds = new Set<number>()
  let pages = 0
  let scannedGames = 0
  let reachedEnd = false
  let aborted = false

  while (matches.length < targetCount && pages < MAX_SCAN_PAGES) {
    if (signal?.aborted) {
      aborted = true
      break
    }

    const startIndex = pages * PAGE_SIZE
    const res = await lcu.getSgpMatchHistory(anchor.puuid, {
      startIndex,
      count: PAGE_SIZE,
      tag: sgpTag,
    })

    if (signal?.aborted) {
      aborted = true
      break
    }

    const batch = res.games ?? []
    pages++
    scannedGames += batch.length

    let minBatchTime = Number.MAX_SAFE_INTEGER

    for (const game of batch) {
      const json = game?.json
      if (!json || !json.gameId || seenGameIds.has(json.gameId)) continue
      seenGameIds.add(json.gameId)

      if (json.gameCreation > 0 && json.gameCreation < minBatchTime) {
        minBatchTime = json.gameCreation
      }
      if (activeRange) {
        if (json.gameCreation > activeRange.endMs || json.gameCreation < activeRange.startMs) {
          continue
        }
      }

      if (!matchesQueueFilter(game, queueFilter)) continue
      if (excludeRemake && json.gameDuration < MIN_GAME_DURATION_SEC) continue

      const participantMap = new Map<string, SgpParticipantLol>()
      for (const p of json.participants ?? []) {
        if (p.puuid) {
          participantMap.set(p.puuid.toLowerCase(), p)
        }
      }

      // 必须“全部指定玩家”都出现在同一局内
      const foundParticipants: Array<{ player: SquadPlayer; part: SgpParticipantLol }> = []
      let allPresent = true
      for (const targetPlayer of players) {
        const part = participantMap.get(targetPlayer.puuid.toLowerCase())
        if (!part) {
          allPresent = false
          break
        }
        foundParticipants.push({ player: targetPlayer, part })
      }
      if (!allPresent) continue

      // 若开启仅限同队，校验所有人同一队伍
      const firstTeamId = foundParticipants[0].part.teamId
      const sameTeam = foundParticipants.every((entry) => entry.part.teamId === firstTeamId)
      if (sameTeamOnly && !sameTeam) continue

      if (excludeRemake && foundParticipants.every((entry) => entry.part.gameEndedInEarlySurrender)) {
        continue
      }

      // 汇总各队总对英雄伤害，用于精确计算每位成员的队内伤害占比
      const teamTotalDamage = new Map<number, number>()
      for (const p of json.participants ?? []) {
        const prev = teamTotalDamage.get(p.teamId) ?? 0
        teamTotalDamage.set(p.teamId, prev + (p.totalDamageDealtToChampions || 0))
      }

      const damages = foundParticipants.map((e) => e.part.totalDamageDealtToChampions || 0)
      const maxDmg = Math.max(...damages)
      const minDmg = Math.min(...damages)
      const durationMin = json.gameDuration > 0 ? json.gameDuration / 60 : 1

      const matchPlayers: SquadMatchPlayerStat[] = foundParticipants.map(({ player, part }) => {
        const dmg = part.totalDamageDealtToChampions || 0
        const teamTotal = teamTotalDamage.get(part.teamId) ?? 0
        return {
          puuid: player.puuid,
          displayName: player.displayName,
          championId: part.championId,
          championName: getChampionDisplayName(part.championId),
          championIcon: getChampIcon(part.championId),
          teamId: part.teamId,
          win: Boolean(part.win),
          kills: part.kills || 0,
          deaths: part.deaths || 0,
          assists: part.assists || 0,
          damage: dmg,
          physicalDamage: part.physicalDamageDealtToChampions || 0,
          magicDamage: part.magicDamageDealtToChampions || 0,
          trueDamage: part.trueDamageDealtToChampions || 0,
          damageTaken: part.totalDamageTaken || 0,
          healAndShield: (part.totalHealsOnTeammates || 0) + (part.totalDamageShieldedOnTeammates || 0),
          teamDamageShare: teamTotal > 0 ? dmg / teamTotal : 0,
          dpm: Math.round(dmg / durationMin),
          isHighestInSquad: maxDmg > 0 && dmg === maxDmg,
          isLowestInSquad: maxDmg > minDmg && dmg === minDmg,
        }
      })

      matchPlayers.sort((a, b) => b.damage - a.damage)

      matches.push({
        gameId: json.gameId,
        queueId: json.queueId,
        queueName: getQueueName(json.queueId),
        gameMode: json.gameMode || '',
        gameCreation: json.gameCreation || 0,
        durationSec: json.gameDuration || 0,
        sameTeam,
        players: matchPlayers,
      })

      if (matches.length >= targetCount) break
    }

    onProgress?.({
      pages,
      scannedGames,
      matchedGames: matches.length,
      targetCount,
    })

    if (batch.length < PAGE_SIZE) {
      reachedEnd = true
      break
    }

    // 时间范围 / 自然周模式下，若本页最老的对局已早于起始时间 1 小时以上，说明范围内已全部扫完，直接结束翻页
    if (activeRange && minBatchTime < activeRange.startMs - 3600_000) {
      reachedEnd = true
      break
    }
  }

  const summaries = summarizeSquadMatches(players, matches)

  return {
    players,
    queryMode: isSessionMode ? 'session' : isWeekMode ? 'week' : isTimeMode ? 'time' : 'count',
    timeRange: isTimeMode ? timeRange : undefined,
    weekRange: isWeekMode ? weekRange : undefined,
    queueFilter,
    targetCount,
    scannedGames,
    reachedEnd,
    aborted,
    matches,
    summaries,
    generatedAt: Date.now(),
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatReportDate(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatReportDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

/**
 * 生成可脱离客户端离线打开的独立 HTML 伤害对账战报
 */
export function buildSquadHtmlReport(result: SquadDamageResult): string {
  const modeLabel =
    result.queueFilter === 'all'
      ? '全部模式'
      : result.queueFilter === 'kiwi'
        ? '海克斯大乱斗'
        : getQueueName(result.queueFilter)

  const scopeLabel = result.customScopeLabel
    ? `${result.customScopeLabel} · ${modeLabel} · 共 ${result.matches.length} 场共同对局`
    : result.queryMode === 'session'
      ? `近期开黑车次 · ${modeLabel} · 共 ${result.matches.length} 场共同对局`
      : result.queryMode === 'week' && result.weekRange
        ? `自然周 ${result.weekRange.label} · ${modeLabel} · 共 ${result.matches.length} 场共同对局`
        : result.queryMode === 'time' && result.timeRange
          ? `${result.timeRange.label} · ${modeLabel} · 共 ${result.matches.length} 场共同对局`
          : `${modeLabel} · 最近 ${result.matches.length} 场共同对局（共扫描 ${result.scannedGames} 局）`

  const summaryRows = result.summaries
    .map((s, idx) => {
      const sharePct = (s.avgDamageShare * 100).toFixed(1)
      const winPct = Math.round(s.winRate * 100)
      const maxChamp = s.maxDamageChampionId ? ` (${escapeHtml(getChampionDisplayName(s.maxDamageChampionId))})` : ''
      const minChamp = s.minDamageChampionId ? ` (${escapeHtml(getChampionDisplayName(s.minDamageChampionId))})` : ''
      return `<tr>
        <td>${idx + 1}</td>
        <td><div class="main">${escapeHtml(s.displayName)}</div><div class="sub">总伤害 ${s.totalDamage.toLocaleString()}</div></td>
        <td><div>${s.wins}胜${s.games - s.wins}负 (${winPct}%)</div><div class="sub">KDA ${s.kda.toFixed(2)}</div></td>
        <td class="main">${s.avgDamage.toLocaleString()}</td>
        <td>${sharePct}%</td>
        <td>${s.avgDpm.toLocaleString()}/分</td>
        <td><div>↑ ${s.maxDamage.toLocaleString()}${maxChamp}</div><div class="sub">↓ ${s.minDamage.toLocaleString()}${minChamp}</div></td>
        <td><span class="badge-top">🔥 ${s.highestCount}</span> <span class="badge-sheep">🐑 ${s.lowestCount}</span></td>
      </tr>`
    })
    .join('')

  const matchCards = result.matches
    .map((match) => {
      const topDmg = Math.max(...match.players.map((p) => p.damage), 1)
      const allWon = match.sameTeam ? match.players[0]?.win : null
      const statusHtml = match.sameTeam
        ? `<span class="${allWon ? 'win' : 'loss'}">${allWon ? '胜利' : '失败'}</span>`
        : `<span class="civil">内战 / 对位</span>`

      const rowsHtml = match.players
        .map((mp) => {
          const widthPct = Math.max(4, Math.round((mp.damage / topDmg) * 100))
          const barClass = mp.isHighestInSquad ? 'fill top' : mp.isLowestInSquad ? 'fill sheep' : 'fill'
          const teamPrefix = !match.sameTeam ? `[${mp.teamId === 100 ? '蓝' : '红'}] ` : ''
          const badgeHtml = mp.isHighestInSquad
            ? '<span class="badge-top">🔥 打火</span>'
            : mp.isLowestInSquad
              ? '<span class="badge-sheep">🐑 小拇指</span>'
              : ''
          return `<div class="mrow">
            <div class="mplayer">
              <div class="main">${escapeHtml(teamPrefix + mp.displayName)}</div>
              <div class="sub">${escapeHtml(mp.championName)}</div>
            </div>
            <div class="sub">${mp.kills}/${mp.deaths}/${mp.assists}</div>
            <div class="track"><div class="${barClass}" style="width:${widthPct}%"></div></div>
            <div class="dmg"><span class="main">${mp.damage.toLocaleString()}</span> <span class="sub">(${(mp.teamDamageShare * 100).toFixed(1)}%)</span></div>
            <div class="bcell">${badgeHtml}</div>
          </div>`
        })
        .join('')

      return `<div class="mcard">
        <div class="mhead">
          <div>${statusHtml} · ${escapeHtml(match.queueName)} · 时长 ${formatReportDuration(match.durationSec)} · ${formatReportDate(match.gameCreation)}</div>
          <div class="sub">Game ID: ${match.gameId}</div>
        </div>
        ${rowsHtml}
      </div>`
    })
    .join('')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Sona 开黑伤害对账战报</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:24px;background:#010a13;color:#f0e6d2;font-family:"Microsoft YaHei",system-ui,-apple-system,sans-serif;line-height:1.5}
  .wrap{max-width:980px;margin:0 auto;display:flex;flex-direction:column;gap:18px}
  .hero{padding:18px 20px;border-radius:8px;background:linear-gradient(135deg,#091428 0%,#0a1e33 100%);border:1px solid rgba(200,170,110,.35)}
  .hero h1{margin:0 0 6px;font-size:22px;color:#f0e6d2}
  .hero .meta{font-size:13px;color:#c8aa6e}
  .hero .members{margin-top:6px;font-size:12px;color:#a09b8c}
  h2{margin:0 0 8px;font-size:15px;color:#c8aa6e}
  table{width:100%;border-collapse:collapse;font-size:13px;background:rgba(9,20,40,.65);border:1px solid rgba(200,170,110,.25);border-radius:6px;overflow:hidden}
  th,td{padding:9px 10px;text-align:left;border-bottom:1px solid rgba(200,170,110,.12)}
  th{font-size:12px;color:#a09b8c;background:rgba(1,10,19,.75)}
  tr:last-child td{border-bottom:none}
  .main{font-weight:700;color:#f0e6d2}
  .sub{font-size:11px;color:#a09b8c}
  .badge-top{display:inline-block;padding:2px 7px;border-radius:4px;font-size:11px;background:rgba(200,170,110,.22);color:#f0d78c;border:1px solid rgba(200,170,110,.45)}
  .badge-sheep{display:inline-block;padding:2px 7px;border-radius:4px;font-size:11px;background:rgba(255,107,129,.16);color:#ff94a4;border:1px solid rgba(255,107,129,.4)}
  .mcard{padding:12px 14px;border-radius:6px;background:rgba(9,20,40,.58);border:1px solid rgba(200,170,110,.2);display:flex;flex-direction:column;gap:8px;margin-bottom:10px}
  .mhead{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;font-size:12px;color:#a09b8c;padding-bottom:6px;border-bottom:1px solid rgba(200,170,110,.14)}
  .win{color:#5bc0de;font-weight:700}.loss{color:#ff6b81;font-weight:700}.civil{color:#f0d78c;font-weight:700}
  .mrow{display:grid;grid-template-columns:190px 76px 1fr 135px 78px;align-items:center;gap:10px;font-size:12px}
  .mplayer{min-width:0}.mplayer .main,.mplayer .sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .track{height:8px;border-radius:4px;background:rgba(255,255,255,.08);overflow:hidden}
  .fill{height:100%;border-radius:4px;background:linear-gradient(90deg,#785a28,#c8aa6e)}
  .fill.top{background:linear-gradient(90deg,#c89b3c,#f0e6d2)}
  .fill.sheep{background:linear-gradient(90deg,#8c2d3c,#ff6b81)}
  .dmg{text-align:right;font-variant-numeric:tabular-nums}.bcell{text-align:right}
  @media(max-width:720px){.mrow{grid-template-columns:1fr 60px;gap:6px}.track{grid-column:1/-1}}
</style>
</head>
<body>
  <div class="wrap">
    <div class="hero">
      <h1>Sona 开黑伤害对账战报</h1>
      <div class="meta">${escapeHtml(scopeLabel)}</div>
      <div class="members">对账成员：${escapeHtml(result.players.map((p) => p.displayName).join('、'))} · 生成时间：${formatReportDate(result.generatedAt)}</div>
    </div>
    <div>
      <h2>成员伤害总榜</h2>
      <table>
        <thead>
          <tr><th>#</th><th>玩家</th><th>胜率 / KDA</th><th>场均伤害</th><th>队内占比</th><th>分均伤害</th><th>最高 / 最低单局</th><th>🔥打火 / 🐑小拇指</th></tr>
        </thead>
        <tbody>${summaryRows}</tbody>
      </table>
    </div>
    <div>
      <h2>逐场共同对局明细</h2>
      ${matchCards}
    </div>
  </div>
</body>
</html>`
}

/**
 * 触发浏览器下载独立的 HTML 战报文件
 */
export function downloadSquadHtmlReport(result: SquadDamageResult): string {
  const html = buildSquadHtmlReport(result)
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const d = new Date(result.generatedAt)
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
  const filename = `sona-开黑伤害对账-${stamp}.html`

  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
  return filename
}
