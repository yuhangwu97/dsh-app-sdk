// From the built repository root, first generate the local integration:
// node dist/cli.js add openapi examples/openapi-wizard/orders.json --select listOrders:id,status --output orders-local
import { once } from 'node:events'
import { createServer } from 'node:http'

const ui = process.argv.includes('--ui')
const { createTools } = ui
  ? await import('../../orders-ui/tools.mjs')
  : await import('../../orders-local/tools.mjs')

const server = createServer((req, res) => {
  if (req.method !== 'GET' || req.url !== '/orders') return res.writeHead(404).end()
  const items = [{ id: 'A41', status: 'shipped', internalNote: 'staff only' }]
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ data: { items } }))
})
server.listen(0, '127.0.0.1')
try {
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Expected a TCP listener')
  const tools = await createTools({
    tenant: 'shop', baseURL: 'http://127.0.0.1:' + address.port,
    authorize: (who, op) => who.user === 'lin' && op === 'listOrders',
  })
  const list = tools.find(tool => tool.name === 'listOrders')
  if (!list) throw Error('Select listOrders:id,status when generating the integration')
  const output = await list.invoke({}, {
    principal: { tenant: 'shop', user: 'lin' }, signal: AbortSignal.timeout(5000),
  })
  console.log(output)
  if (ui) {
    const { preview } = await import('./preview.mjs')
    await preview(JSON.parse(output))
  }
} finally {
  server.close()
}
