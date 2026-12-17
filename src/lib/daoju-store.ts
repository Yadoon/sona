/**
 * 国服道聚城商城与 LCU 综合扫货服务
 *
 * 结合 LCU 本地库存/目录 API 与腾讯道聚城（apps.game.qq.com/daoju/igw/main）接口：
 * 1. 全自动扫描蓝精粹直购道具（炫彩、头像、守卫、表情、符文页、旗帜、头衔、精粹皮肤等）
 * 2. 扫描橙色精粹（sJb2PriceInfo）与神话精粹（sJb3PriceInfo）可兑换清单
 * 3. 扫描全场真打折清单（限时折扣 + 全场折扣），按折扣力度排序并过滤已拥有与缺前置皮肤项
 * 4. 支持商城免费宝箱（freeGoods: 338943）剩余次数查询与一键领取
 */

import { lcu } from '@/lib/lcu'

export const DAOJU_API_BASE = 'https://apps.game.qq.com/daoju/igw/main'
export const DAOJU_APP_ID = '1006'
export const DAOJU_ACT_ID = '22565'
export const DAOJU_PLUG_ID = '72007'
export const DAOJU_BIZ_CODE = 'lol'
export const DAOJU_QC_APPID = '1110657564'
export const DAOJU_WX_APPID = 'wxf9ea31caaf128e45'
export const DAOJU_FREE_GOODS_ID = 338943

/** 测试服大区列表（与官方 main.js testAreaList 保持一致） */
const TEST_AREA_SET = new Set(['99', '105', '116', '201', '73', '74', '72', '75', '1051', '1052', '71'])

/** 官方 lol_zone_area.js 的 zone_id -> areaId 映射表 */
const ZONE_TO_AREA: Record<string, string> = {
  '257': '1',       // 艾欧尼亚
  '258': '2',       // 比尔吉沃特
  '513': '3',       // 祖安
  '769': '4',       // 诺克萨斯
  '1025': '5',      // 班德尔城
  '514': '6',       // 德玛西亚
  '1281': '7',      // 皮尔特沃夫
  '1537': '8',      // 战争学院
  '770': '9',       // 弗雷尔卓德
  '1793': '10',     // 巨神峰
  '2049': '11',     // 雷瑟守备
  '1026': '12',     // 无畏先锋
  '2305': '13',     // 裁决之地
  '2561': '14',     // 黑色玫瑰
  '2817': '15',     // 暗影岛
  '1282': '16',     // 恕瑞玛
  '3073': '17',     // 钢铁烈阳
  '3329': '18',     // 水晶之痕
  '3585': '19',     // 均衡教派
  '1538': '20',     // 扭曲丛林
  '65539': '21',    // 教育网专区
  '3841': '22',     // 影流
  '4097': '23',     // 守望之海
  '4353': '24',     // 征服之海
  '4609': '25',     // 卡拉曼达
  '1794': '26',     // 巨龙之巢
  '4865': '27',     // 皮城警备
  '261': '30',      // 男爵领域
  '517': '31',      // 峡谷之巅
  '5121': '32',     // TOC
  '2306': '66',     // 试炼之地
  '1546': '72',     // test2
  '266': '99',      // 体验服(祖安)
  '101': '101',     // 联合测试服
  '65537': '200',   // 试炼之地
  '778': '201',     // 体验服
  '16780545': '1051',
  '33557761': '1052',
}

/** 支付方式枚举（与 main.js buy.plug.svr.sysc_ext 一致） */
export type DaojuPayType = 3 | 5 | 10 | 8

/** 商城一级/二级分类映射（提取自 main.js categoryConfigs） */
export const DAOJU_CATEGORY_MAP: Record<string, { type: DaojuItemCategory; label: string }> = {
  '1_2': { type: 'hero', label: '英雄' },
  '1_1': { type: 'star', label: '永恒星碑' },
  '2_1': { type: 'skin', label: '皮肤' },
  '2_2': { type: 'colorSkin', label: '炫彩皮肤' },
  '2_3': { type: 'skinProp', label: '皮肤道具' },
  '3_1': { type: 'event', label: '云顶宝典' },
  '3_2': { type: 'egg', label: '小小英雄蛋' },
  '3_3': { type: 'smallHero', label: '小小英雄' },
  '3_4': { type: 'chessSkin', label: '棋盘皮肤' },
  '3_5': { type: 'starPiece', label: '星之碎片' },
  '3_6': { type: 'ysth', label: '云石特惠' },
  '3_7': { type: 'jgtx', label: '进攻特效' },
  '3_8': { type: 'csm', label: '传送门' },
  '3_9': { type: 'xjzl', label: '星界之力' },
  '4_0': { type: 'spoils', label: '战利品' },
  '5_1': { type: 'expression', label: '表情' },
  '5_2': { type: 'champion', label: '冠军杯赛券' },
  '5_3': { type: 'eye', label: '守卫皮肤' },
  '5_4': { type: 'icon', label: '召唤师图标' },
  '5_6': { type: 'runePage', label: '符文页' },
  '5_7': { type: 'buffByDay', label: '双倍经验(天)' },
  '5_8': { type: 'buffByTimes', label: '双倍经验(胜)' },
  '5_9': { type: 'flag', label: '旗帜' },
  '5_10': { type: 'title', label: '头衔' },
  '6_1': { type: 'gmk', label: '改名卡' },
}

export type DaojuItemCategory =
  | 'hero'
  | 'star'
  | 'skin'
  | 'colorSkin'
  | 'skinProp'
  | 'event'
  | 'egg'
  | 'smallHero'
  | 'chessSkin'
  | 'starPiece'
  | 'ysth'
  | 'jgtx'
  | 'csm'
  | 'xjzl'
  | 'spoils'
  | 'expression'
  | 'champion'
  | 'eye'
  | 'icon'
  | 'runePage'
  | 'buffByDay'
  | 'buffByTimes'
  | 'flag'
  | 'title'
  | 'gmk'
  | 'other'

export interface DaojuCredentials {
  openid: string
  accessToken: string
  appid: string
  areaId: string
  roleId: string
  acctype?: 'qc' | 'wx' | 'pt'
  source?: 'auto' | 'manual'
}

export interface DaojuBalance {
  dq: number
  jb: number
  jb2: number
  jb3: number
  coin5: number
  coin6: number
  coin7: number
  raw: Record<string, unknown>
}

interface RawPriceEntry {
  sPayType?: string
  iPrice?: number | string
  iOrgPrice?: number | string
}

interface RawPriceGroup {
  sDqPriceInfo?: RawPriceEntry | RawPriceEntry[]
  sJbPriceInfo?: RawPriceEntry | RawPriceEntry[]
  sJb2PriceInfo?: RawPriceEntry | RawPriceEntry[]
  sJb3PriceInfo?: RawPriceEntry | RawPriceEntry[]
}

interface RawSubItem {
  sItemId?: string
  sItemIdNew?: string
  sType?: string
  iPrice?: number | string
}

interface RawGoodsItem {
  iGoodsId: number
  iActionId?: number
  iCategoryId?: number | string
  iSubCategoryId?: number | string
  sGoodsName?: string
  sItemId?: string
  sItemIdNew?: string
  sGoodsPic?: string
  dtShowBeginTime?: string
  dtShowEndTime?: string
  dtBeginTime?: string
  dtEndTime?: string
  dtRushBegin?: string
  dtRushEnd?: string
  discountRate?: number | string
  not_buy?: number | string
  partHuntType?: number | string
  partHuntUrl?: string
  yx_relation_itemid?: string
  yx_relation_itemidnew?: string
  ypf_relation_itemid?: string
  ypf_relation_itemidnew?: string
  sPriceInfo?: RawPriceGroup
  sRushPriceInfo?: RawPriceGroup | RawPriceEntry[]
  goods_data?: RawSubItem[]
}

interface RawTblolGoodsData {
  data?: {
    list?: Record<string, RawGoodsItem[]>
  }
  discount_info?: {
    dtRushBegin?: string
    dtRushEnd?: string
    iDiscount?: number | string
    skinData?: {
      startTime?: string
      endTime?: string
      [key: string]: unknown
    }
  }
}

export interface ParsedStoreItem {
  iGoodsId: number
  sItemId: string
  name: string
  category: DaojuItemCategory
  categoryLabel: string
  picUrl: string
  bePrice: number
  beOrgPrice: number
  orangePrice: number
  mythicPrice: number
  dqPrice: number
  dqOrgPrice: number
  /** 折扣百分比（例如 50 表示 5 折 / 省 50%），100 表示无折扣 */
  discountPercent: number
  isRush: boolean
  isJcSpecial: boolean
  rushBegin: string
  rushEnd: string
  endTime: string
  isShow: boolean
  isHave: boolean
  isHaveHero: boolean
  isHaveSkin: boolean
  heroId: string
  baseSkinId: string
}

export interface DaojuScanResult {
  sfileMD5: string
  blueEssenceWallet: number
  orangeEssenceWallet: number | null
  mythicEssenceWallet: number | null
  dqWallet: number | null
  usedDaojuInventory: boolean
  blueEssenceItems: ParsedStoreItem[]
  orangeEssenceItems: ParsedStoreItem[]
  mythicEssenceItems: ParsedStoreItem[]
  discountItems: ParsedStoreItem[]
  scannedAt: number
}

interface DaojuOwnedSets {
  hero: Set<string>
  skin: Set<string>
  icon: Set<string>
  eye: Set<string>
  expression: Set<string>
  flag: Set<string>
  title: Set<string>
  smallHero: Set<string>
  chessSkin: Set<string>
  jgtx: Set<string>
  star: Set<string>
}

interface CachedGoodsManifest {
  sfileMD5: string
  goodsJsonUrl: string
  goodsData: RawTblolGoodsData
  fetchedAt: number
}

let goodsCache: CachedGoodsManifest | null = null

/** 将形如 '2026-12-18 00:00:00' 的北京时间字符串转为时间戳 */
function parseCnTime(str?: string): number | null {
  if (!str) return null
  const ms = Date.parse(str.trim().replace(' ', 'T') + '+08:00')
  return Number.isFinite(ms) ? ms : null
}

function normalizePriceEntry(entry?: RawPriceEntry | RawPriceEntry[] | null): { price: number; orgPrice: number } {
  if (!entry || Array.isArray(entry)) return { price: 0, orgPrice: 0 }
  const price = Number(entry.iPrice ?? 0)
  const orgPrice = Number(entry.iOrgPrice ?? 0)
  return {
    price: Number.isFinite(price) && price > 0 ? price : 0,
    orgPrice: Number.isFinite(orgPrice) && orgPrice > 0 ? orgPrice : 0,
  }
}

function resolveApiDomain(areaId?: string): string {
  return areaId && TEST_AREA_SET.has(String(areaId))
    ? 'https://t.djcapp.game.qq.com'
    : 'https://apps.game.qq.com'
}

function normalizeAssetUrl(url?: string): string {
  if (!url) return ''
  if (url.startsWith('http://')) return `https://${url.slice(7)}`
  if (url.startsWith('//')) return `https:${url}`
  return url
}

/**
 * 从用户粘贴的任意道聚城抓包 URL / 参数串中提取 QC 凭据
 */
export function parseDaojuCredentialsFromInput(raw: string): Partial<DaojuCredentials> {
  const trimmed = raw.trim()
  if (!trimmed) return {}

  // 支持直接粘贴 JSON
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      return {
        openid: String(obj.openid ?? '').trim() || undefined,
        accessToken: String(obj.accessToken ?? obj.access_token ?? '').trim() || undefined,
        appid: String(obj.appid ?? DAOJU_QC_APPID).trim() || DAOJU_QC_APPID,
        areaId: String(obj.areaId ?? obj.areaid ?? obj.area ?? '').trim() || undefined,
        roleId: String(obj.roleId ?? obj.roleid ?? obj.reportUserUin ?? obj.uin ?? '').trim() || undefined,
      }
    } catch {
      // fall through to URL/query parsing
    }
  }

  let search = trimmed
  const qIndex = trimmed.indexOf('?')
  if (qIndex >= 0) {
    search = trimmed.slice(qIndex + 1)
  }

  const sp = new URLSearchParams(search)
  const openid = sp.get('openid') || sp.get('qc_openid') || ''
  const accessToken = sp.get('access_token') || sp.get('qc_access_token') || ''
  const rawAcctype = (sp.get('acctype') || '').toLowerCase()
  const acctype: 'qc' | 'wx' | 'pt' | undefined =
    rawAcctype === 'wx' ? 'wx' : rawAcctype === 'pt' ? 'pt' : rawAcctype === 'qc' ? 'qc' : undefined
  const appid = sp.get('appid') || sp.get('qc_appid') || (acctype === 'wx' ? DAOJU_WX_APPID : DAOJU_QC_APPID)
  const areaId = sp.get('areaid') || sp.get('area') || ''
  const roleId = sp.get('roleid') || sp.get('reportUserUin') || sp.get('uin') || ''

  const result: Partial<DaojuCredentials> = {}
  if (openid) result.openid = openid
  if (accessToken) result.accessToken = accessToken
  if (appid) result.appid = appid
  if (acctype) result.acctype = acctype
  if (areaId) result.areaId = areaId
  if (roleId) result.roleId = roleId
  result.source = 'manual'
  return result
}

function buildDaojuUrl(
  params: Record<string, string | number | undefined>,
  creds?: Partial<DaojuCredentials> | null,
): string {
  const sp = new URLSearchParams()
  for (const [key, val] of Object.entries(params)) {
    if (val !== undefined && val !== '') {
      sp.set(key, String(val))
    }
  }
  if (creds?.areaId && TEST_AREA_SET.has(String(creds.areaId))) {
    sp.set('_env', '2')
  }

  const acctype = creds?.acctype || 'qc'
  if (creds?.openid && creds?.accessToken) {
    sp.set('acctype', acctype === 'pt' ? 'qc' : acctype)
    sp.set('appid', creds.appid || (acctype === 'wx' ? DAOJU_WX_APPID : DAOJU_QC_APPID))
    sp.set('openid', creds.openid)
    sp.set('access_token', creds.accessToken)
    sp.set('_need_trans_gopenid', '1')
  } else if (creds?.areaId && creds?.roleId) {
    // 无显式 openid/access_token 时依赖客户端写入 .qq.com 的 SameSite=None Cookie（credentials: 'include'）
    if (acctype === 'qc') {
      sp.set('acctype', 'qc')
      sp.set('appid', creds.appid || DAOJU_QC_APPID)
      sp.set('_need_trans_gopenid', '1')
    } else if (acctype === 'wx') {
      sp.set('acctype', 'wx')
      sp.set('appid', creds.appid || DAOJU_WX_APPID)
      sp.set('_need_trans_gopenid', '1')
    }
  }
  const base = `${resolveApiDomain(creds?.areaId)}/daoju/igw/main`
  return `${base}?${sp.toString()}`
}

async function fetchJsonStrict<T>(url: string, timeoutMs = 15000, withCredentials = false): Promise<T> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      credentials: withCredentials ? 'include' : 'same-origin',
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`)
    }
    return (await res.json()) as T
  } finally {
    window.clearTimeout(timer)
  }
}

function mapAccTypeAndZone(accTypeRaw?: string, zoneIdRaw?: string | number, uinRaw?: string | number): DaojuCredentials | null {
  const roleId = String(uinRaw ?? '').trim()
  const zoneId = String(zoneIdRaw ?? '').trim()
  const areaId = ZONE_TO_AREA[zoneId] || ''
  if (!roleId || !areaId) return null

  const normalizedAcc = String(accTypeRaw ?? '').trim().toLowerCase()
  const acctype: 'qc' | 'wx' | 'pt' =
    normalizedAcc === 'wechat' || normalizedAcc === 'wx'
      ? 'wx'
      : normalizedAcc === 'qq' || normalizedAcc === 'qc'
        ? 'qc'
        : 'pt'

  return {
    openid: '',
    accessToken: '',
    appid: acctype === 'wx' ? DAOJU_WX_APPID : DAOJU_QC_APPID,
    areaId,
    roleId,
    acctype,
    source: 'auto',
  }
}

function queryRpcsPlayerBasicInfo(timeoutMs = 1800): Promise<{ acc_type?: string; uin?: string; zone_id?: string | number } | null> {
  return new Promise((resolve) => {
    const seq = `sona_basic_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    let settled = false
    const onMessage = (ev: MessageEvent) => {
      const payload = ev.data as { type?: string; messageType?: string; sequence?: string; data?: Record<string, unknown> } | null
      if (
        payload?.type === 'RpcsWindowMessenger' &&
        (payload?.messageType === 'rpcs-response' || payload?.messageType === 'response') &&
        payload?.sequence === seq
      ) {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        window.removeEventListener('message', onMessage)
        resolve((payload.data ?? null) as { acc_type?: string; uin?: string; zone_id?: string | number } | null)
      }
    }
    const timer = window.setTimeout(() => {
      if (settled) return
      settled = true
      window.removeEventListener('message', onMessage)
      resolve(null)
    }, timeoutMs)

    window.addEventListener('message', onMessage)
    window.postMessage(
      {
        type: 'RpcsWindowMessenger',
        messageType: 'get-player-basic-info',
        sequence: seq,
      },
      '*',
    )
  })
}

/**
 * 主动触发客户端生成或刷新内置登录 iframe（写入 .qq.com 域登录态 Cookie）
 */
export function triggerClientLoginRefresh(forceReload = false): Promise<boolean> {
  return new Promise((resolve) => {
    const seq = `sona_login_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    let settled = false
    const onMessage = (ev: MessageEvent) => {
      const payload = ev.data as { type?: string; messageType?: string; sequence?: string; data?: { ok?: unknown } } | null
      if (
        payload?.type === 'RpcsWindowMessenger' &&
        (payload?.messageType === 'rpcs-response' || payload?.messageType === 'response') &&
        payload?.sequence === seq
      ) {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        window.removeEventListener('message', onMessage)
        resolve(Boolean(payload.data?.ok))
      }
    }
    const timer = window.setTimeout(() => {
      if (settled) return
      settled = true
      window.removeEventListener('message', onMessage)
      resolve(false)
    }, 3000)

    window.addEventListener('message', onMessage)
    window.postMessage(
      {
        type: 'RpcsWindowMessenger',
        messageType: forceReload ? 'force-reload-helper-frame' : 'create-login-helper-frame2',
        sequence: seq,
      },
      '*',
    )
  })
}

/**
 * 全自动获取当前客户端登录账号的大区与 QQ（免抓包/免粘贴 openid & access_token）
 */
export async function resolveAutoDaojuCredentials(): Promise<DaojuCredentials | null> {
  // 1. 优先直接读取 DOM 中客户端已挂载的 #rpcs-login-helper2 URL 参数
  const helperFrame = document.getElementById('rpcs-login-helper2') as HTMLIFrameElement | null
  if (helperFrame?.src) {
    try {
      const sp = new URL(helperFrame.src).searchParams
      const mapped = mapAccTypeAndZone(sp.get('acc_type') ?? undefined, sp.get('zone_id') ?? undefined, sp.get('uin') ?? undefined)
      if (mapped) return mapped
    } catch {
      // ignore invalid URL
    }
  }

  // 2. 通过 RpcsWindowMessenger 向客户端内置插件 rcp-fe-rpcs 询问当前账号信息
  const basic = await queryRpcsPlayerBasicInfo(1800)
  if (basic) {
    const mapped = mapAccTypeAndZone(basic.acc_type, basic.zone_id, basic.uin)
    if (mapped) {
      // 若此时登录辅助 iframe 尚未创建，主动创建并短暂等待其写入 .qq.com Cookie
      if (!document.getElementById('rpcs-login-helper2')) {
        await triggerClientLoginRefresh(false)
        await new Promise((r) => window.setTimeout(r, 1200))
      }
      return mapped
    }
  }

  return null
}

async function loadScriptGoodsData(scriptUrl: string, timeoutMs = 20000): Promise<unknown> {
  const win = window as unknown as { goods_data?: unknown }
  const prev = win.goods_data
  // 全局 var goods_data 在严格模式下属于不可配置属性，不能 delete，只能置 undefined
  win.goods_data = undefined

  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    let settled = false
    const timer = window.setTimeout(() => {
      if (settled) return
      settled = true
      script.remove()
      win.goods_data = prev
      reject(new Error('加载道聚城商品脚本超时'))
    }, timeoutMs)

    script.src = scriptUrl
    script.onload = () => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      const data = win.goods_data
      script.remove()
      win.goods_data = prev
      resolve(data)
    }
    script.onerror = () => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      script.remove()
      win.goods_data = prev
      reject(new Error('加载道聚城商品脚本失败'))
    }
    document.head.appendChild(script)
  })
}

async function decompressGoodsData(raw: unknown): Promise<RawTblolGoodsData> {
  if (raw && typeof raw === 'object') {
    return raw as RawTblolGoodsData
  }
  if (typeof raw !== 'string' || !raw) {
    throw new Error('道聚城商品数据为空')
  }

  // 与官方 main.js 1374 行一致：base64 -> Uint8Array -> inflateRaw (deflate-raw)
  const binary = atob(raw)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const jsonText = await new Response(stream).text()
  return JSON.parse(jsonText) as RawTblolGoodsData
}

/**
 * 获取道聚城全量商品清单元数据（sfileMD5 + tblolGoods_zlib.json）
 */
export async function fetchDaojuGoodsData(forceRefresh = false): Promise<CachedGoodsManifest> {
  if (!forceRefresh && goodsCache && Date.now() - goodsCache.fetchedAt < 5 * 60 * 1000) {
    return goodsCache
  }

  const resUrl = buildDaojuUrl({
    _service: 'goods.hs.res',
    _app_id: DAOJU_APP_ID,
    _act_id: DAOJU_ACT_ID,
    _biz_code: DAOJU_BIZ_CODE,
    set: 2,
  })

  const meta = await fetchJsonStrict<{
    result?: string | number
    msg?: string
    data?: {
      sfileMD5?: string
      sfilePath?: string
      sfilePathZip?: string
    }
  }>(resUrl)

  const sfileMD5 = meta.data?.sfileMD5 ?? ''
  const goodsScriptUrl = normalizeAssetUrl(meta.data?.sfilePathZip || meta.data?.sfilePath)
  if (!sfileMD5 || !goodsScriptUrl) {
    throw new Error(meta.msg || '未能获取道聚城商品清单（goods.hs.res 返回异常）')
  }

  // act.daoju.qq.com 禁止 127.0.0.1 的 fetch CORS，改用 <script> 加载后原生 deflate-raw 解压
  const rawPayload = await loadScriptGoodsData(goodsScriptUrl)
  const goodsData = await decompressGoodsData(rawPayload)
  goodsCache = {
    sfileMD5,
    goodsJsonUrl: goodsScriptUrl,
    goodsData,
    fetchedAt: Date.now(),
  }
  return goodsCache
}

/**
 * 通过 QC 凭据查询道聚城实时余额（同时可验证凭据连通性）
 */
export async function fetchDaojuBalance(creds: DaojuCredentials): Promise<DaojuBalance> {
  const url = buildDaojuUrl(
    {
      _service: 'pay.midas.dq.get',
      optype: 2,
      plat: 1,
      app_id: DAOJU_APP_ID,
      _biz_code: DAOJU_BIZ_CODE,
      area: creds.areaId,
      reportUserUin: creds.roleId,
    },
    creds,
  )

  const data = await fetchJsonStrict<Record<string, unknown>>(url, 15000, true)
  if (Number(data.ret) !== 0) {
    if (String(data.ret) === '-9903' || String(data.ret) === '-9925') {
      throw new Error('客户端道聚城登录态尚未就绪或已过期，请点击「刷新登录态」或在客户端打开一次主页/商城')
    }
    throw new Error(`余额查询失败 (ret=${String(data.ret)}): ${String(data.msg ?? '未知错误')}`)
  }

  return {
    dq: Number(data.dq ?? 0),
    jb: Number(data.jb ?? 0),
    jb2: Number(data.jb2 ?? 0),
    jb3: Number(data.jb3 ?? 0),
    coin5: Number(data.coin5 ?? 0),
    coin6: Number(data.coin6 ?? 0),
    coin7: Number(data.coin7 ?? 0),
    raw: data,
  }
}

async function fetchDaojuUserOwnedSets(creds: DaojuCredentials): Promise<DaojuOwnedSets> {
  const url = buildDaojuUrl(
    {
      _service: 'act.gmall.lol.queryuserinfo',
      optype: 10,
      area: creds.areaId,
      _biz_code: DAOJU_BIZ_CODE,
      reportUserUin: creds.roleId,
    },
    creds,
  )

  const data = await fetchJsonStrict<Record<string, unknown>>(url, 15000, true)
  if (Number(data.ret) !== 0) {
    throw new Error(`道聚城库存查询失败 (ret=${String(data.ret)}): ${String(data.msg ?? '未知错误')}`)
  }

  const toSet = (key: string) => {
    const arr = data[key]
    return new Set(Array.isArray(arr) ? arr.map((v) => String(v)) : [])
  }

  return {
    hero: toSet('yx_list'),
    skin: toSet('pf_list'),
    icon: toSet('tx_list'),
    eye: toSet('ypf_list'),
    expression: toSet('emote_list'),
    flag: toSet('qz_list'),
    title: toSet('title_list'),
    smallHero: toSet('compainion_list'),
    chessSkin: toSet('tft_map_skin_list'),
    jgtx: toSet('jgtx_list'),
    star: toSet('statstone_list'),
  }
}

async function safeLcuJson<T>(url: string, fallback: T, timeoutMs = 6000): Promise<T> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) return fallback
    return (await res.json()) as T
  } catch {
    return fallback
  } finally {
    window.clearTimeout(timer)
  }
}

async function fetchLcuOwnedSetsAndWallet(): Promise<{
  blueEssence: number
  sets: DaojuOwnedSets
  skinPaths: Map<string, string>
  chromaPaths: Map<string, string>
}> {
  const me = await lcu.getSummonerInfo().catch(() => null)
  const summonerId = me?.summonerId

  const [
    wallet,
    champions,
    skins,
    icons,
    wards,
    emotes,
    banners,
    titles,
    companions,
    tftMaps,
    tftDamage,
    statstones,
    skinsMinimal,
  ] = await Promise.all([
    safeLcuJson<Record<string, number>>(
      `/lol-inventory/v1/wallet?currencyTypes=${encodeURIComponent('["lol_blue_essence"]')}`,
      {},
    ),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/CHAMPION', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/CHAMPION_SKIN', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/SUMMONER_ICON', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/WARD_SKIN', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/EMOTE', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/REGALIA_BANNER', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/ACHIEVEMENT_TITLE', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/COMPANION', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/TFT_MAP_SKIN', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/TFT_DAMAGE_SKIN', []),
    safeLcuJson<Array<{ itemId?: number; uuid?: string }>>('/lol-inventory/v2/inventory/STATSTONE', []),
    summonerId
      ? safeLcuJson<Array<{
          id?: number
          tilePath?: string
          chromaPath?: string | null
          ownership?: { owned?: boolean }
          chromas?: Array<{ id?: number; chromaPath?: string | null; ownership?: { owned?: boolean } }>
        }>>(`/lol-champions/v1/inventories/${summonerId}/skins-minimal`, [])
      : Promise.resolve([]),
  ])

  const collectSet = (rows: Array<{ itemId?: number | string; uuid?: string }>) => {
    const s = new Set<string>()
    for (const r of rows) {
      if (r.itemId != null) s.add(String(r.itemId))
      if (r.uuid) s.add(String(r.uuid))
    }
    return s
  }

  const skinSet = collectSet(skins)
  const skinPaths = new Map<string, string>()
  const chromaPaths = new Map<string, string>()

  for (const s of skinsMinimal) {
    if (s.id != null) {
      if (s.ownership?.owned) skinSet.add(String(s.id))
      if (s.tilePath) skinPaths.set(String(s.id), s.tilePath)
      if (s.chromaPath) chromaPaths.set(String(s.id), s.chromaPath)
    }
    for (const c of s.chromas ?? []) {
      if (c.id != null) {
        if (c.ownership?.owned) skinSet.add(String(c.id))
        if (c.chromaPath) chromaPaths.set(String(c.id), c.chromaPath)
      }
    }
  }

  return {
    blueEssence: Number(wallet.lol_blue_essence ?? 0),
    skinPaths,
    chromaPaths,
    sets: {
      hero: collectSet(champions),
      skin: skinSet,
      icon: collectSet(icons),
      eye: collectSet(wards),
      expression: collectSet(emotes),
      flag: collectSet(banners),
      title: collectSet(titles),
      smallHero: collectSet(companions),
      chessSkin: collectSet(tftMaps),
      jgtx: collectSet(tftDamage),
      star: collectSet(statstones),
    },
  }
}

function mergeOwnedSets(a: DaojuOwnedSets, b?: DaojuOwnedSets | null): DaojuOwnedSets {
  if (!b) return a
  const merge = (s1: Set<string>, s2: Set<string>) => new Set([...s1, ...s2])
  return {
    hero: merge(a.hero, b.hero),
    skin: merge(a.skin, b.skin),
    icon: merge(a.icon, b.icon),
    eye: merge(a.eye, b.eye),
    expression: merge(a.expression, b.expression),
    flag: merge(a.flag, b.flag),
    title: merge(a.title, b.title),
    smallHero: merge(a.smallHero, b.smallHero),
    chessSkin: merge(a.chessSkin, b.chessSkin),
    jgtx: merge(a.jgtx, b.jgtx),
    star: merge(a.star, b.star),
  }
}

function isIdInSet(set: Set<string>, primary?: string, secondary?: string): boolean {
  if (primary && set.has(String(primary))) return true
  if (secondary && set.has(String(secondary))) return true
  return false
}

function resolveOwnedByCategory(sets: DaojuOwnedSets, category: DaojuItemCategory, item: RawGoodsItem): boolean {
  switch (category) {
    case 'hero':
      return isIdInSet(sets.hero, item.sItemId, item.sItemIdNew)
    case 'skin':
    case 'colorSkin':
      return isIdInSet(sets.skin, item.sItemId, item.sItemIdNew)
    case 'icon':
      return isIdInSet(sets.icon, item.sItemId, item.sItemIdNew)
    case 'eye':
      return isIdInSet(sets.eye, item.sItemId, item.sItemIdNew)
    case 'expression':
      return isIdInSet(sets.expression, item.sItemId, item.sItemIdNew)
    case 'flag':
      return isIdInSet(sets.flag, item.sItemId, item.sItemIdNew)
    case 'title':
      return isIdInSet(sets.title, item.sItemId, item.sItemIdNew)
    case 'smallHero':
      return isIdInSet(sets.smallHero, item.sItemId, item.sItemIdNew)
    case 'chessSkin':
      return isIdInSet(sets.chessSkin, item.sItemId, item.sItemIdNew)
    case 'jgtx':
      return isIdInSet(sets.jgtx, item.sItemId, item.sItemIdNew)
    case 'star':
      return isIdInSet(sets.star, item.sItemId, item.sItemIdNew)
    default:
      return false
  }
}

/** 仅允许单件道具在拥有前置条件下扫描（避免扫出“礼包/非直售/缺少原皮肤”的商品） */
const DIRECT_PURCHASE_CATEGORIES = new Set<DaojuItemCategory>([
  'colorSkin',
  'skin',
  'hero',
  'icon',
  'eye',
  'expression',
  'runePage',
  'flag',
  'title',
  'smallHero',
  'chessSkin',
  'jgtx',
  'champion',
])

/**
 * 扫描商城全量商品，生成：
 * - 蓝精粹可购清单（炫彩/图标/守卫/表情/符文页/旗帜/头衔/精粹皮肤等）
 * - 橙色精粹可兑换清单
 * - 神话精粹可兑换清单
 * - 全场真打折清单（按折扣力度排序）
 */
export async function scanDaojuStore(
  creds?: DaojuCredentials | null,
  options?: { forceRefresh?: boolean },
): Promise<DaojuScanResult> {
  const manifest = await fetchDaojuGoodsData(Boolean(options?.forceRefresh))
  const lcuOwned = await fetchLcuOwnedSetsAndWallet()

  const hasValidCreds = Boolean(creds?.areaId && creds?.roleId)
  let daojuBalance: DaojuBalance | null = null
  let daojuOwned: DaojuOwnedSets | null = null

  if (hasValidCreds && creds) {
    const [bal, inv] = await Promise.all([
      fetchDaojuBalance(creds).catch(() => null),
      fetchDaojuUserOwnedSets(creds).catch(() => null),
    ])
    daojuBalance = bal
    daojuOwned = inv
  }

  const ownedSets = mergeOwnedSets(lcuOwned.sets, daojuOwned)
  const now = Date.now()
  const rawListMap = manifest.goodsData.data?.list ?? {}
  const discountInfo = manifest.goodsData.discount_info
  const skinDiscountData = discountInfo?.skinData

  // 全场折扣窗口
  const globalRushBegin = parseCnTime(discountInfo?.dtRushBegin)
  const globalRushEnd = parseCnTime(discountInfo?.dtRushEnd)
  const globalDiscountVal = Number(discountInfo?.iDiscount ?? 0)
  const isGlobalDiscountActive =
    Boolean(globalRushBegin && globalRushEnd && globalDiscountVal > 0 && globalDiscountVal < 100) &&
    now >= (globalRushBegin ?? 0) &&
    now <= (globalRushEnd ?? 0)

  // 全场精粹皮肤（allJcSkinData）窗口
  const jcSkinStart = parseCnTime(skinDiscountData?.startTime)
  const jcSkinEnd = parseCnTime(skinDiscountData?.endTime)
  const isJcSkinActive = Boolean(jcSkinStart && jcSkinEnd) && now >= (jcSkinStart ?? 0) && now <= (jcSkinEnd ?? 0)
  const jcSkinPriceOverride = new Map<number, number>()
  if (isJcSkinActive && skinDiscountData) {
    for (let i = 1; i < 9; i++) {
      const idsRaw = skinDiscountData[`skinGoodsId${i}`]
      const priceVal = Number(skinDiscountData[`skinGoodPrice${i}`] ?? 0)
      if (!priceVal) continue
      const idStr = Array.isArray(idsRaw) ? idsRaw.join(',') : String(idsRaw ?? '')
      for (const part of idStr.split(',')) {
        const gid = Number(part.trim())
        if (gid > 0) jcSkinPriceOverride.set(gid, priceVal)
      }
    }
  }

  const blueEssenceItems: ParsedStoreItem[] = []
  const orangeEssenceItems: ParsedStoreItem[] = []
  const mythicEssenceItems: ParsedStoreItem[] = []
  const discountItems: ParsedStoreItem[] = []
  const seenGoodsIds = new Set<number>()

  for (const bucket of Object.values(rawListMap)) {
    if (!Array.isArray(bucket)) continue

    for (const raw of bucket) {
      if (!raw || !raw.iGoodsId || seenGoodsIds.has(raw.iGoodsId)) continue
      seenGoodsIds.add(raw.iGoodsId)
      if (raw.iGoodsId === DAOJU_FREE_GOODS_ID) continue

      const catKey = `${raw.iCategoryId ?? ''}_${raw.iSubCategoryId ?? ''}`
      const catMeta = DAOJU_CATEGORY_MAP[catKey]
      const category: DaojuItemCategory = catMeta?.type ?? 'other'
      const categoryLabel = catMeta?.label ?? '其他'
      if (!DIRECT_PURCHASE_CATEGORIES.has(category)) continue

      // 非直售且无直购标记的道具跳过（与 main.js 2955-2959 行一致）
      if (Number(raw.not_buy ?? 0) === 1) continue

      // 展示窗口判断
      const showBegin = parseCnTime(raw.dtShowBeginTime)
      const showEnd = parseCnTime(raw.dtShowEndTime)
      const isShow = showBegin != null && showEnd != null && now >= showBegin && now <= showEnd
      if (!isShow) continue

      // 价格计算（限时折扣 -> 全场折扣 -> allJcSkinData 精粹特惠）
      const rushBeginMs = parseCnTime(raw.dtRushBegin)
      const rushEndMs = parseCnTime(raw.dtRushEnd)
      const itemRushActive =
        rushBeginMs != null &&
        rushEndMs != null &&
        now >= rushBeginMs &&
        now <= rushEndMs &&
        raw.sRushPriceInfo != null &&
        !Array.isArray(raw.sRushPriceInfo)

      const activeGroup: RawPriceGroup = itemRushActive
        ? (raw.sRushPriceInfo as RawPriceGroup)
        : (raw.sPriceInfo ?? {})

      let dq = normalizePriceEntry(activeGroup.sDqPriceInfo)
      let be = normalizePriceEntry(activeGroup.sJbPriceInfo)
      const orange = normalizePriceEntry(activeGroup.sJb2PriceInfo)
      const mythic = normalizePriceEntry(activeGroup.sJb3PriceInfo)
      let isRush = itemRushActive

      // 全场统一折扣
      if (isGlobalDiscountActive && Number(raw.discountRate ?? 0) === 1 && raw.sPriceInfo) {
        const baseDq = normalizePriceEntry(raw.sPriceInfo.sDqPriceInfo)
        if (baseDq.orgPrice > 0) {
          dq = {
            price: Math.round((baseDq.orgPrice * globalDiscountVal) / 100),
            orgPrice: baseDq.orgPrice,
          }
          isRush = true
        }
      }

      // allJcSkinData 精粹直购皮肤价格覆盖
      let isJcSpecial = false
      const overrideBe = jcSkinPriceOverride.get(raw.iGoodsId)
      if (overrideBe && overrideBe > 0) {
        be = { price: overrideBe, orgPrice: overrideBe }
        isJcSpecial = true
      }

      // 前置英雄/皮肤校验
      const heroId = raw.yx_relation_itemid || (category === 'colorSkin' && raw.sItemId ? raw.sItemId.slice(0, -3) : '')
      const baseSkinId = raw.ypf_relation_itemid || ''

      const isHaveHero =
        category === 'skin' || category === 'colorSkin'
          ? isIdInSet(ownedSets.hero, heroId, raw.yx_relation_itemidnew)
          : true
      const isHaveSkin =
        category === 'colorSkin'
          ? isIdInSet(ownedSets.skin, baseSkinId, raw.ypf_relation_itemidnew)
          : true

      // 已拥有判断（主商品或单子道具已拥有）
      const subItems = raw.goods_data ?? []
      if (subItems.length > 1) {
        // 多子道具礼包不在直接单品扫货/折扣清单里混入，避免误购买礼包
        continue
      }

      const isHave = resolveOwnedByCategory(ownedSets, category, raw)
      if (isHave) continue
      if (!isHaveHero || !isHaveSkin) continue

      let picUrl = ''
      if (category === 'hero' && raw.sItemId && lcuOwned.skinPaths.has(`${raw.sItemId}000`)) {
        picUrl = lcuOwned.skinPaths.get(`${raw.sItemId}000`)!
      } else if (category === 'skin' && raw.sItemId && lcuOwned.skinPaths.has(raw.sItemId)) {
        picUrl = lcuOwned.skinPaths.get(raw.sItemId)!
      } else if (category === 'colorSkin' && raw.sItemId && lcuOwned.chromaPaths.has(raw.sItemId)) {
        picUrl = lcuOwned.chromaPaths.get(raw.sItemId)!
      } else {
        picUrl = normalizeAssetUrl(raw.sGoodsPic)
      }

      const discountPercent =
        dq.orgPrice > 0 && dq.price > 0 && dq.price < dq.orgPrice
          ? Math.round((dq.price / dq.orgPrice) * 100)
          : 100

      const parsed: ParsedStoreItem = {
        iGoodsId: raw.iGoodsId,
        sItemId: String(raw.sItemId ?? ''),
        name: raw.sGoodsName || `#${raw.iGoodsId}`,
        category,
        categoryLabel,
        picUrl,
        bePrice: be.price,
        beOrgPrice: be.orgPrice,
        orangePrice: orange.price,
        mythicPrice: mythic.price,
        dqPrice: dq.price,
        dqOrgPrice: dq.orgPrice,
        discountPercent,
        isRush,
        isJcSpecial,
        rushBegin: raw.dtRushBegin || (isGlobalDiscountActive ? discountInfo?.dtRushBegin ?? '' : ''),
        rushEnd: raw.dtRushEnd || (isGlobalDiscountActive ? discountInfo?.dtRushEnd ?? '' : ''),
        endTime: raw.dtEndTime ?? '',
        isShow,
        isHave,
        isHaveHero,
        isHaveSkin,
        heroId,
        baseSkinId,
      }

      if (parsed.bePrice > 0) blueEssenceItems.push(parsed)
      if (parsed.orangePrice > 0) orangeEssenceItems.push(parsed)
      if (parsed.mythicPrice > 0) mythicEssenceItems.push(parsed)
      if (parsed.discountPercent < 100 && (parsed.isRush || parsed.dqPrice < parsed.dqOrgPrice)) {
        discountItems.push(parsed)
      }
    }
  }

  // 排序：蓝精粹优先把炫彩/便宜的放前；打折榜按折扣率（越低越省）+ 现价升序
  blueEssenceItems.sort((a, b) => a.bePrice - b.bePrice || a.category.localeCompare(b.category) || a.iGoodsId - b.iGoodsId)
  orangeEssenceItems.sort((a, b) => a.orangePrice - b.orangePrice || a.iGoodsId - b.iGoodsId)
  mythicEssenceItems.sort((a, b) => a.mythicPrice - b.mythicPrice || a.iGoodsId - b.iGoodsId)
  discountItems.sort((a, b) => a.discountPercent - b.discountPercent || a.dqPrice - b.dqPrice)

  return {
    sfileMD5: manifest.sfileMD5,
    blueEssenceWallet: daojuBalance ? daojuBalance.jb : lcuOwned.blueEssence,
    orangeEssenceWallet: daojuBalance ? daojuBalance.jb2 : null,
    mythicEssenceWallet: daojuBalance ? daojuBalance.jb3 : null,
    dqWallet: daojuBalance ? daojuBalance.dq : null,
    usedDaojuInventory: Boolean(daojuOwned),
    blueEssenceItems,
    orangeEssenceItems,
    mythicEssenceItems,
    discountItems,
    scannedAt: Date.now(),
  }
}

/**
 * 购买单件道聚城道具（payType: 3=蓝精粹, 5=橙精粹, 10=神话精粹, 8=免费宝箱）
 */
export async function purchaseDaojuItem(
  creds: DaojuCredentials,
  sfileMD5: string,
  item: { iGoodsId: number; userPrice: number | string; category?: DaojuItemCategory },
  payType: DaojuPayType,
): Promise<{ ok: boolean; ret: string; msg: string; raw: Record<string, unknown> }> {
  const p = item.category === 'colorSkin' ? '2_2' : item.category === 'skin' ? '2_1' : 'list'
  const url = buildDaojuUrl(
    {
      _service: 'buy.plug.svr.sysc_ext',
      paytype: payType,
      iActionId: DAOJU_ACT_ID,
      propid: item.iGoodsId,
      buyNum: 1,
      _app_id: DAOJU_APP_ID,
      _plug_id: DAOJU_PLUG_ID,
      _biz_code: DAOJU_BIZ_CODE,
      areaid: creds.areaId,
      roleid: creds.roleId,
      source: JSON.stringify({
        p,
        pp: 'list',
        w: '',
        adidx: 0,
        ridx: 0,
      }),
      appext: JSON.stringify({
        sfileMD5,
        user_price: String(item.userPrice),
        multiply_user_price: {},
      }),
      reportUserUin: creds.roleId,
    },
    creds,
  )

  const res = await fetchJsonStrict<Record<string, unknown>>(url, 15000, true)
  const ret = String(res.ret ?? '')
  const msg = String(res.msg ?? '')
  return {
    ok: ret === '0',
    ret,
    msg,
    raw: res,
  }
}

/**
 * 查询商城免费宝箱抽奖剩余次数（specialGoodsConfig.freeGoods = 338943）
 */
export async function checkDaojuFreeChest(creds: DaojuCredentials): Promise<number> {
  const url = buildDaojuUrl(
    {
      _service: 'goods.hs.items',
      _app_id: DAOJU_APP_ID,
      _act_id: DAOJU_ACT_ID,
      _biz_code: DAOJU_BIZ_CODE,
      propid: DAOJU_FREE_GOODS_ID,
      areaid: creds.areaId,
      roleid: creds.roleId,
      fields: 'userLeft',
      set: 2,
      uid_type: (creds.acctype || 'qc') === 'pt' ? undefined : 'gopenid',
      reportUserUin: creds.roleId,
    },
    creds,
  )

  const data = await fetchJsonStrict<{
    result?: string | number
    ret?: string | number
    msg?: string
    data?: {
      goods?: Array<{ userLeft?: string | number }>
    }
  }>(url, 15000, true)

  if (String(data.ret) === '-9903' || String(data.ret) === '-9925') {
    throw new Error('客户端道聚城登录态尚未就绪或已过期，可点击「刷新登录态」后重试')
  }
  const left = Number(data.data?.goods?.[0]?.userLeft ?? 0)
  return Number.isFinite(left) && left > 0 ? left : 0
}

/**
 * 一键领取/开启商城免费宝箱（paytype = 8, propid = 338943）
 */
export async function claimDaojuFreeChest(creds: DaojuCredentials): Promise<string> {
  const manifest = await fetchDaojuGoodsData()
  const res = await purchaseDaojuItem(
    creds,
    manifest.sfileMD5,
    { iGoodsId: DAOJU_FREE_GOODS_ID, userPrice: 0 },
    8,
  )

  if (!res.ok) {
    if (res.ret === '-9903' || res.ret === '-9925') {
      throw new Error('客户端道聚城登录态尚未就绪或已过期，请刷新客户端登录态或切回商城页后重试')
    }
    throw new Error(res.msg || `领取失败 (ret=${res.ret})`)
  }

  try {
    const prizeList = JSON.parse(res.msg) as Array<{ sMsg?: string; iPackageIdCnt?: string }>
    if (Array.isArray(prizeList) && prizeList[0]?.sMsg) {
      return prizeList[0].sMsg
    }
  } catch {
    // plain text fallback
  }
  return res.msg || '免费宝箱领取成功'
}
