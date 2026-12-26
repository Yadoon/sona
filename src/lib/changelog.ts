/**
 * 内置 CHANGELOG 解析
 *
 * 构建时通过 `?raw` 把仓库根目录的 CHANGELOG.md 打进本体，热更新后的新本体自带对应版本的更新说明，
 * 不需要联网读取。
 */
import changelogRaw from '../../CHANGELOG.md?raw'

export interface ChangelogEntry {
  version: string
  date: string
  /** 该版本标题下的 markdown 正文（不含标题行与分隔线）。 */
  body: string
}

const VERSION_HEADING = /^## \[(\d+\.\d+\.\d+(?:-yadoon\.[1-9]\d*)?)\](?:\s*-\s*(.+))?\s*$/

let cachedEntries: ChangelogEntry[] | null = null

export function getChangelogEntries(): ChangelogEntry[] {
  if (cachedEntries) return cachedEntries

  const entries: ChangelogEntry[] = []
  let current: { version: string; date: string; lines: string[] } | null = null

  const flush = () => {
    if (!current) return
    const body = current.lines.join('\n').replace(/\n-{3,}\s*$/, '').trim()
    entries.push({ version: current.version, date: current.date, body })
  }

  for (const line of changelogRaw.split(/\r?\n/)) {
    const match = line.match(VERSION_HEADING)
    if (match) {
      flush()
      current = { version: match[1], date: (match[2] ?? '').trim(), lines: [] }
    } else if (current && !/^-{3,}\s*$/.test(line)) {
      current.lines.push(line)
    }
  }
  flush()

  cachedEntries = entries
  return entries
}

function parseVersion(raw: string): { base: number[]; yadoon: number } {
  const clean = raw.trim().replace(/^v/i, '')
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

export function compareVersion(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (let i = 0; i < Math.max(a.base.length, b.base.length); i++) {
    const diff = (a.base[i] ?? 0) - (b.base[i] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  if (a.yadoon !== b.yadoon) return a.yadoon > b.yadoon ? 1 : -1
  return 0
}

/** 返回 (fromVersion, toVersion] 区间内的更新说明，新版本在前。 */
export function getChangelogBetween(fromVersion: string, toVersion: string): ChangelogEntry[] {
  return getChangelogEntries().filter((entry) => {
    return compareVersion(entry.version, fromVersion) > 0 && compareVersion(entry.version, toVersion) <= 0
  })
}
