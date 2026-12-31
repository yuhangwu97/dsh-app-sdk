import { addAbortListener } from 'node:events'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { isResourceId, type KnowledgeRegistry } from '@yuhangwu97/dsh-app-sdk/internal/contracts/resources.js'
import {
  bindHistoryEvidence, captureEvidence, evidenceSchema, historyKnowledge, resultEvidence,
  verifyHistoryEvidence,
} from '@yuhangwu97/dsh-app-sdk/internal/knowledge/evidence.js'
import { ragDocumentId } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/adapters/rag.js'
import { evaluateRetrieval } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/retrieval.js'
import { parseStudioKnowledgeSettings } from '../console/knowledge-sources.js'

const id = z.custom<string>(isResourceId)
const request = {
  app: id, sourceRef: id, user: id,
  query: z.string().max(16_384).regex(/\S/).refine(value => !/[\0\p{Surrogate}]/u.test(value)),
  limit: z.int().min(1).max(50).default(5),
}
const original = evidenceSchema.extend({ sources: evidenceSchema.shape.sources.max(50) })
const cases = z.discriminatedUnion('kind', [
  z.strictObject({
    ...request, kind: z.literal('hit'),
    documentId: z.string().min(1).max(512).refine(value =>
      value === value.trim() && !/[\p{Cc}\p{Cf}\p{Surrogate}]/u.test(value)),
  }),
  z.strictObject({ ...request, kind: z.literal('denied') }),
  z.strictObject({ ...request, kind: z.literal('probe') }),
  z.strictObject({ ...request, kind: z.literal('trial') }),
  z.strictObject({
    ...request, kind: z.literal('recheck'), evidence: original.optional(),
    expect: z.enum(['rechecked', 'denied']).default('rechecked'),
  }).refine(row => row.expect !== 'denied' || row.evidence !== undefined),
])
const settings = z.strictObject({
  tenant: id, knowledgeSources: z.unknown(), cases: z.array(cases).min(1).max(1000),
})

type Case = z.output<typeof cases>
type Status = 'connected' | 'retrieved' | 'hit' | 'miss' | 'empty' | 'allowed' | 'denied' | 'rechecked'
  | 'evidence_mismatch' | 'binding_changed' | 'invalid_binding' | 'invalid_input'
  | 'invalid_output' | 'upstream_error' | 'timeout' | 'cancelled'
type CaseResult = {
  index: number
  kind: Case['kind']
  status: Status
  passed: boolean
  returned: number
  hits: number
  firstRank: number | null
  evidenceCount: number
  elapsedMs: number
}

function failure(error: unknown, signal: AbortSignal): Status {
  if (signal.aborted) {
    return signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
      ? 'timeout' : 'cancelled'
  }
  if (error instanceof AppError) {
    switch (error.code) {
      case 'DENIED': return 'denied'
      case 'ABORTED': return 'timeout'
      case 'INVALID_INPUT': return 'invalid_input'
      case 'INVALID_OUTPUT': return 'invalid_output'
      case 'INSUFFICIENT_EVIDENCE': return 'evidence_mismatch'
    }
  }
  return 'upstream_error'
}

async function checkCase(registry: KnowledgeRegistry, tenant: string, item: Case, index: number,
  signal: AbortSignal): Promise<CaseResult> {
  const start = performance.now()
  let returned = 0, hits = 0, evidenceCount = 0
  let firstRank: number | null = null
  const expected = item.kind === 'recheck' ? item.expect
    : item.kind === 'probe' ? 'connected' : item.kind === 'trial' ? 'retrieved' : item.kind
  const finish = (status: Status): CaseResult => ({
    index, kind: item.kind, status, passed: status === expected,
    returned, hits, firstRank, evidenceCount, elapsedMs: Math.round(performance.now() - start),
  })
  if (signal.aborted) return finish(failure(undefined, signal))

  let resolved: ReturnType<typeof historyKnowledge>
  try {
    resolved = historyKnowledge(registry.resolve(tenant, item.app, item.sourceRef).knowledge)
  } catch {
    return finish('invalid_binding')
  }
  if (!resolved) return finish('invalid_binding')
  const source = resolved
  const principal = Object.freeze({ tenant, user: item.user })

  let readFailure: Status | undefined
  const search = async () => {
    signal.throwIfAborted()
    try {
      const rows = await source.search(item.query, principal, item.limit)
      signal.throwIfAborted()
      returned = rows.length
      return rows
    } catch (error) {
      readFailure = failure(error, signal)
      throw error
    }
  }
  async function check(): Promise<Status> {
    if (item.kind === 'recheck') {
      const scoped = { search, revalidateHistory: true as const, bindingId: source.bindingId }
      let evidence = item.evidence
      if (!evidence) {
        const rows = await search()
        if (!rows.length) return 'empty'
        const result = {}
        bindHistoryEvidence(scoped, source)
        captureEvidence(result, scoped, item.query, rows)
        evidence = resultEvidence.get(result)
      }
      if (!evidence) return 'evidence_mismatch'
      evidenceCount = evidence.sources.length
      if (evidence.binding !== scoped.bindingId) return 'binding_changed'
      try {
        // Studio's registered RAG sources revalidate by repeating the exact original search.
        await verifyHistoryEvidence(scoped, principal, [{ evidence, queries: [item.query] }], signal)
        return 'rechecked'
      } catch (error) {
        return readFailure ?? failure(error, signal)
      }
    }

    const rows = await search()
    if (item.kind === 'probe') return 'connected'
    if (!rows.length) return 'empty'
    if (item.kind === 'denied') return 'allowed'
    if (item.kind === 'trial') return 'retrieved'
    const relevant = rows.filter(row => {
      const originalId = row.id.replace(/^federated:[A-Za-z0-9_-]{1,64}:/, '')
      return ragDocumentId(originalId) === item.documentId
    }).map(row => row.id)
    const evaluated = await evaluateRetrieval({ search: async () => rows }, [
      { principal, query: item.query, relevant },
    ], item.limit, signal)
    const [row] = evaluated.rows
    hits = row.hits
    firstRank = row.firstRank
    return hits ? 'hit' : 'miss'
  }

  // Knowledge.search owns its transport deadline and does not take a caller signal.
  // Stop waiting on cancellation and prevent any subsequent search in this case.
  let stop!: () => void
  const cancelled = new Promise<Status>(resolve => { stop = () => resolve(failure(undefined, signal)) })
  using listener = addAbortListener(signal, stop)
  try {
    const status = await Promise.race([check(), cancelled])
    return finish(signal.aborted ? failure(undefined, signal) : status)
  } catch (error) {
    return finish(failure(error, signal))
  }
}

/** Run deployment-owned application checks without returning configuration or retrieved content. */
export async function checkKnowledgeReadiness(input: unknown, signal: AbortSignal, checkReader?: Parameters<typeof parseStudioKnowledgeSettings>[2]): Promise<{
  passed: boolean
  status: 'checked' | 'invalid_config'
  cases: CaseResult[]
}> {
  const invalid = { passed: false, status: 'invalid_config' as const, cases: [] }
  const parsed = settings.safeParse(input)
  if (!parsed.success) return invalid
  const { tenant, knowledgeSources, cases } = parsed.data
  let registry: KnowledgeRegistry
  try {
    registry = parseStudioKnowledgeSettings(tenant, knowledgeSources, checkReader)
  } catch {
    return invalid
  }
  const results: CaseResult[] = []
  for (const [index, item] of cases.entries()) {
    results.push(await checkCase(registry, tenant, item, index, signal))
  }
  return { passed: !signal.aborted && results.every(row => row.passed), status: 'checked', cases: results }
}
