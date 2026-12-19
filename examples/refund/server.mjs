// Local, synthetic identities and orders. Nothing in this example can move money.
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { build } from 'esbuild'
import { createApp, memoryCheckpointStore, tool, z } from '@yuhangwu97/dsh-app-sdk/app'
import { createTools } from './generated/tools.mjs'

const sessions = new Map([['demo-customer', 'lin'], ['demo-manager', 'manager']])
const orders = new Map([['A41', 299], ['A42', 169]].map(([id, amount]) =>
  [id, { id, amount, status: '已签收', revision: 1, customer: 'lin' }]))
const forms = new Map(), inbox = new Map(), receipts = new Map()
const owns = (who, id) => who.tenant === 'shop' && orders.get(id)?.customer === who.user
const api = createServer((req, res) => {
  const order = orders.get(req.url.slice('/orders/'.length))
  if (req.method !== 'GET' || !order || req.url !== '/orders/' + order.id) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
    id: order.id, status: order.status, internalNote: 'not for display',
  }))
})
api.listen(0, '127.0.0.1')
await once(api, 'listening')
const [getOrder] = await createTools({
  tenant: 'shop', baseURL: 'http://127.0.0.1:' + api.address().port,
  authorize: (who, operation, args) => operation === 'getOrder' && owns(who, args.id),
})

const chooseOrder = tool({
  name: 'chooseOrder', description: 'Ask which order the customer wants to return',
  input: z.object({}), output: z.object({ orderId: z.string() }),
  authorize: who => who.user === 'lin',
  async execute(_, ctx) {
    if (!ctx.ask) throw Error('Use the conversation endpoint')
    return ctx.ask({ title: '请选择需要退款的订单', fields: [
      { name: 'orderId', type: 'select', label: '订单号', required: true,
        options: [...orders.values()].filter(o => owns(ctx.principal, o.id) && !o.receipt)
          .map(o => ({ value: o.id, label: o.id + ' · ¥' + o.amount })) },
    ] })
  },
})

const refund = tool({
  name: 'refund', description: 'Submit an existing return request for manager review',
  input: z.object({ ticket: z.string() }), output: z.object({ reference: z.string() }),
  authorize: (who, { ticket }) => owns(who, forms.get(ticket)?.id),
  approval: {
    required: true,
    reviewer: who => who.user === 'manager',
    message({ ticket }) {
      const { id, amount, reason } = forms.get(ticket)
      return '订单 ' + id + ' · ¥' + amount + ' · ' + reason
    },
  },
  async execute({ ticket }, { idempotencyKey, checkAccess }) {
    await checkAccess()
    const prior = receipts.get(idempotencyKey)
    if (prior?.status === 'completed') return prior.output
    const form = forms.get(ticket)
    const order = orders.get(form.id)
    // A real order service must commit the revision check, write and receipt atomically.
    if (prior || order.revision !== form.revision || order.receipt) {
      receipts.set(idempotencyKey, { status: 'failed' })
      throw Error('Order already changed')
    }
    const output = { reference: 'RET-' + form.id + '-' + order.revision }
    order.revision++
    order.receipt = output.reference
    order.status = '已退款'
    receipts.set(idempotencyKey, { status: 'completed', output })
    form.reference = output.reference
    console.log('模拟退款入账', output.reference, '累计笔数', [...orders.values()].filter(o => o.receipt).length)
    if (process.argv.includes('--lost-reply')) throw Error('Simulated lost reply')
    return output
  },
  readReceipt: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
})

// Deterministic DSH model adapter. The model may propose a ticket, never an amount or a reviewer.
function script(request, index) {
  const messages = JSON.stringify(request.messages)
  const ticket = messages.match(/review-ticket=([a-f0-9-]{36})/)?.[1]
  if (ticket) return { tool: 'refund', args: { ticket } }
  if (!index) return { tool: 'chooseOrder', args: {} }
  if (index === 1) {
    const id = JSON.stringify(request.messages.at(-1)).match(/A4[12]/)?.[0]
    return { tool: 'getOrder', args: { id } }
  }
  return '订单查询完成。退款进度和回执会显示在本会话中。'
}

const store = memoryCheckpointStore()
const thread = 'returns'
const reasons = ['商品破损', '不符合预期', '其他原因']
const app = await createApp({
  preset: 'customer-service', name: 'returns', tenant: 'shop', storage: store,
  authenticate: token => sessions.has(token) ? { tenant: 'shop', user: sessions.get(token) } : null,
  model: { script }, timeoutMs: 180_000,
  extensions: { tools: [chooseOrder, getOrder, refund] },
  cards: { getOrder: { fields: ['id', 'status'], authorize: (who, data) => owns(who, data.id) && !orders.get(data.id).receipt } },
  approvals: { name: 'refund', version: '1', store },
  conversations: {
    authorize: (who, id) => who.user === 'lin' && id === thread,
    reviewer: (who, owner, id, turnId) => who.user === 'manager' && owner.user === 'lin' &&
      id === thread && [...inbox.values()].some(entry => entry.turnId === turnId),
    prepare({ input, answers, ask, owner, turnId, taskId }) {
      const id = /^申请退款 (A4[12])$/.exec(input)?.[1]
      if (!id) {
        if (input.includes('review-ticket=')) throw Error('Invalid request')
        return
      }
      const order = orders.get(id)
      if (!owns(owner, id) || order.receipt) throw Error('Not eligible')
      if (!answers) return ask({ title: '申请退回 ¥' + order.amount + ' · ' + id, fields: [
        { name: 'reason', type: 'select', label: '退款原因', required: true,
          options: reasons.map(value => ({ label: value, value })) },
        { name: 'confirmed', type: 'confirm', label: '确认订单和金额，提交主管审核', required: true },
      ] })
      const ticket = randomUUID()
      forms.set(ticket, { id, turnId, taskId, reason: answers.reason, amount: order.amount, revision: order.revision })
      return { input: 'review-ticket=' + ticket, background: true }
    },
  },
  tasks: {
    scheduler: {
      session: ({ owner }) => owner.user === 'lin' ? 'demo-customer' : '',
      async deliver({ deliveryId, taskId }, outcome) {
        if (outcome.status !== 'pending_approval') throw Error('Expected approval')
        const entry = [...forms.values()].find(f => f.taskId === taskId)
        if (!entry) throw Error('Unknown application')
        entry.runId = outcome.runId
        inbox.set(deliveryId, entry)
      },
      reconcile: ({ deliveryId }) => inbox.has(deliveryId)
        ? { status: 'pending_approval', runId: inbox.get(deliveryId).runId } : null,
    },
    readResult({ owner, deliveryId, runId }) {
      const entry = inbox.get(deliveryId)
      if (!entry?.reference || entry.runId !== runId || !owns(owner, entry.id)) return null
      return { text: '已退款 ¥' + entry.amount + ' · 订单 ' + entry.id + ' · 回执 ' + entry.reference }
    },
  },
})

const html = await readFile(new URL('index.html', import.meta.url))
const bundle = await build({ absWorkingDir: import.meta.dirname, entryPoints: ['page.mjs'],
  bundle: true, write: false, format: 'esm', target: 'es2022', minify: true,
  define: { 'process.env.NODE_ENV': '"production"' } })
const server = createServer((req, res) => {
  const host = '127.0.0.1:' + server.address().port
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
    return res.writeHead(403).end()
  res.setHeader('Cache-Control', 'no-store')
  if (req.method === 'GET' && ['/', '/review'].includes(req.url))
    return res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' }).end(html)
  if (req.method === 'GET' && req.url === '/page.js')
    return res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].contents)
  if (req.method === 'GET' && req.url === '/inbox' && req.headers.authorization === 'Bearer demo-manager') {
    const rows = [...inbox.values()].map(({ id, amount, turnId, reason }) => ({ id, amount, turnId, reason }))
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(rows))
  }
  return app.handler(req, res)
})
server.listen(Number(process.env.PORT ?? 4321), '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port))
async function stop() { server.close(); await app.close(); api.close() }
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
