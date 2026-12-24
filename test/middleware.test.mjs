import test from 'node:test'
import assert from 'node:assert/strict'
import { AppError, createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import {
  cache,
  cacheModel,
  fallback,
  metrics,
  metricsModel,
  mock,
  redact,
  redactMiddlewareValue,
  repairJson,
  retry,
  retryModel,
  routing,
  timeout,
  timeoutModel,
  validate,
  wrapModel,
  wrapTool,
} from '@yuhangwu97/dsh-app-sdk/runtime'

const owner = { tenant: 'shop', user: 'lin' }
const ctx = (principal = owner, signal = new AbortController().signal) => ({ principal, signal })

function toolOf(name, invoke, extra = {}) {
  return { name, description: name + ' tool', parameters: {}, invoke, ...extra }
}

function host(name, step) {
  return { protocol: 'host', name, step }
}

function usage(inputTokens = 3, outputTokens = 2) {
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cacheReadTokens: 0 }
}

test('tool middleware is an onion with before/after transforms, onError recovery and propagation', async () => {
  const order = []
  let toolCalls = 0
  let current = toolOf('orders.read', async (args, context) => {
    toolCalls++
    assert.deepEqual(args, { id: 'A1', added: true })
    assert.equal(context.principal.user, 'lin')
    return 'raw-result'
  })
  const first = {
    before(ctx) {
      order.push('first:before')
      ctx.args.added = true
    },
    after(ctx, result) {
      order.push('first:after')
      return result + ':first'
    },
    onError(ctx, error) {
      order.push('first:error')
      return 'recovered:first'
    },
  }
  const second = {
    before() { order.push('second:before') },
    after(ctx, result) {
      order.push('second:after')
      return result + ':second'
    },
    onError() {
      order.push('second:error')
      return 'recovered:second'
    },
  }
  const wrapped = wrapTool(current, first, second)
  assert.equal(await wrapped.invoke({ id: 'A1' }, ctx()), 'raw-result:second:first')
  assert.deepEqual(order, ['first:before', 'second:before', 'second:after', 'first:after'])
  assert.equal(toolCalls, 1)

  // Propagation through hooks and onError recovery from the outermost handler.
  order.length = 0
  current = toolOf('orders.fail', async () => {
    throw new Error('boom')
  })
  const recovered = wrapTool(current, first, second)
  assert.equal(await recovered.invoke({ id: 'A1' }, ctx()), 'recovered:second:second:first')
  assert.deepEqual(order, ['first:before', 'second:before', 'second:error', 'second:after', 'first:after'])

  // A custom wrap middleware controls next explicitly, and onError can recover with a string.
  const custom = {
    name: 'custom',
    async wrap(context, next) {
      assert.equal(context.tool, 'orders.read')
      try {
        return (await next()) + ':custom'
      } catch {
        return 'custom-recovered'
      }
    },
  }
  const failing = wrapTool(toolOf('orders.read', async () => { throw new Error('nope') }), custom)
  assert.equal(await failing.invoke({}, ctx()), 'custom-recovered')
  const passing = wrapTool(toolOf('orders.read', async () => 'ok'), custom)
  assert.equal(await passing.invoke({}, ctx()), 'ok:custom')
})

test('tool retry defaults to read-only, needs opt-in for writes, honors retryable errors, backoff and abort', async () => {
  let calls = 0
  const flaky = toolOf('orders.read', async (_args, context) => {
    calls++
    if (calls < 3) throw new AppError('RUNTIME_FAILED')
    return 'done'
  })
  const read = wrapTool(flaky, { readOnly: true, middlewares: [retry({ retries: 3, backoffMs: 0 })] })
  assert.equal(await read.invoke({}, ctx()), 'done')
  assert.equal(calls, 3)

  // Non-retryable error is not retried.
  let nonRetryable = 0
  const denied = wrapTool(toolOf('orders.read', async () => {
    nonRetryable++
    throw new AppError('TOOL_FAILED')
  }), { readOnly: true, middlewares: [retry({ retries: 2, backoffMs: 0 })] })
  await assert.rejects(denied.invoke({}, ctx()), { code: 'TOOL_FAILED' })
  assert.equal(nonRetryable, 1)

  // A write tool is not retried by default; retryWrites opts in.
  let writeCalls = 0
  const write = wrapTool(toolOf('orders.write', async () => {
    writeCalls++
    throw new AppError('RUNTIME_FAILED')
  }), retry({ retries: 2, backoffMs: 0 }))
  await assert.rejects(write.invoke({}, ctx()), { code: 'RUNTIME_FAILED' })
  assert.equal(writeCalls, 1)

  // Read tool retries a retryable DshError; timeout/abort never retry.
  let abortCalls = 0
  const abortable = wrapTool(toolOf('orders.read', async (_args, context) => {
    abortCalls++
    throw new AppError('RUNTIME_FAILED')
  }), { readOnly: true, middlewares: [retry({ retries: 2, backoffMs: 0 })] })
  assert.equal(abortCalls, 0)
  await assert.rejects(abortable.invoke({}, ctx()), { code: 'RUNTIME_FAILED' })
  assert.equal(abortCalls, 3)

  const controller = new AbortController()
  controller.abort()
  let abortedCalls = 0
  const aborted = wrapTool(toolOf('orders.read', async () => {
    abortedCalls++
    return 'never'
  }), { readOnly: true, middlewares: [retry({ retries: 2, backoffMs: 0 })] })
  await assert.rejects(aborted.invoke({}, ctx(owner, controller.signal)), { code: 'ABORTED' })
  assert.equal(abortedCalls, 0)

  // A write tool can opt in explicitly, and a custom retryable predicate can stop retries.
  let writeRetried = 0
  const writeOptIn = wrapTool(toolOf('orders.write', async () => {
    writeRetried++
    if (writeRetried === 1) throw new AppError('RUNTIME_FAILED')
    return 'written'
  }), retry({ retries: 1, backoffMs: 0, retryWrites: true }))
  assert.equal(await writeOptIn.invoke({}, ctx()), 'written')
  assert.equal(writeRetried, 2)

  let predicateCalls = 0
  const predicate = wrapTool(toolOf('orders.read', async () => {
    predicateCalls++
    throw new AppError('RUNTIME_FAILED')
  }), {
    readOnly: true,
    middlewares: [retry({ retries: 2, backoffMs: 0, retryable: () => false })],
  })
  await assert.rejects(predicate.invoke({}, ctx()), { code: 'RUNTIME_FAILED' })
  assert.equal(predicateCalls, 1)
})

test('tool cache caches read-only results by default, skips writes, and honors TTL/key/maxEntries', async () => {
  let calls = 0
  let now = 1000
  const read = wrapTool(toolOf('orders.read', async (args) => {
    calls++
    return 'value:' + args.id
  }), {
    readOnly: true,
    middlewares: [cache({ ttlMs: 50, clock: () => now })],
  })
  assert.equal(await read.invoke({ id: 'A1' }, ctx()), 'value:A1')
  assert.equal(await read.invoke({ id: 'A1' }, ctx()), 'value:A1')
  assert.equal(calls, 1)
  assert.equal(await read.invoke({ id: 'A2' }, ctx()), 'value:A2')
  assert.equal(calls, 2)

  // TTL expiry.
  now = 1100
  assert.equal(await read.invoke({ id: 'A1' }, ctx()), 'value:A1')
  assert.equal(calls, 3)

  // Writes are never cached by default.
  let writeCalls = 0
  const write = wrapTool(toolOf('orders.write', async () => 'w:' + ++writeCalls), cache({ ttlMs: 1000 }))
  assert.equal(await write.invoke({}, ctx()), 'w:1')
  assert.equal(await write.invoke({}, ctx()), 'w:2')
  const writeAllowed = wrapTool(toolOf('orders.write', async () => 'w:' + ++writeCalls), cache({ allowWrites: true, ttlMs: 1000 }))
  assert.equal(await writeAllowed.invoke({}, ctx()), 'w:3')
  assert.equal(await writeAllowed.invoke({}, ctx()), 'w:3')

  // Custom key and maxEntries eviction.
  let keyedCalls = 0
  const keyed = wrapTool(toolOf('orders.read', async (args) => 'k:' + ++keyedCalls), {
    readOnly: true,
    middlewares: [cache({ key: () => 'constant', maxEntries: 1, ttlMs: 1000 })],
  })
  assert.equal(await keyed.invoke({ id: 'A1' }, ctx()), 'k:1')
  assert.equal(await keyed.invoke({ id: 'A2' }, ctx()), 'k:1')
  assert.equal(keyedCalls, 1)

  let pages = 0
  const bounded = wrapTool(toolOf('orders.read', async (args) => 'p:' + args.id + ':' + ++pages), {
    readOnly: true,
    middlewares: [cache({ maxEntries: 1, ttlMs: 1000 })],
  })
  assert.equal(await bounded.invoke({ id: 'A1' }, ctx()), 'p:A1:1')
  assert.equal(await bounded.invoke({ id: 'A2' }, ctx()), 'p:A2:2')
  assert.equal(await bounded.invoke({ id: 'A1' }, ctx()), 'p:A1:3')
})

test('redact logs only redacted copies while the tool result is unchanged', async () => {
  const logs = []
  const wrapped = wrapTool(toolOf('orders.read', async (args) => JSON.stringify({ ok: true, secret: args.secret, id: args.id })), {
    readOnly: true,
    middlewares: [redact({ fields: ['privateNote'], log: (entry) => logs.push(entry) })],
  })
  const args = { id: 'A1', secret: 'top-secret-value', privateNote: 'private-value', token: 'token-value' }
  const result = await wrapped.invoke(args, ctx())
  assert.equal(result, JSON.stringify({ ok: true, secret: 'top-secret-value', id: 'A1' }))
  assert.equal(logs.length, 2)
  const text = JSON.stringify(logs)
  assert.equal(text.includes('top-secret-value'), false)
  assert.equal(text.includes('private-value'), false)
  assert.equal(text.includes('token-value'), false)
  assert.equal(text.includes('[redacted]'), true)
  assert.equal(logs[0].phase, 'args')
  assert.equal(logs[1].phase, 'output')
  assert.equal(logs[0].value.id, 'A1')

  const failureLogs = []
  const failing = wrapTool(toolOf('orders.read', async () => {
    throw new AppError('DENIED')
  }), { readOnly: true, middlewares: [redact({ log: (entry) => failureLogs.push(entry) })] })
  await assert.rejects(failing.invoke({ secret: 'hidden-secret' }, ctx()), { code: 'DENIED' })
  assert.equal(JSON.stringify(failureLogs).includes('hidden-secret'), false)
  assert.equal(failureLogs.find((entry) => entry.phase === 'error').value.code, 'DENIED')
  assert.deepEqual(redactMiddlewareValue({ a: { secret: 'x', ok: 1 } }), { a: { secret: '[redacted]', ok: 1 } })
})

test('tool timeout aborts slow calls and propagates ABORTED without waiting for the full tool', async () => {
  let observedSignal
  const slow = wrapTool(toolOf('orders.read', async (_args, context) => {
    observedSignal = context.signal
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 5000)
      context.signal.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(new Error('aborted'))
      }, { once: true })
    })
    return 'late'
  }), { readOnly: true, middlewares: [timeout({ timeoutMs: 50 })] })
  const started = performance.now()
  await assert.rejects(slow.invoke({}, ctx()), { code: 'ABORTED' })
  assert.ok(performance.now() - started < 1000)
  assert.equal(observedSignal.aborted, true)

  // The caller's abort signal propagates and is reported as ABORTED.
  const controller = new AbortController()
  const pending = slow.invoke({}, ctx(owner, controller.signal))
  controller.abort()
  await assert.rejects(pending, { code: 'ABORTED' })
})

test('tool metrics emits bounded events without arguments/secrets and sinks are best-effort', async () => {
  const events = []
  let calls = 0
  const observed = wrapTool(toolOf('orders.write', async (args) => {
    calls++
    if (args.fail) throw new AppError('TOOL_FAILED')
    return 'ok'
  }), [retry({ retries: 1, backoffMs: 0, retryWrites: true }), metrics({ sink: (event) => events.push(event) })])
  assert.equal(await observed.invoke({ orderId: 'A1', secret: 'never-logged' }, ctx()), 'ok')
  await assert.rejects(observed.invoke({ orderId: 'A2', fail: true, token: 'never-logged' }, ctx()), { code: 'TOOL_FAILED' })
  assert.equal(events.length, 2)
  assert.equal(events[0].ok, true)
  assert.equal(events[0].tool, 'orders.write')
  assert.equal(events[1].ok, false)
  assert.equal(events[1].errorCode, 'TOOL_FAILED')
  assert.equal(JSON.stringify(events).includes('never-logged'), false)
  assert.equal(JSON.stringify(events).includes('A1'), false)
  assert.equal(typeof events[0].durationMs, 'number')

  // A throwing sink never changes the result.
  const sinkFailure = wrapTool(toolOf('orders.read', async () => 'still-ok'), {
    readOnly: true,
    middlewares: [metrics({ sink: () => { throw new Error('sink down') } })],
  })
  assert.equal(await sinkFailure.invoke({}, ctx()), 'still-ok')
})

test('tool validate and mock fail closed, mock skips the core but keeps outer hooks', async () => {
  let core = 0
  const validated = wrapTool(toolOf('orders.write', async (args) => {
    core++
    return JSON.stringify(args)
  }), [
    validate({
      input: (args) => args.orderId === 'A1',
      output: (result) => result.includes('A1'),
    }),
  ])
  assert.equal(await validated.invoke({ orderId: 'A1' }, ctx()), '{"orderId":"A1"}')
  await assert.rejects(validated.invoke({ orderId: 'A2' }, ctx()), { code: 'INVALID_INPUT' })
  assert.equal(core, 1)

  const badOutput = wrapTool(toolOf('orders.read', async () => 'wrong'), validate({ output: () => false }))
  await assert.rejects(badOutput.invoke({}, ctx()), { code: 'INVALID_OUTPUT' })

  let mockedCore = 0
  const outer = []
  const mocked = wrapTool(toolOf('orders.write', async () => {
    mockedCore++
    return 'real'
  }), {
    middlewares: [
      { before: () => { outer.push('before') }, after: () => { outer.push('after') } },
      mock((context) => 'mock:' + context.tool),
    ],
  })
  assert.equal(await mocked.invoke({}, ctx()), 'mock:orders.write')
  assert.equal(mockedCore, 0)
  assert.deepEqual(outer, ['before', 'after'])

  const badMock = wrapTool(toolOf('orders.read', async () => 'real'), mock('ok'))
  assert.equal(await badMock.invoke({}, ctx()), 'ok')
})

test('wrapTool validates configuration, classifies approvals as writes, and honors safe defaults', async () => {
  const base = toolOf('orders.read', async () => 'ok')
  for (const value of [
    null,
    { middlewares: 'x' },
    { middlewares: [{}] },
    { middlewares: [{ unknown: () => {} }] },
    { middlewares: [], readOnly: true, write: true },
  ]) {
    assert.throws(() => wrapTool(base, value), { code: 'INVALID_INPUT' })
  }
  for (const factory of [
    () => retry({ retries: 6 }),
    () => cache({ ttlMs: 0 }),
    () => timeout({ timeoutMs: 0 }),
    () => validate({ input: 'no' }),
    () => mock({ result: 'ok', extra: true }),
  ]) {
    assert.throws(factory, { code: 'INVALID_INPUT' })
  }
  assert.throws(
    () => wrapTool(toolOf('orders.write', async () => 'ok', { requiresApproval: true }), {
      readOnly: true,
      middlewares: [cache()],
    }),
    { code: 'INVALID_INPUT' },
  )
  // Approval-gated tool keeps its requiresApproval marker; wrapping does not remove it.
  const approvalWrite = wrapTool(toolOf('orders.write', async () => 'ok', { requiresApproval: true }), mock('mocked'))
  assert.equal(approvalWrite.requiresApproval, true)
  assert.equal(await approvalWrite.invoke({}, ctx()), 'mocked')
})

test('model middleware is an onion around host steps, preserves usage and retries retryable model failures', async () => {
  const order = []
  let calls = 0
  const base = host('primary', async (request) => {
    calls++
    assert.equal(request.input, 'hello')
    if (calls === 1) throw new AppError('MODEL_UNAVAILABLE')
    return { text: 'world', usage: usage() }
  })
  const wrapped = wrapModel(base, [
    {
      before: () => { order.push('before') },
      after: () => { order.push('after') },
    },
    retryModel({ retries: 2, backoffMs: 0 }),
  ])
  const result = await wrapped.step({ input: 'hello', tools: [], results: [], signal: new AbortController().signal })
  assert.equal(result.text, 'world')
  assert.deepEqual(result.usage, usage())
  assert.deepEqual(order, ['before', 'after'])
  assert.equal(calls, 2)

  let abortCalls = 0
  const abortable = wrapModel(host('primary', async () => {
    abortCalls++
    throw new AppError('MODEL_UNAVAILABLE')
  }), [retryModel({ retries: 2, backoffMs: 0 })])
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    abortable.step({ input: 'x', tools: [], results: [], signal: controller.signal }),
    { code: 'ABORTED' },
  )
  assert.equal(abortCalls, 0)
})

test('model fallback and routing select host models on retryable failures and preserve usage', async () => {
  let primaryCalls = 0
  let backupCalls = 0
  const primary = host('primary', async () => {
    primaryCalls++
    throw new AppError('MODEL_UNAVAILABLE')
  })
  const backup = host('backup', async () => {
    backupCalls++
    return { text: 'backup-answer', usage: usage(5, 4) }
  })
  const fallbackModel = wrapModel(primary, [fallback([backup], { retryable: () => true })])
  const result = await fallbackModel.step({ input: 'x', tools: [], results: [], signal: new AbortController().signal })
  assert.equal(result.text, 'backup-answer')
  assert.deepEqual(result.usage, usage(5, 4))
  assert.equal(primaryCalls, 1)
  assert.equal(backupCalls, 1)

  // Non-retryable failure does not fall back.
  const denied = wrapModel(
    host('primary', async () => {
      throw new AppError('DENIED')
    }),
    [fallback([backup], { retryable: () => true })],
  )
  await assert.rejects(
    denied.step({ input: 'x', tools: [], results: [], signal: new AbortController().signal }),
    { code: 'DENIED' },
  )

  // Routing selects by name and rejects invalid choices.
  let used = []
  const routed = wrapModel(host('unused', async () => {
    throw new Error('unused')
  }), [
    routing([primary, backup], (context) => {
      used.push(context.request.input)
      return context.request.input === 'cheap' ? 'backup' : 'primary'
    }),
    fallback([backup], { retryable: () => true }),
  ])
  const cheap = await routed.step({ input: 'cheap', tools: [], results: [], signal: new AbortController().signal })
  assert.equal(cheap.text, 'backup-answer')
  const expensive = await routed.step({ input: 'expensive', tools: [], results: [], signal: new AbortController().signal })
  assert.equal(expensive.text, 'backup-answer')
  assert.deepEqual(used, ['cheap', 'expensive'])

  const badRoute = wrapModel(primary, [routing([backup], () => 'missing')])
  await assert.rejects(
    badRoute.step({ input: 'x', tools: [], results: [], signal: new AbortController().signal }),
    { code: 'INVALID_INPUT' },
  )
})

test('model cache and JSON repair preserve usage and never silently accept invalid repaired JSON', async () => {
  let calls = 0
  let now = 1000
  const cached = wrapModel(host('primary', async () => {
    calls++
    return { text: 'cached', usage: usage() }
  }), [cacheModel({ ttlMs: 50, clock: () => now })])
  const request = { input: 'same', tools: [], results: [], signal: new AbortController().signal }
  assert.equal((await cached.step(request)).text, 'cached')
  assert.equal((await cached.step(request)).text, 'cached')
  assert.equal(calls, 1)
  now = 1100
  assert.equal((await cached.step(request)).text, 'cached')
  assert.equal(calls, 2)

  const repaired = wrapModel(host('primary', async () => ({
    text: '```json\n{"ok":true,"value":3}\n```',
    usage: usage(4, 2),
  })), [repairJson()])
  const fixed = await repaired.step(request)
  assert.equal(fixed.text, '{"ok":true,"value":3}')
  assert.deepEqual(fixed.usage, usage(4, 2))

  const extracted = wrapModel(host('primary', async () => ({
    text: 'answer: {"ok":true} trailing',
  })), [repairJson({ extract: true })])
  assert.equal((await extracted.step(request)).text, '{"ok":true}')

  const plain = wrapModel(host('primary', async () => ({ text: 'just text' })), [repairJson()])
  assert.equal((await plain.step(request)).text, 'just text')
  const strict = wrapModel(host('primary', async () => ({ text: 'just text' })), [repairJson({ strict: true })])
  await assert.rejects(strict.step(request), { code: 'INVALID_OUTPUT' })
  const broken = wrapModel(host('primary', async () => ({ text: '```json\n{"bad":\n```' })), [repairJson()])
  await assert.rejects(broken.step(request), { code: 'INVALID_OUTPUT' })

  // Tool-call step results are untouched by JSON repair.
  const toolCall = wrapModel(host('primary', async () => ({
    tool: 'orders.read',
    args: { id: 'A1' },
    usage: usage(),
  })), [repairJson()])
  const called = await toolCall.step(request)
  assert.deepEqual(called.tool, 'orders.read')
  assert.deepEqual(called.args, { id: 'A1' })
})

test('model metrics and timeout report bounded events without prompts/results and abort slow steps', async () => {
  const events = []
  const observed = wrapModel(host('primary', async (request) => {
    if (request.input === 'fail') throw new AppError('MODEL_UNAVAILABLE')
    return { text: 'ok', usage: usage(7, 2) }
  }), [metricsModel({ sink: (event) => events.push(event) })])
  await observed.step({ input: 'secret prompt value', tools: [], results: [], signal: new AbortController().signal })
  await assert.rejects(
    observed.step({ input: 'fail', tools: [], results: [], signal: new AbortController().signal }),
    { code: 'MODEL_UNAVAILABLE' },
  )
  assert.equal(events.length, 2)
  assert.equal(events[0].ok, true)
  assert.equal(events[0].model, 'primary')
  assert.equal(events[0].usage.totalTokens, 9)
  assert.equal(events[1].ok, false)
  assert.equal(events[1].errorCode, 'MODEL_UNAVAILABLE')
  assert.equal(JSON.stringify(events).includes('secret prompt value'), false)

  const slow = wrapModel(host('primary', async (_request) => {
    await new Promise((resolve) => setTimeout(resolve, 5000))
    return { text: 'late' }
  }), [timeoutModel({ timeoutMs: 50 })])
  const started = performance.now()
  await assert.rejects(
    slow.step({ input: 'x', tools: [], results: [], signal: new AbortController().signal }),
    { code: 'ABORTED' },
  )
  assert.ok(performance.now() - started < 1000)

  // wrapModel rejects non-HostModel models and accepts the legacy { script: HostModel } wrapper.
  assert.throws(() => wrapModel({ apiKey: 'x' }, [metricsModel()]), { code: 'INVALID_INPUT' })
  assert.throws(() => wrapModel({ script: () => 'legacy' }, [metricsModel()]), { code: 'INVALID_INPUT' })
  const legacy = wrapModel({ script: host('primary', async () => ({ text: 'legacy-ok' })) }, [metricsModel()])
  assert.equal((await legacy.step({ input: 'x', tools: [], results: [], signal: new AbortController().signal })).text, 'legacy-ok')
})

test('HostModel middleware works in createAgent and preserves usage, tool results and receipts', async () => {
  let reads = 0
  const read = tool({
    name: 'orders_read',
    description: 'Read an order',
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string(), state: z.string() }),
    authorize: (principal, input) => principal.user === 'lin' && input.id === 'A1',
    async execute({ id }) {
      reads++
      return { id, state: 'paid' }
    },
  })
  let steps = 0
  const model = wrapModel(host('scripted-host', async (request) => {
    steps++
    if (steps === 1) return { tool: 'orders_read', args: { id: 'A1' }, usage: usage() }
    assert.equal(request.results.length, 1)
    return { text: 'Order paid.', usage: usage(2, 1) }
  }), [metricsModel({ sink: () => {} }), retryModel({ retries: 1, backoffMs: 0 })])
  const wrappedRead = wrapTool(read, { readOnly: true, middlewares: [cache({ ttlMs: 1000 })] })
  const agent = createAgent({ model, tools: [wrappedRead] })
  const result = await agent.run('check order', owner)
  assert.equal(result.text, 'Order paid.')
  assert.deepEqual(result.receipts, ['orders_read'])
  assert.equal(reads, 1)
  assert.equal(steps, 2)
  assert.deepEqual(result.usage.totalTokens, 8)
})
