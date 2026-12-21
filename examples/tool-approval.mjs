// Offline only. Replace both maps and the synthetic sessions with durable business services.
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const action = process.argv[2] ?? 'approve'
if (!['approve', 'reject', 'lost-reply'].includes(action))
  throw Error('Use approve, reject or lost-reply')

const receipts = new Map()
const order = { id: 'A41', customer: 'lin', revision: 7, eligible: true }
const refund = tool({
  name: 'refund',
  description: 'Request a refund of the order at the specified revision',
  input: z.object({ id: z.string().min(1), revision: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: (who, { id }) =>
    who.tenant === 'shop' && who.user === order.customer && id === order.id,
  approval: {
    required: true,
    message: ({ id, revision }) => '确认退款申请 ' + id + '，订单版本 ' + revision,
    reviewer: (who, { id }) =>
      who.tenant === 'shop' && who.user === 'manager' && id === order.id,
  },
  async execute({ id, revision }, { checkAccess, idempotencyKey }) {
    await checkAccess()
    // Real services must atomically check ownership, eligibility and revision,
    // perform the write and save its authoritative receipt under the same key.
    const existing = receipts.get(idempotencyKey)
    if (existing?.status === 'completed') return existing.output
    if (existing || id !== order.id || revision !== order.revision || !order.eligible) {
      receipts.set(idempotencyKey, { status: 'failed' })
      throw Error('Order changed')
    }
    const output = { reference: 'RET-' + id }
    order.eligible = false
    receipts.set(idempotencyKey, { status: 'completed', output })
    if (action === 'lost-reply') throw Error('Response lost after commit')
    return output
  },
  readReceipt: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
})

const store = memoryCheckpointStore()
const sessions = new Map([['customer-session', 'lin'], ['manager-session', 'manager']])
const app = await createApp({
  tenant: 'shop',
  authenticate(session) {
    const user = sessions.get(session)
    return user ? { tenant: 'shop', user } : null
  },
  model: { script: scripted({ tool: 'refund', args: { id: 'A41', revision: 7 } }) },
  tools: [refund],
  approvals: { name: 'returns', version: '1', store },
})

const result = await app.run('customer-session', '请申请订单 A41 退款')
console.log(result)
if (result.status === 'pending_approval') {
  // In production the manager decides separately after seeing the trusted summary.
  const review = await app.resume('manager-session', result.runId, {
    decision: action === 'reject' ? 'reject' : 'approve',
  })
  console.log(review)
  if (review.status === 'running') {
    // The previous attempt has stopped. Reconcile the original receipt without resubmitting.
    console.log(await app.resume('manager-session', result.runId, { decision: 'reconcile' }))
  }
}
