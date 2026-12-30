import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { tool, z } from '@yuhangwu97/dsh-app-sdk'
import { createToolApprovals } from '../dist/orchestration/tool-approval.js'
import {
  APPROVAL_IDEMPOTENCY_FALLBACK_CODE,
  approvalBusinessKey,
  approvalBusinessRunId,
  approvalDirectKey,
  approvalDirectRunId,
} from '../dist/runtime/tool.js'

const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const guard = async () => {}

function context(principal = owner) {
  return { principal, signal: new AbortController().signal }
}

function purchaseSpec({
  name = 'purchase',
  approval = {},
  receipts = new Map(),
  calls = [],
  execute,
} = {}) {
  return {
    name,
    description: 'Create a purchase order',
    input: z.object({ orderId: z.string().min(1), amount: z.int().positive() }),
    output: z.object({ reference: z.string(), orderId: z.string(), amount: z.int() }),
    authorize: (who) => who.user === 'lin',
    approval: {
      required: () => false,
      summary: ({ orderId }) => 'Purchase ' + orderId,
      reviewer: (who) => who.user === 'manager',
      reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
      ...approval,
    },
    async execute(args, ctx) {
      calls.push({ key: ctx.idempotencyKey, runId: ctx.runId, principal: ctx.principal, args })
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      const output = { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
    ...(execute && { execute }),
  }
}

function purchaseTool(options = {}) {
  return tool(purchaseSpec(options))
}

function captureWarnings(t) {
  const original = process.env.NODE_ENV
  t.after(() => {
    if (original === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = original
  })
  const mock = t.mock.method(process, 'emitWarning', () => {})
  const fallbackWarnings = () =>
    mock.mock.calls.filter(
      (call) => call.arguments[1]?.code === APPROVAL_IDEMPOTENCY_FALLBACK_CODE,
    )
  return { mock, fallbackWarnings }
}

test('same-args purchase orders with a business key execute twice as separate writes', async (t) => {
  const { fallbackWarnings } = captureWarnings(t)
  const receipts = new Map()
  const calls = []
  const purchase = purchaseTool({
    approval: { idempotencyKey: (input) => input.orderId },
    receipts,
    calls,
  })
  const first = JSON.parse(await purchase.invoke({ orderId: 'PO-1', amount: 100 }, context()))
  const second = JSON.parse(await purchase.invoke({ orderId: 'PO-2', amount: 100 }, context()))
  assert.deepEqual(first, { reference: 'REF-PO-1', orderId: 'PO-1', amount: 100 })
  assert.deepEqual(second, { reference: 'REF-PO-2', orderId: 'PO-2', amount: 100 })
  assert.equal(calls.length, 2)
  assert.equal(receipts.size, 2)
  assert.equal(
    calls[0].key,
    approvalBusinessKey('shop', 'purchase', 'purchase', 'PO-1'),
  )
  assert.equal(
    calls[0].runId,
    approvalBusinessRunId('shop', 'purchase', 'purchase', 'PO-1'),
  )
  assert.notEqual(calls[0].key, calls[1].key)
  assert.notEqual(calls[0].runId, calls[1].runId)
  assert.equal(fallbackWarnings().length, 0, 'a business key must not emit the fallback warning')
})

test('a business key retry returns the same receipt; a different business key with the same args writes again', async (t) => {
  captureWarnings(t)
  const receipts = new Map()
  const calls = []
  let businessKey = 'PO-1'
  let writes = 0
  const purchase = purchaseTool({
    approval: { idempotencyKey: () => businessKey },
    receipts,
    calls,
    execute: async (args, ctx) => {
      calls.push({ key: ctx.idempotencyKey, runId: ctx.runId, args })
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      writes++
      const output = {
        reference: 'REF-' + args.orderId + '-' + writes,
        orderId: args.orderId,
        amount: args.amount,
      }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
  })
  const args = { orderId: 'PO-1', amount: 100 }
  const first = JSON.parse(await purchase.invoke(args, context()))
  const retry = JSON.parse(await purchase.invoke(args, context()))
  assert.deepEqual(retry, first)
  assert.equal(writes, 1)
  assert.equal(receipts.size, 1)
  assert.equal(calls[0].key, calls[1].key)
  assert.equal(calls[0].key, approvalBusinessKey('shop', 'purchase', 'purchase', 'PO-1'))

  businessKey = 'PO-2'
  const second = JSON.parse(await purchase.invoke(args, context()))
  assert.equal(writes, 2)
  assert.equal(receipts.size, 2)
  assert.notEqual(second.reference, first.reference)
  assert.equal(calls[2].key, approvalBusinessKey('shop', 'purchase', 'purchase', 'PO-2'))
  assert.notEqual(calls[2].key, calls[0].key)
  // The fallback args-based key still differs from both business-key derivations.
  assert.notEqual(calls[0].key, approvalDirectKey('shop', 'purchase', 'purchase', args))
  assert.equal(approvalDirectRunId('shop', 'purchase', 'purchase', args), approvalDirectRunId('shop', 'purchase', 'purchase', { amount: 100, orderId: 'PO-1' }))
})

test('approvals scope direct execution derives keys from the business key and scope name', async () => {
  const receipts = new Map()
  const calls = []
  let durableWrites = 0
  const store = {
    tenant: 'shop',
    async read() { durableWrites++; return null },
    async compareAndSwap() { durableWrites++; return false },
  }
  const purchase = purchaseTool({
    approval: { idempotencyKey: (input) => input.orderId },
    receipts,
    calls,
  })
  const approvals = createToolApprovals({ name: 'orders', version: '1', store, tools: [purchase] })
  const { tools: scoped, pending } = approvals.scope()
  const first = JSON.parse(await scoped[0].invoke({ orderId: 'PO-1', amount: 200 }, context()))
  const second = JSON.parse(await scoped[0].invoke({ orderId: 'PO-2', amount: 200 }, context()))
  const retry = JSON.parse(await scoped[0].invoke({ orderId: 'PO-1', amount: 200 }, context()))
  assert.deepEqual(retry, first)
  assert.deepEqual(first, { reference: 'REF-PO-1', orderId: 'PO-1', amount: 200 })
  assert.deepEqual(second, { reference: 'REF-PO-2', orderId: 'PO-2', amount: 200 })
  assert.equal(calls.length, 3)
  assert.equal(receipts.size, 2)
  assert.equal(calls[0].key, approvalBusinessKey('shop', 'orders', 'purchase', 'PO-1'))
  assert.equal(calls[1].key, approvalBusinessKey('shop', 'orders', 'purchase', 'PO-2'))
  assert.equal(calls[2].key, calls[0].key)
  assert.notEqual(calls[0].key, approvalBusinessKey('shop', 'purchase', 'purchase', 'PO-1'))
  assert.equal(pending(), false)
  assert.equal(durableWrites, 0, 'a direct conditional write must not touch durable state')
})

test('approval flow keeps execute and reconcile on the same key for a lost reply', async () => {
  const receipts = new Map()
  const keys = []
  let executeCalls = 0
  let readCalls = 0
  const purchase = purchaseTool({
    approval: {
      required: () => true,
      idempotencyKey: (input) => input.orderId,
      reconcile: ({ idempotencyKey }) => {
        readCalls++
        keys.push(idempotencyKey)
        return receipts.get(idempotencyKey) ?? null
      },
    },
    receipts,
    execute: async (args, ctx) => {
      executeCalls++
      keys.push(ctx.idempotencyKey)
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      const output = { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      throw new Error('response lost after commit')
    },
  })
  const approvals = createToolApprovals({
    name: 'orders',
    version: '1',
    store: memoryCheckpointStore(),
    tools: [purchase],
  })
  const { tools: scoped, finalize } = approvals.scope()
  await assert.rejects(scoped[0].invoke({ orderId: 'PO-1', amount: 500 }, context()), {
    code: 'TOOL_FAILED',
  })
  const draft = await finalize(guard)
  const running = await approvals.resume(draft.runId, manager, { decision: 'approve' }, guard)
  assert.deepEqual(running, { runId: draft.runId, status: 'running' })
  assert.equal(executeCalls, 1)
  assert.equal(readCalls, 0)
  const settled = await approvals.resume(draft.runId, manager, { decision: 'reconcile' }, guard)
  assert.deepEqual(settled, { runId: draft.runId, status: 'completed' })
  assert.equal(executeCalls, 1)
  assert.ok(readCalls >= 1)
  assert.equal(keys[1], keys[0], 'the approval flow must reconcile with the execute key')
  assert.equal(keys[0], approvalBusinessKey('shop', 'orders', 'purchase', 'PO-1'))
})

test('missing business key keeps the args-hash fallback and warns once per tool in dev mode', async (t) => {
  const { mock, fallbackWarnings } = captureWarnings(t)
  delete process.env.NODE_ENV
  const receipts = new Map()
  const calls = []
  const first = purchaseTool({ name: 'fallbackPurchaseA', receipts, calls })
  const a1 = JSON.parse(await first.invoke({ orderId: 'A1', amount: 10 }, context()))
  const a2 = JSON.parse(await first.invoke({ orderId: 'A1', amount: 10 }, context()))
  assert.deepEqual(a2, a1)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].key, approvalDirectKey('shop', 'fallbackPurchaseA', 'fallbackPurchaseA', { orderId: 'A1', amount: 10 }))
  assert.equal(calls[1].key, calls[0].key)
  assert.equal(fallbackWarnings().length, 1)
  assert.equal(fallbackWarnings()[0].arguments[1].code, APPROVAL_IDEMPOTENCY_FALLBACK_CODE)
  assert.match(fallbackWarnings()[0].arguments[0], /approval\.idempotencyKey/)
  assert.match(fallbackWarnings()[0].arguments[0], /fallbackPurchaseA/)
  assert.equal(fallbackWarnings()[0].arguments[0].includes('A1'), false, 'the warning must not echo arguments')
  assert.equal(fallbackWarnings()[0].arguments[0].includes('10'), false)

  const second = purchaseTool({ name: 'fallbackPurchaseB', receipts: new Map(), calls: [] })
  JSON.parse(await second.invoke({ orderId: 'B1', amount: 10 }, context()))
  assert.equal(fallbackWarnings().length, 2)

  process.env.NODE_ENV = 'production'
  const silent = purchaseTool({ name: 'fallbackPurchaseProd', receipts: new Map(), calls: [] })
  JSON.parse(await silent.invoke({ orderId: 'P1', amount: 10 }, context()))
  assert.equal(fallbackWarnings().length, 2, 'production must not emit the fallback warning')
  delete process.env.NODE_ENV
  JSON.parse(await silent.invoke({ orderId: 'P1', amount: 10 }, context()))
  assert.equal(fallbackWarnings().length, 3, 'the fallback still warns outside production')
  assert.equal(mock.mock.calls.length >= 3, true)
  assert.equal(calls[0].key, approvalDirectKey('shop', 'fallbackPurchaseA', 'fallbackPurchaseA', { orderId: 'A1', amount: 10 }))
})

test('invalid business keys fail closed with INVALID_INPUT and never execute', async (t) => {
  captureWarnings(t)
  const bad = [
    () => undefined,
    () => null,
    () => 42,
    () => '',
    () => '   ',
    () => '/absolute',
    () => 'has space',
    () => 'line\nbreak',
    () => 'k'.repeat(257),
    () => { throw new Error('private callback detail') },
  ]
  for (const result of bad) {
    const calls = []
    const purchase = purchaseTool({
      name: 'invalidKeyPurchase',
      approval: { idempotencyKey: result },
      calls,
    })
    await assert.rejects(
      purchase.invoke({ orderId: 'A1', amount: 10 }, context()),
      (error) => {
        assert.equal(error.code, 'INVALID_INPUT')
        assert.ok(error.message.endsWith('approval.idempotencyKey'))
        assert.equal(error.message.includes('private callback detail'), false)
        return true
      },
    )
    assert.equal(calls.length, 0, 'an invalid business key must not execute the write')
  }
})

test('the callback receives parsed arguments and the principal; invalid declarations fail at creation', async (t) => {
  captureWarnings(t)
  const spec = purchaseSpec()
  for (const value of ['order-1', null, 42, {}, []]) {
    assert.throws(
      () => tool({ ...spec, approval: { ...spec.approval, idempotencyKey: value } }),
      { code: 'INVALID_INPUT' },
    )
  }
  let seen
  let executed
  const purchase = purchaseTool({
    approval: {
      idempotencyKey: (input, who) => {
        seen = { orderId: input.orderId, amount: input.amount, who: { ...who } }
        input.amount = 999
        input.injected = true
        who.user = 'other'
        return 'PO-1'
      },
    },
    execute: async (args, ctx) => {
      executed = { orderId: args.orderId, amount: args.amount, user: ctx.principal.user }
      return { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
    },
  })
  const result = JSON.parse(await purchase.invoke({ orderId: 'PO-1', amount: 100 }, context()))
  assert.deepEqual(seen, { orderId: 'PO-1', amount: 100, who: { tenant: 'shop', user: 'lin' } })
  assert.deepEqual(executed, { orderId: 'PO-1', amount: 100, user: 'lin' })
  assert.deepEqual(result, { reference: 'REF-PO-1', orderId: 'PO-1', amount: 100 })
})

test('business keys are isolated by tenant and approvals scope', async () => {
  const calls = []
  const purchase = purchaseTool({
    name: 'isolatedPurchase',
    approval: { idempotencyKey: (input) => input.orderId },
    execute: async (args, ctx) => {
      calls.push({ key: ctx.idempotencyKey, runId: ctx.runId })
      return { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
    },
  })
  const args = { orderId: 'PO-1', amount: 10 }
  await purchase.invoke(args, context({ tenant: 'shop', user: 'lin' }))
  await purchase.invoke(args, context({ tenant: 'other', user: 'lin' }))
  assert.equal(calls[0].key, approvalBusinessKey('shop', 'isolatedPurchase', 'isolatedPurchase', 'PO-1'))
  assert.equal(calls[1].key, approvalBusinessKey('other', 'isolatedPurchase', 'isolatedPurchase', 'PO-1'))
  assert.notEqual(calls[0].key, calls[1].key)
  assert.notEqual(calls[0].runId, calls[1].runId)

  const approvals = createToolApprovals({
    name: 'ordersScope',
    version: '1',
    store: memoryCheckpointStore(),
    tools: [purchase],
  })
  const { tools: scoped } = approvals.scope()
  await scoped[0].invoke(args, context())
  assert.equal(calls[2].key, approvalBusinessKey('shop', 'ordersScope', 'isolatedPurchase', 'PO-1'))
  assert.notEqual(calls[2].key, calls[0].key)
  assert.notEqual(calls[2].runId, calls[0].runId)
})

test('createApp passes the business key callback through to a direct conditional write', async () => {
  const receipts = new Map()
  const keys = []
  const purchase = purchaseTool({
    name: 'appPurchase',
    approval: { idempotencyKey: (input) => input.orderId },
    receipts,
    execute: async (args, ctx) => {
      keys.push(ctx.idempotencyKey)
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      const output = { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
  })
  const app = await createApp({
    tenant: 'shop',
    authenticate: (session) => (session === 'customer-session' ? owner : null),
    model: { script: scripted({ tool: 'appPurchase', args: { orderId: 'PO-7', amount: 20 } }, 'done') },
    tools: [purchase],
    approvals: { name: 'orders', version: '1', store: memoryCheckpointStore() },
  })
  try {
    const result = await app.run('customer-session', 'buy an order')
    assert.equal(result.status, 'completed')
    assert.deepEqual(result.receipts, ['appPurchase'])
    assert.deepEqual(keys, [approvalBusinessKey('shop', 'orders', 'appPurchase', 'PO-7')])
    assert.equal(receipts.size, 1)
  } finally {
    await app.close()
  }
})

test('suspended approval runs share business-key idempotency across runs and replay completed receipts without duplicate writes', async () => {
  const store = memoryCheckpointStore()
  const receipts = new Map()
  let writes = 0
  let executeCalls = 0
  const purchase = purchaseTool({
    approval: {
      required: () => true,
      idempotencyKey: (input) => input.orderId,
    },
    receipts,
    execute: async (args, ctx) => {
      executeCalls++
      writes++
      const output = { reference: 'REF-' + args.orderId + '-' + writes, orderId: args.orderId, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
  })
  const approvals = createToolApprovals({ name: 'orders', version: '1', store, tools: [purchase] })

  // Run 1 suspends, gets approved, and executes once.
  const scope1 = approvals.scope()
  await assert.rejects(scope1.tools[0].invoke({ orderId: 'PO-100', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const draft1 = await scope1.finalize(guard)
  assert.equal(draft1.status, 'pending_approval')
  const res1 = await approvals.resume(draft1.runId, manager, { decision: 'approve' }, guard)
  assert.deepEqual(res1, { runId: draft1.runId, status: 'completed' })
  assert.equal(writes, 1)
  assert.equal(executeCalls, 1)

  // Run 2 targets the same business key: still requires approval + SoD, then replays without a second write.
  const scope2 = approvals.scope()
  await assert.rejects(scope2.tools[0].invoke({ orderId: 'PO-100', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const draft2 = await scope2.finalize(guard)
  assert.notEqual(draft2.runId, draft1.runId)
  assert.equal(draft2.status, 'pending_approval')
  await assert.rejects(approvals.resume(draft2.runId, owner, { decision: 'approve' }, guard), { code: 'DENIED' })
  const res2 = await approvals.resume(draft2.runId, manager, { decision: 'approve' }, guard)
  assert.deepEqual(res2, { runId: draft2.runId, status: 'completed' })
  assert.equal(writes, 1, 'completed business key must not execute a duplicate write in Run 2')
  assert.equal(executeCalls, 1)

  // A distinct business key executes normally.
  const scope3 = approvals.scope()
  await assert.rejects(scope3.tools[0].invoke({ orderId: 'PO-101', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const draft3 = await scope3.finalize(guard)
  const res3 = await approvals.resume(draft3.runId, manager, { decision: 'approve' }, guard)
  assert.deepEqual(res3, { runId: draft3.runId, status: 'completed' })
  assert.equal(writes, 2)
})

test('suspended Run 2 reconciles Run 1 lost-reply receipt and avoids duplicate write while Run 1 is running', async () => {
  const store = memoryCheckpointStore()
  const receipts = new Map()
  let writes = 0
  const purchase = purchaseTool({
    approval: {
      required: () => true,
      idempotencyKey: (input) => input.orderId,
    },
    receipts,
    execute: async (args, ctx) => {
      writes++
      const output = { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      throw new Error('reply lost after downstream commit')
    },
  })
  const approvals = createToolApprovals({ name: 'orders', version: '1', store, tools: [purchase] })

  const s1 = approvals.scope()
  await assert.rejects(s1.tools[0].invoke({ orderId: 'PO-LOST', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const d1 = await s1.finalize(guard)
  assert.deepEqual(await approvals.resume(d1.runId, manager, { decision: 'approve' }, guard), {
    runId: d1.runId,
    status: 'running',
  })
  assert.equal(writes, 1)

  // Run 2 approved while Run 1 is running reconciles the downstream receipt and completes without re-executing.
  const s2 = approvals.scope()
  await assert.rejects(s2.tools[0].invoke({ orderId: 'PO-LOST', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const d2 = await s2.finalize(guard)
  assert.deepEqual(await approvals.resume(d2.runId, manager, { decision: 'approve' }, guard), {
    runId: d2.runId,
    status: 'completed',
  })
  assert.equal(writes, 1)

  // Run 1 can still reconcile cleanly.
  assert.deepEqual(await approvals.resume(d1.runId, manager, { decision: 'reconcile' }, guard), {
    runId: d1.runId,
    status: 'completed',
  })
  assert.equal(writes, 1)
})

test('suspended Run 2 stays running without duplicate write when Run 1 has no receipt yet, then reconciles after Run 1 completes', async () => {
  const store = memoryCheckpointStore()
  const receipts = new Map()
  let writes = 0
  let commitDownstream = false
  const purchase = purchaseTool({
    approval: {
      required: () => true,
      idempotencyKey: (input) => input.orderId,
    },
    receipts,
    execute: async (args, ctx) => {
      writes++
      if (!commitDownstream) throw new Error('in-flight or timeout before receipt')
      const output = { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
  })
  const approvals = createToolApprovals({ name: 'orders', version: '1', store, tools: [purchase] })

  const s1 = approvals.scope()
  await assert.rejects(s1.tools[0].invoke({ orderId: 'PO-FLIGHT', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const d1 = await s1.finalize(guard)
  assert.equal((await approvals.resume(d1.runId, manager, { decision: 'approve' }, guard)).status, 'running')
  assert.equal(writes, 1)

  const s2 = approvals.scope()
  await assert.rejects(s2.tools[0].invoke({ orderId: 'PO-FLIGHT', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const d2 = await s2.finalize(guard)
  assert.equal((await approvals.resume(d2.runId, manager, { decision: 'approve' }, guard)).status, 'running')
  assert.equal(writes, 1, 'Run 2 must not execute while Run 1 is running')

  // Downstream receipt becomes visible and Run 1 reconciles to completed.
  receipts.set(approvalBusinessKey('shop', 'orders', 'purchase', 'PO-FLIGHT'), {
    status: 'completed',
    output: { reference: 'REF-PO-FLIGHT', orderId: 'PO-FLIGHT', amount: 500 },
  })
  assert.equal((await approvals.resume(d1.runId, manager, { decision: 'reconcile' }, guard)).status, 'completed')
  assert.equal((await approvals.resume(d2.runId, manager, { decision: 'reconcile' }, guard)).status, 'completed')
  assert.equal(writes, 1)
})

test('rejected or failed Run 1 does not block Run 2, and legacy tools without idempotencyKey keep per-run keys', async () => {
  const store = memoryCheckpointStore()
  const keys = []
  let writes = 0
  const keyed = purchaseTool({
    approval: {
      required: () => true,
      idempotencyKey: (input) => input.orderId,
      reconcile: () => ({ status: 'failed' }),
    },
    execute: async (args, ctx) => {
      keys.push(ctx.idempotencyKey)
      writes++
      if (writes === 1) throw new Error('first attempt failed')
      return { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
    },
  })
  const approvals = createToolApprovals({ name: 'orders', version: '1', store, tools: [keyed] })

  // Rejected Run 1 must not block Run 2.
  const r1 = approvals.scope()
  await assert.rejects(r1.tools[0].invoke({ orderId: 'PO-RETRY', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const d1 = await r1.finalize(guard)
  assert.equal((await approvals.resume(d1.runId, manager, { decision: 'reject' }, guard)).status, 'rejected')
  assert.equal(writes, 0)

  // Failed Run 2 (confirmed failed via reconcile) must not block Run 3.
  const r2 = approvals.scope()
  await assert.rejects(r2.tools[0].invoke({ orderId: 'PO-RETRY', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const d2 = await r2.finalize(guard)
  assert.equal((await approvals.resume(d2.runId, manager, { decision: 'approve' }, guard)).status, 'running')
  assert.equal((await approvals.resume(d2.runId, manager, { decision: 'reconcile' }, guard)).status, 'failed')
  assert.equal(writes, 1)

  const r3 = approvals.scope()
  await assert.rejects(r3.tools[0].invoke({ orderId: 'PO-RETRY', amount: 500 }, context()), { code: 'TOOL_FAILED' })
  const d3 = await r3.finalize(guard)
  assert.equal((await approvals.resume(d3.runId, manager, { decision: 'approve' }, guard)).status, 'completed')
  assert.equal(writes, 2)

  // Legacy tool without approval.idempotencyKey continues using distinct per-run keys.
  const legacyKeys = []
  let legacyWrites = 0
  const legacy = purchaseTool({
    name: 'legacyPurchase',
    approval: { required: () => true },
    execute: async (args, ctx) => {
      legacyKeys.push(ctx.idempotencyKey)
      legacyWrites++
      return { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
    },
  })
  const legacyApprovals = createToolApprovals({ name: 'orders', version: '1', store, tools: [legacy] })
  for (let i = 0; i < 2; i++) {
    const sc = legacyApprovals.scope()
    await assert.rejects(sc.tools[0].invoke({ orderId: 'PO-LEGACY', amount: 500 }, context()), { code: 'TOOL_FAILED' })
    const dr = await sc.finalize(guard)
    assert.equal((await legacyApprovals.resume(dr.runId, manager, { decision: 'approve' }, guard)).status, 'completed')
  }
  assert.equal(legacyWrites, 2)
  assert.notEqual(legacyKeys[0], legacyKeys[1])
})

test('suspended business-key runs are isolated by tenant, scope, and tool and fail closed on invalid keys', async () => {
  const keys = []
  let writes = 0
  const makeTool = (name) => purchaseTool({
    name,
    approval: { required: () => true, idempotencyKey: (input) => input.orderId },
    execute: async (args, ctx) => {
      keys.push(ctx.idempotencyKey)
      writes++
      return { reference: 'REF-' + args.orderId, orderId: args.orderId, amount: args.amount }
    },
  })
  const storeA = memoryCheckpointStore()
  const storeB = memoryCheckpointStore()
  const appScope1 = createToolApprovals({ name: 'scopeA', version: '1', store: storeA, tools: [makeTool('buyA'), makeTool('buyB')] })
  const appScope2 = createToolApprovals({ name: 'scopeB', version: '1', store: storeA, tools: [makeTool('buyA')] })
  const appTenantB = createToolApprovals({ name: 'scopeA', version: '1', store: storeB, tools: [makeTool('buyA')] })

  for (const [approvals, toolIndex, principal, rev] of [
    [appScope1, 0, owner, manager],
    [appScope1, 1, owner, manager],
    [appScope2, 0, owner, manager],
    [appTenantB, 0, { tenant: 'other', user: 'lin' }, { tenant: 'other', user: 'manager' }],
  ]) {
    const sc = approvals.scope()
    await assert.rejects(sc.tools[toolIndex].invoke({ orderId: 'PO-ISO', amount: 500 }, context(principal)), { code: 'TOOL_FAILED' })
    const dr = await sc.finalize(guard)
    assert.equal((await approvals.resume(dr.runId, rev, { decision: 'approve' }, guard)).status, 'completed')
  }
  assert.equal(writes, 4)
  assert.equal(new Set(keys).size, 4)

  const invalidTool = purchaseTool({
    name: 'badSuspended',
    approval: { required: () => true, idempotencyKey: () => { throw new Error('private secret') } },
  })
  const badApprovals = createToolApprovals({ name: 'orders', version: '1', store: storeA, tools: [invalidTool] })
  const badScope = badApprovals.scope()
  await assert.rejects(
    badScope.tools[0].invoke({ orderId: 'PO-1', amount: 500 }, context()),
    (err) => err.code === 'INVALID_INPUT' && !err.message.includes('private secret'),
  )
  assert.equal(badScope.pending(), false)
})
