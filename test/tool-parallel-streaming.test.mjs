import test from 'node:test'
import assert from 'node:assert/strict'
import { AppError, tool, z } from '@yuhangwu97/dsh-app-sdk'
import {
  executeToolStream,
  executeTools,
  runTools,
  streamTools,
  wrapTool,
} from '@yuhangwu97/dsh-app-sdk/runtime'

const owner = { tenant: 'shop', user: 'lin' }

function bizTool(name, invoke, extra = {}) {
  return { name, description: name + ' tool', parameters: { type: 'object' }, invoke, ...extra }
}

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

test('executeTools defaults to sequential execution, deterministic call order and no implicit dedupe/retry', async () => {
  const order = []
  let active = 0
  let maxActive = 0
  const counter = new Map()
  const make = (name) =>
    bizTool(name, async (args, context) => {
      active++
      maxActive = Math.max(maxActive, active)
      order.push(name + ':' + args.id)
      counter.set(name, (counter.get(name) ?? 0) + 1)
      const n = counter.get(name)
      await sleep(5, context.signal)
      active--
      if (args.failOnce) throw new AppError('TOOL_FAILED')
      return JSON.stringify({ tool: name, id: args.id, n })
    })
  const events = []
  const result = await executeTools(
    [make('read_a'), make('read_b')],
    [
      { tool: 'read_a', args: { id: '1' } },
      { tool: 'read_b', args: { id: '2' } },
      { tool: 'read_a', args: { id: '1' } },
      { name: 'read_a', args: { id: '3', failOnce: true } },
    ],
    { principal: owner, concurrency: 1, onEvent: (event) => events.push(event) },
  )
  assert.equal(maxActive, 1)
  assert.deepEqual(order, ['read_a:1', 'read_b:2', 'read_a:1', 'read_a:3'])
  assert.deepEqual(result.results.map((entry) => entry.status), ['succeeded', 'succeeded', 'succeeded', 'failed'])
  assert.deepEqual(result.results.map((entry) => entry.callId), ['call-0', 'call-1', 'call-2', 'call-3'])
  assert.deepEqual(result.results[3].error, { code: 'TOOL_FAILED' })
  assert.equal(result.results[0].output.includes('"n":1'), true)
  assert.equal(result.results[2].output.includes('"n":2'), true, 'duplicate calls execute separately (no dedupe)')
  assert.equal(result.summary.total, 4)
  assert.equal(result.summary.succeeded, 3)
  assert.equal(result.summary.failed, 1)
  assert.equal(result.summary.cancelled, false)
  assert.equal(events[0].type, 'tool:start')
  assert.equal(events.at(-1).type, 'run:complete')
  assert.deepEqual(
    events.filter((event) => event.type === 'run:complete')[0].summary,
    result.summary,
  )
  assert.equal(events.some((event) => event.type === 'tool:result' && event.output.includes('read_a')), true)
  assert.equal(events.some((event) => 'args' in event), false)
  const alias = await runTools([make('read_a')], [{ tool: 'read_a', args: { id: '4' } }], { principal: owner })
  assert.equal(alias.results[0].status, 'succeeded')
})

test('parallel execution is bounded and results are deterministic even when completion order differs', async () => {
  let active = 0
  let maxActive = 0
  const finished = []
  const toolFor = (name, ms) =>
    bizTool(name, async (args, context) => {
      active++
      maxActive = Math.max(maxActive, active)
      await sleep(ms, context.signal)
      active--
      finished.push(name)
      return name + ':' + args.id
    })
  const events = []
  const result = await executeTools(
    [toolFor('a', 60), toolFor('b', 40), toolFor('c', 20), toolFor('d', 10)],
    [
      { id: 'c0', tool: 'a', args: { id: '1' } },
      { id: 'c1', tool: 'b', args: { id: '2' } },
      { id: 'c2', tool: 'c', args: { id: '3' } },
      { id: 'c3', tool: 'd', args: { id: '4' } },
    ],
    { principal: owner, concurrency: 2, onEvent: async (event) => {
      await Promise.resolve()
      events.push(event)
    } },
  )
  assert.equal(maxActive, 2)
  assert.deepEqual(result.results.map((entry) => entry.output), ['a:1', 'b:2', 'c:3', 'd:4'])
  assert.deepEqual(result.results.map((entry) => entry.callId), ['c0', 'c1', 'c2', 'c3'])
  assert.notDeepEqual(finished, ['a', 'b', 'c', 'd'])
  assert.deepEqual([...finished].sort(), ['a', 'b', 'c', 'd'])
  assert.deepEqual(result.results.map((entry) => entry.status), ['succeeded', 'succeeded', 'succeeded', 'succeeded'])
  const seqs = events.map((event) => event.seq)
  assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y))
  assert.equal(events.filter((event) => event.type === 'tool:start').length, 4)
  assert.equal(events.filter((event) => event.type === 'tool:result').length, 4)
  assert.equal(events.at(-1).type, 'run:complete')
  assert.equal(events.filter((event) => event.type === 'run:complete').length, 1)
  assert.equal(JSON.stringify(events).includes('"args"'), false)
})

test('per-call failures are captured (continueOnError default) and unknown tools fail without invocation', async () => {
  const invocations = []
  const result = await executeTools(
    [
      bizTool('ok_tool', async () => {
        invocations.push('ok_tool')
        return 'ok'
      }),
      bizTool('bad_tool', async () => {
        invocations.push('bad_tool')
        throw new AppError('TOOL_FAILED')
      }),
      bizTool('plain_error', async () => {
        invocations.push('plain_error')
        throw new Error('raw error with secret-ish detail')
      }),
    ],
    [
      { tool: 'ok_tool' },
      { tool: 'bad_tool' },
      { tool: 'missing_tool' },
      { tool: 'plain_error' },
    ],
    { principal: owner, concurrency: 2 },
  )
  assert.deepEqual(result.results.map((entry) => entry.status), ['succeeded', 'failed', 'failed', 'failed'])
  assert.deepEqual(result.results.map((entry) => entry.error?.code), [undefined, 'TOOL_FAILED', 'NOT_FOUND', 'TOOL_FAILED'])
  assert.deepEqual(invocations.sort(), ['bad_tool', 'ok_tool', 'plain_error'])
  assert.equal(JSON.stringify(result).includes('secret-ish detail'), false)
  assert.equal(result.summary.failed, 3)
  assert.equal(result.summary.cancelled, false)
  const invocations2 = []
  const events = []
  const withEvents = await executeTools(
    [bizTool('bad_tool', async () => {
      invocations2.push('bad_tool')
      throw new AppError('DENIED')
    })],
    [{ tool: 'bad_tool' }],
    { principal: owner, onEvent: (event) => events.push(event) },
  )
  assert.equal(withEvents.results[0].error.code, 'DENIED')
  assert.equal(invocations2.length, 1)
  assert.deepEqual(events.map((event) => event.type), ['tool:start', 'tool:error', 'run:complete'])
  assert.equal(events[1].errorCode, 'DENIED')
  assert.equal(events[1].status, 'failed')
})

test('continueOnError false stops scheduling, aborts running calls and marks unstarted calls skipped', async () => {
  const seenSignals = []
  const active = new Set()
  let stopObserved = 0
  const failing = bizTool('failing', async () => {
    throw new AppError('TOOL_FAILED')
  })
  const slow = bizTool('slow', async (_args, context) => {
    active.add('slow')
    seenSignals.push(context.signal)
    context.signal.addEventListener('abort', () => {
      stopObserved++
      active.delete('slow')
    }, { once: true })
    await sleep(500, context.signal)
    active.delete('slow')
    return 'late'
  })
  const queued = bizTool('queued', async () => {
    active.add('queued')
    await sleep(5)
    active.delete('queued')
    return 'queued'
  })
  const events = []
  const result = await executeTools(
    [failing, slow, queued],
    [{ tool: 'failing' }, { tool: 'slow' }, { tool: 'queued' }],
    {
      principal: owner,
      concurrency: 2,
      continueOnError: false,
      onEvent: (event) => events.push(event),
    },
  )
  assert.equal(result.results[0].status, 'failed')
  assert.equal(result.results[0].error.code, 'TOOL_FAILED')
  assert.equal(result.results[1].status, 'aborted')
  assert.equal(result.results[1].error.code, 'ABORTED')
  assert.equal(result.results[2].status, 'skipped')
  assert.equal(result.results[2].error.code, 'ABORTED')
  assert.equal(result.summary.cancelled, true)
  assert.equal(result.summary.failed, 1)
  assert.equal(result.summary.aborted, 1)
  assert.equal(result.summary.skipped, 1)
  assert.equal(seenSignals.length, 1)
  assert.equal(seenSignals[0].aborted, true)
  assert.equal(stopObserved, 1)
  assert.equal(active.size, 0)
  assert.equal(events.some((event) => event.type === 'tool:start' && event.tool === 'queued'), false)
  assert.equal(events.at(-1).type, 'run:complete')
})

test('approval-gated tools are never invoked directly; only a host approval scope executes them', async () => {
  let directCalls = 0
  const approvalWrite = bizTool(
    'approval_write',
    async () => {
      directCalls++
      return 'direct'
    },
    { requiresApproval: true },
  )
  const noScope = await executeTools([approvalWrite], [{ tool: 'approval_write' }], { principal: owner })
  assert.equal(noScope.results[0].status, 'failed')
  assert.equal(noScope.results[0].error.code, 'NOT_CONFIGURED')
  assert.equal(directCalls, 0)

  const scopeCalls = []
  const scopeEvents = []
  const withScope = await executeTools(
    [approvalWrite, bizTool('direct_read', async () => 'direct-ok')],
    [{ tool: 'approval_write', args: { id: 'W1' } }, { tool: 'direct_read', args: { id: 'R1' } }],
    {
      principal: owner,
      approvalScope: {
        execute: async (call, toolRef, context) => {
          scopeCalls.push({ call, tool: toolRef.name, principal: context.principal, aborted: context.signal.aborted })
          assert.equal(call.tool, 'approval_write')
          assert.deepEqual(call.args, { id: 'W1' })
          return 'approved:' + call.id
        },
      },
      onEvent: (event) => scopeEvents.push(event),
    },
  )
  assert.equal(directCalls, 0, 'approval-gated tool.invoke must not be called directly by executeTools')
  assert.equal(withScope.results[0].status, 'succeeded')
  assert.equal(withScope.results[0].output, 'approved:call-0')
  assert.equal(withScope.results[1].output, 'direct-ok')
  assert.equal(scopeCalls.length, 1)
  assert.equal(scopeCalls[0].tool, 'approval_write')
  assert.deepEqual(scopeCalls[0].principal, owner)
  assert.equal(scopeEvents[0].type, 'tool:start')

  // executeApproved is an alias; invalid scope results fail closed.
  const alias = await executeTools([approvalWrite], [{ tool: 'approval_write' }], {
    principal: owner,
    executeApproved: () => 'alias-ok',
  })
  assert.equal(alias.results[0].output, 'alias-ok')
  assert.equal(directCalls, 0)
  const badScope = await executeTools([approvalWrite], [{ tool: 'approval_write' }], {
    principal: owner,
    approvalScope: { execute: () => 42 },
  })
  assert.equal(badScope.results[0].status, 'failed')
  assert.equal(badScope.results[0].error.code, 'INVALID_OUTPUT')
  assert.equal(directCalls, 0)
  const throwingScope = await executeTools([approvalWrite], [{ tool: 'approval_write' }], {
    principal: owner,
    approvalScope: { execute: () => { throw new AppError('DENIED') } },
  })
  assert.equal(throwingScope.results[0].status, 'failed')
  assert.equal(throwingScope.results[0].error.code, 'DENIED')
  assert.equal(directCalls, 0)
})

test('principal, authorize, checkAccess and middleware are preserved; no silent retry of failures', async () => {
  let accessChecks = 0
  const secure = tool({
    name: 'secure_read',
    description: 'Read a secure record',
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string(), user: z.string() }),
    authorize: (principal, input) => principal.user === 'lin' && input.id === 'A1',
    async execute({ id }, context) {
      assert.equal(context.principal.tenant, 'shop')
      return { id, user: context.principal.user }
    },
  })
  const hooks = []
  const wrapped = wrapTool(secure, {
    readOnly: true,
    middlewares: [
      { before: (context) => { hooks.push('before:' + context.principal.user) }, after: () => { hooks.push('after') } },
    ],
  })
  const ok = await executeTools(
    [wrapped],
    [{ tool: 'secure_read', args: { id: 'A1' } }, { tool: 'secure_read', args: { id: 'A2' } }],
    { principal: owner, checkAccess: async () => { accessChecks++ } },
  )
  assert.equal(ok.results[0].status, 'succeeded')
  assert.deepEqual(JSON.parse(ok.results[0].output), { id: 'A1', user: 'lin' })
  assert.equal(ok.results[1].status, 'failed')
  assert.equal(ok.results[1].error.code, 'DENIED', 'authorize is enforced by the tool path')
  assert.equal(accessChecks, 1)
  assert.deepEqual(hooks, ['before:lin', 'after', 'before:lin'])

  // A failing write is not retried/deduped by executeTools: a second call invokes again.
  let attempts = 0
  const flaky = bizTool('flaky_write', async () => {
    attempts++
    if (attempts === 1) throw new AppError('RUNTIME_FAILED')
    return 'second-attempt-ok'
  })
  const flakyResult = await executeTools(
    [flaky],
    [{ tool: 'flaky_write', args: { id: 'same' } }, { tool: 'flaky_write', args: { id: 'same' } }],
    { principal: owner, concurrency: 2 },
  )
  assert.deepEqual(flakyResult.results.map((entry) => entry.status), ['failed', 'succeeded'])
  assert.equal(attempts, 2)
  assert.equal(flakyResult.results[1].output, 'second-attempt-ok')
})

test('per-tool timeout aborts the call signal, reports ABORTED with timedOut and does not orphan active work', async () => {
  let active = 0
  let abortedSignals = 0
  const slow = bizTool('slow_tool', async (_args, context) => {
    active++
    context.signal.addEventListener('abort', () => {
      abortedSignals++
      active--
    }, { once: true })
    await sleep(500, context.signal)
    active--
    return 'late'
  })
  const fast = bizTool('fast_tool', async () => 'fast')
  const events = []
  const started = performance.now()
  const result = await executeTools(
    [slow, fast],
    [
      { id: 'slow', tool: 'slow_tool', timeoutMs: 40 },
      { id: 'fast', tool: 'fast_tool' },
    ],
    { principal: owner, concurrency: 2, onEvent: (event) => events.push(event) },
  )
  assert.ok(performance.now() - started < 500)
  assert.equal(result.results[0].status, 'aborted')
  assert.equal(result.results[0].error.code, 'ABORTED')
  assert.equal(result.results[0].error.timedOut, true)
  assert.equal(result.results[1].status, 'succeeded')
  assert.equal(result.results[1].output, 'fast')
  assert.equal(abortedSignals, 1)
  assert.equal(active, 0)
  assert.equal(result.summary.cancelled, false)
  const errorEvent = events.find((event) => event.type === 'tool:error' && event.callId === 'slow')
  assert.equal(errorEvent.errorCode, 'ABORTED')
  assert.equal(errorEvent.timedOut, true)
  assert.equal(errorEvent.status, 'aborted')
})

test('external abort and overall deadline abort running calls and mark unstarted calls aborted', async () => {
  const active = new Set()
  const abortSeen = []
  const makeSlow = (name) =>
    bizTool(name, async (_args, context) => {
      active.add(name)
      context.signal.addEventListener('abort', () => {
        abortSeen.push(name)
        active.delete(name)
      }, { once: true })
      await sleep(500, context.signal)
      active.delete(name)
      return name
    })
  const controller = new AbortController()
  const events = []
  const promise = executeTools(
    [makeSlow('slow1'), makeSlow('slow2'), makeSlow('slow3')],
    [{ id: 's1', tool: 'slow1' }, { id: 's2', tool: 'slow2' }, { id: 's3', tool: 'slow3' }],
    { principal: owner, concurrency: 2, signal: controller.signal, onEvent: (event) => events.push(event) },
  )
  setTimeout(() => controller.abort(), 15)
  const result = await promise
  assert.deepEqual(result.results.map((entry) => entry.status), ['aborted', 'aborted', 'aborted'])
  assert.deepEqual(result.results.map((entry) => entry.error.code), ['ABORTED', 'ABORTED', 'ABORTED'])
  assert.equal(result.summary.cancelled, true)
  assert.equal(result.summary.aborted, 3)
  assert.equal(active.size, 0)
  assert.deepEqual(abortSeen.sort(), ['slow1', 'slow2'])
  assert.equal(events.some((event) => event.type === 'tool:start' && event.callId === 's3'), false)
  assert.equal(events.at(-1).type, 'run:complete')

  // Already-aborted signal: no tool is started, all calls report ABORTED.
  let started = 0
  const early = new AbortController()
  early.abort()
  const already = await executeTools(
    [bizTool('never', async () => { started++; return 'x' })],
    [{ tool: 'never' }, { tool: 'never' }],
    { principal: owner, signal: early.signal },
  )
  assert.equal(started, 0)
  assert.deepEqual(already.results.map((entry) => entry.status), ['aborted', 'aborted'])
  assert.equal(already.summary.cancelled, true)

  // Overall deadline triggers the same cancellation path.
  const deadlineActive = new Set()
  const slowDeadline = bizTool('deadline_tool', async (_args, context) => {
    deadlineActive.add('x')
    context.signal.addEventListener('abort', () => deadlineActive.delete('x'), { once: true })
    await sleep(500, context.signal)
    deadlineActive.delete('x')
    return 'late'
  })
  const deadlineStart = performance.now()
  const deadline = await executeTools([slowDeadline], [{ tool: 'deadline_tool' }], {
    principal: owner,
    deadlineMs: 30,
  })
  assert.ok(performance.now() - deadlineStart < 500)
  assert.equal(deadline.results[0].status, 'aborted')
  assert.equal(deadline.results[0].error.code, 'ABORTED')
  assert.equal(deadline.summary.cancelled, true)
  assert.equal(deadlineActive.size, 0)
})

test('progress events are ordered, bounded, capped per call and redacted; result output stays full', async () => {
  const events = []
  const toolWithProgress = bizTool('progress_tool', async (args, context) => {
    assert.equal(typeof context.onProgress, 'function')
    context.onProgress('step 1')
    context.onProgress({ step: 2, secret: 'progress-secret', token: 'progress-token' })
    context.onProgress('step 3 (over cap)')
    context.onProgress('step 4 (over cap)')
    await sleep(5, context.signal)
    // Late progress after result is ignored.
    return JSON.stringify({ ok: true, secret: args.secret, token: 'output-token' })
  })
  const result = await executeTools(
    [toolWithProgress],
    [{ id: 'p1', tool: 'progress_tool', args: { secret: 'arg-secret' } }],
    {
      principal: owner,
      maxProgressPerCall: 2,
      maxEventBytes: 256,
      onEvent: (event) => events.push(event),
    },
  )
  assert.deepEqual(events.map((event) => event.type), [
    'tool:start',
    'tool:progress',
    'tool:progress',
    'tool:result',
    'run:complete',
  ])
  const progressEvents = events.filter((event) => event.type === 'tool:progress')
  assert.equal(progressEvents.length, 2)
  assert.equal(progressEvents[0].progress, 'step 1')
  assert.equal(progressEvents[1].progress.step, 2)
  assert.equal(progressEvents[1].progress.secret, '[redacted]')
  assert.equal(progressEvents[1].progress.token, '[redacted]')
  const serialized = JSON.stringify(events)
  assert.equal(serialized.includes('arg-secret'), false)
  assert.equal(serialized.includes('progress-secret'), false)
  assert.equal(serialized.includes('progress-token'), false)
  assert.equal(serialized.includes('output-token'), false)
  const resultEvent = events.find((event) => event.type === 'tool:result')
  assert.equal(resultEvent.outputTruncated, false)
  assert.equal(resultEvent.outputBytes, Buffer.byteLength(result.results[0].output))
  assert.equal(result.results[0].output.includes('arg-secret'), true, 'returned output is not redacted')
  assert.equal(result.results[0].output.includes('output-token'), true)
  assert.equal(events[0].seq, 1)
  const seqs = events.map((event) => event.seq)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
})

test('event output and progress are bounded by maxEventBytes and late/oversized chunks are safe', async () => {
  const longOutput = 'x'.repeat(1000)
  const events = []
  const result = await executeTools(
    [bizTool('big_tool', async (_args, context) => {
      context.onProgress('y'.repeat(1000))
      return longOutput
    })],
    [{ tool: 'big_tool' }],
    { principal: owner, maxEventBytes: 256, onEvent: (event) => events.push(event) },
  )
  const progress = events.find((event) => event.type === 'tool:progress')
  const resultEvent = events.find((event) => event.type === 'tool:result')
  assert.ok(Buffer.byteLength(String(progress.progress)) <= 256)
  assert.equal(progress.truncated, true)
  assert.ok(Buffer.byteLength(resultEvent.output) <= 256)
  assert.equal(resultEvent.outputTruncated, true)
  assert.equal(resultEvent.outputBytes, 1000)
  assert.equal(result.results[0].output, longOutput, 'full output is preserved in results')
})

test('streamTools yields ordered events and returns the same results; breaking cancels and cleans up', async () => {
  let active = 0
  let aborted = 0
  const toolWithProgress = bizTool('stream_tool', async (args, context) => {
    active++
    context.onProgress('chunk-a')
    await sleep(20, context.signal)
    context.onProgress('chunk-b')
    active--
    return JSON.stringify({ ok: true, id: args.id, secret: 'stream-secret' })
  })
  const iterator = streamTools(
    [toolWithProgress],
    [{ id: 's1', tool: 'stream_tool', args: { id: 'A1' } }],
    { principal: owner },
  )
  const events = []
  let final
  while (true) {
    const next = await iterator.next()
    if (next.done) {
      final = next.value
      break
    }
    events.push(next.value)
  }
  assert.deepEqual(events.map((event) => event.type), [
    'tool:start',
    'tool:progress',
    'tool:progress',
    'tool:result',
    'run:complete',
  ])
  assert.equal(JSON.stringify(events).includes('stream-secret'), false)
  assert.equal(final.results[0].status, 'succeeded')
  assert.equal(final.results[0].output.includes('stream-secret'), true)
  assert.equal(events.at(-1).summary.succeeded, 1)
  assert.equal(executeToolStream, streamTools)

  // Breaking out of the stream aborts the running tool and awaits it before finishing.
  let running = 0
  const slow = bizTool('slow_stream', async (_args, context) => {
    running++
    context.signal.addEventListener('abort', () => {
      aborted++
      running--
    }, { once: true })
    await sleep(500, context.signal)
    running--
    return 'late'
  })
  const breaking = streamTools([slow], [{ tool: 'slow_stream' }], { principal: owner })
  const first = await breaking.next()
  assert.equal(first.value.type, 'tool:start')
  const start = performance.now()
  await breaking.return()
  assert.ok(performance.now() - start < 500)
  assert.equal(aborted, 1)
  assert.equal(running, 0)
})

test('options and calls are validated; empty plans, budgets and duplicate ids fail closed', async () => {
  const okTool = bizTool('ok', async () => 'ok')
  const empty = await executeTools([okTool], [], { principal: owner })
  assert.deepEqual(empty.results, [])
  assert.equal(empty.summary.total, 0)
  assert.equal(empty.summary.cancelled, false)

  for (const options of [
    undefined,
    null,
    {},
    { principal: { tenant: '', user: 'x' } },
    { principal: { tenant: 'shop', user: 'lin' }, concurrency: 0 },
    { principal: { tenant: 'shop', user: 'lin' }, concurrency: 9 },
    { principal: { tenant: 'shop', user: 'lin' }, concurrency: 2, maxConcurrency: 3 },
    { principal: { tenant: 'shop', user: 'lin' }, maxToolCalls: 0 },
    { principal: { tenant: 'shop', user: 'lin' }, timeoutMs: 0 },
    { principal: { tenant: 'shop', user: 'lin' }, deadlineMs: 0 },
    { principal: { tenant: 'shop', user: 'lin' }, continueOnError: 'yes' },
    { principal: { tenant: 'shop', user: 'lin' }, onEvent: 'yes' },
    { principal: { tenant: 'shop', user: 'lin' }, approvalScope: {}, executeApproved: () => 'x' },
    { principal: { tenant: 'shop', user: 'lin' }, approvalScope: { wrong: true } },
    { principal: { tenant: 'shop', user: 'lin' }, maxProgressPerCall: 300 },
    { principal: { tenant: 'shop', user: 'lin' }, maxEventBytes: 10 },
    { principal: { tenant: 'shop', user: 'lin' }, abortGraceMs: 2000 },
    { principal: { tenant: 'shop', user: 'lin' }, unknown: true },
  ]) {
    await assert.rejects(executeTools([okTool], [{ tool: 'ok' }], options), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(
    executeTools([okTool, bizTool('ok', async () => 'dup')], [{ tool: 'ok' }], { principal: owner }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    executeTools([okTool], [{ tool: 'ok', id: 'same' }, { tool: 'ok', id: 'same' }], { principal: owner }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    executeTools([okTool], [{ tool: 'ok' }, { tool: 'ok' }, { tool: 'ok' }], { principal: owner, maxToolCalls: 2 }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(executeTools([okTool], [{ tool: 'bad tool' }], { principal: owner }), { code: 'INVALID_INPUT' })
  await assert.rejects(
    executeTools([okTool], [{ tool: 'ok', timeoutMs: 0 }], { principal: owner }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    executeTools([okTool], [{ tool: 'ok', extra: true }], { principal: owner }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    executeTools([okTool], [{ tool: 'ok', name: 'ok' }], { principal: owner }),
    { code: 'INVALID_INPUT' },
  )
  // A recording-independent unknown tool is a per-call failure, not a validation throw.
  const unknown = await executeTools([okTool], [{ tool: 'unknown' }], { principal: owner })
  assert.equal(unknown.results[0].status, 'failed')
  assert.equal(unknown.results[0].error.code, 'NOT_FOUND')
})
