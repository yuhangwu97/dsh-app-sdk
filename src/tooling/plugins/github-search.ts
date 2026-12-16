import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { parseGithubSelector as parseSelector } from '../../contracts/plugin.js'
import { readCommunityIndex } from './community-search.js'

/** The CC0 directory also lists repositories that have no npm release. */
export const defaultGithubIndex = 'https://awesome-dsh-plugin.com/plugins.json'

export interface GithubPluginMatch {
  /** Display name, which can repeat across repositories. Never use it as an install spec. */
  package: string
  title: string
  version: 'HEAD'
  source: 'github'
  summary: string
  category?: string
  keywords: string
  selector: string | null
  repository: string
}

const optionsSchema = z.strictObject({
  index: z.union([z.string().trim().min(1), z.instanceof(URL)]).optional(),
  limit: z.int().min(1).max(100).optional(),
  offset: z.int().nonnegative().optional(),
  timeoutMs: z.int().min(1).max(2_147_483_647).optional(),
  signal: z.instanceof(AbortSignal).optional(),
})
export type GithubSearchOptions = z.input<typeof optionsSchema>

const catalog = z.object({
  plugins: z.array(z.unknown()),
  categories: z.record(z.string(), z.unknown()).optional(),
  format: z.never().optional(),
})
const row = z.object({
  name: z.string().trim().min(1).max(360),
  npm: z.null().optional(),
  owner: z.string().optional(),
  url: z.string().max(2048),
  category: z.string().optional(),
  description: z.unknown().optional(),
  capabilities: z.array(z.string()).optional(),
})
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim()
function variants(value: unknown) {
  if (typeof value === 'string') return [value]
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const obj = value as Record<string, unknown>
  return [
    ...new Set(
      [obj.zh, obj.en, ...Object.values(obj)].filter((s): s is string => typeof s === 'string'),
    ),
  ]
}

// Check the original path before URL normalization could swallow dot segments.
// A GitHub tree URL names the directory. Its branch is never part of the selector.
// Never parse or execute install commands, tarballs, icon URLs or other catalog fields.
function location(raw: string) {
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._-]{1,100})(?:\/tree\/([A-Za-z0-9_@.+-]+)\/([\p{L}\p{N}_@.+\/-]+))?$/u.exec(
      raw,
    )
  if (!match) return
  const [, owner, repo, ref, path] = match
  const parts = path ? path.split('/') : []
  if (
    [repo, ...(ref ? [ref] : []), ...parts].some((part) => !part || part === '.' || part === '..')
  )
    return
  const selector = 'github:' + [owner, repo, ...parts].join('/')
  try {
    parseSelector(selector)
    return { owner, selector }
  } catch {
    // Some URLs are valid directory entries but cannot be installed portably.
    return { owner, selector: null }
  }
}

export async function githubCandidates(query: string, options: GithubSearchOptions) {
  const { data, url } = await readCommunityIndex({
    index: options.index ?? defaultGithubIndex,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  })
  const parsed = catalog.safeParse(data)
  if (!parsed.success)
    throw new AppError(
      url.protocol === 'file:' ? 'INVALID_INPUT' : 'INVALID_OUTPUT',
      'Expected a community plugins.json directory',
    )
  const term = query.trim().toLowerCase()
  const words = term.split(/\s+/)
  const hits: { score: number; match: GithubPluginMatch }[] = []
  let indexed = 0
  for (const raw of parsed.data.plugins) {
    if (!raw || typeof raw !== 'object' || ('npm' in raw && raw.npm !== null)) continue
    const candidate = row.safeParse(raw)
    if (!candidate.success) continue
    const plugin = candidate.data
    const target = location(plugin.url)
    const name = clean(plugin.name)
    if (
      !target ||
      !name ||
      (plugin.owner && target.owner.toLowerCase() !== plugin.owner.toLowerCase())
    )
      continue
    indexed++
    const category = plugin.category && clean(plugin.category)
    const descriptions = variants(plugin.description)
    const extra = [
      target.owner,
      category,
      ...(category ? variants(parsed.data.categories?.[category]) : []),
      ...(plugin.capabilities ?? []),
    ].join(' ')
    const searchable = [name, target.selector, plugin.url, ...descriptions, extra]
      .join(' ')
      .toLowerCase()
    if (!words.every((word) => searchable.includes(word))) continue
    const lower = name.toLowerCase()
    const score = lower === term ? 0 : lower.startsWith(term) ? 1 : lower.includes(term) ? 2 : 3
    hits.push({
      score,
      match: {
        package: name,
        title: name,
        version: 'HEAD',
        source: 'github',
        repository: plugin.url,
        selector: target.selector,
        summary: clean(descriptions.join(' · ')).slice(0, 360),
        ...(category ? { category: category.slice(0, 360) } : {}),
        keywords: clean(extra).slice(0, 360),
      },
    })
  }
  return { indexed, matches: hits.sort((a, b) => a.score - b.score).map((hit) => hit.match) }
}

/** Read GitHub-only listings. Search terms stay local. HEAD resolves at install time. */
export async function searchGithubPlugins(query = '', options: GithubSearchOptions = {}) {
  const parsed = optionsSchema.safeParse(options)
  if (typeof query !== 'string' || query.length > 512 || !parsed.success)
    throw new AppError('INVALID_INPUT')
  const { indexed, matches } = await githubCandidates(query, parsed.data)
  const { offset = 0, limit = 20 } = parsed.data
  return { indexed, total: matches.length, offset, matches: matches.slice(offset, offset + limit) }
}

/** All GitHub-only entries for offline browsing, without contacting any plugin repository. */
export async function githubSnapshot(
  index: string | URL = defaultGithubIndex,
): Promise<GithubPluginMatch[]> {
  const parsed = optionsSchema.safeParse({ index })
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  return (await githubCandidates('', parsed.data)).matches
}
