import test from 'node:test'
import assert from 'node:assert/strict'
import { AppError, DshError, createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { metricsModel, wrapModel } from '@yuhangwu97/dsh-app-sdk/runtime'

const who = { tenant: 'shop', user: 'lin' }
const usage10 = { inputTokens: 6, outputTokens: 4, totalTokens: 10, cacheReadTokens: 2 }

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AppError('ABORTED'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new AppError('ABORTED'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function makeTimedTool(name, delayMs, tracker) {
  return tool({
    name,
    description: 'Timed tool ' + name,
    input: z.object({ id: z.string() }),
    output: z.object({ tool: z.string(), id: z.string() }),
    authorize: (principal) => principal.tenant === 'shop' && principal.user === 'lin',
    async execute({ id }, context) {
      tracker.active++
      tracker.maxActive = Math.max(tracker.maxActive, tracker.active)
      try {
        await sleep(delayMs, context.signal)
        tracker.finished.push(name + ':' + id)
        return { tool: name, id }
      } finally {
        tracker.active--
      }
    },
  })
}

test('default HostModel behavior stays 100% sequential and rejects toolCalls without opt-in', async () => {
  const seen = []
  const lookup = tool({
    name: 'lookup',
    description: 'Look up an order',
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string() }),
    authorize: () => true,
    execute: ({ id }) => {
      seen.push(id)
      return { id }
    },
  })

  // Single-tool sequential flow works identically by default.
  const seqAgent = createAgent({
    tools: [lookup],
    model: {
      protocol: 'host',
      name: 'seq-host',
      step: ({ results }) => {
        if (results.length === 0) return { tool: 'lookup', args: { id: 'A1' }, usage: usage10 }
        return { text: 'done:' + results[0].result, usage: usage10 }
      },
    },
  })
  const seqRes = await seqAgent.run('check A1', who)
  assert.equal(seqRes.text, 'done:{"id":"A1"}')
  assert.deepEqual(seen, ['A1'])

  // Without opt-in, returning toolCalls fails closed with INVALID_OUTPUT.
  const multiModel = {
    protocol: 'host',
    name: 'multi-host',
    step: () => ({ toolCalls: [{ tool: 'lookup', args: { id: 'A2' } }] }),
  }
  const defaultAgent = createAgent({ tools: [lookup], model: multiModel })
  await assert.rejects(() => defaultAgent.run('check', who), (err) => {
    assert.ok(err instanceof DshError)
    assert.equal(err.code, 'INVALID_OUTPUT')
    return true
  })

  // Explicit parallelToolCalls: false also rejects toolCalls.
  const explicitOff = createAgent({ tools: [lookup], model: multiModel, parallelToolCalls: false })
  await assert.rejects(() => explicitOff.run('check', who), { code: 'INVALID_OUTPUT' })
  assert.deepEqual(seen, ['A1'])
})

test('opt-in options validate bounds and reject conflicting or invalid values', () => {
  const model = { protocol: 'host', name: 'noop', step: () => ({ text: 'ok' }) }
  for (const bad of [
    { parallelToolCalls: 'yes' },
    { toolConcurrency: 0 },
    { toolConcurrency: -1 },
    { toolConcurrency: 1.5 },
    { toolConcurrency: 9 },
    { toolConcurrency: '2' },
    { parallelToolCalls: false, toolConcurrency: 2 },
    { toolTimeoutMs: 0 },
    { toolTimeoutMs: -5 },
    { toolTimeoutMs: 300_001 },
    { toolTimeoutMs: 1.5 },
  ]) {
    assert.throws(() => createAgent({ model, ...bad }), { code: 'INVALID_INPUT' })
  }
})

test('bounded parallel execution returns deterministic input-order results, receipts, events, and traces', async () => {
  const tracker = { active: 0, maxActive: 0, finished: [] }
  const tools = [
    makeTimedTool('a', 60, tracker),
    makeTimedTool('b', 40, tracker),
    makeTimedTool('c', 20, tracker),
    makeTimedTool('d', 10, tracker),
  ]
  const seenRequests = []
  const events = []
  const traces = []

  const agent = createAgent({
    tools,
    requiredTools: ['a', 'b', 'c', 'd'],
    toolConcurrency: 2,
    onEvent: (event) => { events.push(event) },
    onTrace: (trace) => { traces.push(trace) },
    model: {
      protocol: 'host',
      name: 'parallel-host',
      step: (request) => {
        seenRequests.push(structuredClone(request.results))
        if (request.results.length === 0) {
          return {
            toolCalls: [
              { id: 'c0', tool: 'a', args: { id: '1' } },
              { id: 'c1', tool: 'b', args: { id: '2' } },
              { id: 'c2', tool: 'c', args: { id: '3' } },
              { id: 'c3', tool: 'd', args: { id: '4' } },
            ],
            usage: usage10,
          }
        }
        return {
          text: request.results.map((r) => r.tool + '=' + JSON.parse(r.result).id).join(','),
          usage: usage10,
        }
      },
    },
  })

  const result = await agent.run('fetch all four', who)
  assert.equal(tracker.maxActive, 2, 'concurrency must be bounded by toolConcurrency')
  assert.notDeepEqual(tracker.finished, ['a:1', 'b:2', 'c:3', 'd:4'], 'faster tools complete out of input order')
  assert.equal(result.text, 'a=1,b=2,c=3,d=4')
  assert.deepEqual(result.receipts, ['a', 'b', 'c', 'd'])
  assert.deepEqual(result.executedTools, ['a', 'b', 'c', 'd'])
  assert.equal(result.modelCalls, 2)
  assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 8, totalTokens: 20, cacheReadTokens: 4 })

  // Model step 2 received results in deterministic input order.
  assert.deepEqual(
    seenRequests[1].map((entry) => ({ tool: entry.tool, args: entry.args, result: JSON.parse(entry.result) })),
    [
      { tool: 'a', args: { id: '1' }, result: { tool: 'a', id: '1' } },
      { tool: 'b', args: { id: '2' }, result: { tool: 'b', id: '2' } },
      { tool: 'c', args: { id: '3' }, result: { tool: 'c', id: '3' } },
      { tool: 'd', args: { id: '4' }, result: { tool: 'd', id: '4' } },
    ],
  )

  // Runtime events include tool.start for every tool and tool.result in deterministic input order.
  assert.deepEqual(
    events.filter((e) => e.type === 'tool.result').map((e) => e.name),
    ['a', 'b', 'c', 'd'],
  )
  assert.deepEqual(
    events.filter((e) => e.type === 'tool.start').map((e) => e.name).sort(),
    ['a', 'b', 'c', 'd'],
  )

  // Trace records 2 model calls and 4 succeeded tool spans.
  assert.equal(traces.length, 1)
  assert.equal(traces[0].operations.filter((op) => op.kind === 'model' && op.status === 'succeeded').length, 2)
  assert.equal(traces[0].operations.filter((op) => op.kind === 'tool' && op.status === 'succeeded').length, 4)
})

test('parallelToolCalls: true with toolConcurrency: 1 runs multi-tool turns sequentially and mixes with single-tool turns', async () => {
  const tracker = { active: 0, maxActive: 0, finished: [] }
  const t1 = makeTimedTool('t1', 15, tracker)
  const t2 = makeTimedTool('t2', 5, tracker)

  const agent = createAgent({
    tools: [t1, t2],
    parallelToolCalls: true,
    toolConcurrency: 1,
    model: {
      protocol: 'host',
      name: 'mixed-host',
      step: ({ results }) => {
        if (results.length === 0) {
          return {
            toolCalls: [
              { tool: 't1', args: { id: '1' } },
              { tool: 't2', args: { id: '2' } },
            ],
          }
        }
        if (results.length === 2) {
          return { tool: 't1', args: { id: '3' } }
        }
        return { text: 'count=' + results.length }
      },
    },
  })

  const res = await agent.run('mixed turns', who)
  assert.equal(tracker.maxActive, 1)
  assert.deepEqual(tracker.finished, ['t1:1', 't2:2', 't1:3'])
  assert.equal(res.text, 'count=3')
  assert.deepEqual(res.receipts, ['t1', 't2', 't1'])
  assert.equal(res.modelCalls, 3)
})

test('security: authorize failure returns DENIED (root cause over fail-fast abort) and aborts slow siblings', async () => {
  let slowAborted = false
  let unauthorizedExecuted = false

  const slowOk = tool({
    name: 'slow_ok',
    description: 'Slow authorized tool',
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    authorize: () => true,
    async execute(_args, context) {
      context.signal.addEventListener('abort', () => { slowAborted = true }, { once: true })
      await sleep(300, context.signal)
      return { ok: true }
    },
  })

  const restricted = tool({
    name: 'restricted',
    description: 'Denied tool',
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    authorize: () => false,
    execute: () => {
      unauthorizedExecuted = true
      return { ok: true }
    },
  })

  const agent = createAgent({
    tools: [slowOk, restricted],
    parallelToolCalls: true,
    toolConcurrency: 2,
    model: {
      protocol: 'host',
      name: 'auth-host',
      step: () => ({
        toolCalls: [
          { tool: 'slow_ok', args: {} },
          { tool: 'restricted', args: {} },
        ],
      }),
    },
  })

  await assert.rejects(() => agent.run('run both', who), (err) => {
    assert.ok(err instanceof DshError)
    assert.equal(err.code, 'DENIED')
    return true
  })
  assert.equal(unauthorizedExecuted, false, 'unauthorized execute must never run')
  assert.equal(slowAborted, true, 'fail-fast must abort sibling in-flight call')
})

test('security: checkAccess is enforced before, during, and after parallel tool execution', async () => {
  let checks = 0
  let revokeAt = 999
  const safeTool = tool({
    name: 'read_item',
    description: 'Read item',
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string() }),
    authorize: () => true,
    execute: ({ id }) => ({ id }),
  })

  const agent = createAgent({
    tools: [safeTool],
    parallelToolCalls: true,
    checkAccess: async () => {
      checks++
      if (checks >= revokeAt) throw new AppError('DENIED', 'revoked')
    },
    model: {
      protocol: 'host',
      name: 'access-host',
      step: ({ results }) => {
        if (results.length === 0) {
          return {
            toolCalls: [
              { tool: 'read_item', args: { id: '1' } },
              { tool: 'read_item', args: { id: '2' } },
            ],
          }
        }
        return { text: 'ok' }
      },
    },
  })

  // Normal run invokes checkAccess multiple times (initial, pre-batch, per-tool, post-batch, next step, finalize).
  const ok = await agent.run('read', who)
  assert.equal(ok.text, 'ok')
  assert.ok(checks >= 5)

  // Revocation mid-batch fails closed with DENIED.
  checks = 0
  revokeAt = 3
  await assert.rejects(() => agent.run('read again', who), { code: 'DENIED' })
})

test('security: requiresApproval tools MUST never bypass approval in parallel tool turns', async () => {
  let writeExecuted = false
  let conditionalWriteExecuted = false

  const approvalWrite = tool({
    name: 'transfer_funds',
    description: 'Approval-gated transfer',
    input: z.object({ amount: z.number() }),
    output: z.object({ ok: z.boolean() }),
    authorize: () => true,
    approval: {
      message: 'Approve transfer',
      reviewer: () => true,
    },
    readReceipt: () => null,
    execute: () => {
      writeExecuted = true
      return { ok: true }
    },
  })

  const conditionalWrite = tool({
    name: 'conditional_refund',
    description: 'Conditional approval-gated refund',
    input: z.object({ amount: z.number() }),
    output: z.object({ ok: z.boolean() }),
    authorize: () => true,
    approval: {
      required: ({ amount }) => amount > 100,
      message: 'Approve refund',
      reviewer: () => true,
    },
    readReceipt: () => null,
    execute: () => {
      conditionalWriteExecuted = true
      return { ok: true }
    },
  })

  const readOnly = tool({
    name: 'balance',
    description: 'Check balance',
    input: z.object({}),
    output: z.object({ balance: z.number() }),
    authorize: () => true,
    execute: () => ({ balance: 500 }),
  })

  // Always-approval tool fails closed with NOT_CONFIGURED and never executes.
  const agent1 = createAgent({
    tools: [readOnly, approvalWrite],
    parallelToolCalls: true,
    model: {
      protocol: 'host',
      name: 'approval-host',
      step: () => ({
        toolCalls: [
          { tool: 'balance', args: {} },
          { tool: 'transfer_funds', args: { amount: 50 } },
        ],
      }),
    },
  })
  await assert.rejects(() => agent1.run('transfer', who), (err) => {
    assert.ok(err instanceof DshError)
    assert.equal(err.code, 'NOT_CONFIGURED')
    return true
  })
  assert.equal(writeExecuted, false)

  // Conditional-approval tool also carries requiresApproval: true and fails closed without approvalScope.
  const agent2 = createAgent({
    tools: [conditionalWrite],
    parallelToolCalls: true,
    model: {
      protocol: 'host',
      name: 'cond-approval-host',
      step: () => ({
        toolCalls: [{ tool: 'conditional_refund', args: { amount: 10 } }],
      }),
    },
  })
  await assert.rejects(() => agent2.run('refund', who), { code: 'NOT_CONFIGURED' })
  assert.equal(conditionalWriteExecuted, false)
})

test('per-tool timeout, external abort signal, and overall run timeout abort cleanly with ABORTED', async () => {
  let abortedCount = 0
  const slowTool = tool({
    name: 'slow',
    description: 'Slow tool',
    input: z.object({ ms: z.number() }),
    output: z.object({ done: z.boolean() }),
    authorize: () => true,
    async execute({ ms }, context) {
      context.signal.addEventListener('abort', () => { abortedCount++ }, { once: true })
      await sleep(ms, context.signal)
      return { done: true }
    },
  })

  // 1. Per-tool timeout via toolTimeoutMs.
  const perToolTimeoutAgent = createAgent({
    tools: [slowTool],
    parallelToolCalls: true,
    toolTimeoutMs: 30,
    model: {
      protocol: 'host',
      name: 'timeout-host',
      step: () => ({ toolCalls: [{ tool: 'slow', args: { ms: 500 } }] }),
    },
  })
  await assert.rejects(() => perToolTimeoutAgent.run('slow', who), { code: 'ABORTED' })
  assert.equal(abortedCount, 1)

  // 2. Per-call timeoutMs override.
  const perCallTimeoutAgent = createAgent({
    tools: [slowTool],
    parallelToolCalls: true,
    model: {
      protocol: 'host',
      name: 'call-timeout-host',
      step: () => ({ toolCalls: [{ tool: 'slow', args: { ms: 500 }, timeoutMs: 25 }] }),
    },
  })
  await assert.rejects(() => perCallTimeoutAgent.run('slow', who), { code: 'ABORTED' })
  assert.equal(abortedCount, 2)

  // 3. External AbortSignal aborts running parallel calls.
  const externalController = new AbortController()
  const abortAgent = createAgent({
    tools: [slowTool],
    parallelToolCalls: true,
    toolConcurrency: 2,
    model: {
      protocol: 'host',
      name: 'abort-host',
      step: () => ({
        toolCalls: [
          { tool: 'slow', args: { ms: 500 } },
          { tool: 'slow', args: { ms: 500 } },
        ],
      }),
    },
  })
  setTimeout(() => externalController.abort(), 20)
  await assert.rejects(() => abortAgent.run('abort me', who, externalController.signal), { code: 'ABORTED' })
  assert.equal(abortedCount, 4)

  // 4. Overall agent timeoutMs aborts slow parallel batch.
  const overallTimeoutAgent = createAgent({
    tools: [slowTool],
    parallelToolCalls: true,
    timeoutMs: 35,
    model: {
      protocol: 'host',
      name: 'overall-timeout-host',
      step: () => ({ toolCalls: [{ tool: 'slow', args: { ms: 500 } }] }),
    },
  })
  await assert.rejects(() => overallTimeoutAgent.run('overall', who), { code: 'ABORTED' })
  assert.equal(abortedCount, 5)
})

test('malformed toolCalls, unregistered tools, oversized outputs, and argument mutation are handled safely', async () => {
  const mutator = tool({
    name: 'mutator',
    description: 'Mutates its received args object',
    input: z.object({ nested: z.object({ tag: z.string() }) }),
    output: z.object({ tag: z.string() }),
    authorize: () => true,
    execute: (args) => {
      const original = args.nested.tag
      args.nested.tag = 'mutated'
      return { tag: original }
    },
  })

  const huge = {
    name: 'huge',
    description: 'Returns oversized output',
    parameters: { type: 'object', properties: {} },
    invoke: async () => 'x'.repeat(65_000),
  }

  const crashing = tool({
    name: 'crashing',
    description: 'Throws raw Error',
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    authorize: () => true,
    execute: () => { throw new Error('raw failure details') },
  })

  // Malformed toolCalls shapes fail closed with INVALID_OUTPUT.
  for (const badStep of [
    { toolCalls: [] },
    { toolCalls: 'not-an-array' },
    { text: 'hi', toolCalls: [{ tool: 'mutator', args: { nested: { tag: 'a' } } }] },
    { tool: 'mutator', args: { nested: { tag: 'a' } }, toolCalls: [{ tool: 'mutator', args: { nested: { tag: 'a' } } }] },
    { toolCalls: [{ id: 'dup', tool: 'mutator', args: { nested: { tag: 'a' } } }, { id: 'dup', tool: 'mutator', args: { nested: { tag: 'b' } } }] },
    { toolCalls: [{ id: 'call-1', tool: 'mutator', args: { nested: { tag: 'a' } } }, { tool: 'mutator', args: { nested: { tag: 'b' } } }] },
    { toolCalls: [{ tool: 'mutator', args: { nested: { tag: 'a' } }, timeoutMs: 0 }] },
  ]) {
    const badAgent = createAgent({
      tools: [mutator],
      parallelToolCalls: true,
      model: { protocol: 'host', name: 'bad-step', step: () => badStep },
    })
    await assert.rejects(() => badAgent.run('x', who), { code: 'INVALID_OUTPUT' })
  }

  // Unregistered tool in toolCalls throws UNEXPECTED_TOOL.
  const unexpectedAgent = createAgent({
    tools: [mutator],
    parallelToolCalls: true,
    model: {
      protocol: 'host',
      name: 'unknown-tool',
      step: () => ({ toolCalls: [{ tool: 'does_not_exist', args: {} }] }),
    },
  })
  await assert.rejects(() => unexpectedAgent.run('x', who), { code: 'UNEXPECTED_TOOL' })

  // Oversized tool output fails closed with INVALID_OUTPUT.
  const hugeAgent = createAgent({
    tools: [huge],
    parallelToolCalls: true,
    model: {
      protocol: 'host',
      name: 'huge-tool',
      step: () => ({ toolCalls: [{ tool: 'huge', args: {} }] }),
    },
  })
  await assert.rejects(() => hugeAgent.run('x', who), { code: 'INVALID_OUTPUT' })

  // Raw non-AppError thrown by tool maps to TOOL_FAILED without leaking raw message.
  const crashAgent = createAgent({
    tools: [crashing],
    parallelToolCalls: true,
    model: {
      protocol: 'host',
      name: 'crash-tool',
      step: () => ({ toolCalls: [{ tool: 'crashing', args: {} }] }),
    },
  })
  await assert.rejects(() => crashAgent.run('x', who), (err) => {
    assert.ok(err instanceof DshError)
    assert.equal(err.code, 'TOOL_FAILED')
    assert.equal(err.message.includes('raw failure details'), false)
    return true
  })

  // Argument mutation inside tool does not corrupt recorded args for subsequent model steps.
  let seenNextResults
  const mutatorAgent = createAgent({
    tools: [mutator],
    parallelToolCalls: true,
    model: {
      protocol: 'host',
      name: 'mutator-host',
      step: ({ results }) => {
        if (results.length === 0) {
          return { toolCalls: [{ tool: 'mutator', args: { nested: { tag: 'clean' } } }] }
        }
        seenNextResults = results
        return { text: 'ok' }
      },
    },
  })
  const res = await mutatorAgent.run('mutate test', who)
  assert.equal(res.text, 'ok')
  assert.deepEqual(seenNextResults[0].args, { nested: { tag: 'clean' } })
})

test('wrapModel middleware works seamlessly with multi-tool-call HostModel turns', async () => {
  const metricEvents = []
  const ping = tool({
    name: 'ping',
    description: 'Ping',
    input: z.object({ n: z.number() }),
    output: z.object({ pong: z.number() }),
    authorize: () => true,
    execute: ({ n }) => ({ pong: n }),
  })

  const wrapped = wrapModel(
    {
      protocol: 'host',
      name: 'wrapped-multi',
      step: ({ results }) => {
        if (results.length === 0) {
          return {
            toolCalls: [
              { tool: 'ping', args: { n: 1 } },
              { tool: 'ping', args: { n: 2 } },
            ],
            usage: usage10,
          }
        }
        return { text: 'pongs=' + results.map((r) => JSON.parse(r.result).pong).join('+'), usage: usage10 }
      },
    },
    [metricsModel({ sink: (event) => { metricEvents.push(event) } })],
  )

  const agent = createAgent({
    tools: [ping],
    parallelToolCalls: true,
    model: wrapped,
  })
  const result = await agent.run('ping twice', who)
  assert.equal(result.text, 'pongs=1+2')
  assert.equal(metricEvents.length, 2)
})
