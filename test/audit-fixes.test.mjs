import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { once } from 'node:events'
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk'

const owner = { tenant: 'shop', user: 'lin' }
const signal = () => new AbortController().signal
const context = (principal = owner, checkAccess = async () => {}) => ({
  principal, signal: signal(), checkAccess,
})

function refundTool(approval, extra = {}) {
  return tool({
    name: 'refund',
    description: 'Refund an order',
    input: z.object({ id: z.string(), amount: z.int().positive() }),
    output: z.object({ reference: z.string() }),
    authorize: (who, args) => who.tenant === 'shop' && who.user === 'lin' && args.id === 'A41',
    approval: {
      summary: 'Refund',
      reviewer: () => true,
      reconcile: () => null,
      ...approval,
    },
    async execute(args) {
      return { reference: 'R-' + args.id }
    },
    ...extra,
  })
}

test('without approvals a conditional tool authorizes before running the host required predicate', async () => {
  let predicateCalls = 0
  let executeCalls = 0
  const refund = tool({
    name: 'refund',
    description: 'Refund an order',
    input: z.object({ id: z.string(), amount: z.int().positive() }),
    output: z.object({ reference: z.string() }),
    authorize: (who, args) => who.tenant === 'shop' && who.user === 'lin' && args.id === 'A41',
    approval: {
      required: (data) => { predicateCalls++; return data.amount > 100 },
      summary: 'Refund',
      reviewer: () => true,
      reconcile: () => null,
    },
    async execute() { executeCalls++; return { reference: 'R-A41' } },
  })

  // Unauthorized caller above the threshold: DENIED, predicate and write never run.
  await assert.rejects(
    refund.invoke({ id: 'A41', amount: 500 }, context({ tenant: 'shop', user: 'kai' })),
    { code: 'DENIED' },
  )
  assert.equal(predicateCalls, 0)
  assert.equal(executeCalls, 0)

  // Revoked/denied access before the predicate: nothing runs, not even the predicate.
  await assert.rejects(
    refund.invoke({ id: 'A41', amount: 500 }, context(owner, async () => { throw new Error('revoked') })),
    (error) => error.message === 'revoked',
  )
  assert.equal(predicateCalls, 0)
  assert.equal(executeCalls, 0)

  // Authorized and above the threshold: the predicate runs, then the write stays fail-closed.
  await assert.rejects(refund.invoke({ id: 'A41', amount: 500 }, context(owner)), { code: 'NOT_CONFIGURED' })
  assert.equal(predicateCalls, 1)
  assert.equal(executeCalls, 0)

  // Authorized and below the threshold: direct execution.
  const output = await refund.invoke({ id: 'A41', amount: 50 }, context(owner))
  assert.deepEqual(JSON.parse(output), { reference: 'R-A41' })
  assert.equal(predicateCalls, 2)
  assert.equal(executeCalls, 1)

  // Invalid input is rejected before the predicate runs.
  await assert.rejects(refund.invoke({ id: 'A41', amount: 0 }, context(owner)), { code: 'INVALID_INPUT' })
  assert.equal(predicateCalls, 2)
})

test('without approvals a required:true tool returns DENIED for unauthorized callers, not NOT_CONFIGURED', async () => {
  const refund = refundTool({ required: true })
  await assert.rejects(
    refund.invoke({ id: 'A41', amount: 50 }, context({ tenant: 'shop', user: 'kai' })),
    { code: 'DENIED' },
  )
  await assert.rejects(
    refund.invoke({ id: 'A41', amount: 50 }, context(owner, async () => { throw new Error('revoked') })),
    (error) => error.message === 'revoked',
  )
  await assert.rejects(refund.invoke({ id: 'A41', amount: 50 }, context(owner)), { code: 'NOT_CONFIGURED' })

  // A direct tool (no approval) keeps its original authorize-then-execute behavior.
  const direct = tool({
    name: 'read',
    description: 'Read',
    input: z.object({ id: z.string() }),
    output: z.object({ value: z.string() }),
    authorize: (who) => who.user === 'lin',
    execute: () => ({ value: 'ok' }),
  })
  await assert.rejects(direct.invoke({ id: 'A41' }, context({ tenant: 'shop', user: 'kai' })), { code: 'DENIED' })
  assert.deepEqual(JSON.parse(await direct.invoke({ id: 'A41' }, context(owner))), { value: 'ok' })
})

test('access revoked by the required predicate blocks direct execution and no write runs', async () => {
  let revoked = false
  let executeCalls = 0
  const refund = tool({
    name: 'refund',
    description: 'Refund an order',
    input: z.object({ id: z.string(), amount: z.int().positive() }),
    output: z.object({ reference: z.string() }),
    authorize: () => true,
    approval: {
      required: () => { revoked = true; return false },
      summary: 'Refund',
      reviewer: () => true,
      reconcile: () => null,
    },
    async execute() { executeCalls++; return { reference: 'R-A41' } },
  })
  const checkAccess = async () => { if (revoked) throw new Error('revoked') }
  await assert.rejects(
    refund.invoke({ id: 'A41', amount: 50 }, context(owner, checkAccess)),
    (error) => error.message === 'revoked',
  )
  assert.equal(executeCalls, 0)
})

test('DshApp.close() closes active connections so an in-flight stream cannot delay shutdown', async () => {
  const gate = Promise.withResolvers()
  const app = await createApp({
    tenant: 'shop',
    authenticate: (token) => token === 'session' ? owner : null,
    model: {
      protocol: 'host',
      name: 'gate',
      step: async () => { await gate.promise; return { text: 'done' } },
    },
  })
  const server = await app.listen(0)
  const { port } = server.address()
  const req = request({
    host: '127.0.0.1',
    port,
    path: '/v1/app',
    method: 'POST',
    headers: {
      authorization: 'Bearer session',
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
  })
  req.on('error', () => {})
  const response = await new Promise((resolve, reject) => {
    req.once('response', resolve)
    req.once('error', reject)
    req.end(JSON.stringify({ input: 'hello' }))
  })
  response.on('error', () => {})
  // The SSE status line arrives while the host model step is still pending, so the
  // connection is open and active.
  await once(response, 'data')
  const result = await Promise.race([
    app.close().then(() => 'closed'),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000)),
  ])
  gate.resolve()
  req.destroy()
  assert.equal(result, 'closed', 'close() must not wait for an in-flight stream to finish')
  await app.close()
})

test('DshApp.close() resolves with an idle keep-alive connection open', async () => {
  const { Agent } = await import('node:http')
  const agent = new Agent({ keepAlive: true })
  const app = await createApp({
    tenant: 'shop',
    authenticate: () => owner,
    model: { protocol: 'host', name: 'instant', step: async () => ({ text: 'ok' }) },
  })
  const server = await app.listen(0)
  const { port } = server.address()
  try {
    const req = request({
      host: '127.0.0.1',
      port,
      path: '/v1/app',
      method: 'POST',
      agent,
      headers: { authorization: 'Bearer session', 'content-type': 'application/json' },
    })
    req.on('error', () => {})
    const response = await new Promise((resolve, reject) => {
      req.once('response', resolve)
      req.once('error', reject)
      req.end(JSON.stringify({ input: 'hello' }))
    })
    // IncomingMessage only emits 'end' once its body is consumed.
    response.resume()
    await once(response, 'end')
    assert.equal(response.statusCode, 200)
    const result = await Promise.race([
      app.close().then(() => 'closed'),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000)),
    ])
    assert.equal(result, 'closed')
  } finally {
    agent.destroy()
  }
  await app.close()
})
