import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { httpPlan, type HttpPlan } from '../../connectors/http-plan.js'
import { AppError } from '../../contracts/errors.js'
import type { Principal } from '../../contracts/principal.js'
import { formFields, httpInput, type HttpBinding } from './connector-http.js'
import type { connectorWrites, WriteRequest, WriteView } from './connector-writes.js'

const after = httpPlan.shape.review.unwrap().shape.after.unwrap()
type After = z.infer<typeof after>
type Destination = Pick<After, 'app' | 'bindings'>
type Active = { row: HttpBinding; release: number }
type Resolve = (app: string) => Active
const pin = after.omit({ compensate: true }).extend({
  connector: z.string().max(64), revision: z.string().max(128), release: z.int().positive(),
  method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']), path: z.string().max(2048),
})
type Pin = z.infer<typeof pin>
const receipt = z.strictObject({ runId: z.uuid(), status: z.enum(['running', 'completed', 'failed']) })
export const continuation = z.strictObject({
  action: pin, compensate: pin.optional(),
  phase: z.enum(['ready', 'running', 'waiting_receipt', 'compensating', 'completed', 'failed', 'compensated', 'compensation_failed']),
  items: z.array(z.strictObject({
    input: z.string().max(2000), result: receipt.optional(), undo: receipt.optional(),
  })).min(1).max(10),
})
export type Continuation = z.infer<typeof continuation>

function invalid(): never { throw new AppError('INVALID_INPUT') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }

function destination(spec: Destination, source: HttpPlan, resolve: Resolve) {
  const { row, release } = resolve(spec.app)
  const { method, path } = row.plan.request
  const fields = formFields(row.plan)
  if (method === 'GET' || !row.plan.receiptPath ||
      fields.some(f => f.required && !spec.bindings.some(b => b.param === f.name)) ||
      spec.bindings.some(b => !fields.some(f => f.name === b.param) ||
        !source.request.outputs.some(o => o.alias === b.field))) invalid()
  return { app: spec.app, bindings: spec.bindings, connector: row.id, revision: row.revision, release, method, path }
}

export function destinations(source: HttpPlan, resolve: Resolve) {
  const spec = source.review?.after
  if (!spec) return
  const action = destination(spec, source, resolve)
  const compensate = spec.compensate && destination(spec.compensate, resolve(spec.app).row.plan, resolve)
  if (action.connector === compensate?.connector) invalid()
  return { action, ...(compensate && { compensate }) }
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
  return { ...targets, phase: 'ready', items }
}

export function verifyContinuation(execution: Continuation, source: HttpPlan, resolve: Resolve) {
  const targets = destinations(source, resolve)
  if (!targets || !isDeepStrictEqual(execution.action, targets.action) ||
      !isDeepStrictEqual(execution.compensate, targets.compensate)) conflict()
}

export function progress(execution: Continuation) {
  return { phase: execution.phase, app: execution.action.app, total: execution.items.length,
    completed: execution.items.filter(row => row.result?.status === 'completed').length,
    compensated: execution.items.filter(row => row.undo?.status === 'completed').length,
    ...(execution.compensate && { compensationApp: execution.compensate.app }) }
}

function cursor(execution: Continuation) {
  const failed = execution.items.findIndex(item => item.result?.status === 'failed')
  if (failed < 0) {
    const index = execution.items.findIndex(item => item.result?.status !== 'completed')
    if (index < 0) return { phase: 'completed' } as const
    const phase = execution.items[index].result ? 'waiting_receipt' : 'running'
    return { phase, index, undo: false } as const
  }
  if (!execution.compensate || !failed) return { phase: 'failed' } as const
  for (let index = failed - 1; index >= 0; index--) {
    const item = execution.items[index]
    if (item.undo?.status === 'failed') return { phase: 'compensation_failed' } as const
    if (item.undo?.status !== 'completed')
      return { phase: item.undo ? 'waiting_receipt' : 'compensating', index, undo: true } as const
  }
  return { phase: 'compensated' } as const
}

export function resumable(execution: Continuation) { return cursor(execution).index !== undefined }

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
  function requestId(index: number, undo: boolean) {
    return createHash('sha256').update(JSON.stringify(['studio-after-v1', who.tenant, id, index, undo])).digest('hex')
  }
  let current = original
  for (let remaining = current.items.length * 2; remaining > 0; remaining--) {
    const step = cursor(current)
    if (step.index === undefined) break
    const { index, undo } = step
    const target = undo ? current.compensate! : current.action
    const item = current.items[index]
    await guard()
    let input = item.input
    if (undo) {
      const done = await writes.status(who, current.action.app, requestId(index, false), guard)
      if (done.status !== 'completed' || done.runId !== item.result?.runId || !done.output) conflict()
      input = mapped(target, JSON.parse(done.output), who, resolve)
    }
    const request: WriteRequest = {
      app: target.app, user: who.user, requestId: requestId(index, undo), parent: id,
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
    next.items[index][undo ? 'undo' : 'result'] = { runId: order.runId, status: order.status }
    next.phase = cursor(next).phase
    version = await save(current, next)
    current = next
    if (order.status === 'running') break
  }
  return version
}
