import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { McpServer } from '@modelcontextprotocol/server'
import { z } from '@yuhangwu97/dsh-app-sdk'
import { askReturnWindow, createReturnsGateway } from '../examples/integrations.mjs'
import { calculator } from '../examples/plugins.mjs'

const tenant = 'shop'
const principal = { tenant, user: 'kai' }
const policy = 'Items may be returned within 7 days of delivery.'
const question = 'How many days remain for order A42?'
const token = 'fixture-session'
const apiKey = 'local-dataset-fixture'

async function fixture(t) {
  const requests = []
  const orders = []
  const traces = []
  const prompts = []
  const grants = { policy: true, order: true }
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({
      path: req.url,
      method: req.method,
      authorization: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        records: [
          { segment: { id: 'internal', document_id: 'staff', content: 'private-policy' } },
          { segment: { id: 'window', document_id: 'returns', content: policy } },
        ],
      }),
    )
  })
  const mcp = new McpServer({ name: 'orders', version: '1.0.0' })
  const client = new Client({ name: 'returns', version: '1.0.0' })
  t.after(async () => {
    server.closeAllConnections()
    await Promise.allSettled([
      client.close(),
      mcp.close(),
      new Promise((resolve) => server.close(resolve)),
    ])
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  mcp.registerTool('orders.lookup', { inputSchema: z.object({ id: z.string() }) }, async (args) => {
    orders.push(args)
    if (grants.revokeDuringLookup) grants.policy = false
    return {
      structuredContent: { daysSinceDelivery: 3, address: 'private-address' },
      content: [{ type: 'text', text: 'private-display' }],
    }
  })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await mcp.connect(right)
  await client.connect(left)
  const config = {
    tenant,
    authenticate(session) {
      if (session === token) return principal
      if (session === 'foreign') return { ...principal, tenant: 'other' }
      if (session === 'guest') return { tenant, user: 'guest' }
      return null
    },
    dify: {
      baseURL: 'http://127.0.0.1:' + server.address().port,
      apiKey,
      datasetId: 'handbook',
      authorize: (who) => who.user === principal.user,
      allowDocument: (who, id) => grants.policy && who.user === principal.user && id === 'returns',
    },
    model: {
      script(request, turn) {
        prompts.push(JSON.stringify(request.messages))
        if (turn === 0) return { tool: 'lookup_order', args: { id: 'A42' } }
        if (turn === 1 && request.tools.some((tool) => tool.name === 'evaluate_expression')) {
          return { tool: 'evaluate_expression', args: { expression: '7-3' } }
        }
        return JSON.stringify({ answer: 'You have 4 days left.', citations: [1] })
      },
    },
    client,
    authorizeOrder: (who, id) => grants.order && who.user === principal.user && id === 'A42',
    onTrace: (trace) => traces.push(trace),
  }
  return { config, requests, orders, prompts, grants, traces }
}

test('a returns skill combines visible Dify evidence, an approved MCP order and a native DSH calculator', async (t) => {
  const { config, requests, orders, prompts, traces } = await fixture(t)
  const gateway = await createReturnsGateway({ ...config, plugins: [calculator] })
  const response = await askReturnWindow(gateway, token, 'A42')
  assert.deepEqual(response, {
    answer: 'You have 4 days left.',
    citations: [
      {
        id: 'dify:handbook:returns#window',
        revision: 'sha256:' + createHash('sha256').update(policy).digest('hex'),
      },
    ],
  })
  assert.ok(requests.length >= 2)
  for (const request of requests) {
    assert.deepEqual(request, {
      method: 'POST',
      path: '/v1/datasets/handbook/retrieve',
      authorization: 'Bearer ' + apiKey,
      body: { query: 'returns' },
    })
  }
  assert.deepEqual(orders, [{ id: 'A42' }])
  assert.equal(prompts.length, 3)
  assert.ok(prompts[0].includes('Never promise a refund'))
  assert.ok(prompts[0].includes(policy))
  assert.ok(prompts[0].includes(question))
  assert.match(prompts[1], /daysSinceDelivery.{1,6}3/)
  assert.match(prompts[2], /7-3 = 4/)
  assert.doesNotMatch(prompts.join(''), /private-|fixture-session|local-dataset-fixture|SKILL\.md/)
  assert.deepEqual(
    traces[0].operations.filter((op) => op.kind === 'tool').map((op) => op.tool),
    ['lookup_order'],
  )
  assert.equal(traces[0].status, 'succeeded')
})

test('tenant, dataset and document grants apply before a returns question reaches DSH', async (t) => {
  const { config, requests, orders, prompts, grants } = await fixture(t)
  for (const invalid of [
    { authenticate: null },
    { authorizeOrder: null },
    {
      dify: { ...config.dify, allowDocument: undefined },
    },
  ]) {
    await assert.rejects(createReturnsGateway({ ...config, ...invalid }), { code: 'INVALID_INPUT' })
  }
  const gateway = await createReturnsGateway(config)
  await assert.rejects(askReturnWindow(gateway, token, 'invalid id'), { code: 'INVALID_INPUT' })
  for (const session of ['unknown', 'foreign', 'guest']) {
    await assert.rejects(gateway.ask(session, 'returns', question), { code: 'DENIED' })
  }
  assert.equal(requests.length, 0)
  grants.policy = false
  await assert.rejects(gateway.ask(token, 'returns', question), { code: 'INSUFFICIENT_EVIDENCE' })
  assert.equal(requests.length, 1)
  assert.equal(prompts.length, 0)
  assert.equal(orders.length, 0)
})

test('a denied order never reaches MCP, and loss of document access withholds the next model turn', async (t) => {
  const { config, grants, orders, prompts } = await fixture(t)
  const gateway = await createReturnsGateway(config)
  grants.order = false
  await assert.rejects(gateway.ask(token, 'returns', question), { code: 'DENIED' })
  assert.equal(orders.length, 0)
  assert.equal(prompts.length, 1)
  grants.order = true
  grants.revokeDuringLookup = true
  await assert.rejects(gateway.ask(token, 'returns', question), { code: 'INSUFFICIENT_EVIDENCE' })
  assert.deepEqual(orders, [{ id: 'A42' }])
  assert.equal(prompts.length, 2)
})
