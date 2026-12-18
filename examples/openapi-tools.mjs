// A self-contained loopback example. No provider, account or external service required.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { openapi } from '@yuhangwu97/dsh-app-sdk/connectors'

const spec = {
  openapi: '3.1.0',
  info: { title: 'Shop', version: '1' },
  components: { schemas: { OrderId: { type: 'string', maxLength: 16 } } },
  paths: {
    '/orders/{id}': {
      parameters: [
        { in: 'path', name: 'id', required: true, schema: { $ref: '#/components/schemas/OrderId' } },
      ],
      get: {
        operationId: 'getOrder',
        summary: '查询本人订单的配送状态',
        parameters: [
          { in: 'query', name: 'lang', schema: { type: 'string', enum: ['zh', 'en'] } },
        ],
        responses: { 200: { description: 'Order' } },
      },
    },
    '/policies': {
      get: {
        operationId: 'listPolicies',
        summary: '列出售后政策',
        responses: { 200: { description: 'Policies' } },
      },
    },
  },
}

const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.method === 'GET' && req.url === '/orders/A41?lang=zh') {
    res.end(JSON.stringify({ id: 'A41', status: '已发货', internalNote: 'staff only' }))
  } else if (req.method === 'GET' && req.url === '/policies') {
    res.end(JSON.stringify([{ title: '七天退货', author: 'private' }]))
  } else {
    res.writeHead(404).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Expected a TCP listener')
  // In an application, pass the returned array to createApp({ ...config, tools }).
  const [order, policies] = await openapi({
    spec,
    tenant: 'shop',
    baseURL: 'http://127.0.0.1:' + address.port,
    include: ['getOrder', 'listPolicies'],
    fields: { getOrder: ['id', 'status'], listPolicies: ['title'] },
    authorize: (who, op, args) => who.user === 'lin' &&
      (op === 'listPolicies' || (op === 'getOrder' && args.id === 'A41')),
  })

  // A trusted server supplies the real authenticated principal.
  const context = { principal: { tenant: 'shop', user: 'lin' }, signal: AbortSignal.timeout(5000) }
  console.log(await order.invoke({ id: 'A41', lang: 'zh' }, context))
  console.log(await policies.invoke({}, context))
} finally {
  server.close()
}
