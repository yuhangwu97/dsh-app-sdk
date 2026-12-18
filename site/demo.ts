import { AppError } from '../src/contracts/errors.js'
import { textKnowledge } from '../src/knowledge/adapters/memory.js'
import { dag, DagError, type DagTrace } from '../src/orchestration/dag.js'
import { setTimeout as delay } from './timers.js'

export type Scenario = 'standard' | 'expired' | 'retry' | 'denied'
export type FaultMode = 'none' | 'busy' | 'invalid'

export interface CustomDemoOptions {
  order?: 'A41' | 'B12'
  user?: string
  tenant?: string
  fault?: FaultMode
}

export interface BoundaryCheck {
  id: 'hostKey' | 'zodInput' | 'authorize' | 'outputPrune' | 'revision'
  status: 'pass' | 'blocked' | 'skipped'
  detail: string
}

export interface StepReceipt {
  step: 'policy' | 'delivery' | 'draft'
  tool: string
  status: DagTrace['status']
  attempts: number
  durationMs: number
  output: Record<string, unknown> | null
}

export interface DemoResult {
  trace: DagTrace[]
  order: string
  elapsed: number | null
  remaining: number | null
  source: string | null
  error: string | null
  principal: { tenant: string; user: string }
  windowDays: number
  revision: string | null
  passage: string | null
  fault: FaultMode
  totalDurationMs: number
  checks: BoundaryCheck[]
  receipts: StepReceipt[]
}

// All identities and records are synthetic. No model, credentials or server are involved.
const orders = [
  { tenant: 'shop', user: 'lin', id: 'A41', elapsed: 3 },
  { tenant: 'shop', user: 'lin', id: 'B12', elapsed: 9 },
]
const windowDays = 7
const policyText = `Returns are accepted within ${windowDays} days of delivery.`
const knowledge = textKnowledge([
  {
    tenant: 'shop',
    id: 'returns#p1',
    revision: '1',
    text: policyText,
  },
])

async function executeWorkflow(opts: {
  order: string
  tenant: string
  user: string
  fault: FaultMode
}): Promise<DemoResult> {
  const { order, tenant, user, fault } = opts
  const principal = { tenant, user: fault === 'invalid' ? '' : user }
  const startedAt = Date.now()
  let policyOutput: { source: string; revision: string; days: number; passage: string } | null = null
  let deliveryOutput: { order: string; elapsedDays: number; owner: string } | null = null
  let draftOutput: {
    eligible: boolean
    elapsed: number
    remaining: number
    source: string
  } | null = null

  const flow = dag({ concurrency: 2 })
    .node(
      'policy',
      [],
      async ({ attempt, principal: active, signal }) => {
        await delay(150, undefined, { signal })
        if (fault === 'busy' && attempt === 1) throw new AppError('TENANT_BUSY')
        const [passage] = await knowledge.search('returns', active, 1)
        if (passage?.revision !== '1') throw new AppError('INSUFFICIENT_EVIDENCE')
        policyOutput = {
          source: passage.id,
          revision: passage.revision,
          days: windowDays,
          passage: passage.text,
        }
        return { source: passage.id, days: windowDays, revision: passage.revision, passage: passage.text }
      },
      { retry: { idempotentRead: true, on: ['TENANT_BUSY'], maxAttempts: 2, delayMs: 120 } },
    )
    .node('delivery', [], async ({ principal: active, signal }) => {
      const row = orders.find(
        (o) => o.tenant === active.tenant && o.user === active.user && o.id === order,
      )
      if (!row) throw new AppError('DENIED')
      await delay(260, undefined, { signal })
      deliveryOutput = { order: row.id, elapsedDays: row.elapsed, owner: row.user }
      return row.elapsed
    })
    .node('draft', ['policy', 'delivery'], ({ deps: { policy, delivery } }) => {
      const remaining = Math.max(0, policy.days - delivery)
      draftOutput = {
        eligible: remaining > 0,
        elapsed: delivery,
        remaining,
        source: policy.source,
      }
      return {
        elapsed: delivery,
        remaining,
        source: policy.source,
        revision: policy.revision,
        passage: policy.passage,
      }
    })

  const buildMeta = (trace: DagTrace[], error: string | null): Pick<DemoResult, 'totalDurationMs' | 'checks' | 'receipts'> => {
    const byName = new Map(trace.map((step) => [step.name, step]))
    const policyStep = byName.get('policy')
    const deliveryStep = byName.get('delivery')
    const draftStep = byName.get('draft')

    const preRunReject =
      error === 'DENIED' &&
      policyStep?.status === 'skipped' &&
      deliveryStep?.status === 'skipped' &&
      draftStep?.status === 'skipped'

    const checks: BoundaryCheck[] = [
      {
        id: 'hostKey',
        status: 'pass',
        detail: '0 API keys in browser/worker · isolated execution',
      },
      {
        id: 'zodInput',
        status: error === 'INVALID_INPUT' || preRunReject ? 'blocked' : 'pass',
        detail:
          error === 'INVALID_INPUT' || preRunReject
            ? 'identity() rejected empty/malformed principal before graph start (0 nodes run)'
            : `identity({ tenant: "${tenant}", user: "${user}" }) strict validated`,
      },
      {
        id: 'authorize',
        status:
          error === 'DENIED' && !preRunReject
            ? 'blocked'
            : error === 'INVALID_INPUT' || preRunReject
              ? 'skipped'
              : 'pass',
        detail:
          error === 'DENIED' && !preRunReject
            ? `delivery aborted (DENIED) · policy ${policyStep?.status ?? 'cancelled'} · draft skipped`
            : error === 'INVALID_INPUT' || preRunReject
              ? 'skipped due to pre-run identity() rejection'
              : `tenant="${tenant}" user="${user}" matched order ${order}`,
      },
      {
        id: 'outputPrune',
        status: draftStep?.status === 'succeeded' ? 'pass' : 'blocked',
        detail:
          draftStep?.status === 'succeeded'
            ? `pruned response emitted · retry policy idempotentRead=${policyStep && policyStep.attempts > 1 ? `retried (${policyStep.attempts}/2)` : 'armed'}`
            : 'downstream draft skipped · zero unverified fields leaked',
      },
      {
        id: 'revision',
        status:
          policyOutput?.revision === '1'
            ? 'pass'
            : error === 'INSUFFICIENT_EVIDENCE'
              ? 'blocked'
              : 'skipped',
        detail:
          policyOutput?.revision === '1'
            ? `citation ${policyOutput.source} · revision v${policyOutput.revision} verified`
            : `policy node ${policyStep?.status ?? 'skipped'} · no unverified citation attached`,
      },
    ]

    const receipts: StepReceipt[] = [
      {
        step: 'policy',
        tool: 'knowledge.search("returns")',
        status: policyStep?.status ?? 'skipped',
        attempts: policyStep?.attempts ?? 0,
        durationMs: policyStep?.durationMs ?? 0,
        output: policyOutput,
      },
      {
        step: 'delivery',
        tool: `orders.lookup("${order}")`,
        status: deliveryStep?.status ?? 'skipped',
        attempts: deliveryStep?.attempts ?? 0,
        durationMs: deliveryStep?.durationMs ?? 0,
        output: deliveryOutput,
      },
      {
        step: 'draft',
        tool: 'rules.evaluateReturnWindow()',
        status: draftStep?.status ?? 'skipped',
        attempts: draftStep?.attempts ?? 0,
        durationMs: draftStep?.durationMs ?? 0,
        output: draftOutput,
      },
    ]

    return {
      totalDurationMs: Math.max(1, Date.now() - startedAt),
      checks,
      receipts,
    }
  }

  try {
    const { trace, results } = await flow.run(null, principal)
    return {
      trace,
      order,
      elapsed: results.draft.elapsed,
      remaining: results.draft.remaining,
      source: results.draft.source,
      error: null,
      principal,
      windowDays,
      revision: results.draft.revision,
      passage: results.draft.passage,
      fault,
      ...buildMeta(trace, null),
    }
  } catch (error) {
    if (!(error instanceof DagError)) throw error
    return {
      trace: error.trace,
      order,
      elapsed: null,
      remaining: null,
      source: null,
      error: error.code,
      principal,
      windowDays,
      revision: null,
      passage: null,
      fault,
      ...buildMeta(error.trace, error.code),
    }
  }
}

export async function runDemo(scenario: Scenario = 'standard'): Promise<DemoResult> {
  if (!['standard', 'expired', 'retry', 'denied'].includes(scenario)) throw new AppError('INVALID_INPUT')
  return executeWorkflow({
    order: scenario === 'expired' ? 'B12' : 'A41',
    tenant: 'shop',
    user: scenario === 'denied' ? 'other' : 'lin',
    fault: scenario === 'retry' ? 'busy' : 'none',
  })
}

export async function runCustomDemo(options: CustomDemoOptions = {}): Promise<DemoResult> {
  const order = options.order === 'B12' ? 'B12' : 'A41'
  const tenant = typeof options.tenant === 'string' && options.tenant ? options.tenant : 'shop'
  const user = typeof options.user === 'string' ? options.user : 'lin'
  const fault: FaultMode =
    options.fault === 'busy' || options.fault === 'invalid' ? options.fault : 'none'
  return executeWorkflow({ order, tenant, user, fault })
}

export { dag, textKnowledge }
