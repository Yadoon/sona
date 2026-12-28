/**
 * 101 数据站（腾讯国服官方）海克斯大乱斗（KIWI）数据接口
 *
 * 特点：
 * - 免登录、免 Cookie、原生支持 CORS，可在客户端插件内直连
 * - 数据覆盖数百万场国服实时对局（英雄榜、鞋子/核心装、单件装备、召唤师技能、海克斯强化）
 * - T 级由本地重新计算：T0（最多 1–3 个断档怪物，z >= 2.2 且高样本），其余按正常 T1–T5 分布切分
 */

export interface QqHextechRequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
  versionId?: string
}

export interface QqHextechHeroRankEntry {
  rank: number
  championId: number
  rawTier: string
  /** 0–1 之间的小数 */
  winRate: number
  games: number
  /** 0–1 之间的小数 */
  pickRate: number
  bestAugmentId: number
  /** 本地重算后的梯度：0=T0(OP), 1=T1, 2=T2, 3=T3, 4=T4, 5=T5 */
  tier: number
  /** 胜率 z-score */
  zScore: number
}

export interface QqHextechHeroRankResult {
  versionId: string
  statDate: string
  entries: QqHextechHeroRankEntry[]
}

export interface QqHextechItemComboEntry {
  ids: number[]
  rank: number
  /** 0–1 之间的小数 */
  winRate: number
  /** 胜率相对基准差值（百分点，例如 6.71） */
  deltaPct: number
  /** 0–1 之间的小数 */
  pickRate: number
  games: number
  wins: number
}

export interface QqHextechItemStatEntry {
  id: number
  /** 0–1 之间的小数 */
  winRate: number
  /** 0–1 之间的小数 */
  pickRate: number
  games: number
  wins: number
  sampleLabel: string
}

export interface QqHextechAugmentEntry {
  rank: number
  augmentId: number
  /** 1=白银, 2=黄金, 3=棱彩 (原始字段，后续归一化到 Riot 1/4/8) */
  rawRarity: number
  stage: number
  games: number
  /** 0–1 之间的小数 */
  winRate: number
  /** 胜率相对基准差值（百分点） */
  deltaPct: number
  rawTier: string
}

export interface QqHextechChampionBuild {
  championId: number
  versionId: string
  statDate: string
  heroStats: QqHextechHeroRankEntry | null
  weaponsOfDestiny: QqHextechItemStatEntry[]
  coreBuilds: QqHextechItemComboEntry[]
  boots: QqHextechItemComboEntry[]
  items: QqHextechItemStatEntry[]
  summonerSpells: QqHextechItemComboEntry[]
  augments: QqHextechAugmentEntry[]
}

interface QqOdpResponse {
  code?: number
  msg?: string
  data?: {
    result?: string
    _fieldValues?: Record<string, string>
  }
}

export class QqHextechApiError extends Error {
  readonly url: string
  readonly status?: number

  constructor(message: string, options: { url: string; status?: number }) {
    super(message)
    this.name = 'QqHextechApiError'
    this.url = options.url
    this.status = options.status
  }
}

const DEFAULT_FALLBACK_VERSION = '16.24'
const T0_MAX_COUNT = 3
const T0_MIN_DUAL_Z_SCORE = 1.6

/** 将完整版本号（如 "16.24.728.1234" 或 "16.24"）规范为 "16.24" */
export function normalizeQqVersionId(version?: string | null): string {
  if (!version) return ''
  const match = String(version).trim().match(/^(\d+)\.(\d+)/)
  return match ? `${match[1]}.${match[2]}` : ''
}

function stepBackMinorVersion(versionId: string): string | null {
  const match = versionId.match(/^(\d+)\.(\d+)$/)
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  if (!Number.isFinite(major) || !Number.isFinite(minor) || minor <= 1) return null
  return `${major}.${minor - 1}`
}

function toNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : fallback
}

function parseOdpResultJson(payload: QqOdpResponse): Record<string, unknown> | null {
  const raw = payload?.data?.result
    ?? (payload?.data?._fieldValues ? Object.values(payload.data._fieldValues)[0] : undefined)
  if (!raw || typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function parseIdsCsv(csv: string | undefined): number[] {
  if (!csv) return []
  return csv
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isFinite(id) && id > 0)
}

function parseComboDetails(raw: unknown): QqHextechItemComboEntry[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const result: QqHextechItemComboEntry[] = []

  for (const row of raw.split('#')) {
    if (!row) continue
    const [idsCsv, rankStr, winRateStr, deltaStr, pickRateStr, gamesStr] = row.split('_')
    const ids = parseIdsCsv(idsCsv)
    if (ids.length === 0) continue

    const winRatePct = toNumber(winRateStr)
    const pickRatePct = toNumber(pickRateStr)
    const games = toNumber(gamesStr)
    const winRate = winRatePct / 100

    result.push({
      ids,
      rank: toNumber(rankStr, result.length + 1),
      winRate,
      deltaPct: toNumber(deltaStr),
      pickRate: pickRatePct / 100,
      games,
      wins: Math.round(games * winRate),
    })
  }

  return result
}

function parseItemPerfDetails(raw: unknown): QqHextechItemStatEntry[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const result: QqHextechItemStatEntry[] = []

  for (const row of raw.split('#')) {
    if (!row) continue
    const [idStr, winRateStr, pickRateStr, gamesStr, winsStr, sampleLabel] = row.split('_')
    const id = Number(idStr)
    if (!Number.isFinite(id) || id <= 0) continue

    result.push({
      id,
      winRate: toNumber(winRateStr) / 100,
      pickRate: toNumber(pickRateStr) / 100,
      games: toNumber(gamesStr),
      wins: toNumber(winsStr),
      sampleLabel: sampleLabel ?? '',
    })
  }

  return result
}

function parseWeaponOfDestinyDetails(raw: unknown): QqHextechItemStatEntry[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const result: QqHextechItemStatEntry[] = []

  for (const row of raw.split('#')) {
    if (!row) continue
    // 格式：rank_itemId_games_wins_winRatePct_pickRatePct
    const [_rankStr, idStr, gamesStr, winsStr, winRateStr, pickRateStr] = row.split('_')
    const id = Number(idStr)
    if (!Number.isFinite(id) || id <= 0) continue

    result.push({
      id,
      games: toNumber(gamesStr),
      wins: toNumber(winsStr),
      winRate: toNumber(winRateStr) / 100,
      pickRate: toNumber(pickRateStr) / 100,
      sampleLabel: '',
    })
  }

  return result
}

function parseAugmentPerfDetails(raw: unknown): QqHextechAugmentEntry[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const result: QqHextechAugmentEntry[] = []

  for (const row of raw.split('#')) {
    if (!row) continue
    const [rankStr, augmentIdStr, rarityStr, stageStr, gamesStr, winRateStr, deltaStr, _ciLow, _ciHigh, rawTier] = row.split('_')
    const augmentId = Number(augmentIdStr)
    if (!Number.isFinite(augmentId) || augmentId <= 0) continue

    result.push({
      rank: toNumber(rankStr, result.length + 1),
      augmentId,
      rawRarity: toNumber(rarityStr, -1),
      stage: toNumber(stageStr, 0),
      games: toNumber(gamesStr),
      winRate: toNumber(winRateStr) / 100,
      deltaPct: toNumber(deltaStr),
      rawTier: rawTier ?? '',
    })
  }

  return result
}

/**
 * 重新计算海克斯大乱斗梯度：
 * - T0（tier=0，OP 角标）：最多 1–3 个「胜率 & 登场率双断档怪物」，要求 min(zWin, zPick) >= 1.6
 * - 其余按胜率排序（胜率差 <= 0.05% 时按样本量优先）切为 T1–T5：15% / 24% / 33% / 19% / 9%
 */
export function computeHextechTiers(entries: Omit<QqHextechHeroRankEntry, 'tier' | 'zScore'>[]): QqHextechHeroRankEntry[] {
  if (entries.length === 0) return []

  const sorted = [...entries].sort((a, b) => {
    const wrDiff = b.winRate - a.winRate
    if (Math.abs(wrDiff) <= 0.0005) return b.games - a.games || wrDiff
    return wrDiff
  })

  const winRates = sorted.map((e) => e.winRate)
  const pickRates = sorted.map((e) => e.pickRate)
  const wMean = winRates.reduce((acc, v) => acc + v, 0) / winRates.length
  const wStd = Math.sqrt(winRates.reduce((acc, v) => acc + (v - wMean) ** 2, 0) / winRates.length)
  const pMean = pickRates.reduce((acc, v) => acc + v, 0) / pickRates.length
  const pStd = Math.sqrt(pickRates.reduce((acc, v) => acc + (v - pMean) ** 2, 0) / pickRates.length)

  const t0Candidates = sorted
    .map((entry) => {
      const zWin = wStd > 0 ? (entry.winRate - wMean) / wStd : 0
      const zPick = pStd > 0 ? (entry.pickRate - pMean) / pStd : 0
      return {
        championId: entry.championId,
        zWin,
        dualZ: Math.min(zWin, zPick),
      }
    })
    .filter((c) => c.dualZ >= T0_MIN_DUAL_Z_SCORE)
    .sort((a, b) => b.dualZ - a.dualZ || b.zWin - a.zWin)
    .slice(0, T0_MAX_COUNT)

  const t0Ids = new Set(t0Candidates.map((c) => c.championId))

  const remaining = sorted.filter((e) => !t0Ids.has(e.championId))
  const remCount = Math.max(remaining.length, 1)
  const tierById = new Map<number, number>()

  remaining.forEach((entry, idx) => {
    const pct = idx / remCount
    let tier = 5
    if (pct < 0.15) tier = 1
    else if (pct < 0.39) tier = 2
    else if (pct < 0.72) tier = 3
    else if (pct < 0.91) tier = 4
    tierById.set(entry.championId, tier)
  })

  return sorted.map((entry, idx) => {
    const zScore = wStd > 0 ? (entry.winRate - wMean) / wStd : 0
    return {
      ...entry,
      rank: idx + 1,
      tier: t0Ids.has(entry.championId) ? 0 : (tierById.get(entry.championId) ?? 5),
      zScore,
    }
  })
}

export class QqHextechDataApi {
  static readonly BASE_URL = 'https://mlol.qt.qq.com/go/battle_info/odp_proxy'
  static readonly DEFAULT_TIMEOUT_MS = 10000

  private resolvedVersionId: string | null = null
  private heroRankCache = new Map<string, QqHextechHeroRankResult>()
  private heroRankPromises = new Map<string, Promise<QqHextechHeroRankResult>>()
  private augmentStageCache = new Map<string, QqHextechAugmentEntry[]>()

  async resolveVersionId(preferredVersion?: string): Promise<string> {
    const normalized = normalizeQqVersionId(preferredVersion)
    if (normalized) return normalized
    if (this.resolvedVersionId) return this.resolvedVersionId
    return DEFAULT_FALLBACK_VERSION
  }

  private async fetchHeroRankRaw(versionId: string, options: QqHextechRequestOptions = {}): Promise<QqHextechHeroRankResult | null> {
    const json = await this.request(
      `/hex_station_hero_rank?sort_metric=1&sort_order=2&version_id=${encodeURIComponent(versionId)}`,
      options,
    )
    const parsed = parseOdpResultJson(json)
    const details = parsed?.datadetails
    if (typeof details !== 'string' || !details.trim()) return null

    const rawEntries: Omit<QqHextechHeroRankEntry, 'tier' | 'zScore'>[] = []
    for (const row of details.split('#')) {
      if (!row) continue
      const [rankStr, idStr, rawTier, winRateStr, gamesStr, pickRateStr, bestAugStr] = row.split('_')
      const championId = Number(idStr)
      if (!Number.isFinite(championId) || championId <= 0) continue

      rawEntries.push({
        rank: toNumber(rankStr, rawEntries.length + 1),
        championId,
        rawTier: rawTier ?? '',
        winRate: toNumber(winRateStr) / 100,
        games: toNumber(gamesStr),
        pickRate: toNumber(pickRateStr) / 100,
        bestAugmentId: toNumber(bestAugStr, 0),
      })
    }

    if (rawEntries.length === 0) return null

    return {
      versionId,
      statDate: typeof parsed?.dtstatdate === 'string' ? parsed.dtstatdate : '',
      entries: computeHextechTiers(rawEntries),
    }
  }

  getHeroRank(options: QqHextechRequestOptions = {}): Promise<QqHextechHeroRankResult> {
    const requestedVersion = normalizeQqVersionId(options.versionId) || this.resolvedVersionId || DEFAULT_FALLBACK_VERSION
    const cacheable = options.signal == null
    if (cacheable && this.heroRankCache.has(requestedVersion)) {
      return Promise.resolve(this.heroRankCache.get(requestedVersion)!)
    }
    if (cacheable && this.heroRankPromises.has(requestedVersion)) {
      return this.heroRankPromises.get(requestedVersion)!
    }

    const promise = (async () => {
      let result = await this.fetchHeroRankRaw(requestedVersion, options)
      if (!result) {
        const prevVersion = stepBackMinorVersion(requestedVersion)
        if (prevVersion) {
          result = await this.fetchHeroRankRaw(prevVersion, options)
        }
      }
      if (!result) {
        throw new QqHextechApiError('[101.QQ] 海克斯大乱斗英雄榜为空', {
          url: `${QqHextechDataApi.BASE_URL}/hex_station_hero_rank?version_id=${requestedVersion}`,
        })
      }

      this.resolvedVersionId = result.versionId
      if (cacheable) {
        this.heroRankCache.set(requestedVersion, result)
        this.heroRankCache.set(result.versionId, result)
        this.heroRankPromises.delete(requestedVersion)
      }
      return result
    })().catch((err) => {
      if (cacheable) this.heroRankPromises.delete(requestedVersion)
      throw err
    })

    if (cacheable) this.heroRankPromises.set(requestedVersion, promise)
    return promise
  }

  async getAugmentsByStage(
    championId: number,
    stage: number,
    options: QqHextechRequestOptions = {},
  ): Promise<QqHextechAugmentEntry[]> {
    const versionId = normalizeQqVersionId(options.versionId) || this.resolvedVersionId || DEFAULT_FALLBACK_VERSION
    const cacheKey = `${versionId}:${championId}:${stage}`
    if (options.signal == null && this.augmentStageCache.has(cacheKey)) {
      return this.augmentStageCache.get(cacheKey)!
    }

    const json = await this.request(
      `/hex_hero_augment_performance?city_id=255&stage=${stage}&rarity=255&gain_filter=255&sort_metric=1&sort_order=2&version_id=${encodeURIComponent(versionId)}&championid=${championId}`,
      options,
    )
    const parsed = parseOdpResultJson(json)
    const entries = parseAugmentPerfDetails(parsed?.data_details)
    if (options.signal == null) {
      this.augmentStageCache.set(cacheKey, entries)
    }
    return entries
  }

  async getChampionBuild(championId: number, options: QqHextechRequestOptions = {}): Promise<QqHextechChampionBuild> {
    // 先确保拿到可用版本（同时也能缓存全英雄榜，方便提取该英雄总览胜率/排名/T级）
    const rankResult = await this.getHeroRank(options).catch(() => null)
    const versionId = rankResult?.versionId || normalizeQqVersionId(options.versionId) || this.resolvedVersionId || DEFAULT_FALLBACK_VERSION
    const heroStats = rankResult?.entries.find((e) => e.championId === championId) ?? null

    const [weaponsJson, shoesCoreJson, equipPerfJson, summonerJson, augmentJson] = await Promise.all([
      this.request(`/hex_hero_weapon_of_destiny?version_id=${encodeURIComponent(versionId)}&championid=${championId}`, options).catch(() => null),
      this.request(`/hex_station_hero_shoes_core?version_id=${encodeURIComponent(versionId)}&championid=${championId}`, options).catch(() => null),
      this.request(`/hex_station_hero_equip_perf?version_id=${encodeURIComponent(versionId)}&championid=${championId}&augmentid=255&item_type=0&hide_low_sample=1&sort_metric=1&sort_order=2`, options).catch(() => null),
      this.request(`/hex_station_hero_summoner_skill?version_id=${encodeURIComponent(versionId)}&championid=${championId}`, options).catch(() => null),
      this.request(`/hex_hero_augment_performance?city_id=255&stage=255&rarity=255&gain_filter=255&sort_metric=1&sort_order=2&version_id=${encodeURIComponent(versionId)}&championid=${championId}`, options).catch(() => null),
    ])

    const weapons = weaponsJson ? parseOdpResultJson(weaponsJson) : null
    const shoesCore = shoesCoreJson ? parseOdpResultJson(shoesCoreJson) : null
    const equipPerf = equipPerfJson ? parseOdpResultJson(equipPerfJson) : null
    const summoner = summonerJson ? parseOdpResultJson(summonerJson) : null
    const augment = augmentJson ? parseOdpResultJson(augmentJson) : null

    const augments = parseAugmentPerfDetails(augment?.data_details)
    if (options.signal == null && augments.length > 0) {
      this.augmentStageCache.set(`${versionId}:${championId}:255`, augments)
    }

    const statDate =
      (typeof shoesCore?.dtstatdate === 'string' && shoesCore.dtstatdate)
      || (typeof equipPerf?.dtstatdate === 'string' && equipPerf.dtstatdate)
      || rankResult?.statDate
      || ''

    return {
      championId,
      versionId,
      statDate,
      heroStats,
      weaponsOfDestiny: parseWeaponOfDestinyDetails(weapons?.data_details),
      coreBuilds: parseComboDetails(shoesCore?.triple_details),
      boots: parseComboDetails(shoesCore?.shoes_details),
      items: parseItemPerfDetails(equipPerf?.datadetails),
      summonerSpells: parseComboDetails(summoner?.datadetails),
      augments,
    }
  }

  private async request(path: string, options: QqHextechRequestOptions = {}): Promise<QqOdpResponse> {
    const url = `${QqHextechDataApi.BASE_URL}${path}`
    const controller = new AbortController()
    const timeoutMs = options.timeoutMs ?? QqHextechDataApi.DEFAULT_TIMEOUT_MS
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs)

    const relayAbort = () => controller.abort()
    options.signal?.addEventListener('abort', relayAbort, { once: true })

    try {
      const response = await fetch(url, {
        method: 'GET',
        mode: 'cors',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new QqHextechApiError(`[101.QQ] 请求失败: ${response.status} ${response.statusText}`, {
          url,
          status: response.status,
        })
      }

      const body = (await response.json()) as QqOdpResponse
      if (body.code != null && body.code !== 0) {
        throw new QqHextechApiError(`[101.QQ] 接口异常: code=${body.code} ${body.msg ?? ''}`, { url })
      }
      return body
    } catch (err) {
      if (err instanceof QqHextechApiError) throw err
      const message = err instanceof Error ? err.message : String(err)
      throw new QqHextechApiError(`[101.QQ] 请求异常: ${message}`, { url })
    } finally {
      window.clearTimeout(timeout)
      options.signal?.removeEventListener('abort', relayAbort)
    }
  }
}

export const qqHextechApi = new QqHextechDataApi()
