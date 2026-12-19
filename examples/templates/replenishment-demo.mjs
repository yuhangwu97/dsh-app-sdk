// In-memory ERP for the local demo only. The gateway binds to a random loopback port.
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { defineConnector, enterpriseIdentity } from '@yuhangwu97/dsh-app-sdk/app'

export async function startDemo(mode = 'transfer') {
  const tenant = 'shop'
  const sessions = new Set(['employee', 'keeper', 'keeper2', 'buyer', 'finance'])
  const authenticate = user => sessions.has(user) ? { tenant, user } : null
  let active = true
  const identity = enterpriseIdentity({
    directory(who) {
      if (who.tenant !== tenant || !sessions.has(who.user)) return null
      return {
        ...who, employeeId: 'E-' + who.user, roles: [who.user === 'keeper2' ? 'keeper' : who.user],
        active: who.user !== 'employee' || active,
        warehouses: ['EAST', 'WEST'], costCenters: ['SALES'],
      }
    },
    grants: {
      getStock: ['employee'], getBudget: ['employee'],
      transferStock: ['employee'], requestPurchase: ['employee'],
    },
    reviewers: { transferStock: ['keeper'], requestPurchase: ['buyer', 'finance'] },
  })

  const sku = 'USB-C'
  const minimum = 10
  const stock = { EAST: mode === 'enough' ? 10 : 2, WEST: ['purchase', 'small', 'budget', 'restart'].includes(mode) ? 11 : 20 }
  const budget = mode === 'budget' ? 100 : 100000
  let revision = 1
  let purchase = null
  let writeCalls = 0
  let receiptQueries = 0
  const receipts = new Map()
  const token = randomUUID()
  const quote = { sku, quantity: 8, warehouseId: 'EAST', costCenter: 'SALES', quoteId: 'Q1', totalCents: mode === 'small' ? 10000 : 20000 }
  const policy = {
    warehouseId: 'EAST', sources: ['WEST'], minimum, costCenter: 'SALES',
    async quote(request) {
      if (!active || request.sku !== sku || request.quantity !== quote.quantity ||
          request.warehouseId !== quote.warehouseId || request.costCenter !== quote.costCenter)
        throw Error('No eligible quote')
      return { ...quote }
    },
  }

  // The ERP must recheck the live demand and source floor, even after approval.
  // Perform these checks, mutation and receipt insertion in a single database transaction in production.
  function commit(path, input) {
    if (!active || input?.sku !== sku || !Number.isSafeInteger(input.quantity) ||
        input.quantity <= 0 || input.quantity !== minimum - stock.EAST || purchase) return null
    if (path === '/transfer') {
      if (input.warehouseId !== 'WEST' || input.targetWarehouseId !== 'EAST' ||
          input.revision !== revision || stock.WEST - input.quantity < minimum) return null
      stock.WEST -= input.quantity
      stock.EAST += input.quantity
      revision++
      return { reference: 'TRANSFER-001' }
    }
    if (path !== '/purchase' || input.quoteId !== quote.quoteId || input.costCenter !== quote.costCenter ||
        input.quantity !== quote.quantity || input.maxTotalCents !== quote.totalCents ||
        budget < quote.totalCents || stock.WEST - input.quantity >= minimum) return null
    // Receiving stock is a separate business event.
    purchase = { reference: 'PO-001', ...quote }
    return { reference: purchase.reference }
  }

  const server = createServer(async (req, res) => {
    const reply = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (!active || req.headers.authorization !== 'Bearer ' + token) return reply(403, null)
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'GET') {
      if (pathname === '/inventory') {
        const site = searchParams.get('site')
        if (!Object.hasOwn(stock, site) || searchParams.get('item') !== sku) return reply(404, null)
        return reply(200, { code: 0, data: { site, item: sku, free_qty: stock[site], revision } })
      }
      if (pathname === '/budget' && searchParams.get('costCenter') === 'SALES')
        return reply(200, { costCenter: 'SALES', availableCents: budget, revision: 1 })
      const match = /^\/(transfer|purchase)\/receipts\/([^/]+)$/.exec(pathname)
      if (match) {
        receiptQueries++
        const row = receipts.get(match[2])
        if (row?.path === '/' + match[1]) return reply(200, row.receipt)
      }
      return reply(404, null)
    }
    const key = req.headers['idempotency-key']
    if (req.method !== 'POST' || !['/transfer', '/purchase'].includes(pathname) || !key) return reply(400, null)
    let raw = '', input
    try {
      for await (const chunk of req) raw += chunk
      input = JSON.parse(raw)
    } catch { return reply(400, null) }

    writeCalls++
    const prior = receipts.get(key)
    if (prior && (prior.path !== pathname || prior.raw !== raw)) return reply(409, null)
    if (!prior) {
      const output = commit(pathname, input)
      const receipt = output ? { status: 'completed', output } : { status: 'failed' }
      receipts.set(key, { path: pathname, raw, receipt })
      if (output && mode === 'lost-reply') return res.destroy()
      if (output && mode === 'timeout') {
        const timer = setTimeout(() => reply(201, output), 2000)
        res.once('close', () => clearTimeout(timer))
        return
      }
    }
    const { receipt } = receipts.get(key)
    return receipt.status === 'completed' ? reply(201, receipt.output) : reply(409, null)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const close = () => new Promise(resolve => server.close(resolve))
  try {
    const connector = defineConnector({
      baseURL: 'http://127.0.0.1:' + server.address().port,
      timeoutMs: mode === 'timeout' ? 600 : 5000,
      token: who => active && who.tenant === tenant && who.user === 'employee' ? token : '',
      authorize: identity.authorize, reviewer: identity.reviewer,
      operations: {
        getStock: {
          path: '/inventory', params: { warehouseId: 'site', sku: 'item' },
          responsePath: 'data', success: { path: 'code', equals: 0 },
          fields: { warehouseId: 'site', sku: 'item', available: 'free_qty' },
        },
        getBudget: { path: '/budget' },
        transferStock: { path: '/transfer', receiptPath: '/transfer/receipts/{idempotencyKey}' },
        requestPurchase: { path: '/purchase', receiptPath: '/purchase/receipts/{idempotencyKey}' },
      },
    })
    return {
      tenant, authenticate, identity, connector, policy, stock: { sku }, close,
      restock() { stock.EAST += 1; revision++ },
      revoke() { active = false },
      report: () => ({ ...stock, purchase, writeCalls, receiptQueries }),
    }
  } catch (error) {
    await close()
    throw error
  }
}
