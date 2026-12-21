import { memoryCheckpointStore, workflow } from '@yuhangwu97/dsh-app-sdk'
import { approvalCheckpoint } from '@yuhangwu97/dsh-app-sdk/orchestration'

// In production, obtain both principals from the authenticated host and use a durable store.
const owner = { tenant: 'shop', user: 'lin' }
const reviewer = { tenant: 'shop', user: 'lead' }
const store = memoryCheckpointStore()
const buildDraft = workflow().step(({ id, quantity }) => ({ orderId: id, quantity }))
const makeGate = () =>
  approvalCheckpoint({
    name: 'return-request',
    version: 'v1',
    store,
    authorize: ({ reviewer, owner, state }) =>
      reviewer.user === 'lead' && reviewer.user !== owner.user && state.quantity === 1,
    execute: (draft, { idempotencyKey }) => ({
      label: 'Ready for processing',
      orderId: draft.orderId,
      reference: idempotencyKey,
    }),
  })

const runId = 'demo-41'
const draft = await buildDraft.run({ id: 'A41', quantity: 1 }, owner)
console.log(await makeGate().pause(runId, draft, owner))

// A later request creates a new gate over the same store.
const gate = makeGate()
console.log(await gate.resume(runId, owner, { reviewer, decision: 'approve' }))
console.log(await gate.status(runId, owner))
