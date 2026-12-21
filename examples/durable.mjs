import assert from 'node:assert/strict'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'

// The store is shared only inside this process. Use postgresCheckpointStore across restarts.
const store = memoryCheckpointStore()
const owner = { tenant: 'shop', user: 'lin' }
const reviewer = { tenant: 'shop', user: 'manager' }
const runId = 'return-41'
const order = { id: 'A41', owner: 'lin', days: 3 }
const labels = new Map()

function open() {
  return durableWorkflow({
    name: 'return-label',
    version: '1',
    store,
    authorize: ({ owner }) => owner.tenant === 'shop' && owner.user === order.owner,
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
    .step('issue', async (quoted, { checkAccess, idempotencyKey }) => {
      await checkAccess()
      if (!labels.has(idempotencyKey))
        labels.set(idempotencyKey, { reference: 'LABEL-' + quoted.order })
      return labels.get(idempotencyKey)
    })
}

const pending = await open().start(runId, { order: 'A41' }, owner)
assert.equal(pending.status, 'pending')
console.log(pending)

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
