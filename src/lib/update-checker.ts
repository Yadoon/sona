declare const __PLUGIN_VERSION__: string

import { logger } from '@/index'
import { lcu } from '@/lib/lcu'
import { store } from '@/lib/store'
import { getShellEnv } from '@/lib/shell-env'
import { MANUAL_UPDATE_REQUIRED_STORE_KEY, type HotUpdateDownloadResult } from '@/shell/contract'

export interface UpdateInfo {
  currentVersion: string
  latestVersion: string
  releaseName: string
  releaseUrl: string
  releaseBody: string
  publishedAt: string
}

interface GithubReleaseResponse {
  tag_name?: string
  name?: string
  html_url?: string
  body?: string
  published_at?: string
}

export type HotUpdateUiStatus = 'idle' | 'downloading' | 'downloaded' | 'error' | 'shell-too-old'

export interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'latest' | 'error'
  info: UpdateInfo | null
  error: string
  hotUpdateStatus: HotUpdateUiStatus
  hotUpdateError: string
  downloadedVersion: string
}

const RELEASE_PAGE_URL = 'https://github.com/Yadoon/sona/releases'
const GITHUB_API_LATEST = 'https://api.github.com/repos/Yadoon/sona/releases/latest'
const GITHUB_API_RELEASES = 'https://api.github.com/repos/Yadoon/sona/releases'
const HOT_UPDATE_MANIFEST_URLS = [
  'https://cdn.jsdelivr.net/gh/Yadoon/sona@main/core-manifest.json',
  'https://raw.githubusercontent.com/Yadoon/sona/main/core-manifest.json',
]
let state: UpdateState = {
  status: 'idle',
  info: null,
  error: '',
  hotUpdateStatus: 'idle',
  hotUpdateError: '',
  downloadedVersion: '',
}
let inFlight: Promise<UpdateState> | null = null
let notifiedVersion = ''
const listeners = new Set<(state: UpdateState) => void>()

function emit() {
  const snapshot = getUpdateState()
  listeners.forEach((listener) => listener(snapshot))
}

function setState(next: UpdateState) {
  state = next
  emit()
}

export function getUpdateState(): UpdateState {
  return {
    ...state,
    info: state.info ? { ...state.info } : null,
  }
}

export function onUpdateStateChange(listener: (state: UpdateState) => void): () => void {
  listeners.add(listener)
  listener(getUpdateState())
  return () => listeners.delete(listener)
}

function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/i, '')
}

function parseVersion(version: string): { base: number[]; yadoon: number } {
  const clean = normalizeVersion(version)
  const match = /^(\d+(?:\.\d+)*)(?:-yadoon\.(\d+))?$/i.exec(clean)
  if (!match) {
    return {
      base: clean.split('.').map((part) => Number.parseInt(part, 10) || 0),
      yadoon: 0,
    }
  }
  return {
    base: match[1].split('.').map((part) => Number.parseInt(part, 10) || 0),
    yadoon: match[2] ? Number.parseInt(match[2], 10) || 0 : 0,
  }
}

function compareVersion(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  const length = Math.max(left.base.length, right.base.length)

  for (let index = 0; index < length; index += 1) {
    const diff = (left.base[index] ?? 0) - (right.base[index] ?? 0)
    if (diff !== 0) return diff
  }

  return left.yadoon - right.yadoon
}

function getSkippedUpdateVersion(): string {
  return normalizeVersion(store.get('skippedUpdateVersion') ?? '')
}

async function fetchLatestRelease(): Promise<GithubReleaseResponse> {
  const errors: string[] = []
  const candidates: Array<{ url: string; kind: 'single' | 'array' | 'manifest' }> = [
    { url: GITHUB_API_LATEST, kind: 'single' },
    { url: GITHUB_API_RELEASES, kind: 'array' },
    ...HOT_UPDATE_MANIFEST_URLS.map((url) => ({ url, kind: 'manifest' as const })),
  ]

  for (const { url, kind } of candidates) {
    try {
      const response = await fetch(url, {
        method: 'GET',
        mode: 'cors',
        cache: 'no-store',
        headers: {
          Accept: kind === 'manifest' ? 'application/json' : 'application/vnd.github+json',
        },
      })
      const text = await response.text()

      if (!response.ok) {
        errors.push(`${url} -> ${response.status} ${response.statusText}`)
        continue
      }

      const parsed = JSON.parse(text) as unknown
      if (kind === 'manifest') {
        const manifest = parsed as { version?: string }
        const version = manifest?.version ? normalizeVersion(manifest.version) : ''
        if (!version) {
          errors.push(`${url} -> missing manifest version`)
          continue
        }
        return {
          tag_name: `v${version}`,
          name: `Sona v${version}`,
          html_url: `${RELEASE_PAGE_URL}/tag/v${version}`,
          body: '检测到新版本，可点击「确认热更新」直接下载，重启客户端后生效。',
          published_at: '',
        }
      }

      const data = kind === 'single'
        ? (parsed as GithubReleaseResponse)
        : (Array.isArray(parsed) && parsed[0] ? (parsed[0] as GithubReleaseResponse) : null)

      if (!data?.tag_name) {
        errors.push(`${url} -> missing tag_name`)
        continue
      }

      return data
    } catch (err) {
      errors.push(`${url} -> ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  throw new Error(errors.join(' | ') || 'no release api response')
}

export function getReleasePageUrl(): string {
  return RELEASE_PAGE_URL
}

export function canUseHotUpdate(latestVersion?: string): boolean {
  const env = getShellEnv()
  if (!env?.downloadHotUpdate || !store.get('dynamicCoreUpdate')) return false
  const manualVersion = DataStore.get<string>(MANUAL_UPDATE_REQUIRED_STORE_KEY)
  if (manualVersion && latestVersion && compareVersion(latestVersion, normalizeVersion(manualVersion)) >= 0) {
    return false
  }
  return true
}

export function checkForUpdates(): Promise<UpdateState> {
  if (inFlight) return inFlight

  setState({
    ...state,
    status: 'checking',
    info: null,
    error: '',
  })

  inFlight = fetchLatestRelease()
    .then((release) => {
      const currentVersion = normalizeVersion(__PLUGIN_VERSION__)
      const latestVersion = normalizeVersion(release.tag_name ?? '')
      const skippedVersion = getSkippedUpdateVersion()
      if (skippedVersion && compareVersion(currentVersion, skippedVersion) >= 0) {
        store.set('skippedUpdateVersion', null)
      }

      if (!latestVersion || compareVersion(latestVersion, currentVersion) <= 0) {
        const next: UpdateState = {
          status: 'latest',
          info: null,
          error: '',
          hotUpdateStatus: 'idle',
          hotUpdateError: '',
          downloadedVersion: '',
        }
        setState(next)
        return next
      }

      if (latestVersion === skippedVersion) {
        const next: UpdateState = {
          status: 'latest',
          info: null,
          error: '',
          hotUpdateStatus: 'idle',
          hotUpdateError: '',
          downloadedVersion: '',
        }
        setState(next)
        logger.info('[Update] 已跳过版本 %s，本次不再提示。', latestVersion)
        return next
      }

      const savedVersion = normalizeVersion(getShellEnv()?.getSavedCoreVersion?.() ?? '')
      const alreadyDownloaded = Boolean(savedVersion && compareVersion(savedVersion, latestVersion) >= 0)

      const next: UpdateState = {
        status: 'available',
        error: '',
        hotUpdateStatus: alreadyDownloaded ? 'downloaded' : 'idle',
        hotUpdateError: '',
        downloadedVersion: alreadyDownloaded ? savedVersion : '',
        info: {
          currentVersion,
          latestVersion,
          releaseName: release.name || `Sona v${latestVersion}`,
          releaseUrl: release.html_url || RELEASE_PAGE_URL,
          releaseBody: release.body || '该版本没有填写更新说明。',
          publishedAt: release.published_at || '',
        },
      }
      setState(next)
      logger.info('[Update] 检测到新版本: %s -> %s%s', currentVersion, latestVersion, alreadyDownloaded ? '（已下载待重启）' : '')
      if (!alreadyDownloaded) {
        notifyUpdateAvailable(currentVersion, latestVersion)
      }
      return next
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err)
      const next: UpdateState = {
        ...state,
        status: 'error',
        info: null,
        error: message,
      }
      setState(next)
      logger.warn('[Update] 检查更新失败:', err)
      return next
    })
    .finally(() => {
      inFlight = null
    })

  return inFlight
}

export async function triggerHotUpdate(): Promise<HotUpdateDownloadResult> {
  const env = getShellEnv()
  if (!env?.downloadHotUpdate || !store.get('dynamicCoreUpdate')) {
    return { status: 'disabled', error: '当前环境不支持热更新或已在设置中关闭。' }
  }

  setState({
    ...state,
    hotUpdateStatus: 'downloading',
    hotUpdateError: '',
  })

  try {
    const res = await env.downloadHotUpdate()
    if (res.status === 'downloaded' || res.status === 'latest') {
      const ver = normalizeVersion(res.version || state.info?.latestVersion || '')
      setState({
        ...state,
        hotUpdateStatus: 'downloaded',
        hotUpdateError: '',
        downloadedVersion: ver,
      })
    } else if (res.status === 'shell-too-old') {
      setState({
        ...state,
        hotUpdateStatus: 'shell-too-old',
        hotUpdateError: '该版本需要更新插件外壳，请手动下载安装包覆盖安装。',
      })
    } else if (res.status === 'blocked') {
      setState({
        ...state,
        hotUpdateStatus: 'error',
        hotUpdateError: '该版本此前启动异常已被自动跳过，请手动下载安装包。',
      })
    } else if (res.status === 'disabled') {
      setState({
        ...state,
        hotUpdateStatus: 'error',
        hotUpdateError: '热更新已在设置中关闭。',
      })
    } else {
      setState({
        ...state,
        hotUpdateStatus: 'error',
        hotUpdateError: res.error || '下载热更新失败，请稍后重试或手动下载。',
      })
    }
    return res
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    setState({
      ...state,
      hotUpdateStatus: 'error',
      hotUpdateError: message,
    })
    return { status: 'failed', error: message }
  }
}

export function skipUpdateVersion(version: string): UpdateState {
  const normalizedVersion = normalizeVersion(version)
  if (!normalizedVersion) return getUpdateState()

  store.set('skippedUpdateVersion', normalizedVersion)
  notifiedVersion = normalizedVersion

  if (state.info?.latestVersion === normalizedVersion) {
    setState({
      status: 'latest',
      info: null,
      error: '',
      hotUpdateStatus: 'idle',
      hotUpdateError: '',
      downloadedVersion: '',
    })
  } else {
    emit()
  }

  logger.info('[Update] 跳过版本更新提醒: %s', normalizedVersion)
  return getUpdateState()
}

export function clearSkippedUpdateVersion() {
  store.set('skippedUpdateVersion', null)
  notifiedVersion = ''
}

function notifyUpdateAvailable(currentVersion: string, latestVersion: string) {
  if (notifiedVersion === latestVersion) return
  notifiedVersion = latestVersion

  const body = canUseHotUpdate(latestVersion)
    ? `${currentVersion} → ${latestVersion}，可在弹窗或 Sona 更新页确认后一键热更新。`
    : `${currentVersion} → ${latestVersion}，打开 Sona 面板查看更新内容。`

  void lcu.sendNotification('检测到 Sona 新版本', body).catch((err) => {
    notifiedVersion = ''
    logger.warn('[Update] 发送更新通知失败:', err)
  })
}
