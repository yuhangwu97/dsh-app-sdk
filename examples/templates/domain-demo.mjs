// The local model, sessions, automatic review and in-memory service are only loaded by the demo.
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'
import fixture from './fixture.json' with { type: 'json' }

export function createDemo() {
  const { title, reviewer, query, key, action, request, reference } = fixture
  const row = { ...key, ...fixture.record }
  const proposed = action === 'requestPurchase' ? request : { ...request, revision: row.revision }
  const receipts = new Map()
  const tenant = 'demo'
  const users = new Map([['employee-session', 'lin'], ['reviewer-session', reviewer]])
  const owner = who => who.tenant === tenant && who.user === 'lin'
  const matches = (input, fields) => Object.entries(fields).every(([k, v]) => input[k] === v)
  const canRead = (who, input) => owner(who) && matches(input, key)
  const canApply = (who, input) => owner(who) && matches(input, proposed)
  const mutations = {
    requestLeave: () => debit('availableDays', request.days),
    submitExpense: () => debit('availableCents', request.amountCents),
    reserveStock: () => debit('available', request.quantity),
    requestReturn: () => { row.status = '退货申请已受理' },
    assignTicket: () => { row.status = '已指派 ' + request.assigneeId },
    requestPurchase: () => {
      if (row.totalCents > request.maxTotalCents) throw Error('Quote exceeds limit')
      row.status = '采购申请已受理'
    },
  }
  function debit(field, amount) {
    if (row[field] < amount) throw Error('Insufficient balance')
    row[field] -= amount
  }
  const plan = [{ tool: query, args: key }, { tool: action, args: proposed }]
  return {
    app: {
      tenant, storage: memoryCheckpointStore(),
      authenticate: session => users.has(session) ? { tenant, user: users.get(session) } : null,
      model: { script: (_, index) => plan[index] ?? '查询完成' },
    },
    connector: {
      [query]: { authorize: canRead, read: () => {
        console.log(query, row)
        return { ...row }
      } },
      [action]: {
        authorize: canApply,
        reviewer: (who, input, review) => who.tenant === tenant && who.user === reviewer && canApply(review.owner, input),
        async execute(input, { principal, checkAccess, idempotencyKey }) {
          await checkAccess()
          const prior = receipts.get(idempotencyKey)
          if (prior?.status === 'completed') return prior.output
          // Real services check rights, versions and eligibility and commit receipts atomically.
          try {
            if (receipts.size || !canApply(principal, input) || row.revision !== fixture.record.revision)
              throw Error('Stale or duplicate request')
            mutations[action]()
          } catch (error) {
            receipts.set(idempotencyKey, { status: 'failed' })
            throw error
          }
          row.revision++
          const output = { reference }
          receipts.set(idempotencyKey, { status: 'completed', output })
          if (process.argv.includes('--lost-reply')) throw Error('Lost response')
          return output
        },
        readReceipt: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
      },
    },
    async run(app) {
      const pending = await app.run('employee-session', title)
      if (pending.status !== 'pending_approval') throw Error('Expected a review request')
      console.log('待审批', reviewer, pending.approval.message)
      const decision = process.argv.includes('--reject') ? 'reject' : 'approve'
      let result = await app.resume('reviewer-session', pending.runId, { decision })
      if (result.status === 'running') {
        console.log('按原单核对回执', pending.runId)
        result = await app.resume('reviewer-session', pending.runId, { decision: 'reconcile' })
      }
      console.log(action, result.status, result.status === 'completed' ? reference : '', row)
    },
  }
}
