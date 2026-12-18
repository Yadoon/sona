/**
 * 战利品「碎片合成 / 分解」后台处理服务
 *
 * 规则（阈值默认 270 蓝色精粹，可在面板调整）：
 * - 分解价格 <= 阈值的英雄碎片 / 永久英雄 → 合成（3 个换 1 个随机永久英雄）
 * - 分解价格 > 阈值的英雄碎片 / 永久英雄 → 分解（换取蓝色精粹）
 *
 * 与 UI 解耦：任务在模块级单例里运行，关闭面板继续处理，重开可恢复进度。
 * 合成配方名不硬编码，运行时通过 /lol-loot/v1/recipes/initial-item 探测，
 * 以适配不同客户端版本可能变化的配方命名。
 */

import { lcu, type PlayerLootItem } from '@/lib/lcu'
import { logger } from '@/index'

/** 合成（reroll）所需碎片数量 */
export const RECOMBINE_SLOT_SIZE = 3

export type LootCategory = 'champion' | 'skin' | 'cosmetic'
export type LootKind = 'shard' | 'permanent' | 'emote' | 'ward' | 'icon'
export type EssenceKind = 'be' | 'oe'
export type LootAction = 'recombine' | 'disenchant' | 'keep'

/** 单条战利品的处理计划 */
export interface LootEntry {
  lootId: string
  name: string
  /** shard=碎片, permanent=永久, emote=表情, ward=守卫, icon=图标 */
  kind: LootKind
  /** 分解价格（蓝色精粹 / 橙色精粹） */
  disenchantValue: number
  /** 分解产出的精粹类型 */
  essenceKind: EssenceKind
  /** 商店价格（皮肤点券等） */
  storeValue: number
  /** 用于阈值比较与排序的数值（英雄/饰品取 disenchantValue，皮肤取 storeValue） */
  metricValue: number
  /** 持有数量 */
  count: number
  tilePath: string
  /** 计划执行的操作 */
  action: LootAction
  /** 该 lootId 是否可用于合成配方 */
  recombineEligible: boolean
  /** 探测到的分解配方名（为空时走默认配方规则） */
  disenchantRecipeName?: string
  /** 是否已拥有/已解锁（饰品模式下使用） */
  owned?: boolean
}

export interface LootScanResult {
  category: LootCategory
  scannedAt: number
  entries: LootEntry[]
  blueEssence: number
  orangeEssence: number
  /** 探测到的合成配方名（不可用时为 null） */
  recombineRecipeName: string | null
  /** 合成配方接受的 lootId 前缀 */
  recombineAcceptedPrefixes: string[]
  /** 进入合成池的条目数（按 count 累加） */
  recombineUnits: number
  /** 进入分解池的条目数（按 count 累加） */
  disenchantUnits: number
  /** 仅保留不处理的条目数（如超出阈值的皮肤碎片 / 未拥有饰品） */
  keepUnits: number
  /** 可执行的合成次数（每 3 个合成 1 次） */
  recombineTimes: number
  /** 合成池不足 3 个的余数（按价格最贵的保留，不消耗也不分解） */
  recombineLeftover: number
  /** 分解预计可得蓝色精粹 */
  expectedBlueEssence: number
  /** 分解预计可得橙色精粹 */
  expectedOrangeEssence: number
}

export type LootTaskStatus = 'idle' | 'running' | 'stopping' | 'stopped' | 'completed' | 'error'

export interface LootLogEntry {
  id: number
  ok: boolean
  name: string
  action: LootAction
  message: string
}

export interface LootTaskState {
  status: LootTaskStatus
  total: number
  completed: number
  okCount: number
  failedCount: number
  currentName: string
  recombinedCount: number
  disenchantedCount: number
  gainedBlueEssence: number
  gainedOrangeEssence: number
  errorMessage: string
  logs: LootLogEntry[]
}

const initialState: LootTaskState = {
  status: 'idle',
  total: 0,
  completed: 0,
  okCount: 0,
  failedCount: 0,
  currentName: '',
  recombinedCount: 0,
  disenchantedCount: 0,
  gainedBlueEssence: 0,
  gainedOrangeEssence: 0,
  errorMessage: '',
  logs: [],
}

let taskState: LootTaskState = { ...initialState, logs: [] }
let stopRequested = false
let cancelSleep: (() => void) | null = null
let logSeq = 1

const listeners = new Set<(state: LootTaskState) => void>()

function emit() {
  const snapshot: LootTaskState = { ...taskState, logs: [...taskState.logs] }
  listeners.forEach((fn) => fn(snapshot))
}

export function getLootTaskState(): LootTaskState {
  return { ...taskState, logs: [...taskState.logs] }
}

export function subscribeLootTask(fn: (state: LootTaskState) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function isLootTaskRunning(): boolean {
  return taskState.status === 'running' || taskState.status === 'stopping'
}

export function stopLootTask() {
  if (!isLootTaskRunning()) return
  stopRequested = true
  taskState = { ...taskState, status: 'stopping' }
  cancelSleep?.()
  emit()
}

export function resetLootTaskLogs() {
  if (isLootTaskRunning()) return
  taskState = { ...initialState, logs: [] }
  emit()
}

function notifyToast(ok: boolean, message: string) {
  try {
    if (typeof Toast !== 'undefined') {
      if (ok) Toast.success(message)
      else Toast.error(message)
    }
  } catch {
    // ignore outside Pengu Toast runtime
  }
}

function sleepInterruptible(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      cancelSleep = null
      resolve()
    }, ms)
    cancelSleep = () => {
      window.clearTimeout(timer)
      cancelSleep = null
      resolve()
    }
  })
}

function appendLog(ok: boolean, name: string, action: LootAction, message: string) {
  taskState = {
    ...taskState,
    logs: [{ id: logSeq++, ok, name, action, message }, ...taskState.logs.slice(0, 149)],
  }
  emit()
}

/** 判断是否为饰品（表情 / 守卫 / 图标） */
function cosmeticKindOf(type: string): 'emote' | 'ward' | 'icon' | null {
  if (type.startsWith('EMOTE')) return 'emote'
  if (type.startsWith('WARDSKIN') || type.startsWith('WARD_SKIN')) return 'ward'
  if (type.startsWith('SUMMONERICON') || type.startsWith('SUMMONER_ICON')) return 'icon'
  return null
}

/** 判断是否为目标类型的战利品条目 */
function isTargetLoot(type: string, category: LootCategory): boolean {
  if (category === 'skin') {
    return type === 'SKIN_RENTAL' || type === 'SKIN'
  }
  if (category === 'cosmetic') {
    return cosmeticKindOf(type) !== null
  }
  return type === 'CHAMPION_RENTAL' || type === 'CHAMPION'
}

/** 按 item.type 探测分解配方名 */
async function discoverDisenchantRecipes(
  items: PlayerLootItem[],
): Promise<Map<string, string>> {
  const recipeByType = new Map<string, string>()
  const sampleByType = new Map<string, string>()
  for (const item of items) {
    if (!sampleByType.has(item.type)) sampleByType.set(item.type, item.lootId)
  }

  await Promise.all(
    [...sampleByType.entries()].map(async ([type, lootId]) => {
      try {
        const recipes = await lcu.getLootRecipes(lootId)
        const match = recipes.find(
          (r) => r.type === 'DISENCHANT' || r.recipeName.toLowerCase().endsWith('_disenchant'),
        )
        recipeByType.set(type, match?.recipeName || `${type}_disenchant`)
      } catch (err) {
        logger.warn('[LootCraft] 探测分解配方失败 (%s): %s', lootId, err)
        recipeByType.set(type, `${type}_disenchant`)
      }
    }),
  )
  return recipeByType
}

function isRentalType(type: string): boolean {
  return type === 'CHAMPION_RENTAL' || type === 'SKIN_RENTAL'
}

/**
 * 探测合成（3 合 1）配方：在对应品类战利品的配方列表里找
 * 「某个 slot 需要 3 个（或 3 个 slot 各 1 个）同系列物品」的配方。
 */
async function discoverRecombineRecipe(
  sampleLootIds: string[],
  category: LootCategory,
): Promise<{ recipeName: string; prefixes: string[] } | null> {
  if (sampleLootIds.length === 0) return null

  const family = category === 'skin' ? 'SKIN' : 'CHAMPION'
  const prefixPattern = category === 'skin'
    ? /^(SKIN_RENTAL|SKIN)_\d+$/
    : /^(CHAMPION_RENTAL|CHAMPION)_\d+$/

  const prefixSet = new Set<string>()
  let recipeName = ''

  for (const lootId of sampleLootIds.slice(0, 3)) {
    let recipes: Awaited<ReturnType<typeof lcu.getLootRecipes>> = []
    try {
      recipes = await lcu.getLootRecipes(lootId)
    } catch (err) {
      logger.warn('[LootCraft] 探测配方失败 (%s): %s', lootId, err)
      continue
    }

    for (const recipe of recipes) {
      const slots = recipe.slots ?? []
      const familySlots = slots.filter((slot) => slot.lootIds.some((id) => id.startsWith(family)))
      // 合成配方两种形态：
      // 1) 单个 slot 需要 3 个同系列材料
      // 2) 三个 slot 各需要 1 个同系列材料
      const singleSlotOfThree = familySlots.find((slot) => slot.quantity === RECOMBINE_SLOT_SIZE)
      const threeSlotsOfOne = familySlots.length >= RECOMBINE_SLOT_SIZE
        && familySlots.slice(0, RECOMBINE_SLOT_SIZE).every((slot) => slot.quantity === 1)
      const matchedSlots = singleSlotOfThree
        ? [singleSlotOfThree]
        : threeSlotsOfOne
          ? familySlots.slice(0, RECOMBINE_SLOT_SIZE)
          : []
      if (matchedSlots.length === 0) continue

      if (!recipeName) recipeName = recipe.recipeName
      // 收集所有探测到的合成配方前缀（不因已找到配方而跳过后续样本）
      matchedSlots.forEach((slot) => slot.lootIds.forEach((id) => {
        // 具体 lootId（如 CHAMPION_RENTAL_22 / SKIN_RENTAL_1001）归一化为类型前缀，便于 startsWith 匹配
        const normalized = id.replace(prefixPattern, '$1')
        prefixSet.add(normalized)
      }))
    }
  }

  if (!recipeName) {
    logger.warn('[LootCraft] 未能从客户端探测到 %s 的 3 合 1 合成配方', family)
    return null
  }
  logger.info('[LootCraft] %s 合成配方探测成功: %s，接受前缀: %s', family, recipeName, [...prefixSet].join(', ') || '(任意)')
  return { recipeName, prefixes: [...prefixSet] }
}

/** lootId 是否被合成配方接受 */
function isRecombineEligible(lootId: string, prefixes: string[]): boolean {
  if (prefixes.length === 0) return true
  return prefixes.some((prefix) => lootId.startsWith(prefix))
}

/**
 * 扫描战利品并生成处理计划（不执行任何操作）
 * @param threshold 阈值：英雄按分解 BE ≤ 阈值合成、高于分解；皮肤按商店价格 ≤ 阈值合成、高于保留；饰品忽略阈值按已拥有直接分解
 * @param category  'champion' | 'skin' | 'cosmetic'
 */
export async function scanLoot(threshold: number, category: LootCategory = 'champion'): Promise<LootScanResult> {
  const [loot, wallet, emoteInv, wardInv, iconInv] = await Promise.all([
    lcu.getPlayerLoot(),
    lcu.getLootWallet().catch(() => ({}) as Record<string, number>),
    category === 'cosmetic' ? lcu.getInventoryItems('EMOTE').catch(() => []) : Promise.resolve([]),
    category === 'cosmetic' ? lcu.getInventoryItems('WARD_SKIN').catch(() => []) : Promise.resolve([]),
    category === 'cosmetic' ? lcu.getInventoryItems('SUMMONER_ICON').catch(() => []) : Promise.resolve([]),
  ])

  const orangeEssence = Number(
    loot.find((item) => item.lootId === 'CURRENCY_cosmetic')?.count ?? 0,
  )

  const targetLoot = loot.filter(
    (item) => isTargetLoot(item.type, category) && item.count > 0,
  )

  if (category === 'cosmetic') {
    const toIdSet = (list: Array<{ itemId?: number }>) =>
      new Set(list.map((x) => Number(x.itemId ?? 0)).filter((id) => id > 0))
    const ownedMap: Record<'emote' | 'ward' | 'icon', Set<number>> = {
      emote: toIdSet(emoteInv),
      ward: toIdSet(wardInv),
      icon: toIdSet(iconInv),
    }

    const recipeByType = await discoverDisenchantRecipes(targetLoot)

    const entries: LootEntry[] = targetLoot.map((item): LootEntry => {
      const kind = cosmeticKindOf(item.type)!
      const disenchantValue = Number(item.disenchantValue ?? 0)
      const storeValue = Number(item.value ?? 0)
      const essenceKind: EssenceKind = item.disenchantLootName === 'CURRENCY_champion' ? 'be' : 'oe'
      const itemId = Number(item.storeItemId ?? (item.lootId.match(/_(\d+)$/)?.[1] ?? 0))
      const owned = item.redeemableStatus === 'ALREADY_OWNED'
        || (itemId > 0 && ownedMap[kind].has(itemId))
      const canDisenchant = owned && disenchantValue > 0

      return {
        lootId: item.lootId,
        name: item.localizedName || item.itemDesc || item.lootName,
        kind,
        disenchantValue,
        essenceKind,
        storeValue,
        metricValue: disenchantValue,
        count: item.count,
        tilePath: item.tilePath || item.splashPath || item.imagePath || '',
        action: canDisenchant ? 'disenchant' : 'keep',
        recombineEligible: false,
        disenchantRecipeName: recipeByType.get(item.type),
        owned,
      }
    }).sort((a, b) => b.disenchantValue - a.disenchantValue)

    const disenchantEntries = entries.filter((e) => e.action === 'disenchant')
    const disenchantUnits = disenchantEntries.reduce((sum, e) => sum + e.count, 0)
    const keepUnits = entries
      .filter((e) => e.action === 'keep')
      .reduce((sum, e) => sum + e.count, 0)
    const expectedBlueEssence = disenchantEntries
      .filter((e) => e.essenceKind === 'be')
      .reduce((sum, e) => sum + e.disenchantValue * e.count, 0)
    const expectedOrangeEssence = disenchantEntries
      .filter((e) => e.essenceKind === 'oe')
      .reduce((sum, e) => sum + e.disenchantValue * e.count, 0)

    return {
      category,
      scannedAt: Date.now(),
      entries,
      blueEssence: Number(wallet.lol_blue_essence ?? 0),
      orangeEssence,
      recombineRecipeName: null,
      recombineAcceptedPrefixes: [],
      recombineUnits: 0,
      disenchantUnits,
      keepUnits,
      recombineTimes: 0,
      recombineLeftover: 0,
      expectedBlueEssence,
      expectedOrangeEssence,
    }
  }

  // 取样本探测合成配方（优先碎片）
  const shards = targetLoot.filter((i) => isRentalType(i.type))
  const sampleLootIds = [...shards, ...targetLoot].map((i) => i.lootId)
  const recipe = await discoverRecombineRecipe(sampleLootIds, category)

  const entries: LootEntry[] = targetLoot.map((item): LootEntry => {
    const disenchantValue = Number(item.disenchantValue ?? 0)
    const storeValue = Number(item.value ?? 0)
    const essenceKind: EssenceKind = item.disenchantLootName === 'CURRENCY_cosmetic' ? 'oe' : 'be'
    const metricValue = category === 'skin' ? storeValue : disenchantValue
    const recombineEligible = Boolean(recipe) && isRecombineEligible(item.lootId, recipe?.prefixes ?? [])
    const shouldRecombine = metricValue <= threshold && recombineEligible
    const fallbackAction: LootAction = category === 'skin' ? 'keep' : 'disenchant'
    return {
      lootId: item.lootId,
      name: item.localizedName || item.itemDesc || item.lootName,
      kind: isRentalType(item.type) ? 'shard' : 'permanent',
      disenchantValue,
      essenceKind,
      storeValue,
      metricValue,
      count: item.count,
      tilePath: item.tilePath || item.splashPath || item.imagePath || '',
      action: shouldRecombine ? 'recombine' : fallbackAction,
      recombineEligible,
    }
  }).sort((a, b) => a.metricValue - b.metricValue)

  const recombineUnits = entries
    .filter((e) => e.action === 'recombine')
    .reduce((sum, e) => sum + e.count, 0)
  const disenchantEntries = entries.filter((e) => e.action === 'disenchant')
  const disenchantUnits = disenchantEntries.reduce((sum, e) => sum + e.count, 0)
  const keepUnits = entries
    .filter((e) => e.action === 'keep')
    .reduce((sum, e) => sum + e.count, 0)
  const expectedBlueEssence = disenchantEntries.reduce(
    (sum, e) => sum + e.disenchantValue * e.count,
    0,
  )

  return {
    category,
    scannedAt: Date.now(),
    entries,
    blueEssence: Number(wallet.lol_blue_essence ?? 0),
    orangeEssence,
    recombineRecipeName: recipe?.recipeName ?? null,
    recombineAcceptedPrefixes: recipe?.prefixes ?? [],
    recombineUnits,
    disenchantUnits,
    keepUnits,
    recombineTimes: Math.floor(recombineUnits / RECOMBINE_SLOT_SIZE),
    recombineLeftover: recombineUnits % RECOMBINE_SLOT_SIZE,
    expectedBlueEssence,
    expectedOrangeEssence: 0,
  }
}

/** 取得分解配方名 */
function disenchantRecipeFor(kind: LootEntry['kind']): string {
  return kind === 'shard' ? 'CHAMPION_RENTAL_disenchant' : 'CHAMPION_disenchant'
}

interface ActionQueueItem {
  entry: LootEntry
  action: LootAction
  copies: number
  /** 合成时实际消耗的 lootId 列表 */
  materials?: string[]
}

function buildActionQueue(scan: LootScanResult): ActionQueueItem[] {
  const queue: ActionQueueItem[] = []

  // 合成：把合成池按排序指标（英雄按分解 BE、皮肤按商店价格）从低到高排序后展开，优先消耗便宜的，不足 3 个时按最贵的保留
  const recombineEntries = scan.entries
    .filter((e) => e.action === 'recombine')
    .sort((a, b) => a.metricValue - b.metricValue)
  const recombinePool: string[] = []
  const entryByLootId = new Map<string, LootEntry>()
  for (const entry of recombineEntries) {
    entryByLootId.set(entry.lootId, entry)
    for (let i = 0; i < entry.count; i++) recombinePool.push(entry.lootId)
  }

  const times = Math.floor(recombinePool.length / RECOMBINE_SLOT_SIZE)
  for (let i = 0; i < times; i++) {
    const materials = recombinePool.slice(i * RECOMBINE_SLOT_SIZE, (i + 1) * RECOMBINE_SLOT_SIZE)
    const first = entryByLootId.get(materials[0])!
    queue.push({ entry: first, action: 'recombine', copies: RECOMBINE_SLOT_SIZE, materials })
  }

  // 分解池：按条目批量分解
  for (const entry of scan.entries) {
    if (entry.action !== 'disenchant') continue
    queue.push({ entry, action: 'disenchant', copies: entry.count })
  }

  return queue
}

/**
 * 执行处理计划（合成 + 分解）
 * @param scan 由 scanLoot 生成的计划
 * @param delayMs 每步之间的间隔，避免请求过快
 */
export async function startLootProcess(scan: LootScanResult, delayMs = 350): Promise<void> {
  if (isLootTaskRunning()) return

  const queue = buildActionQueue(scan)
  if (queue.length === 0) {
    const emptyMsg = scan.category === 'skin'
      ? '当前没有可合成的皮肤碎片'
      : scan.category === 'cosmetic'
        ? '当前没有已拥有的表情、守卫或图标可分解'
        : '当前没有可处理的英雄碎片或永久英雄'
    throw new Error(emptyMsg)
  }

  stopRequested = false
  taskState = {
    ...initialState,
    status: 'running',
    total: queue.length,
    currentName: queue[0].entry.name,
    logs: [],
  }
  emit()

  let consecutiveFailures = 0

  for (let i = 0; i < queue.length; i++) {
    if (stopRequested) break

    const { entry, action, copies, materials } = queue[i]
    taskState = { ...taskState, currentName: entry.name }
    emit()

    try {
      if (action === 'recombine') {
        if (!scan.recombineRecipeName) {
          throw new Error('未探测到合成配方')
        }
        await lcu.craftLootRecipe(scan.recombineRecipeName, materials ?? [], 1)
        consecutiveFailures = 0
        taskState = {
          ...taskState,
          completed: taskState.completed + 1,
          okCount: taskState.okCount + 1,
          recombinedCount: taskState.recombinedCount + 1,
        }
        emit()
        appendLog(true, entry.name, 'recombine', `合成成功（消耗 ${materials?.length ?? 0} 个）`)
      } else {
        const recipeName = entry.disenchantRecipeName || disenchantRecipeFor(entry.kind)
        await lcu.craftLootRecipe(recipeName, [entry.lootId], copies)
        consecutiveFailures = 0
        const gain = entry.disenchantValue * copies
        const isOe = entry.essenceKind === 'oe'
        taskState = {
          ...taskState,
          completed: taskState.completed + 1,
          okCount: taskState.okCount + 1,
          disenchantedCount: taskState.disenchantedCount + copies,
          gainedBlueEssence: taskState.gainedBlueEssence + (isOe ? 0 : gain),
          gainedOrangeEssence: taskState.gainedOrangeEssence + (isOe ? gain : 0),
        }
        emit()
        appendLog(true, entry.name, 'disenchant', `分解 ${copies} 个，+${gain} ${isOe ? '橙色精粹' : '蓝色精粹'}`)
      }
    } catch (err) {
      consecutiveFailures++
      const errMsg = err instanceof Error ? err.message : String(err)
      logger.warn('[LootCraft] 处理失败 (%s): %s', entry.name, errMsg)
      taskState = {
        ...taskState,
        completed: taskState.completed + 1,
        failedCount: taskState.failedCount + 1,
      }
      emit()
      appendLog(false, entry.name, action, errMsg)

      if (consecutiveFailures >= 3) {
        taskState = {
          ...taskState,
          status: 'error',
          currentName: '',
          errorMessage: `连续 ${consecutiveFailures} 次失败（${errMsg}），已自动暂停`,
        }
        emit()
        notifyToast(false, '战利品处理已自动暂停：连续失败')
        return
      }
    }

    if (i < queue.length - 1 && !stopRequested) {
      await sleepInterruptible(delayMs)
    }
  }

  const finalStatus: LootTaskStatus = stopRequested ? 'stopped' : 'completed'
  taskState = { ...taskState, status: finalStatus, currentName: '' }
  emit()

  const detail = scan.category === 'skin'
    ? `合成 ${taskState.recombinedCount} 次`
    : scan.category === 'cosmetic'
      ? `分解 ${taskState.disenchantedCount} 个，+${taskState.gainedOrangeEssence} 橙色精粹`
      : `合成 ${taskState.recombinedCount} 次，分解 ${taskState.disenchantedCount} 个，+${taskState.gainedBlueEssence} 蓝色精粹`
  const summary = finalStatus === 'stopped'
    ? `已停止：${detail}`
    : `完成：${detail}（失败 ${taskState.failedCount}）`
  notifyToast(true, summary)
}
