import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { httpPlan, httpResponseEnvelopes, httpSteps, httpTargetId, type HttpPlan } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import {
  continuationCursor, continuationInput, continuationRequestId, continuationTargets, verifyContinuation, type Continuation,
} from './connector-continuation.js'
import { httpInput, type HttpBinding } from './connector-http.js'
import type { runHistory } from './runs.js'
import type { connectorWrites } from './connector-writes.js'

const limit = 5
const reason = z.enum(['query', 'approval', 'flow', 'input', 'receipt', 'output'])
export const historyReport = z.strictObject({
  basis: z.literal('query').optional(),
  status: z.enum(['passed', 'failed', 'no_history']),
  checked: z.int().min(0).max(limit), passed: z.int().min(0).max(limit),
  receipts: z.int().min(0).max(limit * 10 * 3 * 2),
  reason: reason.optional(),
})
export type HistoryReport = z.infer<typeof historyReport>

type Approval = {
  id: string; app: string; applicant: string; reviewer?: string; status: string
  signoffs?: { user: string }[]; sourceKey?: string
  flow?: { connector: string; count: number; references: string[]; signature?: string }
  execution?: Continuation
}
type Options = {
  tenant: string; id: string; app: string; plan: HttpPlan; baseline?: HttpPlan
  approvals: readonly Approval[]; writes: Pick<ReturnType<typeof connectorWrites>, 'history'>
  resolve(who: Principal, app: string): { row: HttpBinding; release: number }
  authorize(who: Principal, apps: string[], binding?: string): Promise<void>
  signal?: AbortSignal
}

// Keep older signatures valid across verified spelling-only wire changes.
// Plan validation proves the field still belongs to its original family.
// Joins, filters, owners, aliases and transforms remain part of the signature.
export function historySignature(plan: HttpPlan) {
  const steps = httpSteps(httpPlan.parse(plan)).map(({ retry, responsePath, ...step }) => ({
    ...step, outputs: step.outputs.map(({ contract, ...output }) => ({
      ...output, field: contract?.original ?? output.field,
    })),
    responsePath: httpResponseEnvelopes.some(path => path === responsePath) ? null : responsePath,
  }))
  return createHash('sha256').update(JSON.stringify(['connector-query-v1', steps])).digest('hex')
}

function ensure(value: unknown): asserts value {
  if (!value) throw Error()
}

// Journal outputs are projections, not wire payloads. Do not try to recreate
// an upstream response by inventing owner fields or inverting transforms.
function projected(text: string | undefined, row: HttpBinding, who: Principal, targetId?: string) {
  ensure(text)
  const value: Record<string, unknown> = JSON.parse(text)
  const { outputs, owner } = row.plan.request
  ensure(value && !Array.isArray(value) && Object.keys(value).length === outputs.length)
  for (const { alias, field, transform } of outputs) {
    ensure(Object.hasOwn(value, alias))
    const item = value[alias]
    if (transform === 'number') ensure(typeof item === 'number' && Number.isFinite(item))
    else if (transform === 'boolean') ensure(typeof item === 'boolean')
    else if (transform === 'keep' && typeof item !== 'string') {
      ensure(item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item))
    } else {
      ensure(typeof item === 'string' && item.length <= 2048)
      if (transform === 'trim') ensure(item === item.trim())
      if (transform === 'upper') ensure(item === item.toUpperCase())
      if (transform === 'lower') ensure(item === item.toLowerCase())
    }
    if (field === owner.id && (transform === 'keep' || transform === 'string')) {
      ensure(typeof item === 'string' || typeof item === 'number')
      ensure((targetId === undefined || targetId === String(item)) && row.policy.authorize(who, String(item)))
    }
  }
  return value
}

/** Read-only apps have no approved writes. Compare the structure of recent
 * successful runs pinned to this exact release; never invent any receipts. */
export function regressQueries(runs: z.infer<typeof runHistory>, main: HttpBinding, release: number,
  plan: HttpPlan): HistoryReport {
  const plugin = 'connector-' + main.id
  const history = runs.filter(r => r.app === main.apps[0] && r.revision === release && r.status === 'ok' &&
    r.nodes.length === 1 && r.nodes[0].plugin === plugin && r.nodes[0].http?.length).slice(0, limit)
  const steps = httpSteps(plan)
  const equal = historySignature(main.plan) === historySignature(plan)
  const passed = history.filter(r => equal && r.nodes[0].http?.length === steps.length &&
    r.nodes[0].http.every((step, index) => step.step === index + 1 && !step.failure && step.calls > 0 &&
      step.records > 0 && !step.alternate && !step.skippedErrors && !step.responseDrift && !step.omitted)).length
  const status = !history.length ? 'no_history' : passed === history.length ? 'passed' : 'failed'
  return { status, basis: 'query', checked: history.length, passed, receipts: 0,
    ...(status === 'failed' && { reason: 'query' }) }
}

/** Walk the latest completed and fully compensated approvals. No submit,
 * review, receipt lookup over HTTP or model calls are available here. */
export async function regressConnector(options: Options): Promise<HistoryReport> {
  const { tenant, id, app, plan, baseline, signal } = options
  const samples = options.approvals.filter(task => task.app === app && task.flow?.connector === id &&
    task.status === 'approved' && (task.execution?.phase === 'completed' || task.execution?.phase === 'compensated'))
    .slice(0, limit)
  const counts = { checked: 0, passed: 0, receipts: 0 }
  if (!samples.length) return { status: 'no_history', ...counts }
  let read: Awaited<ReturnType<Options['writes']['history']>> | undefined
  let failure: z.infer<typeof reason> = 'query'
  const seen = new Set<string>()
  try {
    const signature = historySignature(plan)
    const fallback = baseline && historySignature(baseline)
    for (const task of samples) {
      signal?.throwIfAborted()
      counts.checked++
      failure = 'query'
      const { execution, flow, reviewer, applicant } = task
      ensure(flow && (flow.signature ?? fallback) === signature)
      failure = 'approval'
      const who = { tenant, user: applicant }
      const signed = (task.signoffs ?? []).map(s => s.user)
      ensure(reviewer && execution && signed.length + 1 === (execution.levels ?? 1) &&
        new Set([...signed, reviewer, applicant]).size === signed.length + 2 && execution.items.length === flow.count)
      const resolve = (name: string) => options.resolve(who, name)
      const current = resolve(app).row
      ensure(current.id === id && current.policy.authorizeList(who))
      if (flow.references.length) ensure(flow.references.length === flow.count &&
        flow.references.every(ref => current.policy.authorize(who, ref)))
      failure = 'flow'
      verifyContinuation(execution, plan, resolve)
      const apps = new Set([app, ...continuationTargets(execution).map(pin => pin.app)])
      failure = 'approval'
      await options.authorize(who, [...apps], task.sourceKey)
      signal?.throwIfAborted()
      failure = 'receipt'
      read ??= await options.writes.history(tenant)
      // Start with the approved arguments and no outcomes. Let the actual
      // worker cursor choose every forward or reverse operation from proof.
      const replay = structuredClone(execution)
      const original = [execution, ...(execution.next ?? [])]
      const chain = [replay, ...(replay.next ?? [])]
      const outputs = chain.map(() => new Map<number, Record<string, unknown>>())
      for (const stage of chain) for (const item of stage.items) {
        delete item.result
        delete item.undo
      }
      for (;;) {
        signal?.throwIfAborted()
        failure = 'receipt'
        const step = continuationCursor(replay)
        if (step.index === undefined) {
          replay.phase = step.phase
          ensure(isDeepStrictEqual(replay, execution))
          break
        }
        const { stage, index, undo } = step
        const pin = undo ? chain[stage].compensate! : chain[stage].action
        const slot = undo ? 'undo' : 'result'
        const proof = original[stage].items[index][slot]
        ensure(proof && proof.status !== 'running' && !seen.has(proof.runId))
        const receipt = await read({
          user: applicant, reviewer, parent: task.id, runId: proof.runId, app: pin.app,
          requestId: continuationRequestId(who, task.id, stage, index, undo),
        })
        ensure(receipt.id === pin.connector && receipt.revision === pin.revision && receipt.release === pin.release &&
          receipt.status === proof.status && receipt.idempotencyKey && !seen.has(receipt.idempotencyKey))
        seen.add(proof.runId)
        seen.add(receipt.idempotencyKey)
        failure = 'input'
        const row = resolve(pin.app).row
        const input = undo || stage > 0
          ? continuationInput(pin, outputs[undo ? stage : stage - 1].get(index)!, who, resolve)
          : execution.items[index].input
        const parsed = httpInput(row, who, pin.app, input)
        ensure(isDeepStrictEqual(parsed, JSON.parse(receipt.input)))
        failure = 'output'
        if (proof.status === 'completed') {
          const output = projected(receipt.output, row, who, httpTargetId(row.plan, parsed))
          if (!undo) outputs[stage].set(index, output)
        }
        chain[stage].items[index][slot] = proof
        counts.receipts++
      }
      counts.passed++
    }
    signal?.throwIfAborted()
    return { status: 'passed', ...counts }
  } catch {
    signal?.throwIfAborted()
    return { status: 'failed', ...counts, reason: failure }
  }
}
