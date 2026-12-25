// Local fixture only. Replace this module with real sessions, model and enterprise gateway.
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'

export async function startOfficeDemo() {
  const sessions = new Map([['employee-session', 'E01'], ['warehouse-session', 'keeper']])
  const employee = who => who.tenant === 'shop' && who.user === 'E01'
  const stock = { warehouseId: 'WH01', sku: 'USB-C' }
  const inventory = { ...stock, available: 12, revision: 1 }
  const reads = [
    ['/hr/getLeaveBalance', { employeeId: 'E01' }, { availableDays: 5, revision: 1 }],
    ['/finance/getBudget', { costCenter: 'SALES' }, { availableCents: 100000, revision: 1 }],
    ['/inventory/getStock', stock, inventory],
  ]
  const plan = reads.map(([path, args]) => ({ tool: path.split('/')[2], args }))
  plan.push({ tool: 'reserveStock', args: { ...stock, quantity: 2, revision: 1 } })
  const authorize = (who, operation, input) => employee(who) && plan.some(({ tool, args }) =>
    tool === operation && Object.entries(args).every(([k, v]) => input?.[k] === v))

  // Simulate an existing HR, finance and inventory gateway on a random loopback port.
  const token = randomUUID()
  const receipts = new Map()
  const server = createServer(async (req, res) => {
    const reply = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))
    if (req.headers.authorization !== 'Bearer ' + token) return reply(403, null)
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'GET') {
      const prefix = '/inventory/reserveStock/receipts/'
      if (url.pathname.startsWith(prefix)) {
        const receipt = receipts.get(url.pathname.slice(prefix.length))
        return receipt ? reply(200, receipt) : reply(404, null)
      }
      for (const [path, keys, row] of reads) {
        if (url.pathname !== path || !Object.entries(keys).every(([k, v]) => url.searchParams.get(k) === v)) continue
        const data = { ...keys, ...row }
        console.log(path, data)
        return reply(200, data)
      }
      return reply(404, null)
    }
    const key = req.headers['idempotency-key']
    if (req.method !== 'POST' || req.url !== '/inventory/reserveStock' || !key) return reply(400, null)
    let raw = '', input
    try {
      for await (const chunk of req) raw += chunk
      input = JSON.parse(raw)
    } catch { return reply(400, null) }
    // Real services must check rights and revision, reserve stock and store the receipt atomically.
    if (!receipts.has(key)) {
      if (input?.warehouseId === stock.warehouseId && input.sku === stock.sku && input.quantity === 2 &&
          input.revision === inventory.revision && inventory.available >= input.quantity) {
        inventory.available -= input.quantity
        inventory.revision++
        const output = { reference: 'RES-001' }
        receipts.set(key, { status: 'completed', output })
        console.log('库存服务回执', output.reference)
      } else receipts.set(key, { status: 'failed' })
    }
    const receipt = receipts.get(key)
    return receipt.status === 'completed' ? reply(201, receipt.output) : reply(409, null)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    authenticate: session => sessions.has(session) ? { tenant: 'shop', user: sessions.get(session) } : null,
    model: {
      protocol: 'host',
      name: 'office-demo',
      step({ input, results }) {
        if (input.includes('复查库存')) return results.length === 0 ? plan[2] : { text: '查询完成' }
        return plan[results.length] ?? { text: '已提交申请' }
      },
    },
    business: {
      baseURL: 'http://127.0.0.1:' + server.address().port,
      token: who => employee(who) ? token : '',
      operations: plan.map(step => step.tool),
      authorize,
      reviewer: (who, operation, input, { owner }) => who.tenant === 'shop' && who.user === 'keeper' &&
        operation === 'reserveStock' && authorize(owner, operation, input),
    },
    async run(app) {
      const result = await app.run('employee-session', '出差前查询假期、销售部预算和 WH01 库存，并预留两个 USB-C 转接头')
      if (result.status !== 'pending_approval') throw Error('No approval request')
      console.log('待仓管审核', result.approval.message)
      // Simulated reviewer only. In production a different user explicitly decides in their own session.
      const decision = process.argv.includes('--reject') ? 'reject' : 'approve'
      const state = await app.resume('warehouse-session', result.runId, { decision })
      if (state.status === 'running') await app.resume('warehouse-session', result.runId, { decision: 'reconcile' })
      const status = await app.approvalStatus('employee-session', result.runId)
      console.log('预留结果', status.status)
      await app.run('employee-session', '复查库存')
    },
    close: () => new Promise(resolve => server.close(resolve)),
  }
}
