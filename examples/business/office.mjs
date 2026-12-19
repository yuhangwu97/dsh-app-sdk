// Offline business trip. Local identities, scripted model and in-memory records only.
import { createApp, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'

const mode = process.argv[2] ?? 'approve'
if (!['approve', 'reject', 'lost-reply'].includes(mode)) throw Error('Use approve, reject or lost-reply')

const tenant = 'shop'
const sessions = new Map([
  ['employee-session', 'lin'], ['hr-session', 'hr'],
  ['finance-session', 'finance'], ['warehouse-session', 'warehouse'],
])
const receipts = new Map()
const operations = {}
const cards = {}

// One employee requests leave, claims a travel invoice and reserves two adapters.
const requests = [
  {
    title: '出差请假', query: 'getLeaveBalance', action: 'requestLeave', reviewer: 'hr',
    key: { employeeId: 'E01' }, balance: 'availableDays', initial: 5, units: 'days',
    request: { startDate: '2027-01-11', endDate: '2027-01-12', days: 2 },
  },
  {
    title: '差旅报销', query: 'getBudget', action: 'submitExpense', reviewer: 'finance',
    key: { costCenter: 'SALES' }, balance: 'availableCents', initial: 100000, units: 'amountCents',
    request: { invoiceId: 'INV-003', amountCents: 26800 },
  },
  {
    title: '领用物资预留', query: 'getStock', action: 'reserveStock', reviewer: 'warehouse',
    key: { warehouseId: 'WH01', sku: 'USB-C' }, balance: 'available', initial: 12, units: 'quantity',
    request: { quantity: 2 },
  },
]

for (const { query, action, reviewer, key, balance, initial, units, request } of requests) {
  const record = { ...key, [balance]: initial, revision: 1 }
  let fulfilled = false // One request per service for this trip, even across different delivery keys.
  const matches = (fields, input) => Object.keys(fields).every(k => fields[k] === input[k])
  const authorize = (who, input) => who.tenant === tenant && who.user === 'lin' && matches(key, input)
  cards[query] = { fields: Object.keys(record), authorize }
  operations[query] = { authorize, read: () => ({ ...record }) }
  operations[action] = {
    // The service checks the actual travel request and invoice, independent of model arguments.
    authorize: (who, input) => authorize(who, input) && matches(request, input),
    reviewer: (who, input, { owner }) =>
      who.tenant === tenant && who.user === reviewer && authorize(owner, input),
    async execute(input, { principal, checkAccess, idempotencyKey }) {
      await checkAccess()
      // In production, do the eligibility, revision and duplicate checks, mutation
      // and receipt insertion together in a transaction in the owning service.
      const prior = receipts.get(idempotencyKey)
      if (prior?.status === 'completed') return prior.output
      if (prior || !authorize(principal, input) || !matches(request, input) ||
          input.revision !== record.revision || fulfilled || input[units] > record[balance]) {
        receipts.set(idempotencyKey, { status: 'failed' })
        throw Error('Request is ineligible or already processed')
      }
      record[balance] -= input[units]
      record.revision++
      fulfilled = true
      const output = { reference: action + '-001' }
      receipts.set(idempotencyKey, { status: 'completed', output })
      console.log('业务回执', output.reference)
      if (mode === 'lost-reply') throw Error('Response lost after commit')
      return output
    },
    readReceipt: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
  }
}

// The script only proposes a tool call. Session, approver and balances remain server-side.
const prompts = new Map()
const app = await createApp({
  preset: 'assistant', tenant, cards, business: operations,
  authenticate: token => sessions.has(token) ? { tenant, user: sessions.get(token) } : null,
  approvals: { name: 'office', version: '1', store: memoryCheckpointStore() },
  model: {
    script({ messages }, index) {
      if (index) return '查询完成'
      const prompt = JSON.stringify(messages)
      for (const [text, call] of prompts) if (prompt.includes(text)) return call
      return '未识别申请'
    },
  },
})

for (const { title, query, action, reviewer, key, request } of requests) {
  const inquiry = '查询' + title + '余额'
  const apply = '提交' + title + '申请'
  prompts.set(inquiry, { tool: query, args: key })
  const before = await app.run('employee-session', inquiry)
  const row = before.cards?.[0]?.data
  if (!row) throw Error('No authorized record')
  console.log(title, '申请前', row)
  prompts.set(apply, { tool: action, args: { ...key, ...request, revision: row.revision } })
  const pending = await app.run('employee-session', apply)
  if (pending.status !== 'pending_approval') throw Error('No approval request')
  console.log('待审批', reviewer, pending.approval.message)
  // Simulate the designated reviewer in this local example only.
  const session = reviewer + '-session'
  const decision = mode === 'reject' ? 'reject' : 'approve'
  const result = await app.resume(session, pending.runId, { decision })
  if (result.status === 'running') {
    console.log(title, '按原申请核对回执')
    await app.resume(session, pending.runId, { decision: 'reconcile' })
  }
  const state = await app.approvalStatus('employee-session', pending.runId)
  const after = await app.run('employee-session', inquiry)
  console.log(title, state.status, '审批后', after.cards?.[0]?.data)
}
await app.close()
