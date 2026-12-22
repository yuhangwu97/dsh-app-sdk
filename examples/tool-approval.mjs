// Offline only. Replace the receipts map and synthetic sessions with durable business services.
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const action = process.argv[2] ?? 'approve'
if (!['auto', 'approve', 'reject', 'lost-reply'].includes(action))
  throw Error('Use auto, approve, reject or lost-reply')

const SMALL_LIMIT_CENTS = 5000
// 'auto' is below the threshold and executes directly; the others need a manager reviewer.
const amountCents = action === 'auto' ? 2000 : 20000
const receipts = new Map()
const order = { id: 'A41', customer: 'lin', revision: 7, amountCents, eligible: true }
const refund = tool({
  name: 'refund',
  description: 'Request a refund of the order at the specified revision',
  input: z.object({ id: z.string().min(1), revision: z.int().positive(), amountCents: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: (who, { id }) =>
    who.tenant === 'shop' && who.user === order.customer && id === order.id,
  approval: {
    // Conditional approval: at or below the limit the write executes directly with a
    // deterministic idempotency key; larger refunds pause for a separate reviewer.
    required: ({ amountCents }) => amountCents > SMALL_LIMIT_CENTS,
    summary: ({ id, revision, amountCents }) =>
      '确认退款申请 ' + id + '，订单版本 ' + revision + '，金额 ' + amountCents,
    reviewer: (who, { id }, review) =>
      who.tenant === 'shop' && who.user === 'manager' && who.user !== review.owner.user && id === order.id,
    // Alias of the top-level readReceipt; reconciles a lost reply against the receipt store.
    reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
  },
  async execute({ id, revision, amountCents }, { checkAccess, idempotencyKey }) {
    await checkAccess()
    // Real services must atomically check ownership, eligibility and revision,
    // perform the write and save its authoritative receipt under the same key.
    const existing = receipts.get(idempotencyKey)
    if (existing?.status === 'completed') return existing.output
    if (existing || id !== order.id || revision !== order.revision || amountCents !== order.amountCents || !order.eligible) {
      receipts.set(idempotencyKey, { status: 'failed' })
      throw Error('Order changed')
    }
    const output = { reference: 'RET-' + id }
    order.eligible = false
    receipts.set(idempotencyKey, { status: 'completed', output })
    if (action === 'lost-reply') throw Error('Response lost after commit')
    return output
  },
})

const store = memoryCheckpointStore()
const sessions = new Map([['customer-session', 'lin'], ['manager-session', 'manager']])
const app = await createApp({
  tenant: 'shop',
  authenticate(session) {
    const user = sessions.get(session)
    return user ? { tenant: 'shop', user } : null
  },
  model: { script: scripted({ tool: 'refund', args: { id: 'A41', revision: 7, amountCents } }, '已提交退款申请。') },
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
