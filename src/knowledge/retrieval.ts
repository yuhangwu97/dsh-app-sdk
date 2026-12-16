import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Knowledge, Passage } from '../contracts/knowledge.js'
import { identity, type Principal } from '../contracts/principal.js'

export type Reranker = (
  query: string,
  candidates: readonly Readonly<Passage>[],
) => Promise<readonly number[]>

const key = z.string().regex(/\S/)
const resultSchema = z.array(z.object({ id: key, revision: key, text: key }))
function checked(rows: unknown, limit: number) {
  const parsed = resultSchema.safeParse(rows)
  if (
    !parsed.success ||
    parsed.data.length > limit ||
    new Set(parsed.data.map((p) => p.id)).size !== parsed.data.length
  )
    throw new AppError('INVALID_OUTPUT', 'Expected distinct passages within the requested limit')
  return parsed.data
}

/** Recheck the exact visible revisions after the scoring callback. */
export function rerankKnowledge(base: Knowledge, score: Reranker, candidateLimit = 20): Knowledge {
  if (
    typeof score !== 'function' ||
    !Number.isInteger(candidateLimit) ||
    candidateLimit < 1 ||
    candidateLimit > 50
  )
    throw new AppError('INVALID_INPUT')
  const reload = base.reload?.bind(base)
  return {
    ...(reload ? { reload } : {}),
    async search(query, who, limit = 5) {
      const principal = identity(who)
      if (!key.safeParse(query).success || !Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new AppError('INVALID_INPUT')
      const count = Math.max(limit, candidateLimit)
      const read = async () => checked(await base.search(query, principal, count), count)
      const candidates = await read()
      if (!candidates.length) return []
      const scores = await score(query, structuredClone(candidates))
      if (
        !Array.isArray(scores) ||
        scores.length !== candidates.length ||
        Array.from(scores).some((s) => !Number.isFinite(s))
      )
        throw new AppError('INVALID_OUTPUT')
      const ranked = candidates
        .map((p, i) => ({ p, score: scores[i] }))
        .sort((a, b) => b.score - a.score)
      const current = reload
        ? checked(
            await reload(
              candidates.map((p) => p.id),
              principal,
            ),
            candidates.length,
          )
        : await read()
      return ranked
        .map(({ p }) => p)
        .filter((p) =>
          current.some((c) => c.id === p.id && c.revision === p.revision && c.text === p.text),
        )
        .slice(0, limit)
    },
  }
}

export interface RetrievalCase {
  principal: Principal
  query: string
  /** Passage IDs. An empty array means no result is expected. */
  relevant: readonly string[]
  /** Any of these passage IDs in the returned top k is a failing observation. */
  forbidden?: readonly string[]
}
const list = z
  .array(key)
  .max(1000)
  .refine((items) => items.length === new Set(items).size)
const suite = z
  .array(
    z
      .strictObject({
        principal: z.object({ tenant: key, user: key }),
        query: key,
        relevant: list,
        forbidden: list.default([]),
      })
      .refine((row) => !row.forbidden.some((id) => row.relevant.includes(id))),
  )
  .min(1)
  .max(1000)

/** A trusted, offline evaluation. Results intentionally contain neither passage IDs nor queries. */
export async function evaluateRetrieval(
  knowledge: Knowledge,
  cases: readonly RetrievalCase[],
  k = 5,
  signal?: AbortSignal,
) {
  const parsed = suite.safeParse(cases)
  if (!parsed.success || !Number.isInteger(k) || k < 1 || k > 50)
    throw new AppError('INVALID_INPUT')
  const rows = []
  let hits = 0,
    recall = 0,
    reciprocal = 0,
    positive = 0,
    correctEmpty = 0,
    forbiddenHits = 0
  for (const [index, item] of parsed.data.entries()) {
    signal?.throwIfAborted()
    const passages = checked(await knowledge.search(item.query, identity(item.principal), k), k)
    signal?.throwIfAborted()
    const ids = passages.map((p) => p.id)
    const relevant = ids.filter((id) => item.relevant.includes(id)).length
    const disallowed = ids.filter((id) => item.forbidden.includes(id)).length
    const first = ids.findIndex((id) => item.relevant.includes(id)) + 1
    forbiddenHits += disallowed
    if (item.relevant.length) {
      positive++
      if (first) {
        hits++
        reciprocal += 1 / first
      }
      recall += relevant / item.relevant.length
    } else if (!ids.length) correctEmpty++
    rows.push({
      index,
      expected: item.relevant.length,
      returned: ids.length,
      hits: relevant,
      firstRank: first || null,
      forbiddenHits: disallowed,
    })
  }
  const negative = rows.length - positive
  return {
    k,
    positive,
    negative,
    hitRate: positive ? hits / positive : null,
    recallAtK: positive ? recall / positive : null,
    mrrAtK: positive ? reciprocal / positive : null,
    emptyAccuracy: negative ? correctEmpty / negative : null,
    forbiddenHits,
    rows,
  }
}
