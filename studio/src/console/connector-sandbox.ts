import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import {
  demoHttpOrigins, FinalHttpRefusal, httpPlan, httpSteps, httpTargetId, runHttpPlan, type HttpPlan, type HttpStepReport,
} from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import type { ReceiptConnectorContext } from '@yuhangwu97/dsh-app-sdk/internal/connectors/receipt-connector.js'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/orchestration/checkpoint.js'
import { continueApproved, destinationApps, prepareContinuation, progress, resumable } from './connector-continuation.js'
import { httpInput, type HttpBinding } from './connector-http.js'
import { connectorPolicy } from './connector-policy.js'
import { connectorWrites, type WriteRequest } from './connector-writes.js'

const app = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const command = z.strictObject({
  method: z.literal('httpSandbox'), tenant: app.optional(),
  plan: httpPlan, actions: z.array(z.strictObject({ app, plan: httpPlan })).min(1).max(6),
  readEnvelopes: z.array(httpPlan.shape.request.shape.responsePath).min(1).max(6).optional(),
  sample: z.record(z.string(), z.union([z.string().max(2048), z.number(), z.boolean()])).optional(),
})
type Command = z.infer<typeof command>
type After = NonNullable<NonNullable<HttpPlan['review']>['after']>
type Binding = Pick<After, 'app' | 'bindings'>
type Location = { app: string; stage: number }
type Target = Location & { index: number; operation: 'write' | 'compensate' }
type Event = Omit<Target, 'operation'> & {
  operation: Target['operation'] | 'receipt'; status: 'completed' | 'missing' | 'failed'
}
type Scenario = 'receipt' | 'failure'
type Report = ReturnType<typeof progress> & { scenario: Scenario; trace: Event[] }
type Row = Record<string, unknown>

// Fixed numeric identities exercise both integer and string identity parameters.
// Neither the authenticated tenant nor a configured origin ever enters the run.
const who = { tenant: '101', user: '102' }
const actor = { tenant: who.tenant, user: '103' }
const baseURL = demoHttpOrigins[0]
function invalid(): never { throw new AppError('INVALID_INPUT') }
function mismatch(): never { throw new AppError('INVALID_OUTPUT') }

// Synthesize just the declared scalar shape. The live mapper still validates
// every alias, conversion, owner, path segment and downstream argument.
function example(output: HttpPlan['request']['outputs'][number], n: number, destinations: Binding[],
  plans: Map<string, HttpPlan>) {
  if (output.transform === 'boolean') return true
  if (output.transform === 'number') return n
  if (output.transform !== 'keep') return String(n)
  const types = new Set(destinations.flatMap(({ app, bindings }) => {
    const inputs = bindings.filter(b => b.field === output.alias).map(b => b.param)
    return plans.get(app)!.request.params.filter(p => p.from === 'input' && inputs.includes(p.value!)).map(p => p.type)
  }))
  if (types.has('boolean')) return types.size === 1 ? true : '1'
  return types.size && !types.has('string') ? n : String(n)
}

// Synthetic scalar records never cross a service boundary. Object paths have
// already passed httpPlan validation and every nested object has no prototype.
function put(row: Row, path: string, value: unknown) {
  const parts = path.split('.')
  const last = parts.pop()!
  for (const part of parts) {
    const child = row[part] ??= Object.create(null)
    if (!child || typeof child !== 'object' || Array.isArray(child)) mismatch()
    row = child as Row
  }
  if (typeof row[last] === 'object') mismatch()
  row[last] ??= value
}

// Exercise the same GET graph and strict envelope recovery as a live run. The
// second pass has adaptation disabled, so a repaired copy must stand alone.
async function rehearseReads(data: Command, envelopes: string[], signal: AbortSignal) {
  const plan = structuredClone(data.plan)
  const steps = httpSteps(plan)
  if (steps.length !== envelopes.length) invalid()
  const input: Row = Object.create(null)
  const services = new Map<string, { baseURL: string; token: string }>()
  for (const s of steps) {
    if (s.service) services.set(s.service, { baseURL, token: '' })
    for (const p of s.params) if (p.from === 'input' && p.required)
      input[p.value!] = p.type === 'string' ? '1' : p.type === 'boolean' ? true : 1
  }
  const plans = new Map(data.actions.map(a => [a.app, a.plan]))
  const rounds: HttpStepReport[][] = []
  const repairs: { step: number; responsePath: string }[] = []
  for (const adapt of [true, false]) {
    const trace: HttpStepReport[] = []
    rounds.push(trace)
    try {
      const result = await runHttpPlan({ ...plan, autoRepairResponse: adapt }, input, {
        principal: who, baseURL, token: '', services, signal, trace,
        async checkAccess() { signal.throwIfAborted() }, authorize: () => true,
        demo({ index, operation, recordId }) {
          const { list, owner, outputs } = operation
          const condition = steps[index + 1]?.when
          const rules = condition ? [condition, ...(condition.extra ?? [])] : []
          const rows = (list ? [1, 2] : [1]).map(n => {
            const row: Row = Object.create(null)
            put(row, owner.tenant, who.tenant)
            put(row, owner.user, who.user)
            put(row, owner.id, recordId ?? String(10 * (index + 1) + n))
            for (const field of outputs) {
              const rule = rules.find(r => r.field === field.alias)
              let value = example(field, n, index === steps.length - 1 ? [data.plan.review!.after!] : [], plans)
              if (rule && (field.transform === 'keep' || typeof value === 'string')) {
                if (rule.op === 'eq' || rule.op === 'contains') value = rule.value
                else if (rule.op === 'ne') value = rule.value === '1' ? '2' : '1'
                else if (Number.isFinite(Number(rule.value))) value = String(Number(rule.value) + (rule.op === 'gt' ? 1 : rule.op === 'lt' ? -1 : 0))
              }
              put(row, field.field, value)
            }
            return row
          })
          const payload = list ? rows : rows[0]
          if (!envelopes[index]) return payload
          const raw: Row = Object.create(null)
          put(raw, envelopes[index], payload)
          return raw
        },
      })
      const sample = Array.isArray(result) ? result[0] : result
      if (!sample || trace.length !== steps.length || trace.some(t => !t.records || t.alternate)) return { rounds, repairs }
      for (const step of trace) if (step.responseRepair) {
        repairs.push({ step: step.step, responsePath: step.responseRepair })
        steps[step.step - 1].responsePath = step.responseRepair
      }
      if (!repairs.length || !adapt) return { rounds, repairs, sample }
    } catch (error) {
      return { rounds, repairs, code: error instanceof AppError ? error.code : 'RUNTIME_FAILED' }
    }
  }
  return { rounds, repairs }
}

function response(plan: HttpPlan, id: string, ctx: ReceiptConnectorContext, refuse: boolean,
  field: (output: HttpPlan['request']['outputs'][number]) => unknown) {
  const { request: { owner, outputs, responsePath } } = plan
  const raw: Row = Object.assign(Object.create(null), {
    runId: ctx.runId, idempotencyKey: ctx.idempotencyKey, status: refuse ? 'failed_final' : 'completed',
  })
  const assign = (path: string, value: unknown) => put(raw, [responsePath, path].filter(Boolean).join('.'), value)
  assign(owner.tenant, who.tenant)
  assign(owner.user, who.user)
  assign(owner.id, id)
  if (!refuse) for (const output of outputs) assign(output.field, field(output))
  return raw
}

async function simulate(scenario: Scenario, spec: After, { plan, actions, sample }: Command,
  signal: AbortSignal, locate: (target: Location) => void) {
  const stages = [spec, ...(spec.next ?? [])]
  const plans = new Map(actions.map(a => [a.app, a.plan]))
  const policy = connectorPolicy(who.tenant, { mode: 'self' }, [{ id: who.user, role: 'member' }])
  const guard = async () => signal.throwIfAborted()
  function resolve(app: string) {
    const action = plans.get(app) ?? invalid()
    const row: HttpBinding = { id: app, name: app, apps: [app], revision: 'sandbox', plan: action,
      policy, baseURL, token: '' }
    return { row, release: 1 }
  }

  // An independent expectation checks the actual runtime's order. A context
  // may dispatch only once per key and may only look up its own saved receipt.
  const targets: Target[] = stages.flatMap(({ app }, i) =>
    [1, 2].map(index => ({ app, stage: i + 1, index, operation: 'write' as const })))
  const failure = scenario === 'failure' ? targets.at(-1) : undefined
  const total = targets.length
  if (failure) for (const target of targets.slice(0, -1).reverse()) {
    const undo = stages[target.stage - 1].compensate
    if (undo) targets.push({ ...target, app: undo.app, operation: 'compensate' })
  }
  const trace: Event[] = []
  const receipts = new Map<string, Row>()
  let cursor = 0
  let fault: unknown
  const next = () => {
    const target = targets[cursor] ?? mismatch()
    locate({ app: target.app, stage: target.stage })
    return target
  }
  async function send(req: WriteRequest, ctx: ReceiptConnectorContext, lookup: boolean) {
    const target = next()
    const { stage, index, operation } = target
    const { runId, idempotencyKey } = ctx
    const { row } = resolve(req.app)
    const values = httpInput(row, who, req.app, req.input)
    const event = { ...target, operation: lookup ? 'receipt' as const : operation }
    const downstream: Binding[] = []
    if (operation === 'write') {
      const undo = stages[stage - 1].compensate
      if (undo) downstream.push(undo)
      if (stages[stage]) downstream.push(stages[stage])
    }
    try {
      if (req.app !== target.app || lookup !== receipts.has(idempotencyKey)) mismatch()
      const result = await runHttpPlan(row.plan, values, {
        principal: who, signal: ctx.signal, checkAccess: ctx.checkAccess, authorize: id => policy.authorize(who, id),
        baseURL, token: '', write: { runId, idempotencyKey, lookup },
        demo(call) {
          if (lookup) {
            if (call.step !== 'receipt' || call.method !== 'GET' || !call.path.split('/').includes(idempotencyKey)) mismatch()
            return receipts.get(idempotencyKey)
          }
          if (call.step !== 'request' || call.method === 'GET') mismatch()
          const n = 100 * stage + index
          const proof = response(row.plan, httpTargetId(row.plan, values) ?? String(n), ctx, target === failure,
            output => example(output, n, downstream, plans))
          receipts.set(idempotencyKey, proof)
          return proof
        },
      })
      // Drop one response at each stage, after the mock accepted the request.
      // Reconciliation must use the original key, including on a compensation.
      if (!lookup && index === 1 && (scenario === 'receipt' || operation === 'compensate')) {
        trace.push({ ...event, status: 'missing' })
        return null
      }
      if (target === failure) mismatch()
      trace.push({ ...event, status: 'completed' })
      cursor++
      return { runId, idempotencyKey, output: JSON.stringify(result) }
    } catch (error) {
      if (!(error instanceof FinalHttpRefusal) || target !== failure) {
        fault = error
        throw error
      }
      trace.push({ ...event, status: 'failed' })
      cursor++
      return { runId, idempotencyKey, failed: true as const }
    }
  }

  const writes = connectorWrites({
    tenant: who.tenant, store: memoryCheckpointStore(),
    async check(req) {
      const { row, release } = resolve(req.app)
      if (req.user !== who.user || req.id !== row.id || req.release !== release ||
          req.revision !== row.revision || req.parent !== scenario) invalid()
      httpInput(row, who, req.app, req.input)
    },
    dispatch: (req, ctx) => send(req, ctx, false),
    lookup: (req, ctx) => send(req, ctx, true),
  })
  next()
  const rows = [1, 2].map(n => n === 1 && sample ? sample :
    Object.fromEntries(plan.request.outputs.map(o => [o.alias, example(o, n, [spec], plans)])))
  let execution = prepareContinuation(plan, rows, who, resolve) ?? invalid()
  let version = 1
  while (resumable(execution)) {
    const before = trace.length
    await continueApproved(execution, version, {
      id: scenario, who, actor, signal, guard, writes, resolve,
      async save(current, updated) {
        if (current !== execution) mismatch()
        execution = updated
        if (cursor < targets.length) next()
        return ++version
      },
    })
    if (fault) throw fault
    if (trace.length === before || trace.length > 2 * targets.length) mismatch()
  }
  const report = progress(execution)
  const undos = targets.length - total
  if (cursor !== targets.length || report.total !== total || report.completed !== total - Number(!!failure) ||
      report.compensated !== undos || report.phase !== (!failure ? 'completed' : !undos ? 'failed' :
        undos === total - 1 ? 'compensated' : 'partially_compensated')) mismatch()
  return { scenario, ...report, trace }
}

/** Request-local contract rehearsal. Never reads live state or accepts service bindings. */
export async function httpSandbox(input: unknown) {
  const runs: Report[] = []
  let at: Location | undefined
  let reads: { rounds: HttpStepReport[][]; repairs: { step: number; responsePath: string }[]; verified: boolean } | undefined
  try {
    const data = command.parse(input)
    const { plan, actions, sample } = data
    const spec = plan.review?.after ?? invalid()
    const required = destinationApps(spec)
    if (required.length !== actions.length || required.some(app => !actions.some(a => a.app === app)) ||
        (sample && Object.keys(sample).some(key => !plan.request.outputs.some(o => o.alias === key)))) invalid()
    for (const [i, stage] of [spec, ...(spec.next ?? [])].entries()) {
      for (const target of [stage, stage.compensate]) if (target) {
        at = { stage: i + 1, app: target.app }
        if (actions.find(a => a.app === target.app)!.plan.request.method === 'GET') invalid()
      }
    }
    const signal = AbortSignal.timeout(5000)
    if (data.readEnvelopes) {
      const { rounds, repairs, sample: projected } = await rehearseReads(data, data.readEnvelopes, signal)
      reads = { rounds, repairs, verified: !!projected }
      if (projected && !sample) data.sample = projected as NonNullable<Command['sample']>
    }
    for (const scenario of ['receipt', 'failure'] as const)
      runs.push(await simulate(scenario, spec, data, signal, target => { at = target }))
    return { sandbox: true, ok: true, reads, runs }
  } catch (error) {
    const code = error instanceof AppError ? error.code : error instanceof z.ZodError ? 'INVALID_INPUT' : 'RUNTIME_FAILED'
    return { sandbox: true, ok: false, code, ...at, reads, runs }
  }
}
