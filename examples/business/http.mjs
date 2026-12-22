// Loopback-only HR service, synthetic sessions and a scripted Harness model. No external calls.
import { once } from 'node:events'
import { createServer } from 'node:http'
import { businessHttp, businessTools, createApp, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'

const balance = { employeeId: 'E100', availableDays: 5, revision: 1 }
const leave = { employeeId: 'E100', startDate: '2027-01-03', endDate: '2027-01-04', days: 2, revision: 1 }
const receipts = new Map()
const hr = createServer(async (req, res) => {
  const reply = (code, data) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data))
  if (req.headers.authorization !== 'Bearer local-hr-E100') return reply(403, null)
  if (req.method === 'GET' && req.url === '/hr/balances/E100')
    return reply(200, { ...balance, internalNote: 'HR only' })
  if (req.method === 'GET' && req.url.startsWith('/hr/receipts/')) {
    const receipt = receipts.get(req.url.slice('/hr/receipts/'.length))
    return receipt ? reply(200, receipt) : reply(404, null)
  }
  const key = req.headers['idempotency-key']
  if (req.method !== 'POST' || req.url !== '/hr/leave' || typeof key !== 'string' || !key)
    return reply(400, null)
  let raw = ''
  for await (const chunk of req) raw += chunk
  let form
  try { form = JSON.parse(raw) } catch { return reply(400, null) }
  // In production, one transaction must check grants, dates, available balance and revision,
  // commit the change and record an owner-bound receipt with the same idempotency key.
  if (!receipts.has(key)) {
    if (Object.entries(leave).every(([k, v]) => form?.[k] === v) &&
        form.revision === balance.revision && balance.availableDays >= form.days) {
      balance.availableDays -= form.days
      balance.revision++
      receipts.set(key, { status: 'completed', output: { reference: 'L-001' } })
    } else receipts.set(key, { status: 'failed' })
  }
  const receipt = receipts.get(key)
  if (receipt.status === 'failed') return reply(409, null)
  if (process.argv.includes('--lost-reply')) return res.destroy()
  return reply(201, receipt.output)
})
hr.listen(0, '127.0.0.1')
await once(hr, 'listening')

try {
  const api = businessHttp({
    baseURL: 'http://127.0.0.1:' + hr.address().port,
    token: who => who.tenant === 'shop' && who.user === 'E100' ? 'local-hr-E100' : '',
  })
  const own = (who, input) => who.user === input.employeeId
  const tools = businessTools({
    tenant: 'shop',
    operations: {
      getLeaveBalance: { authorize: own, read: api.read('/hr/balances/{employeeId}') },
      requestLeave: {
        authorize: own,
        reviewer: (who, input, { owner }) => who.user === 'manager' && own(owner, input),
        ...api.write('/hr/leave', '/hr/receipts/{idempotencyKey}'),
      },
    },
  })
  const sessions = new Map([['employee-session', 'E100'], ['manager-session', 'manager']])
  const app = await createApp({
    tenant: 'shop', tools, requiredTools: ['getLeaveBalance'],
    authenticate: session => sessions.has(session) ? { tenant: 'shop', user: sessions.get(session) } : null,
    approvals: { name: 'leave', version: '1', store: memoryCheckpointStore() },
    model: { script: (_, index) => index === 0
      ? { tool: 'getLeaveBalance', args: { employeeId: 'E100' } }
      : { tool: 'requestLeave', args: leave } },
  })
  const result = await app.run('employee-session', '查询我的假期余额并申请 2027-01-03 至 2027-01-04 请假两天')
  console.log(result)
  if (result.status === 'pending_approval') {
    // A real manager must make this choice in their own authenticated session.
    const decision = process.argv.includes('--reject') ? 'reject' : 'approve'
    const state = await app.resume('manager-session', result.runId, { decision })
    console.log(state)
    if (state.status === 'running')
      console.log(await app.resume('manager-session', result.runId, { decision: 'reconcile' }))
  }
  console.log('HR · 剩余天数', balance.availableDays, '版本', balance.revision, '回执数', receipts.size)
} finally {
  hr.close()
}
