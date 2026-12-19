import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AppError } from '../../contracts/errors.js'
import { requireDsh } from '../../runtime/dsh-dependencies.js'
import { searchPlugins } from './catalog.js'

export interface MarketMatch {
  package: string
  version: string
  source: 'npm' | 'git'
  title: string
  summary: string
  category?: string
  catalogId: string | null
}

function translations(value: string | Readonly<Record<string, string>> | undefined) {
  if (typeof value === 'string') return [value]
  return value ? [...new Set([value.zh, value.en, ...Object.values(value)].filter(Boolean))] : []
}
function display(text: string) {
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .trim()
    .slice(0, 360)
}

export async function localJson(file: string | URL, maxBytes: number) {
  const url = file instanceof URL ? file : pathToFileURL(resolve(file))
  if (url.protocol !== 'file:' || url.host || url.search || url.hash) throw Error()
  const handle = await open(url, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes) throw Error()
    const buf = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== stat.size) throw Error()
    const data: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, offset)),
    )
    return { data, url }
  } finally {
    await handle.close()
  }
}

export async function marketSnapshot(file: string | URL, terms: string[] = [], limit = Infinity) {
  const { parseMarketIndex } = requireDsh<typeof import('@deepseek-ai/dsh-plugin-market-index')>(
    '@deepseek-ai/dsh-plugin-market-index',
  )
  try {
    const { data, url } = await localJson(file, 32 * 1024 * 1024)
    const index = parseMarketIndex(data, url.href)
    const catalog = searchPlugins()
    const matches: (MarketMatch & { keywords: string })[] = []
    let total = 0
    for (const plugin of index.plugins) {
      const titles = translations(plugin.title)
      const descriptions = translations(plugin.description)
      const { category, keywords } = plugin.metadata
      const searchable = [plugin.name, ...titles, ...descriptions, category, ...keywords]
        .join(' ')
        .toLowerCase()
      if (!terms.every((t) => searchable.includes(t))) continue
      total++
      if (matches.length >= limit) continue
      const { version, source } = plugin.versions[0]
      // A catalog hit indicates only a matching name and pinned version. The
      // installer always uses its own catalog, never a spec from an external index.
      const known =
        source.type === 'npm' && !source.registry
          ? catalog.find((item) => item.package === plugin.name && item.version === version)
          : undefined
      matches.push({
        package: plugin.name,
        version,
        source: source.type,
        title: display(titles[0] ?? plugin.name),
        summary: display(descriptions.join(' · ')),
        keywords: display([...titles.slice(1), ...keywords].join(' ')),
        ...(category ? { category: display(category) } : {}),
        catalogId: known?.id ?? null,
      })
    }
    return { indexed: index.plugins.length, total, matches }
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a local DSH format-1 market index up to 32 MiB')
  }
}

/** Read a local DSH format-1 index as data. Nothing is installed or imported from the index. */
export async function searchPluginMarket(file: string | URL, query: string, limit = 20) {
  if (
    typeof query !== 'string' ||
    !query.trim() ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new AppError('INVALID_INPUT')
  const terms = query.toLowerCase().trim().split(/\s+/)
  const page = await marketSnapshot(file, terms, limit)
  return { ...page, matches: page.matches.map(({ keywords, ...match }): MarketMatch => match) }
}
