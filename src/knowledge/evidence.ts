import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Knowledge, Passage } from '../contracts/knowledge.js'
import type { Principal } from '../contracts/principal.js'

const passage = z.strictObject({
  id: z.string(), revision: z.string(), digest: z.hash('sha256'),
})
type PassageEvidence = z.infer<typeof passage>

export const evidenceSchema = z.strictObject({
  version: z.literal(1), binding: z.string().regex(/\S/),
  query: z.hash('sha256'), sources: z.array(passage).min(1),
})
export type KnowledgeEvidence = z.infer<typeof evidenceSchema>
type HistoryKnowledge = Knowledge & { readonly revalidateHistory: true; readonly bindingId: string }

const bindings = new WeakMap<Knowledge, string>()
export const resultEvidence = new WeakMap<object, KnowledgeEvidence>()

const digest = (value: string) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const key = ({ id, revision, digest }: PassageEvidence) => JSON.stringify([id, revision, digest])

export function historyKnowledge(source?: Knowledge | readonly unknown[]): HistoryKnowledge | undefined {
  if (!source || !('search' in source) || source.revalidateHistory !== true) return
  if (typeof source.bindingId !== 'string' || !source.bindingId.trim())
    throw new AppError('INVALID_INPUT', 'Knowledge history requires a source binding')
  return source as HistoryKnowledge
}

/** Track the real binding on the private, per-run adapter that enforces the session. */
export function bindHistoryEvidence(scoped: Knowledge, source: HistoryKnowledge) {
  bindings.set(scoped, source.bindingId)
}

export function captureEvidence(result: object, scoped: Knowledge, query: string, sources: readonly Passage[]) {
  const binding = bindings.get(scoped)
  if (!binding) return
  const evidence = evidenceSchema.safeParse({
    version: 1, binding, query: digest(query),
    sources: sources.map(({ id, revision, text }) => ({ id, revision, digest: digest(text) })),
  })
  if (!evidence.success) throw new AppError('INSUFFICIENT_EVIDENCE')
  resultEvidence.set(result, evidence.data)
}

export interface EvidenceRead {
  evidence: KnowledgeEvidence
  queries: readonly unknown[]
}

function insufficient(): never { throw new AppError('INSUFFICIENT_EVIDENCE') }

/** Reload in batches where possible. Otherwise, run each exact original query once per read. */
export async function verifyHistoryEvidence(knowledge: HistoryKnowledge | undefined, who: Principal,
  reads: readonly EvidenceRead[], signal?: AbortSignal) {
  if (!reads.length) return
  signal?.throwIfAborted()
  if (!knowledge || reads.some(({ evidence }) => evidence.binding !== knowledge.bindingId)) insufficient()

  function verify(expected: readonly PassageEvidence[], current: readonly Passage[]) {
    signal?.throwIfAborted()
    const visible = new Set(current.map(({ id, revision, text }) => key({ id, revision, digest: digest(text) })))
    if (expected.some(source => !visible.has(key(source)))) insufficient()
  }

  try {
    const reload = knowledge.reload?.bind(knowledge)
    if (reload) {
      const byId = new Map<string, PassageEvidence[]>()
      for (const { evidence } of reads) for (const source of evidence.sources) {
        const matches = byId.get(source.id)
        if (matches) matches.push(source)
        else byId.set(source.id, [source])
      }
      const ids = [...byId.keys()]
      for (let index = 0; index < ids.length; index += 50) {
        signal?.throwIfAborted()
        const batch = ids.slice(index, index + 50)
        verify(batch.flatMap(id => byId.get(id)!), await reload(batch, who))
      }
    } else {
      const byQuery = new Map<string, PassageEvidence[]>()
      for (const { evidence, queries } of reads) {
        const query = queries.find(value => typeof value === 'string' && digest(value) === evidence.query)
        if (typeof query !== 'string') insufficient()
        const matches = byQuery.get(query) ?? []
        byQuery.set(query, matches.concat(evidence.sources))
      }
      for (const [query, sources] of byQuery) {
        signal?.throwIfAborted()
        verify(sources, await knowledge.search(query, who))
      }
    }
  } catch {
    signal?.throwIfAborted()
    insufficient()
  }
}
