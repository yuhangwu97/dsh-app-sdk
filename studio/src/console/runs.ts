import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { progressSchema } from './recovery.js'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { httpResponseEnvelopes, type HttpStepReport } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import { receipt } from './cost.js'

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
const model = receipt.pick({ provider: true, model: true, demo: true, usage: true, estimate: true, routeReason: true })
const httpStep = z.int().min(1).max(6)
const httpSteps = z.array(z.strictObject({
  step: httpStep, dependsOn: z.array(httpStep).max(5).optional(),
  calls: z.int().min(0).max(24), filtered: z.int().nonnegative(), alternate: z.int().nonnegative(),
  records: z.int().nonnegative(), omitted: z.int().nonnegative().optional(),
  skippedErrors: z.int().nonnegative().optional(), elapsedMs: ms.optional(), failed: z.literal(true).optional(),
  retries: z.int().min(1).max(24).optional(), httpStatus: z.int().min(100).max(599).optional(),
  failure: z.enum(['http', 'request', 'response', 'transport']).optional(),
  responseRepair: z.enum(httpResponseEnvelopes).optional(),
  responseDrift: z.literal('unverified').optional(),
})).min(1).max(6)

// The connector fills the trace *after* dispatch. Snapshot it at commit and
// keep counters and closed diagnostics only. Probe hints stay transient.
function httpSummary(trace?: HttpStepReport[]) {
  if (!trace?.length) return
  const summary = httpSteps.safeParse(trace.map(({ step, dependsOn, calls, filtered, alternate,
    records, omitted, skippedErrors, elapsedMs, failed, retries, httpStatus, failure, responseRepair, responseDrift }) =>
    ({ step, dependsOn, calls, filtered, alternate, records, omitted, skippedErrors, elapsedMs, failed,
      retries, httpStatus, failure, responseRepair, responseDrift })))
  return summary.success ? summary.data : undefined
}
const node = z.strictObject({
  route: route.optional(),
  id: z.string().regex(/^[a-zA-Z0-9_@/#-]{1,160}$/),
  kind: z.enum(['map', 'agent', 'team', 'branch', 'plugin', 'review', 'retrieve', 'subflow', 'knowledgeAnswer']),
  offsetMs: ms,
  reused: z.literal(true).optional(),
  plugin: key.optional(),
  model: model.optional(),
  http: httpSteps.optional(),
  ...outcome,
})
const capacity = 100
export const runHistory = z.array(z.strictObject({
  app: key, requestId: key, revision: z.int().positive(), at: z.iso.datetime(),
  traceId: z.uuid().optional(),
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
type Receipt = z.infer<typeof receipt>
type StepBinding = { id?: string; kind: string; plugin?: string; lookup?: string }
export type RunLog = ReturnType<typeof beginRun>

function result(start: number, failure?: Failure) {
  const durationMs = Math.max(0, Math.round(performance.now() - start))
  if (!failure) return { durationMs, status: 'ok' as const }
  const parsed = failure.error instanceof AppError && code.safeParse(failure.error.code)
  const reason = failure.aborted ? 'ABORTED' : parsed && parsed.success ? parsed.data : 'RUNTIME_FAILED'
  return { durationMs, status: 'failed' as const, code: reason }
}

export function pluginBindings(steps: readonly StepBinding[] = []) {
  const plugins = new Map<string, string>()
  steps.forEach((step, index) => {
    const id = step.id ?? 'step-' + (index + 1)
    if (step.kind === 'plugin' && step.plugin) plugins.set(id, step.plugin)
    if (step.kind === 'knowledgeAnswer' && step.lookup) plugins.set(id + '@lookup', step.lookup)
  })
  return plugins
}

export function modelSpans(nodes: readonly Row[]) {
  const agents = new Set(nodes.filter(row => row.kind === 'agent').map(row => row.id))
  // Repeated agents have a wrapper and at least one iteration. A resumed
  // knowledge answer can reuse the parent effect without entering @model.
  return nodes.filter(({ id, kind }) => kind === 'agent' ? !agents.has(id + '#1')
    : kind === 'knowledgeAnswer' && !agents.has(id + '@model'))
}

function observedModels(nodes: readonly Row[], records: readonly Receipt[], app: string, revision: number, requestId: string) {
  const receipts = new Map<string, Receipt | undefined>()
  for (const row of records) {
    if (row.app === app && row.revision === revision && row.requestId === requestId)
      receipts.set(row.nodeId, receipts.has(row.nodeId) ? undefined : row)
  }
  const byId = new Map<string, Row | undefined>()
  for (const row of nodes) byId.set(row.id, byId.has(row.id) ? undefined : row)
  const models = new Map<Row, z.infer<typeof model>>()
  for (const row of modelSpans(nodes)) {
    if (row.kind !== 'agent' || row.reused || row.status !== 'ok' || byId.get(row.id) !== row) continue
    let id = row.id
    if (id.endsWith('@model')) {
      id = id.slice(0, -'@model'.length)
      const parent = byId.get(id)
      if (parent?.kind !== 'knowledgeAnswer' || parent.reused || parent.status !== 'ok') continue
    }
    const source = receipts.get(id)
    if (!source) continue
    const { provider, model: name, demo, usage, estimate, routeReason } = source
    const parsed = model.safeParse({ provider, model: name, demo, usage, estimate, ...(routeReason && { routeReason }) })
    if (parsed.success) models.set(row, parsed.data)
  }
  return models
}

/** Start only after access checks. Each invocation owns its own spans, including parallel jobs. */
export function beginRun(app: string, revision: number, requestId: string,
  records?: readonly Receipt[], steps?: readonly StepBinding[]) {
  const restoredCount = records?.length ?? 0
  const traceId = randomUUID()
  const at = new Date().toISOString()
  const start = performance.now()
  const nodes: Row[] = []
  const reports = new Map<Row, HttpStepReport[]>()
  const plugins = pluginBindings(steps)
  function enter(id: string, kind: Row['kind'], reused = false) {
    const now = performance.now()
    const offsetMs = Math.round(now - start)
    const row: Row = { id, kind, offsetMs, status: 'ok', durationMs: 0 }
    if (reused) row.reused = true
    nodes.push(row)
    return (failure?: Failure) => Object.assign(row, result(now, failure))
  }
  function append(history: History, checkpoint?: Progress, failure?: Failure, paused = false) {
    // Skip receipts restored by recovery. Use fresh rows for each write
    // attempt so a rejected success write cannot enrich a later failure row.
    const complete = !failure && !paused && (!checkpoint || checkpoint.status === 'complete')
    const models = complete && records && records.length > restoredCount
      ? observedModels(nodes, records.slice(restoredCount), app, revision, requestId) : undefined
    const observed = nodes.map(row => {
      const plugin = row.kind === 'plugin' && !row.reused ? plugins.get(row.id) : undefined
      const model = models?.get(row)
      const http = httpSummary(reports.get(row))
      return { ...row, ...(plugin && { plugin }), ...(model && { model }), ...(http && { http }) }
    })
    history.unshift({ app, revision, requestId, traceId, at, ...result(start, failure), nodes: observed,
      ...(paused && { status: 'paused' as const }), ...(checkpoint && { checkpoint }) })
    if (history.length > capacity) history.length = capacity
  }
  return {
    enter,
    http: (nodeId: string, trace: HttpStepReport[]) => {
      const row = nodes.findLast(step => step.id === nodeId && step.kind === 'plugin' && !step.reused)
      if (row) reports.set(row, trace)
    },
    route: (id: string, value: StudioRoute) => {
      const row = nodes.findLast(step => step.id === id)
      if (row) row.route = value
    },
    commit: (history: History, failure?: Failure, checkpoint?: Progress) => append(history, checkpoint, failure),
    pause: (history: History, checkpoint: Progress) => append(history, checkpoint, undefined, true),
  }
}
