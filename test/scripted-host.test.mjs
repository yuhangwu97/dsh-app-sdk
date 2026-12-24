import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createApp, createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { parseHostModel, modelTarget } from '../dist/runtime/model.js'

const who = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const repo = new URL('..', import.meta.url).pathname
const example = new URL('../examples/tool-approval.mjs', import.meta.url).pathname
const usage15 = { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadTokens: null }

function hostRequest(results = [], tools = []) {
  return { input: 'ping', tools, results, signal: new AbortController().signal }
}

function lookupTool(calls = []) {
  return tool({
    name: 'lookup',
    description: 'Look up an order',
    input: z.object({ id: z.string() }),
    output: z.object({ days: z.int() }),
    authorize: (who, args) => who.tenant === 'shop' && who.user === 'lin' && args.id === 'A41',
    execute: (args) => {
      calls.push(args)
      return { days: 4 }
    },
  })
}

test('scripted() returns a host model mapping steps to HostStepResults with legacy synthetic usage', () => {
  const model = scripted('first', { tool: 'lookup', args: { id: 'A41' } }, 'third')
  assert.equal(model.protocol, 'host')
  assert.equal(model.name, 'scripted')
  assert.equal(typeof model.step, 'function')
  assert.deepEqual(parseHostModel(model), model)

  assert.deepEqual(model.step(hostRequest([])), { text: 'first', usage: usage15 })
  const call = { tool: 'lookup', args: { id: 'A41' } }
  assert.deepEqual(model.step(hostRequest([{ tool: 'x', args: {}, result: 'y' }])), { ...call, usage: usage15 })
  assert.deepEqual(model.step(hostRequest([{}, {}])), { text: 'third', usage: usage15 })
  // Out-of-steps fallback matches the historical scripted() behavior.
  assert.deepEqual(model.step(hostRequest([{}, {}, {}])), { text: 'No more scripted steps', usage: usage15 })
  // The step index comes from the number of collected tool results, so a reused/concurrent
  // model instance serves each run independently and never shares a mutable index.
  const shared = scripted({ tool: 'lookup', args: {} }, 'done')
  assert.deepEqual(shared.step(hostRequest([])), { tool: 'lookup', args: {}, usage: usage15 })
  assert.deepEqual(shared.step(hostRequest([{ tool: 't', args: {}, result: '' }])), { text: 'done', usage: usage15 })
  assert.deepEqual(shared.step(hostRequest([])), { tool: 'lookup', args: {}, usage: usage15 })
  // Steps are not mutated by the host runner's structuredClone.
  const args = { id: 'A41' }
  const direct = scripted({ tool: 'lookup', args })
  direct.step(hostRequest([]))
  assert.deepEqual(args, { id: 'A41' })
})

test('createAgent runs scripted() through the host runtime without DSH (direct and legacy {script} forms)', async () => {
  const calls = []
  const lookup = lookupTool(calls)
  const agent = createAgent({
    tools: [lookup],
    requiredTools: ['lookup'],
    model: scripted({ tool: 'lookup', args: { id: 'A41' } }, 'Four days left.'),
  })
  // Host models report the host profile without probing the optional DSH runtime.
  assert.deepEqual(await agent.ready(), { profile: 'host', tools: ['lookup'], plugins: [] })
  const result = await agent.run('Check order A41', who)
  assert.equal(result.text, 'Four days left.')
  assert.deepEqual(result.receipts, ['lookup'])
  assert.deepEqual(result.executedTools, ['lookup'])
  assert.equal(result.modelCalls, 2)
  assert.deepEqual(result.usage, { inputTokens: 20, outputTokens: 10, totalTokens: 30, cacheReadTokens: null })
  assert.deepEqual(calls, [{ id: 'A41' }])

  // Legacy `{ script: scripted(...) }` wrapper unwraps to the same host model path.
  const legacy = createAgent({
    tools: [lookupTool()],
    model: { script: scripted({ tool: 'lookup', args: { id: 'A41' } }, 'Legacy ok') },
  })
  assert.deepEqual(await legacy.ready(), { profile: 'host', tools: ['lookup'], plugins: [] })
  assert.equal((await legacy.run('check', who)).text, 'Legacy ok')

  // Legacy raw Script callbacks still configure the DSH script route (not a host model).
  assert.equal(parseHostModel({ script: (_request, index) => 'ok' + index }), undefined)
  assert.equal(modelTarget({ script: (_request, index) => 'ok' + index }), undefined)
  // A direct HostModel rejects DSH plugins; the legacy `{ script: HostModel }` wrapper keeps
  // the historical DSH script path for plugin agents (covered by test/dsh.test.mjs).
  assert.throws(() => createAgent({
    model: scripted('x'),
    plugins: [{ id: 'p', name: 'p', entry: 'file:///unused.mjs', tools: ['t'] }],
  }), { code: 'INVALID_INPUT' })
  // Malformed host model wrappers fail closed.
  for (const bad of [
    { script: { protocol: 'host', name: 'missing-step' } },
    { script: { protocol: 'host', name: 'x', step: () => ({ text: 'x' }), extra: 1 } },
    { script: { protocol: 'host', name: 'x', step: () => ({ text: 'x' }) }, extra: 1 },
    { script: 'not-a-model' },
  ]) {
    await assert.rejects(async () => createAgent({ model: bad }).run('x', who), { code: 'INVALID_INPUT' })
    await assert.rejects(async () => {
      const app = await createApp({ tenant: 'shop', authenticate: () => who, model: bad })
      try {
        await app.run('s', 'x')
      } finally {
        await app.close()
      }
    }, { code: 'INVALID_INPUT' })
  }
})

test('host models receive host step requests and concurrent scripted runs keep independent step indexes', async () => {
  const seen = []
  const lookup = lookupTool()
  const agent = createAgent({
    tools: [lookup],
    model: {
      protocol: 'host',
      name: 'inspector',
      step: (request) => {
        seen.push({
          input: request.input,
          tools: request.tools.map((entry) => entry.name),
          results: request.results.map((entry) => [entry.tool, entry.args, entry.result]),
        })
        return request.results.length === 0
          ? { tool: 'lookup', args: { id: 'A41' } }
          : { text: 'done' }
      },
    },
  })
  assert.equal((await agent.run('hello', who)).text, 'done')
  assert.equal(seen.length, 2)
  assert.deepEqual(seen[0], { input: 'hello', tools: ['lookup'], results: [] })
  assert.deepEqual(seen[1], {
    input: 'hello',
    tools: ['lookup'],
    results: [['lookup', { id: 'A41' }, '{"days":4}']],
  })

  // One shared scripted model instance drives two concurrent multi-step runs.
  const shared = scripted({ tool: 'lookup', args: { id: 'A41' } }, 'done')
  const concurrent = createAgent({ tools: [lookupTool()], model: shared })
  const rows = await Promise.all([concurrent.run('a', who), concurrent.run('b', who)])
  assert.deepEqual(rows.map((row) => row.text), ['done', 'done'])
  assert.ok(rows.every((row) => row.modelCalls === 2 && row.receipts[0] === 'lookup'))
})

test('createApp with scripted() host model supports auto tool calls and the approvals flow', async () => {
  let executeCalls = 0
  const receipts = new Map()
  const refund = tool({
    name: 'refund',
    description: 'Refund an order',
    input: z.object({ id: z.string(), amount: z.number().positive() }),
    output: z.object({ reference: z.string() }),
    authorize: (principal, args) => principal.tenant === 'shop' && principal.user === 'lin' && args.id === 'A41',
    approval: {
      required: true,
      summary: ({ id, amount }) => 'Refund ' + id + ' for ' + amount,
      reviewer: (reviewer, _args, review) =>
        reviewer.tenant === 'shop' && reviewer.user === 'manager' && reviewer.user !== review.owner.user,
      reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    },
    async execute({ id }, ctx) {
      await ctx.checkAccess()
      executeCalls += 1
      const existing = receipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      const output = { reference: 'R-' + id }
      receipts.set(ctx.idempotencyKey, { status: 'completed', output })
      return output
    },
  })
  const sessions = new Map([
    ['customer-session', 'lin'],
    ['manager-session', 'manager'],
  ])
  const authenticate = (session) => {
    const user = sessions.get(session)
    return user ? { tenant: 'shop', user } : null
  }
  const store = memoryCheckpointStore()
  const app = await createApp({
    tenant: 'shop',
    authenticate,
    model: scripted({ tool: 'refund', args: { id: 'A41', amount: 500 } }, '已提交退款申请。'),
    tools: [refund],
    approvals: { name: 'returns', version: '1', store },
  })
  try {
    const pending = await app.run('customer-session', '请申请订单 A41 退款')
    assert.equal(pending.status, 'pending_approval')
    assert.equal(pending.approval.message, 'Refund A41 for 500')
    assert.equal(executeCalls, 0)
    // The owner cannot approve their own write.
    await assert.rejects(app.resume('customer-session', pending.runId, { decision: 'approve' }), {
      code: 'DENIED',
    })
    assert.equal(executeCalls, 0)
    const approved = await app.resume('manager-session', pending.runId, { decision: 'approve' })
    assert.equal(approved.status, 'completed')
    assert.equal(executeCalls, 1)
  } finally {
    await app.close()
  }

  // Reject never executes the write; legacy `{ script: scripted(...) }` uses the same flow.
  const rejecting = await createApp({
    tenant: 'shop',
    authenticate,
    model: { script: scripted({ tool: 'refund', args: { id: 'A41', amount: 700 } }, '已提交退款申请。') },
    tools: [refund],
    approvals: { name: 'returns', version: '1', store },
  })
  try {
    const pending = await rejecting.run('customer-session', '再申请一次')
    assert.equal(pending.status, 'pending_approval')
    const rejected = await rejecting.resume('manager-session', pending.runId, { decision: 'reject' })
    assert.equal(rejected.status, 'rejected')
    assert.equal(executeCalls, 1)
  } finally {
    await rejecting.close()
  }

  // Lost reply: the execute commits a receipt then reports an error. Approve leaves the run
  // running and reconcile reads the authoritative receipt without executing again.
  let lostCalls = 0
  const lostReceipts = new Map()
  const lost = tool({
    name: 'payout',
    description: 'Payout a refund',
    input: z.object({ id: z.string() }),
    output: z.object({ reference: z.string() }),
    authorize: () => true,
    approval: {
      required: true,
      summary: 'Payout',
      reviewer: (reviewer) => reviewer.user === 'manager',
      reconcile: ({ idempotencyKey }) => lostReceipts.get(idempotencyKey) ?? null,
    },
    async execute({ id }, ctx) {
      await ctx.checkAccess()
      lostCalls += 1
      const existing = lostReceipts.get(ctx.idempotencyKey)
      if (existing?.status === 'completed') return existing.output
      lostReceipts.set(ctx.idempotencyKey, { status: 'completed', output: { reference: 'P-' + id } })
      throw new Error('response lost after commit')
    },
  })
  const lostApp = await createApp({
    tenant: 'shop',
    authenticate,
    model: scripted({ tool: 'payout', args: { id: 'A41' } }, '已提交打款申请。'),
    tools: [lost],
    approvals: { name: 'payouts', version: '1', store: memoryCheckpointStore() },
  })
  try {
    const pending = await lostApp.run('customer-session', '请打款')
    assert.equal(pending.status, 'pending_approval')
    const running = await lostApp.resume('manager-session', pending.runId, { decision: 'approve' })
    assert.equal(running.status, 'running')
    assert.equal(lostCalls, 1)
    const settled = await lostApp.resume('manager-session', pending.runId, { decision: 'reconcile' })
    assert.equal(settled.status, 'completed')
    assert.equal(lostCalls, 1)
  } finally {
    await lostApp.close()
  }
})

test('createApp with a plain scripted host model completes a text turn and exposes usage', async () => {
  const app = await createApp({
    tenant: 'shop',
    authenticate: () => who,
    model: scripted('local answer'),
  })
  try {
    const result = await app.run('session', 'question')
    assert.equal(result.status, 'completed')
    assert.equal(result.text, 'local answer')
    assert.equal(result.modelCalls, 1)
    assert.deepEqual(result.usage, usage15)
  } finally {
    await app.close()
  }
})

test('examples/tool-approval.mjs runs all approval actions with a scripted host model', () => {
  const run = (action) => {
    const result = spawnSync(process.execPath, [example, action], { cwd: repo, encoding: 'utf8', timeout: 60_000 })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  const auto = run('auto')
  assert.match(auto, /status: 'completed'/)
  assert.match(auto, /receipts: \[ 'refund' \]/)
  assert.match(auto, /totalTokens: 30/)

  const approve = run('approve')
  assert.match(approve, /status: 'pending_approval'/)
  assert.match(approve, /确认退款申请 A41，订单版本 7，金额 20000/)
  assert.match(approve, /status: 'completed'/)
  assert.doesNotMatch(approve, /status: 'running'/)

  const reject = run('reject')
  assert.match(reject, /status: 'pending_approval'/)
  assert.match(reject, /status: 'rejected'/)
  assert.doesNotMatch(reject, /status: 'completed'/)

  const lost = run('lost-reply')
  assert.match(lost, /status: 'pending_approval'/)
  assert.match(lost, /status: 'running'/)
  assert.match(lost, /status: 'completed'/)
})
