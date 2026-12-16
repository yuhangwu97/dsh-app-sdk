import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { marketCandidates, type CommunityPluginMatch } from './community-search.js'
import { githubCandidates, type GithubPluginMatch } from './github-search.js'

const index = z.union([z.string().trim().min(1), z.instanceof(URL)]).optional()
const schema = z.strictObject({
  index,
  githubIndex: index,
  limit: z.int().min(1).max(100).default(20),
  offset: z.int().nonnegative().default(0),
  timeoutMs: z.int().positive().max(2147483647).optional(),
  signal: z.instanceof(AbortSignal).optional(),
})
export type PluginDirectoryOptions = z.input<typeof schema>
type Candidate = CommunityPluginMatch | GithubPluginMatch

/** Search the community's format-1 and repository feeds. A custom source
 * replaces defaults, so an enterprise search never implicitly goes online. */
export async function searchPluginDirectory(query = '', options: PluginDirectoryOptions = {}) {
  const params = schema.safeParse(options)
  if (!params.success || typeof query !== 'string' || query.length > 512)
    throw new AppError('INVALID_INPUT')
  const { index, githubIndex, limit, offset, signal, timeoutMs } = params.data
  const pending: { source: string; request: Promise<{ indexed: number; matches: Candidate[] }> }[] =
    []
  if (index || !githubIndex)
    pending.push({
      source: 'market',
      request: marketCandidates(query, { index, signal, timeoutMs }),
    })
  if (githubIndex || !index)
    pending.push({
      source: 'github',
      request: githubCandidates(query, { index: githubIndex, signal, timeoutMs }),
    })
  const sources = await Promise.allSettled(pending.map((item) => item.request))
  if (signal?.aborted) throw new AppError('ABORTED')
  const unavailable: string[] = []
  const hits: Candidate[] = []
  let indexed = 0
  for (const [i, result] of sources.entries()) {
    if (result.status === 'rejected') {
      if (sources.length === 1) throw result.reason
      unavailable.push(pending[i].source)
    } else {
      indexed += result.value.indexed
      hits.push(...result.value.matches)
    }
  }
  if (unavailable.length === sources.length)
    throw new AppError('RUNTIME_FAILED', 'Cannot read community feeds. Try --local or --index')
  const term = query.trim().toLowerCase()
  function rank(item: Candidate) {
    const name = item.package.toLowerCase()
    return name === term
      ? 0
      : name.startsWith(term)
        ? 1
        : name.includes(term)
          ? 2
          : item.title.toLowerCase().includes(term)
            ? 3
            : 4
  }
  hits.sort((a, b) => rank(a) - rank(b))
  return {
    indexed,
    total: hits.length,
    offset,
    unavailable,
    matches: hits.slice(offset, offset + limit),
  }
}
