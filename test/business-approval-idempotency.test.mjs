import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { defineConnector, businessTools } from '@yuhangwu97/dsh-app-sdk/connectors'
import { createToolApprovals, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'
import { DEMO_REQUEST, DEMO_SMALL_REQUEST } from '../examples/templates/procurement-feishu.mjs'

const owner = { tenant: 'demo', user: 'employee' }
const manager = { tenant: 'demo', user: 'manager' }
const guard = async () => {}
const context = (principal = owner) => ({ principal, signal: new AbortController().signal })

async function startErp() {
  const receipts = new Map()
  const keys = []
  let writes = 0
  const server = createServer(async (req, res) => {
    const reply = (status, body) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname.startsWith('/procurement/requestPurchase/receipts/')) {
      const key = url.pathname.slice('/procurement/requestPurchase/receipts/'.length)
      const output = receipts.get(key)
      return output ? reply(200, { status: 'completed', output }) : reply(404, null)
    }
    if (req.method === 'POST' && url.pathname === '/procurement/requestPurchase') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const input = JSON.parse(raw)
      const key = req.headers['idempotency-key']
      keys.push(key)
      if (!receipts.has(key)) {
        writes++
        receipts.set(key, { reference: 'PO-' + input.quoteId })
      }
      return reply(201, receipts.get(key))
    }
    return reply(404, null)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    baseURL: 'http://127.0.0.1:' + server.address().port,
    keys,
    writes: () => writes,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

function connectorFor(baseURL, options = {}) {
  return defineConnector({
    baseURL,
    token: () => 'token-1',
    authorize: () => true,
    reviewer: () => true,
    operations: {
      requestPurchase: {
        path: '/procurement/requestPurchase',
        receiptPath: '/procurement/requestPurchase/receipts/{idempotencyKey}',
      },
    },
    ...options,
  })
}

function approvalsFor(connector) {
  const tools = businessTools({ tenant: 'demo', operations: connector })
  const approvals = createToolApprovals({
    name: 'procurement',
    version: '1',
    store: memoryCheckpointStore(),
    tools,
  })
  return { approvals, ...approvals.scope() }
}

test('defineConnector forwards idempotencyKey for direct conditional writes; distinct keys write twice and a retry reuses the key', async () => {
  const erp = await startErp()
  try {
    const connector = connectorFor(erp.baseURL, {
      approval: { required: () => false },
      idempotencyKey: ({ quoteId }) => quoteId,
    })
    const { tools, pending, finalize } = approvalsFor(connector)
    const firstArgs = { ...DEMO_REQUEST, quoteId: 'Q-1' }
    const secondArgs = { ...DEMO_REQUEST, quoteId: 'Q-2' }
    assert.deepEqual(JSON.parse(await tools[0].invoke(firstArgs, context())), { reference: 'PO-Q-1' })
    assert.deepEqual(JSON.parse(await tools[0].invoke(secondArgs, context())), { reference: 'PO-Q-2' })
    assert.deepEqual(JSON.parse(await tools[0].invoke(firstArgs, context())), { reference: 'PO-Q-1' })
    assert.equal(pending(), false)
    await assert.rejects(finalize(guard))
    assert.equal(erp.writes(), 2)
    assert.equal(erp.keys.length, 3)
    assert.equal(erp.keys[0], erp.keys[2], 'same business key derives the same direct idempotency key')
    assert.notEqual(erp.keys[0], erp.keys[1], 'different quoteIds must derive different direct idempotency keys')
  } finally {
    await erp.close()
  }
})

test('nested approval.idempotencyKey works and explicit options remain validated', async () => {
  const erp = await startErp()
  try {
    const connector = connectorFor(erp.baseURL, {
      approval: { required: () => false, idempotencyKey: ({ quoteId }) => 'order:' + quoteId },
    })
    const { tools } = approvalsFor(connector)
    assert.deepEqual(
      JSON.parse(await tools[0].invoke({ ...DEMO_REQUEST, quoteId: 'Q-A' }, context())),
      { reference: 'PO-Q-A' },
    )
    assert.deepEqual(
      JSON.parse(await tools[0].invoke({ ...DEMO_REQUEST, quoteId: 'Q-B' }, context())),
      { reference: 'PO-Q-B' },
    )
    assert.equal(erp.writes(), 2)
    assert.equal(erp.keys.length, 2)
    assert.notEqual(erp.keys[0], erp.keys[1])

    for (const options of [
      { idempotencyKey: 'not-a-function' },
      { approval: { idempotencyKey: 42 } },
      { approval: { required: 'yes' } },
      { approval: { unknown: true } },
      { approval: null },
      { approval: [] },
      { idempotencyKey: () => 'a', approval: { idempotencyKey: () => 'b' } },
      { required: () => false, approval: { required: () => false } },
    ]) {
      assert.throws(() => connectorFor(erp.baseURL, options), { code: 'INVALID_INPUT' })
    }
    const operations = connectorFor(erp.baseURL, {
      approval: { required: () => false },
      idempotencyKey: ({ quoteId }) => quoteId,
    })
    assert.throws(
      () => businessTools({ tenant: 'demo', operations, approval: { required: 'bad' } }),
      { code: 'INVALID_INPUT' },
    )
    assert.throws(
      () => businessTools({ tenant: 'demo', operations, idempotencyKey: 'bad' }),
      { code: 'INVALID_INPUT' },
    )
    const invalidKey = connectorFor(erp.baseURL, {
      approval: { required: () => false },
      idempotencyKey: () => '',
    })
    const invalidKeyTools = approvalsFor(invalidKey).tools
    await assert.rejects(invalidKeyTools[0].invoke(DEMO_REQUEST, context()), { code: 'INVALID_INPUT' })
  } finally {
    await erp.close()
  }
})

test('approval-required writes are unchanged by approval.idempotencyKey and still pend before dispatch', async () => {
  const erp = await startErp()
  try {
    const connector = connectorFor(erp.baseURL, {
      approval: {
        required: ({ maxTotalCents }) => maxTotalCents > 50_000,
        idempotencyKey: ({ quoteId }) => quoteId,
      },
    })
    const { approvals, tools, pending, finalize } = approvalsFor(connector)
    // Small request is direct (business key); large still requires durable approval.
    assert.deepEqual(
      JSON.parse(await tools[0].invoke({ ...DEMO_SMALL_REQUEST, quoteId: 'Q-S' }, context())),
      { reference: 'PO-Q-S' },
    )
    assert.equal(erp.writes(), 1)
    await assert.rejects(
      tools[0].invoke({ ...DEMO_REQUEST, quoteId: 'Q-L' }, context()),
      { code: 'TOOL_FAILED' },
    )
    assert.equal(pending(), true)
    assert.equal(erp.writes(), 1, 'approval-required write must not dispatch before approval')
    const draft = await finalize(guard)
    assert.equal(draft.status, 'pending_approval')
    assert.equal(erp.writes(), 1)
    const resumed = await approvals.resume(draft.runId, manager, { decision: 'approve' }, guard)
    assert.equal(resumed.status, 'completed')
    assert.equal(erp.writes(), 2)
    assert.equal(erp.keys.length, 2)
  } finally {
    await erp.close()
  }
})
