/**
 * 客户端全屏活动弹窗桥接
 *
 * 结合两种机制捕获官方 `rcp-fe-lol-home-open-full-page-modal` 处理器：
 * 1. EmberHook 劫持带 `addListeners` / `refreshRenderTimeout` 的官方 iframe 基础组件，
 *    在客户端调用 `addListeners` 注册消息监听时直接捕获 `handlers`；
 * 2. 同时保留 `rcp-fe-common-libs` `WindowMessenger.addMessageListeners` 兜底监听。
 *
 * 调用捕获到的官方处理器会使用客户端自己的 iframe 创建器与全部握手桥接
 * （Missions / Rewards / SessionData / GdpWindowMessenger 等），
 * 避免直接新建裸 iframe 导致活动页白屏无数据。
 */

import { getContext, logger } from '@/index'
import { registerEmberRule } from '@/lib/ember-hook'

const TARGET_MESSAGE_TYPE = 'rcp-fe-lol-home-open-full-page-modal'
const WRAPPED_MARK = Symbol('SonaWindowMessengerWrapped')

type WindowMessengerHandler = (messageType: string, data: { url: string; modalType?: string }) => unknown

interface WindowMessengerListenerEntry {
  messageType?: string
  validators?: unknown
  handlers?: WindowMessengerHandler | WindowMessengerHandler[]
}

interface WindowMessengerLike {
  addMessageListeners?: (source: unknown, entries: WindowMessengerListenerEntry[]) => unknown
  addMessageListener?: (source: unknown, entry: WindowMessengerListenerEntry) => unknown
}

let installed = false
let capturedOpenHandler: WindowMessengerHandler | null = null
const waiters = new Set<(handler: WindowMessengerHandler) => void>()

function captureFromEntries(entries: unknown) {
  if (!Array.isArray(entries)) return
  for (const raw of entries) {
    const entry = raw as WindowMessengerListenerEntry | null | undefined
    if (entry?.messageType !== TARGET_MESSAGE_TYPE || !entry.handlers) continue
    const fn = Array.isArray(entry.handlers) ? entry.handlers[0] : entry.handlers
    if (typeof fn === 'function') {
      capturedOpenHandler = fn
      logger.info('[ClientModal] 已捕获官方 open-full-page-modal 处理器')
      waiters.forEach((resolve) => resolve(fn))
      waiters.clear()
      break
    }
  }
}

export function installClientModalHook(context: PenguContext) {
  if (installed) return
  installed = true

  // 1. 劫持官方 Ember iframe 组件的 addListeners，在组件注册监听器时直接捕获 handler
  registerEmberRule({
    name: 'capture-open-full-page-modal',
    matcher: (extendArgs) =>
      extendArgs.some(
        (arg) =>
          arg != null &&
          typeof arg === 'object' &&
          typeof (arg as Record<string, unknown>).addListeners === 'function' &&
          typeof (arg as Record<string, unknown>).refreshRenderTimeout === 'function',
      ),
    wraps: [
      {
        name: 'addListeners',
        replacement(original, args) {
          try {
            captureFromEntries(args[0])
          } catch (err) {
            logger.warn('[ClientModal] Ember addListeners 捕获异常: %o', err)
          }
          return original(...args)
        },
      },
    ],
  })

  // 2. 兜底劫持 rcp-fe-common-libs 的 WindowMessenger.addMessageListeners
  context.rcp.postInit(
    'rcp-fe-common-libs',
    (api: unknown) => {
      const commonLibs = api as { WindowMessenger?: WindowMessengerLike } | null
      const wm = commonLibs?.WindowMessenger
      if (!wm || typeof wm.addMessageListeners !== 'function') return

      const wmObj = wm as unknown as Record<string | symbol, unknown>
      if (wmObj[WRAPPED_MARK]) return
      wmObj[WRAPPED_MARK] = true

      const origAddMany = wm.addMessageListeners.bind(wm)
      wm.addMessageListeners = function (source: unknown, entries: WindowMessengerListenerEntry[]) {
        try {
          captureFromEntries(entries)
        } catch {
          // ignore
        }
        return origAddMany(source, entries)
      }

      if (typeof wm.addMessageListener === 'function') {
        const origAddOne = wm.addMessageListener.bind(wm)
        wm.addMessageListener = function (source: unknown, entry: WindowMessengerListenerEntry) {
          try {
            captureFromEntries([entry])
          } catch {
            // ignore
          }
          return origAddOne(source, entry)
        }
      }
    },
    true,
  )
}

function waitForCapturedHandler(timeoutMs = 3500): Promise<WindowMessengerHandler | null> {
  if (capturedOpenHandler) return Promise.resolve(capturedOpenHandler)
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      waiters.delete(onReady)
      resolve(null)
    }, timeoutMs)
    const onReady = (fn: WindowMessengerHandler) => {
      window.clearTimeout(timer)
      waiters.delete(onReady)
      resolve(fn)
    }
    waiters.add(onReady)
  })
}

/**
 * 使用客户端官方全屏弹窗处理器打开活动页（如好运魄罗）
 */
export async function openClientFullPageModal(url: string, modalType = 'default'): Promise<boolean> {
  let handler = capturedOpenHandler
  if (!handler) {
    document.querySelector<HTMLElement>('.menu_item_navbar_league')?.click()
    handler = await waitForCapturedHandler(3500)
  }

  if (handler) {
    handler(TARGET_MESSAGE_TYPE, { url, modalType })
    return true
  }

  const ctx = getContext()
  if (ctx) {
    logger.warn('[ClientModal] 尚未捕获到官方 open-full-page-modal 处理器，已切回主页')
  }
  document.querySelector<HTMLElement>('.menu_item_navbar_league')?.click()
  return false
}
