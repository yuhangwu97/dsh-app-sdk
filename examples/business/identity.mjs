// A loopback-free HR adapter. All sessions, roles and records here are synthetic.
import { createApp, enterpriseIdentity, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'

const tenant = 'shop'
const sessions = new Map([['employee-session', 'lin'], ['hr-session', 'chen']])
const directory = new Map([
  ['lin', { employeeId: 'E01', roles: ['employee'] }],
  ['chen', { employeeId: 'E02', roles: ['hr'] }],
])
const identity = enterpriseIdentity({
  directory(who) {
    const entry = directory.get(who.user)
    if (who.tenant !== tenant || !entry) return null
    return { ...who, ...entry, active: true, warehouses: [], costCenters: [] }
  },
  grants: { getLeaveBalance: ['employee'], requestLeave: ['employee'] },
  reviewers: { requestLeave: ['hr'] },
})

const balance = { employeeId: 'E01', availableDays: 5, revision: 1 }
const receipts = new Map()
const ownsBalance = (_, input) => input.employeeId === balance.employeeId
const app = await createApp({
  preset: 'office', tenant, name: 'leave', storage: memoryCheckpointStore(), identity,
  authenticate: token => sessions.has(token) ? { tenant, user: sessions.get(token) } : null,
  // Neither tool call supplies an employee ID. Both bind to the authenticated employee.
  model: {
    script: (_, step) => step === 0
      ? { tool: 'getLeaveBalance', args: {} }
      : { tool: 'requestLeave', args: { startDate: '2027-01-11', endDate: '2027-01-11', days: 1, revision: 1 } },
  },
  business: {
    getLeaveBalance: {
      authorize: ownsBalance,
      read: input => {
        console.log('查询本人假期', input, balance.availableDays)
        return { ...balance }
      },
    },
    requestLeave: {
      authorize: ownsBalance,
      reviewer: who => who.user === 'chen',
      async execute(input, { checkAccess, idempotencyKey }) {
        await checkAccess()
        const prior = receipts.get(idempotencyKey)
        if (prior) return prior.output
        // Real HR services validate eligibility, debit and save the receipt in one transaction.
        if (input.revision !== balance.revision || balance.availableDays < input.days) throw Error('Invalid balance')
        balance.availableDays -= input.days
        balance.revision++
        const output = { reference: 'L-1' }
        receipts.set(idempotencyKey, { status: 'completed', output })
        return output
      },
      readReceipt: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    },
  },
})
try {
  const result = await app.run('employee-session', '查看我的假期，申请 2027 年 1 月 11 日休假一天')
  if (result.status === 'pending_approval') {
    console.log('审批快照', result.approval.message)
    // In a real app, a second user must explicitly review and decide.
    const decision = process.argv.includes('--reject') ? 'reject' : 'approve'
    const state = await app.resume('hr-session', result.runId, { decision })
    console.log('审批状态', state.status, '可用天数', balance.availableDays)
  }
} finally {
  await app.close()
}
