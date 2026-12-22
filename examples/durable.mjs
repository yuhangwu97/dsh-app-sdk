import assert from 'node:assert/strict'
import { memoryCheckpointStore, workflow } from '@yuhangwu97/dsh-app-sdk'

// The store is shared only inside this process. Use postgresCheckpointStore across restarts.
const store = memoryCheckpointStore()
const owner = { tenant: 'shop', user: 'lin' }
const reviewer = { tenant: 'shop', user: 'manager' }
const order = { id: 'A41', owner: 'lin', days: 3 }
const labels = new Map()

// `workflow({ durable })` keeps the fluent step/approval/parallel/branch API and adds
// persistence, approval gates and receipt reconciliation. approval and reconciliation
// never retry automatically: the operator reviews, retries or settles explicitly.
function open() {
  return workflow({
    durable: {
      name: 'return-label',
      version: '1',
      store,
      authorize: ({ owner }) => owner.tenant === 'shop' && owner.user === order.owner,
    },
  })
    .step('prepare', (request) => {
      if (request.order !== order.id || order.days > 7) throw Error('Order is ineligible')
      return { order: order.id, carrier: 'local' }
    })
    .approval(
      'release',
      (draft, { owner, reviewer }) =>
        reviewer.user === 'manager' && reviewer.user !== owner.user && draft.order === order.id,
    )
    .step(
      'quote',
      (draft, { attempt }) => {
        if (attempt === 1) throw Error('Temporary carrier outage')
        return { ...draft, cost: 4 }
      },
      { idempotent: true },
    )
    .step(
      'issue',
      async (quoted, { checkAccess, idempotencyKey }) => {
        await checkAccess()
        if (!labels.has(idempotencyKey))
          labels.set(idempotencyKey, { reference: 'LABEL-' + quoted.order })
        return labels.get(idempotencyKey)
      },
      { idempotent: true },
    )
}

// `.run()` generates the run id and stops at the first approval gate.
const pending = await open().run({ order: 'A41' }, owner)
assert.equal(pending.status, 'pending')
assert.equal(pending.step, 'release')
console.log(pending)
const runId = pending.runId

const failed = await open().review(runId, owner, {
  step: 'release',
  reviewer,
  decision: 'approve',
})
assert.equal(failed.status, 'failed')
assert.equal(failed.retryable, true)
assert.deepEqual(await open().resume(runId, owner), failed)
console.log(failed)

// An operator explicitly selects the failed attempt. Never loop over retry().
const completed = await open().retry(runId, owner, { step: failed.step, attempt: failed.attempt })
assert.equal(completed.status, 'completed')
assert.equal(labels.size, 1)
console.log(completed, await open().result(runId, owner))

// A lost response leaves the write claimed as `running` until an explicit reconcile
// confirms the downstream receipt. Here the label was issued before the worker stopped.
const lost = new AbortController()
const receipts = new Map()
const recover = () =>
  workflow({
    durable: {
      name: 'return-recover',
      version: '1',
      store,
      authorize: ({ owner }) => owner.tenant === 'shop' && owner.user === order.owner,
    },
  }).step(
    'issue',
    async (_, ctx) => {
      await ctx.checkAccess()
      if (!receipts.has(ctx.idempotencyKey)) receipts.set(ctx.idempotencyKey, 'LABEL-A41')
      lost.abort()
      return receipts.get(ctx.idempotencyKey)
    },
    {
      idempotent: true,
      reconcileOnError: true,
      readReceipt: (ctx) =>
        receipts.has(ctx.idempotencyKey)
          ? { status: 'completed', output: receipts.get(ctx.idempotencyKey) }
          : null,
    },
  )
const recoverId = 'return-42'
await assert.rejects(
  recover().start(recoverId, { order: 'A41' }, owner, lost.signal),
  { name: 'AbortError' },
)
assert.equal((await recover().status(recoverId, owner)).status, 'running')
const settled = await recover().reconcile(recoverId, owner, { step: 'issue', attempt: 1 })
assert.equal(settled.status, 'completed')
console.log(settled, await recover().result(recoverId, owner))
