import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { approvalPolicy, approvalDirectKey, approvalDirectRunId } from '../dist/runtime/tool.js'
import { createToolApprovals } from '../dist/orchestration/tool-approval.js'

const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const signal = () => new AbortController().signal
const context = (principal = owner, checkAccess = async () => {}) => ({ principal, signal: signal(), checkAccess })
const guard = async () => {}

function spec(extra = {}) {
  return {
    name: 'refund',
    description: 'Refund an order',
    input: z.object({ id: z.string(), amount: z.int().positive() }),
    output: z.object({ reference: z.string(), amount: z.int() }),
    authorize: (who, args) => who.tenant === 'shop' && who.user === 'lin' && args.id === 'A41',
    execute: async (args) => ({ reference: 'R-' + args.id, amount: args.amount }),
    ...extra,
  }
}

function approvalSpec(extra = {}) {
  return {
    summary: ({ id, amount }) => 'Refund ' + id + ' for ' + amount,
    reviewer: (who, args) => who.tenant === 'shop' && who.user === 'manager' && args.id === 'A41',
    reconcile: () => null,
    ...extra,
  }
}

test('tool({ approval }) validates required, message/summary and reconcile aliases', () => {
  const reviewer = () => true
  const receipt = () => null
  const base = () => spec({ execute: async () => ({ reference: 'R', amount: 1 }) })
  // Valid forms: required defaults to true; message compatibility; summary canonical; reconcile alias.
  for (const approval of [
    { message: 'Approve?', reviewer, reconcile: receipt },
    { summary: 'Approve?', reviewer, reconcile: receipt },
    { message: () => 'Approve?', reviewer, reconcile: receipt },
    { summary: () => 'Approve?', reviewer, reconcile: receipt },
    { required: true, summary: 'Approve?', reviewer, reconcile: receipt },
    { required: () => true, summary: 'Approve?', reviewer, reconcile: receipt },
    { required: async () => false, summary: 'Approve?', reviewer, reconcile: receipt },
  ]) {
    const write = tool({ ...base(), approval })
    assert.equal(write.requiresApproval, true)
    assert.notEqual(approvalPolicy(write), undefined)
  }
  // Top-level readReceipt is unchanged; top-level reconcile is an alias when approval is present.
  for (const extra of [
    { approval: { summary: 'Approve?', reviewer }, readReceipt: receipt },
    { approval: { summary: 'Approve?', reviewer }, reconcile: receipt },
  ]) {
    const write = tool({ ...base(), ...extra })
    assert.equal(write.requiresApproval, true)
    assert.notEqual(approvalPolicy(write), undefined)
  }

  const invalid = [
    // required must be literal true or a predicate function.
    { required: false, summary: 'x', reviewer, reconcile: receipt },
    { required: 'yes', summary: 'x', reviewer, reconcile: receipt },
    { required: null, summary: 'x', reviewer, reconcile: receipt },
    { required: 1, summary: 'x', reviewer, reconcile: receipt },
    // exactly one of message / summary, nonblank.
    { reviewer, reconcile: receipt },
    { message: undefined, summary: undefined, reviewer, reconcile: receipt },
    { message: 'x', summary: 'y', reviewer, reconcile: receipt },
    { message: '  ', reviewer, reconcile: receipt },
    { summary: '', reviewer, reconcile: receipt },
    { summary: 42, reviewer, reconcile: receipt },
    { message: null, reviewer, reconcile: receipt },
    // exactly one receipt reader; nested readReceipt is not a valid approval field.
    { summary: 'x', reviewer },
    { summary: 'x', reviewer, readReceipt: receipt },
    { summary: 'x', reviewer, readReceipt: receipt, reconcile: receipt },
    // required collaborators.
    { summary: 'x', reconcile: receipt },
  ]
  for (const approval of invalid) {
    assert.throws(() => tool({ ...base(), approval }), { code: 'INVALID_INPUT' }, JSON.stringify(Object.keys(approval)))
    assert.throws(() => tool({ ...base(), approval }), (error) => error.message.includes('approval'))
  }
  // Both receipt aliases at once (top-level readReceipt + approval.reconcile) are rejected.
  assert.throws(
    () => tool({ ...base(), readReceipt: receipt, approval: { summary: 'x', reviewer, reconcile: receipt } }),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(() => tool({ ...base(), approval: null }), { code: 'INVALID_INPUT' })
  assert.throws(() => tool({ ...base(), approval: 'summary' }), { code: 'INVALID_INPUT' })
  assert.throws(() => tool({ ...base(), execute: undefined, approval: { summary: 'x', reviewer, reconcile: receipt } }), { code: 'INVALID_INPUT' })
  assert.throws(() => tool({ ...base(), authorize: undefined, approval: { summary: 'x', reviewer, reconcile: receipt } }), { code: 'INVALID_INPUT' })
  // A direct tool must not carry receipt readers or approval-only aliases.
  assert.throws(() => tool({ ...base(), readReceipt: receipt }), { code: 'INVALID_INPUT' })
  assert.throws(() => tool({ ...base(), reconcile: receipt }), { code: 'INVALID_INPUT' })
  assert.throws(
    () => tool({ ...base(), approval: { summary: 'x', reviewer, reconcile: receipt }, readReceipt: receipt }),
    { code: 'INVALID_INPUT' },
  )
})

test('approvalPolicy exposes required, summary/message and snapshot-checked predicates', async () => {
  const plain = tool(spec())
  assert.equal(approvalPolicy(plain), undefined)

  let seen
  const conditional = tool(spec({
    approval: {
      required: async (data) => {
        seen = data
        assert.equal(Object.isFrozen(data), false)
        return data.amount >= 100
      },
      summary: ({ id, amount }) => id + ':' + amount,
      reviewer: (who, args) => who.user === 'manager' && args.id === 'A41',
      reconcile: () => null,
    },
  }))
  const policy = approvalPolicy(conditional)
  assert.equal(typeof policy.required, 'function')
  assert.equal(await policy.required({ id: 'A41', amount: 99 }), false)
  assert.deepEqual(seen, { id: 'A41', amount: 99 })
  assert.equal(await policy.required({ id: 'A41', amount: 100 }), true)
  assert.equal(policy.message({ id: 'A41', amount: 100 }), 'A41:100')
  await policy.check(owner, { id: 'A41', amount: 5 })
  await assert.rejects(policy.check({ tenant: 'shop', user: 'kai' }, { id: 'A41', amount: 5 }), { code: 'DENIED' })
  assert.equal(await policy.reviewer(manager, { id: 'A41', amount: 5 }, { owner, runId: 'r', decision: 'approve' }), true)

  // Default required is true, message compatibility is resolved as well.
  const fixed = tool(spec({ approval: { message: 'legacy', reviewer: () => true, reconcile: () => null } }))
  const fixedPolicy = approvalPolicy(fixed)
  assert.equal(await fixedPolicy.required({ id: 'A41', amount: 1 }), true)
  assert.equal(fixedPolicy.message({ id: 'A41', amount: 1 }), 'legacy')

  for (const required of [
    () => { throw new Error('boom') },
    () => 'yes',
    () => 1,
    () => null,
    async () => { throw Object.assign(new Error('no'), { code: 'DENIED' }) },
  ]) {
    const bad = tool(spec({ approval: approvalSpec({ required }) }))
    await assert.rejects(approvalPolicy(bad).required({ id: 'A41', amount: 5 }), { code: 'INVALID_INPUT' })
  }
  // Invalid or transforming inputs fail closed before a predicate runs.
  let called = false
  const guarded = tool(spec({ approval: approvalSpec({ required: () => { called = true; return false } }) }))
  await assert.rejects(approvalPolicy(guarded).required({ id: 'A41', amount: 0 }), { code: 'INVALID_INPUT' })
  await assert.rejects(approvalPolicy(guarded).required({ id: 'A41', amount: 5, extra: true }), { code: 'INVALID_INPUT' })
  assert.equal(called, false)
})

test('without an approvals context a conditional tool executes directly only below the threshold', async () => {
  const receipts = new Map()
  const executions = []
  let writes = 0
  let checks = 0
  const refund = tool(spec({
    approval: {
      required: ({ amount }) => amount > 100,
      summary: ({ id, amount }) => 'Refund ' + id + ' for ' + amount,
      reviewer: (_who, args) => args.id === 'A41',
      reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    },
    async execute(args, ctx) {
      await ctx.checkAccess()
      executions.push({ key: ctx.idempotencyKey, runId: ctx.runId, principal: ctx.principal, args })
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      writes++
      const output = { reference: 'R-' + args.id, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
  }))
  assert.equal(refund.requiresApproval, true)

  const direct = context(owner, async () => { checks++ })
  const first = await refund.invoke({ id: 'A41', amount: 50 }, direct)
  assert.deepEqual(JSON.parse(first), { reference: 'R-A41', amount: 50 })
  assert.equal(writes, 1)
  assert.ok(checks >= 1)
  const repeated = await refund.invoke({ amount: 50, id: 'A41' }, direct)
  assert.equal(repeated, first)
  assert.equal(writes, 1, 'the deterministic key must dedupe repeated identical writes')
  assert.equal(executions.length, 2)
  assert.equal(executions[0].key, executions[1].key)
  assert.equal(executions[0].runId, executions[1].runId)
  assert.equal(executions[0].principal.user, 'lin')
  const expectedKey = createHash('sha256')
    .update(JSON.stringify([owner.tenant, 'refund', 'refund', { amount: 50, id: 'A41' }]))
    .digest('hex')
  assert.equal(executions[0].key, expectedKey)
  assert.match(executions[0].runId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)

  // A different argument set gets its own key.
  const other = await refund.invoke({ id: 'A41', amount: 60 }, direct)
  assert.deepEqual(JSON.parse(other), { reference: 'R-A41', amount: 60 })
  assert.equal(writes, 2)
  assert.notEqual(executions[2].key, executions[0].key)

  // The predicate is strict (> 100): exactly 100 executes directly, 101 stays fail-closed.
  const threshold = await refund.invoke({ id: 'A41', amount: 100 }, direct)
  assert.deepEqual(JSON.parse(threshold), { reference: 'R-A41', amount: 100 })
  assert.equal(writes, 3)
  await assert.rejects(refund.invoke({ id: 'A41', amount: 101 }, direct), (error) =>
    error.code === 'NOT_CONFIGURED' && error.message.includes('approval'))
  assert.equal(writes, 3)
  assert.equal(executions.length, 4)

  // Authorization and mid-flight access checks still gate direct execution.
  const before = executions.length
  await assert.rejects(refund.invoke({ id: 'A41', amount: 50 }, context({ tenant: 'shop', user: 'kai' })), { code: 'DENIED' })
  await assert.rejects(
    refund.invoke({ id: 'A41', amount: 50 }, context(owner, async () => { throw new Error('revoked') })),
    (error) => error.message === 'revoked',
  )
  assert.equal(executions.length, before, 'no execution without authorization and access')

  // Invalid inputs and broken predicates fail closed with INVALID_INPUT.
  await assert.rejects(refund.invoke({ id: 'A41', amount: 0 }, direct), { code: 'INVALID_INPUT' })
  await assert.rejects(refund.invoke({ id: 'A41', amount: 50, extra: true }, direct), { code: 'INVALID_INPUT' })
  const broken = tool(spec({ approval: approvalSpec({ required: () => { throw new Error('boom') } }) }))
  await assert.rejects(broken.invoke({ id: 'A41', amount: 5 }, direct), { code: 'INVALID_INPUT' })
  const malformed = tool(spec({ execute: async () => ({ wrong: true }), approval: approvalSpec({ required: () => false }) }))
  await assert.rejects(malformed.invoke({ id: 'A41', amount: 5 }, direct), { code: 'INVALID_OUTPUT' })
})

test('scope() evaluates required after prepare/check and executes directly below the threshold', async () => {
  const base = memoryCheckpointStore()
  const reads = []
  const writes = []
  const store = {
    async read(key) { reads.push(key); return base.read(key) },
    async compareAndSwap(key, expected, next) { writes.push(key); return base.compareAndSwap(key, expected, next) },
  }
  const receipts = new Map()
  const keys = []
  let predicateCalls = 0
  let executeCalls = 0
  let checks = 0
  const refund = tool(spec({
    approval: {
      required: (data) => { predicateCalls++; return data.amount > 100 },
      summary: ({ id, amount }) => 'Refund ' + id + ' for ' + amount,
      reviewer: (who, args) => who.user === 'manager' && args.id === 'A41',
      reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    },
    async execute(args, ctx) {
      await ctx.checkAccess()
      executeCalls++
      keys.push(ctx.idempotencyKey)
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      const output = { reference: 'R-' + args.id, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
  }))
  const approvals = createToolApprovals({ name: 'returns', version: '1', store, tools: [refund] })
  const { tools: scoped, pending, finalize } = approvals.scope()
  const scopedRefund = scoped[0]
  assert.equal(scopedRefund.requiresApproval, true)

  const direct = context(owner, async () => { checks++ })
  const output = await scopedRefund.invoke({ id: 'A41', amount: 50 }, direct)
  assert.deepEqual(JSON.parse(output), { reference: 'R-A41', amount: 50 })
  assert.equal(executeCalls, 1)
  assert.ok(checks >= 1)
  assert.equal(predicateCalls, 1)
  assert.equal(pending(), false, 'a direct conditional write must not create a draft')
  assert.deepEqual(reads, [], 'a direct conditional write must not read durable state')
  assert.deepEqual(writes, [], 'a direct conditional write must not persist durable state')
  const expectedKey = createHash('sha256')
    .update(JSON.stringify([owner.tenant, 'returns', 'refund', { amount: 50, id: 'A41' }]))
    .digest('hex')
  assert.equal(keys[0], expectedKey)
  assert.equal(
    approvalDirectKey(owner.tenant, 'returns', 'refund', { id: 'A41', amount: 50 }),
    expectedKey,
  )
  assert.equal(
    approvalDirectRunId(owner.tenant, 'returns', 'refund', { id: 'A41', amount: 50 }),
    approvalDirectRunId(owner.tenant, 'returns', 'refund', { amount: 50, id: 'A41' }),
  )
  // A repeated direct call reuses the idempotency key; the tool dedupes its receipt.
  assert.equal(await scopedRefund.invoke({ amount: 50, id: 'A41' }, direct), output)
  assert.equal(executeCalls, 2)
  assert.equal(keys[1], keys[0])
  assert.equal(receipts.size, 1)
  assert.deepEqual(writes, [])

  // Authorization, access checks and predicate errors still fail closed through the scope.
  await assert.rejects(scopedRefund.invoke({ id: 'A41', amount: 50 }, context({ tenant: 'shop', user: 'kai' })), { code: 'DENIED' })
  await assert.rejects(
    scopedRefund.invoke({ id: 'A41', amount: 50 }, context(owner, async () => { throw new Error('revoked') })),
    (error) => error.message === 'revoked',
  )
  const before = executeCalls
  const broken = tool(spec({ approval: approvalSpec({ required: () => { throw new Error('boom') } }) }))
  const brokenScope = createToolApprovals({ name: 'returns', version: '1', store, tools: [broken] }).scope([broken.name])
  await assert.rejects(
    brokenScope.tools[0].invoke({ id: 'A41', amount: 5 }, context(owner)),
    { code: 'INVALID_INPUT' },
  )
  assert.equal(brokenScope.pending(), false)
  assert.equal(executeCalls, before)
  assert.deepEqual(writes, [])
})

test('required true suspends, keeps reviewer separation and never re-evaluates on recovery', async () => {
  const store = memoryCheckpointStore()
  const receipts = new Map()
  let predicateCalls = 0
  let executeCalls = 0
  const refund = tool(spec({
    approval: {
      required: () => {
        predicateCalls++
        return true
      },
      summary: ({ id, amount }) => 'Refund ' + id + ' for ' + amount,
      reviewer: (who, args, review) => who.user === 'manager' && args.id === 'A41' && review.owner.user === 'lin',
      reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    },
    async execute(args, ctx) {
      await ctx.checkAccess()
      executeCalls++
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      const output = { reference: 'R-' + args.id, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
  }))
  const approvals = createToolApprovals({ name: 'returns', version: '1', store, tools: [refund] })
  const { tools: scoped, pending, finalize } = approvals.scope()
  const scopedRefund = scoped[0]

  await assert.rejects(scopedRefund.invoke({ id: 'A41', amount: 500 }, context(owner)), { code: 'TOOL_FAILED' })
  assert.equal(pending(), true)
  assert.equal(predicateCalls, 1)
  assert.equal(executeCalls, 0)
  assert.equal(receipts.size, 0)

  const draft = await finalize(guard)
  assert.equal(draft.status, 'pending_approval')
  assert.equal(draft.approval.tool, 'refund')
  assert.equal(draft.approval.message, 'Refund A41 for 500')
  assert.match(draft.runId, /^[0-9a-f-]{36}$/)
  assert.equal(predicateCalls, 1)
  assert.equal(executeCalls, 0)
  assert.deepEqual(await approvals.status(draft.runId, owner, guard), { runId: draft.runId, status: 'pending_approval' })

  // The owner cannot review their own write; an unrelated reviewer is denied; the manager can.
  await assert.rejects(approvals.resume(draft.runId, owner, { decision: 'approve' }, guard), { code: 'DENIED' })
  await assert.rejects(approvals.resume(draft.runId, { tenant: 'shop', user: 'other' }, { decision: 'approve' }, guard), { code: 'DENIED' })
  assert.equal(executeCalls, 0)
  assert.equal(predicateCalls, 1, 'a suspended gate must not re-evaluate required before review')

  const approved = await approvals.resume(draft.runId, manager, { decision: 'approve' }, guard)
  assert.deepEqual(approved, { runId: draft.runId, status: 'completed' })
  assert.equal(executeCalls, 1)
  assert.equal(predicateCalls, 1, 'recovery executes the approved snapshot without re-evaluating required')
  assert.equal(receipts.size, 1)
  assert.deepEqual(await approvals.status(draft.runId, owner, guard), { runId: draft.runId, status: 'completed' })
  assert.equal(predicateCalls, 1)

})

test('a lost reply stays running until an approved reconcile reads the alias receipt', async () => {
  const store = memoryCheckpointStore()
  const receipts = new Map()
  let executeCalls = 0
  let readCalls = 0
  const payout = tool(spec({
    approval: {
      summary: 'Payout',
      reviewer: (who) => who.user === 'manager',
      reconcile: ({ idempotencyKey }) => {
        readCalls++
        return receipts.get(idempotencyKey) ?? null
      },
    },
    async execute(args, ctx) {
      await ctx.checkAccess()
      executeCalls++
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      const output = { reference: 'R-' + args.id, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      throw new Error('response lost after commit')
    },
  }))
  const approvals = createToolApprovals({ name: 'payout', version: '1', store, tools: [payout] })
  const { tools, pending, finalize } = approvals.scope()
  await assert.rejects(tools[0].invoke({ id: 'A41', amount: 500 }, context(owner)), { code: 'TOOL_FAILED' })
  assert.equal(pending(), true)
  const draft = await finalize(guard)
  const running = await approvals.resume(draft.runId, manager, { decision: 'approve' }, guard)
  assert.deepEqual(running, { runId: draft.runId, status: 'running' })
  assert.equal(executeCalls, 1, 'a lost reply must not be retried automatically')
  assert.equal(receipts.size, 1)
  assert.equal(readCalls, 0)

  // The approval.reconcile alias is used through the durable readReceipt path.
  const settled = await approvals.resume(draft.runId, manager, { decision: 'reconcile' }, guard)
  assert.deepEqual(settled, { runId: draft.runId, status: 'completed' })
  assert.equal(executeCalls, 1)
  assert.ok(readCalls >= 1)
  assert.deepEqual(await approvals.status(draft.runId, owner, guard), { runId: draft.runId, status: 'completed' })
})

test('bindPlan rejects a legacy plan-only router and requires an explicit planRoute', async () => {
  const store = memoryCheckpointStore()
  const refund = tool(spec({ approval: approvalSpec() }))
  const trigger = { name: 'replenishStock', description: 'Plan a restock', parameters: {}, async invoke() { return '{}' } }
  const router = {
    handles: (name) => name === 'refund',
    plan: async (input) => ({ owner, tool: 'refund', input, summary: 'planned' }),
    submit: async (draft) => ({
      status: 'pending_approval', runId: '00000000-0000-4000-8000-000000000000',
      approval: { tool: draft.tool, message: 'planned' },
    }),
    status: async () => undefined,
    resume: async () => undefined,
  }
  // Legacy implicit trigger (`plan` without `planRoute`) is rejected.
  assert.throws(
    () => createToolApprovals({ name: 'office', version: '1', store, tools: [trigger, refund], router }),
    (error) => error.code === 'INVALID_INPUT' && error.message.includes('tool approval'),
  )
  // planRoute without a plan callback, or with invalid targets, is also rejected.
  assert.throws(
    () => createToolApprovals({
      name: 'office', version: '1', store, tools: [trigger, refund],
      router: { ...router, plan: undefined, planRoute: { trigger: 'replenishStock', targets: ['refund'] } },
    }),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(
    () => createToolApprovals({
      name: 'office', version: '1', store, tools: [trigger, refund],
      router: { ...router, planRoute: { trigger: 'refund', targets: ['refund'] } },
    }),
    { code: 'INVALID_INPUT' },
  )
  // An explicit planRoute still binds the planning trigger; the plan callback creates a draft.
  // Router-owned write targets are not host tools (they are handled by the router/inbox).
  const approvals = createToolApprovals({
    name: 'office', version: '1', store, tools: [trigger],
    router: { ...router, planRoute: { trigger: 'replenishStock', targets: ['refund'] } },
  })
  const { tools: scoped, pending, finalize } = approvals.scope()
  const scopedTrigger = scoped.find(entry => entry.name === 'replenishStock')
  await assert.rejects(scopedTrigger.invoke({ id: 'A41' }, context(owner)), { code: 'TOOL_FAILED' })
  assert.equal(pending(), true)
  const draft = await finalize(guard)
  assert.equal(draft.status, 'pending_approval')
  assert.equal(draft.approval.tool, 'refund')
  assert.equal(draft.approval.message, 'planned')
})

test('composed apps execute conditional approvals directly and suspend larger writes', async () => {
  const store = memoryCheckpointStore()
  const receipts = new Map()
  let executeCalls = 0
  const refund = tool(spec({
    approval: {
      required: ({ amount }) => amount > 100,
      summary: ({ id, amount }) => 'Refund ' + id + ' for ' + amount,
      reviewer: (who) => who.user === 'manager',
    },
    readReceipt: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    async execute(args, ctx) {
      await ctx.checkAccess()
      executeCalls++
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      const output = { reference: 'R-' + args.id, amount: args.amount }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
  }))
  const sessions = new Map([['customer-session', 'lin'], ['manager-session', 'manager']])
  const app = await createApp({
    tenant: 'shop',
    authenticate: (session) => {
      const user = sessions.get(session)
      return user ? { tenant: 'shop', user } : null
    },
    model: { script: scripted({ tool: 'refund', args: { id: 'A41', amount: 500 } }) },
    tools: [refund],
    approvals: { name: 'returns', version: '1', store },
  })
  try {
    const pending = await app.run('customer-session', 'refund a large order')
    assert.equal(pending.status, 'pending_approval')
    assert.equal(pending.approval.message, 'Refund A41 for 500')
    assert.equal(executeCalls, 0)
    await assert.rejects(app.resume('customer-session', pending.runId, { decision: 'approve' }), { code: 'DENIED' })
    const approved = await app.resume('manager-session', pending.runId, { decision: 'approve' })
    assert.equal(approved.status, 'completed')
    assert.equal(executeCalls, 1)
  } finally {
    await app.close()
  }
  const small = await createApp({
    tenant: 'shop',
    authenticate: (session) => session === 'customer-session' ? owner : null,
    model: { script: scripted({ tool: 'refund', args: { id: 'A41', amount: 20 } }) },
    tools: [refund],
    approvals: { name: 'returns', version: '1', store },
  })
  try {
    const outcome = await small.run('customer-session', 'refund a small order')
    assert.equal(outcome.status, 'completed')
    assert.deepEqual(outcome.receipts, ['refund'])
    assert.equal(executeCalls, 2)
  } finally {
    await small.close()
  }
})
