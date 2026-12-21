import assert from 'node:assert/strict'
import { AppError, textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { DagError, dag } from '@yuhangwu97/dsh-app-sdk/orchestration'

const principal = { tenant: 'shop', user: 'lin' }
const policy = textKnowledge([
  {
    tenant: 'shop',
    id: 'returns',
    revision: '1',
    text: 'Unopened items may be returned within 7 days.',
  },
])
const orders = [{ tenant: 'shop', user: 'lin', id: 'A41', deliveredDaysAgo: 3, unopened: true }]

// This graph prepares a support draft. It never authorizes a refund or writes to an order.
const support = dag({ concurrency: 2 })
  .node('order', [], ({ input, principal }) => {
    const row = orders.find(
      (o) => o.id === input.orderId && o.tenant === principal.tenant && o.user === principal.user,
    )
    if (!row) throw new AppError('DENIED')
    return { days: row.deliveredDaysAgo, unopened: row.unopened }
  })
  .node(
    'policy',
    [],
    async ({ principal, attempt }) => {
      if (attempt === 1) throw new AppError('TENANT_BUSY') // Simulated temporary read failure.
      const [doc] = await policy.search('returned', principal, 1)
      if (doc?.id !== 'returns' || doc.revision !== '1') throw new AppError('INSUFFICIENT_EVIDENCE')
      return doc
    },
    { retry: { idempotentRead: true, on: ['TENANT_BUSY'], maxAttempts: 2, delayMs: 10 } },
  )
  .node('remaining', ['order'], ({ deps }) => Math.max(0, 7 - deps.order.days))
  .node('draft', ['order', 'remaining', 'policy'], ({ deps }) => ({
    text:
      deps.order.unopened && deps.remaining > 0
        ? 'The order has ' + deps.remaining + ' days left in the return window.'
        : 'Please ask support for a manual review.',
    source: deps.policy.id + '@' + deps.policy.revision,
  }))

const { results, trace } = await support.run({ orderId: 'A41' }, principal)
assert.equal(results.remaining, 4)
assert.equal(trace.find((row) => row.name === 'policy').attempts, 2)
console.log(results.draft)
console.table(trace)

await assert.rejects(support.run({ orderId: 'A41' }, { ...principal, user: 'other' }), (error) => {
  assert.ok(error instanceof DagError)
  assert.equal(error.code, 'DENIED')
  assert.equal(error.trace.find((row) => row.name === 'draft').status, 'skipped')
  console.log(error.code)
  console.table(error.trace)
  return true
})
