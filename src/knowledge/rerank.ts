/**
 * Host-injected reranking / hybrid retrieval wrapper. No reranker library or
 * network: the host supplies `rerank(query, passages)`; without it a deterministic
 * lexical score is used. Scores are finite and optional; citations/revisions are
 * preserved from the base Knowledge.
 */
import { AppError } from '../contracts/errors.js'
import type { Knowledge, Passage } from '../contracts/knowledge.js'
import { identity, type Principal } from '../contracts/principal.js'
import { keywords } from './chunking.js'

export type RerankScore = number | string | Readonly<Passage> | Readonly<{ id: string; score?: number }>
export type RerankOutput =
  | readonly number[]
  | readonly RerankScore[]
  | { scores?: readonly number[]; ranked?: readonly RerankScore[]; results?: readonly RerankScore[] }
export type HostReranker = (
  query: string,
  passages: readonly Readonly<Passage>[],
) => RerankOutput | Promise<RerankOutput>

export interface RerankOptions {
  rerank?: HostReranker
  /** Maximum returned passages; defaults to the caller's `limit`. */
  topK?: number
  /** Candidate count fetched from the base knowledge (default 20, 1..50). */
  candidateLimit?: number
  /** Combine lexical overlap with reranker scores; false/omitted uses reranker only. */
  hybrid?: boolean | { lexicalWeight?: number; rerankWeight?: number }
  signal?: AbortSignal
}

interface ResolvedRerank {
  rerank?: HostReranker
  topK?: number
  candidateLimit: number
  hybrid: false | { lexicalWeight: number; rerankWeight: number }
  signal?: AbortSignal
}

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function resolveOptions(raw: unknown): ResolvedRerank {
  if (raw === undefined) return { candidateLimit: 20, hybrid: false }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) invalid('Invalid rerank options')
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!['rerank', 'topK', 'candidateLimit', 'hybrid', 'signal'].includes(key)) invalid('Invalid rerank options')
  }
  if (record.rerank !== undefined && typeof record.rerank !== 'function') invalid('Invalid reranker')
  if (record.topK !== undefined && (!Number.isSafeInteger(record.topK) || (record.topK as number) < 1 || (record.topK as number) > 50))
    invalid('Invalid rerank topK')
  const candidateLimit = record.candidateLimit === undefined ? 20 : record.candidateLimit
  if (!Number.isSafeInteger(candidateLimit) || (candidateLimit as number) < 1 || (candidateLimit as number) > 50)
    invalid('Invalid rerank candidateLimit')
  let hybrid: ResolvedRerank['hybrid'] = false
  if (record.hybrid === true) hybrid = { lexicalWeight: 0.5, rerankWeight: 0.5 }
  else if (record.hybrid !== undefined && record.hybrid !== false) {
    if (typeof record.hybrid !== 'object' || record.hybrid === null || Array.isArray(record.hybrid)) invalid('Invalid hybrid options')
    const options = record.hybrid as Record<string, unknown>
    for (const key of Object.keys(options)) if (!['lexicalWeight', 'rerankWeight'].includes(key)) invalid('Invalid hybrid options')
    const lexicalWeight = options.lexicalWeight === undefined ? 0.5 : options.lexicalWeight
    const rerankWeight = options.rerankWeight === undefined ? 0.5 : options.rerankWeight
    if (typeof lexicalWeight !== 'number' || !Number.isFinite(lexicalWeight) || lexicalWeight < 0 || lexicalWeight > 1 ||
        typeof rerankWeight !== 'number' || !Number.isFinite(rerankWeight) || rerankWeight < 0 || rerankWeight > 1 ||
        lexicalWeight + rerankWeight <= 0) invalid('Invalid hybrid weights')
    hybrid = { lexicalWeight, rerankWeight }
  }
  if (record.signal !== undefined && typeof (record.signal as AbortSignal).aborted !== 'boolean') invalid('Invalid rerank signal')
  return {
    ...(record.rerank !== undefined && { rerank: record.rerank as HostReranker }),
    ...(record.topK !== undefined && { topK: record.topK as number }),
    candidateLimit: candidateLimit as number,
    hybrid,
    ...(record.signal !== undefined && { signal: record.signal as AbortSignal }),
  }
}

function checkSignal(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AppError('ABORTED')
}

function lexicalScore(query: string, text: string): number {
  const terms = keywords(query)
  if (!terms.size) return 0
  const lower = text.toLowerCase()
  let score = 0
  for (const term of terms) if (lower.includes(term)) score++
  return score
}

function normalize(values: readonly number[]): number[] {
  if (!values.length) return []
  const min = Math.min(...values)
  const max = Math.max(...values)
  if (max === min) return values.map(() => 0)
  return values.map((value) => (value - min) / (max - min))
}

function validateScores(values: unknown, count: number): number[] {
  if (!Array.isArray(values) || values.length !== count || values.some((v) => typeof v !== 'number' || !Number.isFinite(v)))
    throw new AppError('INVALID_OUTPUT', 'Invalid reranker scores')
  return values as number[]
}

function checkedPassages(rows: unknown, limit: number): Passage[] {
  if (!Array.isArray(rows) || rows.length > limit)
    throw new AppError('INVALID_OUTPUT', 'Expected passages within the requested limit')
  const passages: Passage[] = []
  const ids = new Set<string>()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new AppError('INVALID_OUTPUT')
    const { id, revision, text } = row as Partial<Passage>
    if (typeof id !== 'string' || !id || typeof revision !== 'string' || !revision || typeof text !== 'string' ||
        ids.has(id)) throw new AppError('INVALID_OUTPUT', 'Invalid passage')
    ids.add(id)
    passages.push({ ...(row as Passage) })
  }
  return passages
}

/**
 * Parse the host reranker's structured output into a score per candidate.
 * Accepts numeric scores (same order as candidates), sorted IDs, or sorted
 * passages / `{id, score}` entries. Unknown/duplicate IDs and non-finite scores
 * fail closed with INVALID_OUTPUT.
 */
function rerankScores(output: unknown, candidates: readonly Passage[]): { scores: number[]; ordered: boolean } {
  const byId = new Map(candidates.map((p, index) => [p.id, index]))
  const fromRanked = (rows: readonly unknown[]): { scores: number[]; ordered: boolean } => {
    const scores = new Array<number>(candidates.length).fill(-Infinity)
    const seen = new Set<string>()
    for (const [position, row] of rows.entries()) {
      let id: string | undefined
      let score: unknown
      if (typeof row === 'string') id = row
      else if (row && typeof row === 'object' && !Array.isArray(row)) {
        const record = row as Record<string, unknown>
        if (typeof record.id === 'string') id = record.id
        else if (record.passage && typeof record.passage === 'object' && typeof (record.passage as { id?: unknown }).id === 'string')
          id = (record.passage as { id: string }).id
        score = record.score
      }
      if (!id || !byId.has(id) || seen.has(id)) throw new AppError('INVALID_OUTPUT', 'Invalid reranker ranking')
      seen.add(id)
      if (score !== undefined && (typeof score !== 'number' || !Number.isFinite(score)))
        throw new AppError('INVALID_OUTPUT', 'Invalid reranker scores')
      scores[byId.get(id)!] = typeof score === 'number' ? score : rows.length - position
    }
    return { scores, ordered: true }
  }
  if (Array.isArray(output)) {
    if (!output.length) return { scores: candidates.length ? new Array(candidates.length).fill(0) : [], ordered: false }
    if (output.every((value) => typeof value === 'number')) return { scores: validateScores(output, candidates.length), ordered: false }
    return fromRanked(output)
  }
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const record = output as Record<string, unknown>
    const ranked = record.ranked ?? record.results
    if (Array.isArray(ranked)) return fromRanked(ranked)
    if (record.scores !== undefined) return { scores: validateScores(record.scores, candidates.length), ordered: false }
  }
  throw new AppError('INVALID_OUTPUT', 'Invalid reranker output')
}

/** Rerank an already-fetched passage list; deterministic lexical fallback when no host reranker is given. */
export async function rerankPassages(
  query: string,
  passages: readonly Readonly<Passage>[],
  options: RerankOptions = {},
): Promise<Passage[]> {
  if (typeof query !== 'string' || !query.trim() || query.length > 1024) invalid('Invalid rerank query')
  if (!Array.isArray(passages) || passages.length > 50) invalid('Invalid rerank passages')
  const resolved = resolveOptions(options)
  checkSignal(resolved.signal)
  const candidates = checkedPassages(passages, 50)
  if (!candidates.length) return []
  const lexical = candidates.map((p) => lexicalScore(query, p.text))
  let scores: number[]
  let ordered = false
  if (resolved.rerank) {
    let output: RerankOutput
    try {
      output = await resolved.rerank(query, structuredClone(candidates))
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('RUNTIME_FAILED', 'Reranker failed')
    }
    checkSignal(resolved.signal)
    const parsed = rerankScores(output, candidates)
    scores = parsed.scores
    ordered = parsed.ordered
  } else {
    scores = lexical.map((score) => score)
    ordered = false
  }
  if (resolved.hybrid) {
    const hybrid = resolved.hybrid
    const rawRerank = scores.map((value) => (Number.isFinite(value) ? value : 0))
    const normalizedLexical = normalize(lexical)
    const normalizedRerank = normalize(rawRerank)
    scores = candidates.map((_, index) =>
      normalizedLexical[index] * hybrid.lexicalWeight + normalizedRerank[index] * hybrid.rerankWeight)
    ordered = false
  }
  const ranked = candidates
    .map((passage, index) => ({ passage, score: Number.isFinite(scores[index]) ? scores[index] : 0, index }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, resolved.topK ?? candidates.length)
    .map(({ passage }) => passage)
  return ranked
}

/** Wrap a Knowledge with a host reranker (or deterministic lexical fallback) and optional topK/hybrid. */
export function createRerankedKnowledge(knowledge: Knowledge, options: RerankOptions = {}): Knowledge {
  if (!knowledge || typeof knowledge !== 'object' || typeof knowledge.search !== 'function') invalid('Invalid knowledge')
  const resolved = resolveOptions(options)
  const reload = typeof knowledge.reload === 'function' ? knowledge.reload.bind(knowledge) : undefined
  return {
    ...(reload ? { reload } : {}),
    async search(query, who, limit = 5) {
      const principal: Principal = identity(who)
      if (typeof query !== 'string' || !query.trim() || query.length > 1024 ||
          !Number.isInteger(limit) || limit < 1 || limit > 50) invalid('Invalid search request')
      checkSignal(resolved.signal)
      const candidateLimit = Math.max(limit, resolved.candidateLimit, resolved.topK ?? 0)
      const candidates = checkedPassages(await knowledge.search(query, principal, candidateLimit), candidateLimit)
      if (!candidates.length) return []
      checkSignal(resolved.signal)
      const ranked = await rerankPassages(query, candidates, {
        ...resolved,
        topK: Math.min(limit, resolved.topK ?? limit),
      })
      checkSignal(resolved.signal)
      return ranked
    },
  }
}

export const createRerankKnowledge = createRerankedKnowledge
