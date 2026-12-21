// Local demonstration only. A real business service must commit the change and receipt atomically.
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createApp, memoryCheckpointStore, openapi } from '@yuhangwu97/dsh-app-sdk/app'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const spec = {
  openapi: '3.0.3',
  info: { title: 'Shop', version: '1' },
  paths: {
    '/refunds': {
      post: {
        operationId: 'createRefund',
        summary: '申请退款',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', additionalProperties: false, required: ['order', 'revision'],
            properties: { order: { type: 'string' }, revision: { type: 'integer', minimum: 1 } },
          } } },
        },
        responses: { 201: { description: 'Refund created' } },
      },
    },
  },
}

const receipts = new Map()
const server = createServer(async (req, res) => {
  const key = req.headers['idempotency-key']
  if (req.method !== 'POST' || req.url !== '/refunds' || !key || typeof key !== 'string')
    return res.writeHead(400).end()
  let body = ''
  for await (const part of req) body += part
  if (!receipts.has(key)) {
    try {
      const { order, revision } = JSON.parse(body)
      if (order !== 'A41' || revision !== 7) throw Error('Stale order')
      receipts.set(key, { status: 'completed', output: { reference: 'RET-A41', internal: 'private' } })
    } catch {
      receipts.set(key, { status: 'failed' })
    }
  }
  const receipt = receipts.get(key)
  if (receipt.status === 'failed') return res.writeHead(409).end()
  if (process.argv[2] === 'lost-reply') return res.destroy()
  res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify(receipt.output))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Expected a TCP listener')
  const tools = await openapi({
    tenant: 'shop', spec, baseURL: 'http://127.0.0.1:' + address.port,
    include: ['createRefund'],
    fields: { createRefund: ['reference'] },
    authorize: (who, op) => who.user === 'lin' && op === 'createRefund',
    writes: {
      createRefund: {
        authorize: (owner, args) => owner.user === 'lin' && args.order === 'A41' && args.revision === 7,
        message: args => '确认退款申请 ' + args.order + '，版本 ' + args.revision,
        reviewer: who => who.user === 'manager',
        readReceipt: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
      },
    },
  })
  const sessions = new Map([['customer-session', 'lin'], ['manager-session', 'manager']])
  const app = await createApp({
    tenant: 'shop', tools,
    approvals: { name: 'refunds', version: '1', store: memoryCheckpointStore() },
    authenticate(session) {
      const user = sessions.get(session)
      return user ? { tenant: 'shop', user } : null
    },
    model: { script: scripted({ tool: 'createRefund', args: { order: 'A41', revision: 7 } }) },
  })
  const result = await app.run('customer-session', '申请订单 A41 退款')
  console.log(result)
  if (result.status === 'pending_approval') {
    // The real reviewer must decide in their own authenticated session.
    const decision = process.argv[2] === 'reject' ? 'reject' : 'approve'
    const state = await app.resume('manager-session', result.runId, { decision })
    console.log(state)
    if (state.status === 'running')
      console.log(await app.resume('manager-session', result.runId, { decision: 'reconcile' }))
  }
} finally {
  server.close()
}
