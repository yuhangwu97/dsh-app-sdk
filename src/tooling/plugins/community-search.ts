import type { MarketIndex, MarketPlugin, MarketVersion } from '@deepseek-ai/dsh-plugin-market-index'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { isCommunityPackage } from '../../contracts/plugin.js'
import { requireDsh } from '../../runtime/dsh-dependencies.js'
import { searchPlugins } from './catalog.js'
import { localJson, type MarketMatch } from './market.js'

export { isCommunityPackage }

/** Third-party format-1 data. No package, image or script in the index is fetched. */
export const defaultCommunityIndex = 'https://awesome-dsh-plugin.com/index.json'
// This optional, larger registry is never queried by a default search.
export const dshWorksIndex = 'https://dsh.works/awesome-dsh-plugins/market/index.json'
const maxBytes = 32 * 1024 * 1024
type DshBoot = typeof import('@deepseek-ai/dsh-app-boot')
type DshMarket = typeof import('@deepseek-ai/dsh-plugin-market-index')

export interface CommunityPluginMatch extends MarketMatch {
  keywords: string
  /** Compatibility with engines.dsh in the index. Actual package checks still apply. */
  compatible: boolean
  /** Optional repository star count reported by the index. Not an execution or trust signal. */
  stars?: number
  selector: string | null
  unavailableReason?: 'git' | 'custom-registry' | 'incompatible' | 'invalid-package'
}

const settings = z.strictObject({
  index: z.union([z.string().trim().min(1), z.instanceof(URL)]).optional(),
  limit: z.int().min(1).max(100).optional(),
  offset: z.int().nonnegative().optional(),
  exact: z.boolean().optional(),
  version: z
    .string()
    .max(256)
    .regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/)
    .optional(),
  timeoutMs: z.int().min(1).max(2147483647).optional(),
  signal: z.instanceof(AbortSignal).optional(),
})
export type CommunitySearchOptions = z.input<typeof settings>

function indexURL(input: string | URL) {
  try {
    if (typeof input === 'string' && !/^[a-z][a-z0-9+.-]*:/i.test(input)) {
      if (/^[\\/]{2}/.test(input)) throw Error()
      return pathToFileURL(input)
    }
    const url = new URL(input)
    const local = ['localhost', '[::1]', '127.0.0.1'].includes(url.hostname)
    if (url.username || url.password || url.hash) throw Error()
    if (url.protocol === 'file:' && !url.host && !url.search) return url
    if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return url
  } catch {
    // Never include credentials, source paths or host-supplied URLs in errors.
  }
  throw new AppError('INVALID_INPUT', 'Expected a local file, HTTPS or loopback index')
}

async function remoteIndex(url: URL, signal: AbortSignal, byteLimit: number) {
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    headers: { accept: 'application/json' },
  })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > byteLimit) {
    await response.body?.cancel()
    throw new AppError(response.ok ? 'INVALID_OUTPUT' : 'RUNTIME_FAILED')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > byteLimit) throw new AppError('INVALID_OUTPUT')
    chunks.push(chunk)
  }
  try {
    const data: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
    )
    return data
  } catch {
    throw new AppError('INVALID_OUTPUT', 'Expected a valid UTF-8 JSON index')
  }
}

/** Shared, read-only JSON loader for host-selected community sources. */
export async function readCommunityIndex({
  index = defaultCommunityIndex,
  timeoutMs,
  signal,
}: Pick<CommunitySearchOptions, 'index' | 'timeoutMs' | 'signal'>): Promise<{
  data: unknown
  url: URL
}> {
  if (!settings.safeParse({ index, timeoutMs, signal }).success) throw new AppError('INVALID_INPUT')
  const url = indexURL(index)
  const largeIndex = url.href === dshWorksIndex
  const deadline = AbortSignal.timeout(timeoutMs ?? (largeIndex ? 60_000 : 20_000))
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
  try {
    stop.throwIfAborted()
    const data =
      url.protocol === 'file:'
        ? (await localJson(url, maxBytes)).data
        : await remoteIndex(url, stop, largeIndex ? 64 * 1024 * 1024 : maxBytes)
    stop.throwIfAborted()
    return { data, url }
  } catch (error) {
    if (stop.aborted) throw new AppError('ABORTED')
    if (error instanceof AppError) throw error
    if (url.protocol === 'file:')
      throw new AppError('INVALID_INPUT', 'Expected a local JSON index up to 32 MiB')
    throw new AppError('RUNTIME_FAILED', 'Cannot read community index')
  }
}

async function readIndex(
  options: CommunitySearchOptions,
  parseMarketIndex: DshMarket['parseMarketIndex'],
) {
  const { data, url } = await readCommunityIndex(options)
  const local = url.protocol === 'file:'
  try {
    // Archived indexes may contain relative icons. Resolve them on a synthetic origin
    // for format validation only. The SDK never returns or requests the resolved URLs.
    return parseMarketIndex(data, local ? 'https://local.invalid/index.json' : url.href)
  } catch {
    throw new AppError(local ? 'INVALID_INPUT' : 'INVALID_OUTPUT', 'Expected a DSH format-1 index')
  }
}

function variants(text: MarketPlugin['title']) {
  if (!text) return []
  if (typeof text === 'string') return [text]
  return [...new Set([text.zh, text.en, ...Object.values(text)].filter(Boolean))]
}
const display = (value: string) =>
  value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .trim()
    .slice(0, 360)

// An explicit version can select a prerelease. Automatic selection prefers stable
// releases and only chooses a prerelease when the index contains no stable release.
function choose(
  plugin: MarketPlugin,
  runtime: string,
  evaluatePluginCompatibility: DshBoot['evaluatePluginCompatibility'],
  pin?: string,
) {
  const compatible = (v: MarketVersion) =>
    !evaluatePluginCompatibility(
      { name: plugin.name, version: v.version, engines: v.engines },
      {},
      runtime,
    )
  const versions = plugin.versions
  const stable = (v: MarketVersion) => !v.version.split('+')[0].includes('-')
  const candidates = pin
    ? versions.filter((v) => v.version === pin)
    : versions.some(stable)
      ? versions.filter(stable)
      : versions
  const version = candidates.find(compatible)
  if (!version && !candidates.length) return undefined
  return { selected: version ?? candidates[0], compatible: !!version }
}

function results(
  index: MarketIndex,
  query: string,
  options: CommunitySearchOptions,
  { evaluatePluginCompatibility, getDshRuntimeVersion }: DshBoot,
) {
  const runtime = getDshRuntimeVersion()
  const catalog = searchPlugins()
  const term = query.trim().toLowerCase()
  const terms = term.split(/\s+/)
  const hits: { score: number; match: CommunityPluginMatch }[] = []
  for (const plugin of index.plugins) {
    const name = plugin.name
    if (options.exact && term !== name) continue
    const { category, keywords, labels } = plugin.metadata
    const titles = variants(plugin.title)
    const descriptions = variants(plugin.description)
    const extra = [
      ...titles.slice(1),
      ...keywords,
      plugin.author,
      ...(category ? [category, ...variants(index.metadata.categories[category].title)] : []),
      ...labels.flatMap((key) => [key, ...variants(index.metadata.labels[key].title)]),
    ].join(' ')
    const searchable = [name, titles[0], ...descriptions, extra].join(' ').toLowerCase()
    if (!terms.every((word) => searchable.includes(word))) continue
    const pick = choose(plugin, runtime, evaluatePluginCompatibility, options.version)
    if (!pick) continue
    const {
      selected: { source, version },
      compatible,
    } = pick
    const unavailableReason =
      source.type === 'git'
        ? 'git'
        : source.registry
          ? 'custom-registry'
          : !isCommunityPackage(name)
            ? 'invalid-package'
            : !compatible
              ? 'incompatible'
              : undefined
    const selector = unavailableReason ? null : name + '@' + version
    const catalogId = selector
      ? (catalog.find((p) => p.package === name && p.version === version)?.id ?? null)
      : null
    // Preserve original index ordering for tied results, including empty searches.
    const score =
      name === term
        ? 0
        : name.startsWith(term)
          ? 1
          : name.includes(term)
            ? 2
            : titles.some((title) => title.toLowerCase().includes(term))
              ? 3
              : 4
    const stars = plugin.metadata.sortKeys.stars
    hits.push({
      score,
      match: {
        package: name,
        version,
        source: source.type,
        compatible,
        ...(Number.isSafeInteger(stars) && stars >= 0 ? { stars } : {}),
        selector,
        catalogId,
        title: display(titles[0] ?? name),
        summary: display(descriptions.join(' · ')),
        keywords: display(extra),
        ...(category ? { category: display(category) } : {}),
        ...(unavailableReason ? { unavailableReason } : {}),
      },
    })
  }
  return hits.sort((a, b) => a.score - b.score).map((hit) => hit.match)
}

/** Search the community or a host-selected DSH index. Search terms stay in this process. */
export async function searchCommunityPlugins(query = '', options: CommunitySearchOptions = {}) {
  const parsed = settings.safeParse(options)
  if (
    typeof query !== 'string' ||
    query.length > 512 ||
    !parsed.success ||
    (parsed.data.exact && !query.trim())
  )
    throw new AppError('INVALID_INPUT')
  const { indexed, matches } = await marketCandidates(query, parsed.data)
  const { offset = 0, limit = 20 } = parsed.data
  return {
    indexed,
    total: matches.length,
    offset,
    matches: matches.slice(offset, offset + limit),
  }
}

/** Full directory projection for offline browsing. Omits repository URLs and other install arguments. */
export function communitySnapshot(
  index: string | URL = defaultCommunityIndex,
): Promise<CommunityPluginMatch[]> {
  const parsed = settings.safeParse({ index })
  if (!parsed.success) return Promise.reject(new AppError('INVALID_INPUT'))
  return marketCandidates('', parsed.data).then(({ matches }) => matches)
}

/** Internal unpaged result for the combined search. */
export function marketCandidates(query: string, options: CommunitySearchOptions) {
  if (options.signal?.aborted) return Promise.reject(new AppError('ABORTED'))
  // Fail before combined searches start their other feed or collect settled requests.
  const { parseMarketIndex } = requireDsh<DshMarket>('@deepseek-ai/dsh-plugin-market-index')
  const boot = requireDsh<DshBoot>('@deepseek-ai/dsh-app-boot')
  return readIndex(options, parseMarketIndex).then((index) => ({
    indexed: index.plugins.length,
    matches: results(index, query, options, boot),
  }))
}
