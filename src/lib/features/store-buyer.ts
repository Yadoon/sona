/**
 * 道聚城后台批量购买状态管理器（模块级单例）
 *
 * 与 UI 弹窗解耦：关闭 Sona 主窗口或切换客户端页面时队列继续在后台运行；
 * 重新打开窗口可实时恢复进度，并支持随时点击「停止购买」立即中断等待。
 */

import {
  checkDaojuFreeChest,
  claimDaojuFreeChest,
  purchaseDaojuItem,
  resolveAutoDaojuCredentials,
  triggerClientLoginRefresh,
  type DaojuCredentials,
  type DaojuPayType,
  type ParsedStoreItem,
} from '@/lib/daoju-store'
import { logger } from '@/index'

export type BuyerTaskStatus = 'idle' | 'running' | 'stopping' | 'stopped' | 'completed' | 'error'

export interface BuyerLogEntry {
  id: number
  ok: boolean
  iGoodsId: number
  name: string
  price: number
  message: string
}

export interface BuyerTaskState {
  status: BuyerTaskStatus
  payType: Exclude<DaojuPayType, 8>
  total: number
  completed: number
  okCount: number
  failedCount: number
  spentTotal: number
  currentItemName: string
  errorMessage: string
  logs: BuyerLogEntry[]
  /** 本次会话内已成功购买的 iGoodsId（用于列表去重，避免取消后重复购买） */
  purchasedGoodsIds: Set<number>
}

export interface DaojuSessionSnapshot {
  creds: DaojuCredentials
  freeChestLeft: number | null
  checkingFreeChest: boolean
  freeChestError: string
}

const DEFAULT_CREDS: DaojuCredentials = {
  openid: '',
  accessToken: '',
  appid: '1110657564',
  areaId: '',
  roleId: '',
}

let sessionSnapshot: DaojuSessionSnapshot = {
  creds: { ...DEFAULT_CREDS },
  freeChestLeft: null,
  checkingFreeChest: false,
  freeChestError: '',
}

let taskState: BuyerTaskState = {
  status: 'idle',
  payType: 3,
  total: 0,
  completed: 0,
  okCount: 0,
  failedCount: 0,
  spentTotal: 0,
  currentItemName: '',
  errorMessage: '',
  logs: [],
  purchasedGoodsIds: new Set(),
}

let stopRequested = false
let cancelSleep: (() => void) | null = null
let logSeq = 1

const buyerListeners = new Set<(state: BuyerTaskState) => void>()
const sessionListeners = new Set<(snapshot: DaojuSessionSnapshot) => void>()

function emitBuyer() {
  const snapshot: BuyerTaskState = {
    ...taskState,
    logs: [...taskState.logs],
    purchasedGoodsIds: new Set(taskState.purchasedGoodsIds),
  }
  buyerListeners.forEach((fn) => fn(snapshot))
}

function emitSession() {
  const snapshot: DaojuSessionSnapshot = {
    ...sessionSnapshot,
    creds: { ...sessionSnapshot.creds },
  }
  sessionListeners.forEach((fn) => fn(snapshot))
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

export function getDaojuSession(): DaojuSessionSnapshot {
  return {
    ...sessionSnapshot,
    creds: { ...sessionSnapshot.creds },
  }
}

export function subscribeDaojuSession(fn: (snapshot: DaojuSessionSnapshot) => void): () => void {
  sessionListeners.add(fn)
  return () => {
    sessionListeners.delete(fn)
  }
}

export function hasCompleteDaojuCreds(creds: Partial<DaojuCredentials> = sessionSnapshot.creds): boolean {
  return Boolean(creds.areaId?.trim() && creds.roleId?.trim())
}

export function updateDaojuCredentials(patch: Partial<DaojuCredentials>) {
  sessionSnapshot = {
    ...sessionSnapshot,
    creds: {
      ...sessionSnapshot.creds,
      ...patch,
    },
  }
  emitSession()
}

let pendingAutoCredsPromise: Promise<DaojuCredentials | null> | null = null

/**
 * 若当前尚无完整凭据，自动向客户端读取 QQ / 大区信息（Cookie 自动鉴权模式，免抓包）
 */
export async function ensureAutoDaojuCredentials(): Promise<DaojuCredentials | null> {
  if (hasCompleteDaojuCreds(sessionSnapshot.creds)) {
    return sessionSnapshot.creds
  }
  if (!pendingAutoCredsPromise) {
    pendingAutoCredsPromise = resolveAutoDaojuCredentials()
      .then((auto) => {
        if (auto && !hasCompleteDaojuCreds(sessionSnapshot.creds)) {
          updateDaojuCredentials(auto)
          return sessionSnapshot.creds
        }
        return hasCompleteDaojuCreds(sessionSnapshot.creds) ? sessionSnapshot.creds : null
      })
      .finally(() => {
        pendingAutoCredsPromise = null
      })
  }
  return pendingAutoCredsPromise
}

/**
 * 主动刷新客户端内置登录辅助 iframe 并重新拉取账号/宝箱状态
 */
export async function refreshClientDaojuLogin(): Promise<boolean> {
  const ok = await triggerClientLoginRefresh(true)
  await new Promise((r) => window.setTimeout(r, 1800))
  const auto = await resolveAutoDaojuCredentials()
  if (auto) {
    updateDaojuCredentials(auto)
  }
  await refreshDaojuFreeChest()
  return ok
}

export async function refreshDaojuFreeChest(): Promise<number | null> {
  await ensureAutoDaojuCredentials()
  if (!hasCompleteDaojuCreds()) {
    sessionSnapshot = {
      ...sessionSnapshot,
      freeChestLeft: null,
      checkingFreeChest: false,
      freeChestError: '',
    }
    emitSession()
    return null
  }

  sessionSnapshot = {
    ...sessionSnapshot,
    checkingFreeChest: true,
    freeChestError: '',
  }
  emitSession()

  try {
    const left = await checkDaojuFreeChest(sessionSnapshot.creds)
    sessionSnapshot = {
      ...sessionSnapshot,
      freeChestLeft: left,
      checkingFreeChest: false,
      freeChestError: '',
    }
    emitSession()
    return left
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    sessionSnapshot = {
      ...sessionSnapshot,
      checkingFreeChest: false,
      freeChestError: msg,
    }
    emitSession()
    return null
  }
}

export async function claimDaojuFreeChestNow(): Promise<string> {
  await ensureAutoDaojuCredentials()
  if (!hasCompleteDaojuCreds()) {
    throw new Error('暂未获取到客户端登录区服与 QQ，请切回客户端主页或商城刷新后再试')
  }
  const msg = await claimDaojuFreeChest(sessionSnapshot.creds)
  sessionSnapshot = {
    ...sessionSnapshot,
    freeChestLeft: 0,
    freeChestError: '',
  }
  emitSession()
  notifyToast(true, `免费宝箱已领取：${msg}`)
  return msg
}

export function getBuyerState(): BuyerTaskState {
  return {
    ...taskState,
    logs: [...taskState.logs],
    purchasedGoodsIds: new Set(taskState.purchasedGoodsIds),
  }
}

export function subscribeBuyerState(fn: (state: BuyerTaskState) => void): () => void {
  buyerListeners.add(fn)
  return () => {
    buyerListeners.delete(fn)
  }
}

export function isBuyerRunning(): boolean {
  return taskState.status === 'running' || taskState.status === 'stopping'
}

export function stopBatchBuy() {
  if (!isBuyerRunning()) return
  stopRequested = true
  taskState = {
    ...taskState,
    status: 'stopping',
  }
  cancelSleep?.()
  emitBuyer()
}

export function resetBuyerLogs() {
  if (isBuyerRunning()) return
  taskState = {
    ...taskState,
    status: 'idle',
    total: 0,
    completed: 0,
    okCount: 0,
    failedCount: 0,
    spentTotal: 0,
    currentItemName: '',
    errorMessage: '',
    logs: [],
  }
  emitBuyer()
}

function resolveItemPrice(item: ParsedStoreItem, payType: Exclude<DaojuPayType, 8>): number {
  if (payType === 3) return item.bePrice
  if (payType === 5) return item.orangePrice
  return item.mythicPrice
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

export async function startBatchBuy(
  items: ParsedStoreItem[],
  sfileMD5: string,
  payType: Exclude<DaojuPayType, 8>,
  delayMs = 450,
) {
  if (isBuyerRunning()) return
  await ensureAutoDaojuCredentials()
  if (!hasCompleteDaojuCreds()) {
    throw new Error('暂未检测到客户端账号大区信息，请切回客户端主页或手动粘贴凭据后再试')
  }

  const queue = items.filter((item) => !taskState.purchasedGoodsIds.has(item.iGoodsId) && resolveItemPrice(item, payType) > 0)
  if (queue.length === 0) {
    throw new Error('当前没有可购买的选中商品')
  }

  const credsSnapshot: DaojuCredentials = { ...sessionSnapshot.creds }
  stopRequested = false
  taskState = {
    ...taskState,
    status: 'running',
    payType,
    total: queue.length,
    completed: 0,
    okCount: 0,
    failedCount: 0,
    spentTotal: 0,
    currentItemName: queue[0].name,
    errorMessage: '',
    logs: [],
  }
  emitBuyer()

  let consecutiveFailures = 0

  for (let i = 0; i < queue.length; i++) {
    if (stopRequested) break

    const item = queue[i]
    const price = resolveItemPrice(item, payType)
    taskState = {
      ...taskState,
      currentItemName: item.name,
    }
    emitBuyer()

    try {
      const res = await purchaseDaojuItem(
        credsSnapshot,
        sfileMD5,
        { iGoodsId: item.iGoodsId, userPrice: price, category: item.category },
        payType,
      )

      if (res.ok) {
        consecutiveFailures = 0
        taskState.purchasedGoodsIds.add(item.iGoodsId)
        taskState = {
          ...taskState,
          completed: taskState.completed + 1,
          okCount: taskState.okCount + 1,
          spentTotal: taskState.spentTotal + price,
          logs: [
            {
              id: logSeq++,
              ok: true,
              iGoodsId: item.iGoodsId,
              name: item.name,
              price,
              message: '购买成功',
            },
            ...taskState.logs.slice(0, 149),
          ],
        }
        emitBuyer()
      } else {
        consecutiveFailures++
        const errMsg = res.msg || `ret=${res.ret}`
        taskState = {
          ...taskState,
          completed: taskState.completed + 1,
          failedCount: taskState.failedCount + 1,
          logs: [
            {
              id: logSeq++,
              ok: false,
              iGoodsId: item.iGoodsId,
              name: item.name,
              price,
              message: errMsg,
            },
            ...taskState.logs.slice(0, 149),
          ],
        }
        emitBuyer()

        if (res.ret === '-9903' || res.ret === '-9925') {
          taskState = {
            ...taskState,
            status: 'error',
            currentItemName: '',
            errorMessage: '道聚城登录态已过期（-9903/-9925），请点击右上角「刷新登录态」后重试',
          }
          emitBuyer()
          notifyToast(false, '批量购买已暂停：登录态已过期')
          return
        }

        if (consecutiveFailures >= 3) {
          taskState = {
            ...taskState,
            status: 'error',
            currentItemName: '',
            errorMessage: `连续 ${consecutiveFailures} 笔失败（最后错误：${errMsg}），已自动暂停`,
          }
          emitBuyer()
          notifyToast(false, '批量购买已自动暂停：连续失败')
          return
        }
      }
    } catch (err) {
      consecutiveFailures++
      const errMsg = err instanceof Error ? err.message : String(err)
      logger.warn('[StoreBuyer] 购买异常 (%s): %s', item.name, errMsg)
      taskState = {
        ...taskState,
        completed: taskState.completed + 1,
        failedCount: taskState.failedCount + 1,
        logs: [
          {
            id: logSeq++,
            ok: false,
            iGoodsId: item.iGoodsId,
            name: item.name,
            price,
            message: errMsg,
          },
          ...taskState.logs.slice(0, 149),
        ],
      }
      emitBuyer()

      if (consecutiveFailures >= 3) {
        taskState = {
          ...taskState,
          status: 'error',
          currentItemName: '',
          errorMessage: `连续 ${consecutiveFailures} 笔网络异常（${errMsg}），已自动暂停`,
        }
        emitBuyer()
        notifyToast(false, '批量购买已自动暂停：网络异常')
        return
      }
    }

    if (i < queue.length - 1 && !stopRequested) {
      await sleepInterruptible(delayMs)
    }
  }

  const finalStatus: BuyerTaskStatus = stopRequested ? 'stopped' : 'completed'
  taskState = {
    ...taskState,
    status: finalStatus,
    currentItemName: '',
  }
  emitBuyer()

  if (finalStatus === 'stopped') {
    notifyToast(true, `已停止购买（成功 ${taskState.okCount} 个）`)
  } else {
    notifyToast(
      taskState.failedCount === 0,
      `批量购买完成：成功 ${taskState.okCount} 个，失败 ${taskState.failedCount} 个`,
    )
  }
}
