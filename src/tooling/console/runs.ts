import { z } from 'zod'
import { progressSchema } from './recovery.js'
import { AppError } from '../../contracts/errors.js'

// Never persist exceptions, plugin-provided messages, model text or caller input.
const code = z.enum([
  'INVALID_INPUT', 'INVALID_OUTPUT', 'DENIED', 'TOOL_FAILED', 'PLUGIN_CAPABILITY_MISSING',
  'PLUGIN_CONFLICT', 'INSTALL_FAILED', 'UNEXPECTED_TOOL', 'NOT_CONFIGURED', 'MODEL_UNAVAILABLE',
  'MODEL_LIMIT', 'TENANT_BUSY', 'QUOTA_EXCEEDED', 'MEMORY_CONFLICT', 'REVISION_CONFLICT',
  'DELEGATION_LIMIT', 'RUNTIME_FAILED', 'MISSING_RECEIPT', 'INSUFFICIENT_EVIDENCE', 'ABORTED',
])
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const ms = z.int().nonnegative()
const outcome = {
  durationMs: ms,
  status: z.enum(['ok', 'failed']),
  code: code.optional(),
}
const route = z.enum(['matched', 'otherwise', 'success', 'fallback', 'submitted', 'skipped'])
export type StudioRoute = z.infer<typeof route>
const node = z.strictObject({
  route: route.optional(),
  id: z.string().regex(/^[a-zA-Z0-9_@/#-]{1,160}$/),
  kind: z.enum(['map', 'agent', 'team', 'branch', 'plugin', 'review', 'retrieve', 'subflow', 'knowledgeAnswer']),
  offsetMs: ms,
  reused: z.literal(true).optional(),
  ...outcome,
})
const capacity = 100
export const runHistory = z.array(z.strictObject({
  app: key, requestId: key, revision: z.int().positive(), at: z.iso.datetime(),
  ...outcome,
  status: z.enum(['ok', 'failed', 'paused']),
  checkpoint: progressSchema.optional(),
  // A repeated step may emit both a wrapper and individual iterations.
  nodes: z.array(node).max(64),
})).max(capacity)
type Progress = z.infer<typeof progressSchema>
type Failure = { error: unknown; aborted: boolean }
type Row = z.infer<typeof node>
type History = z.infer<typeof runHistory>
export type RunLog = ReturnType<typeof beginRun>

function result(start: number, failure?: Failure) {
  const durationMs = Math.max(0, Math.round(performance.now() - start))
  if (!failure) return { durationMs, status: 'ok' as const }
  const parsed = failure.error instanceof AppError && code.safeParse(failure.error.code)
  const reason = failure.aborted ? 'ABORTED' : parsed && parsed.success ? parsed.data : 'RUNTIME_FAILED'
  return { durationMs, status: 'failed' as const, code: reason }
}

/** Start only after access checks. Each invocation owns its own spans, including parallel jobs. */
export function beginRun(app: string, revision: number, requestId: string) {
  const at = new Date().toISOString()
  const start = performance.now()
  const nodes: Row[] = []
  function enter(id: string, kind: Row['kind'], reused = false) {
    const now = performance.now()
    const offsetMs = Math.round(now - start)
    const row: Row = { id, kind, offsetMs, status: 'ok', durationMs: 0 }
    if (reused) row.reused = true
    nodes.push(row)
    return (failure?: Failure) => Object.assign(row, result(now, failure))
  }
  function append(history: History, checkpoint?: Progress, failure?: Failure, paused = false) {
    history.unshift({ app, revision, requestId, at, ...result(start, failure), nodes,
      ...(paused && { status: 'paused' as const }), ...(checkpoint && { checkpoint }) })
    if (history.length > capacity) history.length = capacity
  }
  return {
    enter,
    route: (id: string, value: StudioRoute) => {
      const row = nodes.findLast(step => step.id === id)
      if (row) row.route = value
    },
    commit: (history: History, failure?: Failure, checkpoint?: Progress) => append(history, checkpoint, failure),
    pause: (history: History, checkpoint: Progress) => append(history, checkpoint, undefined, true),
  }
}
