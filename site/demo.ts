import { AppError } from '../src/contracts/errors.js'
import { textKnowledge } from '../src/knowledge/adapters/memory.js'
import { dag, DagError, type DagTrace } from '../src/orchestration/dag.js'
import { setTimeout as delay } from './timers.js'

type Scenario = 'standard' | 'expired' | 'retry' | 'denied'
interface DemoResult {
  trace: DagTrace[]
  order: string
  elapsed: number | null
  remaining: number | null
  source: string | null
  error: string | null
}

// All identities and records are synthetic. No model, credentials or server are involved.
const orders = [
  { tenant: 'shop', user: 'lin', id: 'A41', elapsed: 3 },
  { tenant: 'shop', user: 'lin', id: 'B12', elapsed: 9 },
]
const windowDays = 7
const knowledge = textKnowledge([
  {
    tenant: 'shop',
    id: 'returns#p1',
    revision: '1',
    text: `Returns are accepted within ${windowDays} days of delivery.`,
  },
])

export async function runDemo(scenario: Scenario = 'standard'): Promise<DemoResult> {
  if (!['standard', 'expired', 'retry', 'denied'].includes(scenario)) throw new AppError('INVALID_INPUT')
  const order = scenario === 'expired' ? 'B12' : 'A41'
  const user = { tenant: 'shop', user: scenario === 'denied' ? 'other' : 'lin' }
  const flow = dag({ concurrency: 2 })
    .node(
      'policy',
      [],
      async ({ attempt, principal, signal }) => {
        await delay(150, undefined, { signal })
        if (scenario === 'retry' && attempt === 1) throw new AppError('TENANT_BUSY')
        const [passage] = await knowledge.search('returns', principal, 1)
        if (passage?.revision !== '1') throw new AppError('INSUFFICIENT_EVIDENCE')
        return { source: passage.id, days: windowDays }
      },
      { retry: { idempotentRead: true, on: ['TENANT_BUSY'], maxAttempts: 2, delayMs: 120 } },
    )
    .node('delivery', [], async ({ principal, signal }) => {
      const row = orders.find(
        (o) => o.tenant === principal.tenant && o.user === principal.user && o.id === order,
      )
      if (!row) throw new AppError('DENIED')
      await delay(260, undefined, { signal })
      return row.elapsed
    })
    .node('draft', ['policy', 'delivery'], ({ deps: { policy, delivery } }) => ({
      elapsed: delivery,
      remaining: Math.max(0, policy.days - delivery),
      source: policy.source,
    }))

  try {
    const { trace, results } = await flow.run(null, user)
    return { trace, order, ...results.draft, error: null }
  } catch (error) {
    if (!(error instanceof DagError)) throw error
    return { trace: error.trace, order, elapsed: null, remaining: null, source: null, error: error.code }
  }
}

export { dag, textKnowledge }
