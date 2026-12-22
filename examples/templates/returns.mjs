import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'

// Keep request identity, permissions, current order state and receipts on the server.
// submit must check the original revision and record its idempotency key atomically.
export function returnFlow({ store, authorize, prepare, canReview, submit, readReceipt }) {
  return durableWorkflow({ name: 'returns', version: '1', store, authorize })
    .step('draft', prepare)
    .approval('confirm', (draft, review) =>
      review.reviewer.tenant === review.owner.tenant &&
      review.reviewer.user !== review.owner.user &&
      canReview(draft, review))
    .step('submit', async (draft, ctx) => {
      await ctx.checkAccess()
      return submit(draft, ctx)
    }, { reconcileOnError: true, readReceipt })
}

// Self-contained offline example. Replace both maps with persistent stores in production.
if (import.meta.main) {
  const action = process.argv[2] ?? 'pending'
  if (!['pending', 'approve', 'reject', 'lost-reply'].includes(action))
    throw Error('Use pending, approve, reject or lost-reply')
  const owner = { tenant: 'shop', user: 'customer' }
  const reviewer = { tenant: 'shop', user: 'manager' }
  const order = { id: 'A41', revision: '7', customer: owner.user, eligible: true }
  const store = memoryCheckpointStore()
  const receipts = new Map()
  const runId = 'return-A41'
  const open = () => returnFlow({
    store,
    authorize: ({ owner: who }) => who.tenant === 'shop' && who.user === order.customer,
    prepare: ({ id }) => {
      if (id !== order.id || !order.eligible) throw Error('Unavailable')
      return { id, revision: order.revision }
    },
    canReview: (draft, review) => review.reviewer.user === 'manager' && draft.id === order.id,
    submit(draft, { idempotencyKey: key }) {
      if (receipts.has(key)) return receipts.get(key).output
      if (!order.eligible || draft.id !== order.id || draft.revision !== order.revision) {
        receipts.set(key, { status: 'failed' })
        throw Error('Draft expired')
      }
      const output = { reference: 'RET-' + draft.id }
      receipts.set(key, { status: 'completed', output })
      order.eligible = false
      if (action === 'lost-reply') throw Error('Reply lost after commit')
      return output
    },
    readReceipt: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
  })
  let state = await open().start(runId, { id: order.id }, owner)
  if (action !== 'pending') {
    state = await open().review(runId, owner, {
      step: 'confirm', reviewer, decision: action === 'reject' ? 'reject' : 'approve',
    })
  }
  if (state.status === 'running' && state.step === 'submit') {
    // The original attempt has stopped. Only read its receipt, never resend the write.
    console.log(JSON.stringify(state))
    state = await open().reconcile(runId, owner, { step: state.step, attempt: state.attempt })
  }
  const result = state.status === 'completed' ? await open().result(runId, owner) : undefined
  console.log(JSON.stringify({ ...state, result, receipts: receipts.size }))
}
