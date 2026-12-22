import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { httpPlan, type HttpPlan } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { formFields, httpInput, type HttpBinding } from './connector-http.js'
import type { connectorWrites, WriteRequest, WriteView } from './connector-writes.js'

const after = httpPlan.shape.review.unwrap().shape.after.unwrap()
type After = z.infer<typeof after>
type Destination = Pick<After, 'app' | 'bindings'>
type Active = { row: HttpBinding; release: number }
type Resolve = (app: string) => Active
const pin = after.pick({ app: true, bindings: true }).extend({
  connector: z.string().max(64), revision: z.string().max(128), release: z.int().positive(),
  method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']), path: z.string().max(2048),
})
type Pin = z.infer<typeof pin>
const receipt = z.strictObject({ runId: z.uuid(), status: z.enum(['running', 'completed', 'failed']) })
const item = z.strictObject({ result: receipt.optional(), undo: receipt.optional() })
const stage = z.strictObject({ action: pin, compensate: pin.optional() })
export const continuation = stage.extend({
  next: z.array(stage.extend({ items: z.array(item).min(1).max(10) })).min(1).max(2).optional(),
  levels: after.shape.levels, autoResume: after.shape.autoResume,
  phase: z.enum(['ready', 'running', 'waiting_receipt', 'compensating', 'completed', 'failed', 'compensated',
    'partially_compensated', 'compensation_failed']),
  items: z.array(z.strictObject({ input: z.string().max(2000), ...item.shape })).min(1).max(10),
}).refine(run => !run.next?.some(step => step.items.length !== run.items.length))
export type Continuation = z.infer<typeof continuation>

function invalid(): never { throw new AppError('INVALID_INPUT') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }

function stages(execution: Continuation) {
  return [execution, ...(execution.next ?? [])]
}

export function continuationTargets(execution: Continuation) {
  return stages(execution).flatMap(s => s.compensate ? [s.action, s.compensate] : [s.action])
}

export function destinationApps(spec: After) {
  return [...new Set([spec, ...(spec.next ?? [])].flatMap(s => s.compensate ? [s.app, s.compensate.app] : [s.app]))]
}

// "keep" preserves a runtime scalar. The actual value still has to pass httpInput,
// including integer, path segment, owner and record permission checks.
function compatible(transform: HttpPlan['request']['outputs'][number]['transform'], type: string) {
  if (transform === 'keep') return true
  if (transform === 'number') return type === 'number' || type === 'integer'
  if (transform === 'boolean') return type === 'boolean'
  return type === 'string'
}

function destination(spec: Destination, source: HttpPlan, { row, release }: Active, typed: boolean) {
  const { method, path } = row.plan.request
  const fields = formFields(row.plan)
  if (method === 'GET' || !row.plan.receiptPath ||
      fields.some(f => f.required && !spec.bindings.some(b => b.param === f.name)) ||
      spec.bindings.some(b => {
        const input = fields.find(f => f.name === b.param)
        const output = source.request.outputs.find(o => o.alias === b.field)
        return !input || !output || (typed && !compatible(output.transform, input.type))
      })) invalid()
  return { app: spec.app, bindings: spec.bindings, connector: row.id, revision: row.revision, release, method, path }
}

export function destinations(source: HttpPlan, resolve: Resolve) {
  const spec = source.review?.after
  if (!spec) return
  let prior = source
  const [first, ...next] = [spec, ...(spec.next ?? [])].map(step => {
    const active = resolve(step.app)
    const action = destination(step, prior, active, !!spec.next)
    prior = active.row.plan
    const undo = step.compensate
    const compensate = undo && destination(undo, prior, resolve(undo.app), !!spec.next)
    if (action.connector === compensate?.connector) invalid()
    return { action, ...(compensate && { compensate }) }
  })
  return { ...first, ...(next.length > 0 && { next }),
    ...(spec.levels !== undefined && { levels: spec.levels }),
    ...(spec.autoResume !== undefined && { autoResume: spec.autoResume }) }
}

function mapped(target: Pin, record: Record<string, unknown>, who: Principal, resolve: Resolve) {
  const input = Object.fromEntries(target.bindings.map(({ param, field }) => {
    if (!Object.hasOwn(record, field)) invalid()
    return [param, record[field]]
  }))
  const args = httpInput(resolve(target.app).row, who, target.app, JSON.stringify(input))
  const text = JSON.stringify(args)
  if (text.length > 2000) invalid()
  return text
}

// Store only the exact mapped business arguments. Never capture a token, a raw
// upstream response or a mutable lookup whose result might change after approval.
export function prepareContinuation(plan: HttpPlan, rows: Record<string, unknown>[], who: Principal, resolve: Resolve): Continuation | undefined {
  const targets = destinations(plan, resolve)
  if (!targets || !rows.length) return
  if (rows.length > 10) throw new AppError('QUOTA_EXCEEDED')
  const items = rows.map(row => ({ input: mapped(targets.action, row, who, resolve) }))
  const { next, ...first } = targets
  return { ...first, ...(next && { next: next.map(pin => ({ ...pin, items: rows.map(() => ({})) })) }),
    phase: 'ready', items }
}

export function verifyContinuation(execution: Continuation, source: HttpPlan, resolve: Resolve) {
  const targets = destinations(source, resolve)
  const { phase, items, next, ...first } = execution
  const approved = { ...first, ...(next && { next: next.map(({ items, ...pin }) => pin) }) }
  if (!isDeepStrictEqual(approved, targets)) conflict()
}

export function progress(execution: Continuation) {
  const counts = stages(execution).map(({ action, compensate, items }) => ({
    app: action.app, total: items.length,
    completed: items.filter(row => row.result?.status === 'completed').length,
    compensated: items.filter(row => row.undo?.status === 'completed').length,
    ...(compensate && { compensationApp: compensate.app }),
  }))
  const sum = (key: 'completed' | 'compensated') => counts.reduce((n, stage) => n + stage[key], 0)
  return { phase: execution.phase, ...counts[0],
    ...(execution.next && { stages: counts, total: execution.items.length * counts.length,
      completed: sum('completed'), compensated: sum('compensated') }),
    ...(execution.levels !== undefined && { levels: execution.levels }),
    ...(execution.autoResume !== undefined && { autoResume: execution.autoResume }) }
}

function cursor(execution: Continuation) {
  // Stage-major order is deterministic across workers. Only a confirmed final
  // failure can start the reverse walk, never a timeout or an unknown receipt.
  const actions = stages(execution).flatMap(({ items, compensate }, stage) =>
    items.map((item, index) => ({ stage, index, item, compensate })))
  const pending = actions.findIndex(({ item }) => item.result?.status !== 'completed')
  if (pending < 0) return { phase: 'completed' } as const
  const step = actions[pending]
  if (step.item.result?.status !== 'failed') {
    const phase = step.item.result ? 'waiting_receipt' : 'running'
    return { phase, stage: step.stage, index: step.index, undo: false } as const
  }
  let undone = 0
  for (let i = pending - 1; i >= 0; i--) {
    const { stage, index, item, compensate } = actions[i]
    if (!compensate) continue
    if (item.undo?.status === 'failed') return { phase: 'compensation_failed' } as const
    if (item.undo?.status !== 'completed')
      return { phase: item.undo ? 'waiting_receipt' : 'compensating', stage, index, undo: true } as const
    undone++
  }
  return { phase: !undone ? 'failed' : undone < pending ? 'partially_compensated' : 'compensated' } as const
}

export function resumable(execution: Continuation) { return cursor(execution).index !== undefined }

// The read-only regression walker follows the same ordering and uses the
// same input mapping as the worker, without obtaining submit/review handles.
export { cursor as continuationCursor, mapped as continuationInput }

export function continuationRequestId(who: Principal, id: string, stage: number, index: number, undo: boolean) {
  // Stage zero must keep the exact v1 claim, including after a rolling upgrade.
  const key = stage === 0 ? ['studio-after-v1', who.tenant, id, index, undo]
    : ['studio-after-v2', who.tenant, id, stage, index, undo]
  return createHash('sha256').update(JSON.stringify(key)).digest('hex')
}

type Context = {
  id: string; who: Principal; actor: Principal; signal: AbortSignal
  writes: ReturnType<typeof connectorWrites>
  resolve: Resolve
  guard(): Promise<void>
  save(current: Continuation, next: Continuation): Promise<number>
}

// A child order is the durable dispatch claim. A lost parent CAS can only
// revisit the same child, including when recovering a compensation receipt.
export async function continueApproved(original: Continuation, version: number, context: Context) {
  const { id, who, actor, signal, writes, guard, resolve, save } = context
  let current = original
  for (let remaining = current.items.length * stages(current).length * 2; remaining > 0; remaining--) {
    const step = cursor(current)
    if (step.index === undefined) break
    const { stage, index, undo } = step
    const chain = stages(current)
    const target = undo ? chain[stage].compensate! : chain[stage].action
    const item = chain[stage].items[index]
    await guard()
    let input = current.items[index].input
    if (undo || stage > 0) {
      const from = undo ? stage : stage - 1
      const source = chain[from].action
      const done = await writes.status(who, source.app, continuationRequestId(who, id, from, index, false), guard)
      if (done.status !== 'completed' || done.parent !== id || done.runId !== chain[from].items[index].result?.runId ||
          done.id !== source.connector || done.revision !== source.revision || done.release !== source.release ||
          !done.output) conflict()
      input = mapped(target, JSON.parse(done.output), who, resolve)
    }
    const request: WriteRequest = {
      app: target.app, user: who.user, requestId: continuationRequestId(who, id, stage, index, undo), parent: id,
      id: target.connector, revision: target.revision, release: target.release, input,
    }
    let order: WriteView = await writes.submit(request, guard, signal)
    const prior = undo ? item.undo : item.result
    if (prior && prior.runId !== order.runId) conflict()
    if (order.status === 'pending_approval' || order.status === 'running') {
      const decision = order.status === 'running' && !order.canResume ? 'reconcile' : 'approve'
      try {
        order = await writes.review(actor, order.runId, decision, guard, signal, id)
      } catch (error) {
        // A timeout is never proof of failure. Read the SDK's local claim;
        // the next operator action will only reconcile a dispatched order.
        order = await writes.status(who, target.app, request.requestId, guard)
        if (order.status === 'pending_approval' || order.canResume) throw error
      }
    }
    if (order.status === 'rejected' || order.status === 'pending_approval') conflict()
    const next = structuredClone(current)
    stages(next)[stage].items[index][undo ? 'undo' : 'result'] = { runId: order.runId, status: order.status }
    next.phase = cursor(next).phase
    version = await save(current, next)
    current = next
    if (order.status === 'running') break
  }
  return version
}
