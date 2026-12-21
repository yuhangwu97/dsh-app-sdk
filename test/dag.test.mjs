import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { AppError } from '@yuhangwu97/dsh-app-sdk'
import { DagError, dag } from '@yuhangwu97/dsh-app-sdk/orchestration'

const who = { tenant: 'shop', user: 'lin' }
const retry = { idempotentRead: true, on: ['TENANT_BUSY'], maxAttempts: 2, delayMs: 1 }
const status = (trace) => trace.map(({ name, status, attempts }) => [name, status, attempts])

test('fan-in uses only declared dependencies, without a barrier on unrelated work', async () => {
  const slow = Promise.withResolvers()
  const started = []
  const graph = dag({ concurrency: 2 })
    .node('first', [], async ({ input, principal, deps }) => {
      started.push('first')
      assert.deepEqual(principal, who)
      assert.deepEqual(deps, {})
      return { units: input.units }
    })
    .node('slow', [], async () => {
      started.push('slow')
      await slow.promise
      return 3
    })
    .node('stock', ['first'], ({ deps }) => {
      started.push('stock')
      assert.deepEqual(Object.keys(deps), ['first'])
      return deps.first.units <= 2
    })
    .node('eta', ['slow', 'stock'], ({ deps }) => {
      started.push('eta')
      return deps.stock ? deps.slow : null
    })
  const result = graph.run({ units: 1 }, who)
  await setImmediate()
  assert.deepEqual(started, ['first', 'slow', 'stock'])
  slow.resolve()
  const { results, trace } = await result
  assert.deepEqual(results, { first: { units: 1 }, slow: 3, stock: true, eta: 3 })
  assert.deepEqual(
    status(trace),
    ['first', 'slow', 'stock', 'eta'].map((name) => [name, 'succeeded', 1]),
  )
  for (const row of trace) {
    assert.deepEqual(Object.keys(row).sort(), ['attempts', 'durationMs', 'name', 'status'])
    assert.ok(Number.isFinite(row.durationMs) && row.durationMs >= 0)
  }
})

test('concurrency is bounded per run, including nodes released simultaneously', async () => {
  for (const [options, expected] of [
    [{}, 4],
    [{ concurrency: 2 }, 2],
  ]) {
    let peak = 0
    let active = 0
    let graph = dag(options).node('root', [], () => 3)
    for (let i = 0; i < 9; i++)
      graph = graph.node('item' + i, ['root'], async ({ deps }) => {
        active++
        peak = Math.max(peak, active)
        await setImmediate()
        active--
        return deps.root + i
      })
    const { results } = await graph.run(null, who)
    assert.equal(peak, expected)
    assert.equal(results.item8, 11)
  }
})

test('all dependency errors, including a disconnected cycle, fail before any node starts', async () => {
  let calls = 0
  const work = () => ++calls
  const base = dag().node('root', [], work)
  for (const graph of [
    dag(),
    base.node('a', ['unknown'], work),
    base.node('a', ['a'], work),
    base.node('a', ['b'], work).node('b', ['a'], work),
  ]) {
    await assert.rejects(graph.run(null, who), (error) => {
      assert.ok(error instanceof DagError && error instanceof AppError)
      assert.equal(error.code, 'INVALID_INPUT')
      assert.ok(error.trace.every((row) => row.attempts === 0 && row.status === 'skipped'))
      return true
    })
  }
  await assert.rejects(base.run(null, { tenant: ' ', user: 'x' }), { code: 'DENIED' })
  assert.equal(calls, 0)
  assert.throws(() => base.node('root', [], work), { code: 'INVALID_INPUT' })
  assert.throws(() => base.node('a', ['root', 'root'], work), { code: 'INVALID_INPUT' })
  assert.throws(() => base.node('bad name', [], work), { code: 'INVALID_INPUT' })
  assert.throws(() => base.node('bad', [], false), { code: 'INVALID_INPUT' })
  for (const concurrency of [0, -1, Infinity, 1.5])
    assert.throws(() => dag({ concurrency }), { code: 'INVALID_INPUT' })
})

test('snapshot node declarations and retry only the explicitly named read', async () => {
  const dependencies = ['source']
  const options = structuredClone({ retry })
  const attempts = []
  const graph = dag()
    .node('source', [], () => 7)
    .node(
      'lookup',
      dependencies,
      ({ deps, attempt }) => {
        attempts.push(attempt)
        if (attempt === 1) throw new AppError('TENANT_BUSY', 'private')
        return deps.source + 1
      },
      options,
    )
    .node('join', ['lookup'], ({ deps }) => deps.lookup + 2)
  dependencies.length = 0
  options.retry.on.length = 0
  const { results, trace } = await graph.run(null, who)
  assert.deepEqual(attempts, [1, 2])
  assert.equal(results.join, 10)
  assert.deepEqual(status(trace), [
    ['source', 'succeeded', 1],
    ['lookup', 'succeeded', 2],
    ['join', 'succeeded', 1],
  ])
})

test('no implicit retry, no code spoofing, and attempts never exceed the configured cap', async () => {
  for (const [cause, options, code, max] of [
    [new AppError('TENANT_BUSY'), undefined, 'TENANT_BUSY', 1],
    [new AppError('TENANT_BUSY'), { retry }, 'TENANT_BUSY', 2],
    [new AppError('DENIED'), { retry }, 'DENIED', 1],
    [new AppError('MODEL_UNAVAILABLE'), { retry }, 'MODEL_UNAVAILABLE', 1],
    [Object.assign(Error('private'), { code: 'TENANT_BUSY' }), { retry }, 'RUNTIME_FAILED', 1],
  ]) {
    let calls = 0
    const graph = dag().node(
      'read',
      [],
      () => {
        calls++
        throw cause
      },
      options,
    )
    await assert.rejects(graph.run(null, who), (error) => {
      assert.equal(error.code, code)
      assert.deepEqual(status(error.trace), [['read', 'failed', max]])
      return true
    })
    assert.equal(calls, max)
  }
  for (const invalid of [
    { idempotentRead: false },
    { on: [] },
    { on: ['DENIED'] },
    { on: ['TOOL_FAILED'] },
    { maxAttempts: 6 },
    { maxAttempts: 1 },
    { maxAttempts: 1.5 },
    { delayMs: 0 },
    { delayMs: 2 ** 31 },
  ]) {
    assert.throws(() => dag().node('read', [], assert.fail, { retry: { ...retry, ...invalid } }), {
      code: 'INVALID_INPUT',
    })
  }
})

test('first failure cancels siblings, waits for cleanup, and returns only trace metadata', async () => {
  const calls = []
  const graph = dag({ concurrency: 2 })
    .node('read', [], ({ input }) => input.secret)
    .node('slow', ['read'], async ({ signal }) => {
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      await setImmediate()
      calls.push('cleaned')
      throw Error('secondary')
    })
    .node('failure', ['read'], ({ deps }) => {
      throw new AppError('DENIED', deps.read)
    })
    .node('queued', ['read'], () => calls.push('queued'))
    .node('dependent', ['failure'], () => calls.push('dependent'))
  await assert.rejects(graph.run({ secret: 'private' }, who), (error) => {
    assert.ok(error instanceof DagError)
    assert.equal(error.code, 'DENIED')
    assert.doesNotMatch(JSON.stringify(error) + error.message, /private|secondary|shop|lin/)
    assert.deepEqual(status(error.trace), [
      ['read', 'succeeded', 1],
      ['slow', 'cancelled', 1],
      ['failure', 'failed', 1],
      ['queued', 'skipped', 0],
      ['dependent', 'skipped', 0],
    ])
    return true
  })
  assert.deepEqual(calls, ['cleaned'])
})

test('caller abort interrupts the retry delay and independent runs retain their own results', async () => {
  const controller = new AbortController()
  const graph = dag()
    .node(
      'read',
      [],
      ({ input, principal }) => {
        if (input === 1) throw new AppError('TENANT_BUSY')
        return principal.tenant
      },
      { retry: { ...retry, delayMs: 60_000 } },
    )
    .node('format', ['read'], ({ deps }) => deps.read.toUpperCase())
  const stopped = graph.run(1, who, controller.signal)
  const concurrent = graph.run(2, { ...who, tenant: 'other' })
  await setImmediate()
  controller.abort(Error('private'))
  await assert.rejects(stopped, (error) => {
    assert.equal(error.code, 'ABORTED')
    assert.deepEqual(status(error.trace), [
      ['read', 'cancelled', 1],
      ['format', 'skipped', 0],
    ])
    return true
  })
  assert.deepEqual((await concurrent).results, { read: 'other', format: 'OTHER' })
  await assert.rejects(graph.run(2, who, controller.signal), (error) => {
    assert.deepEqual(status(error.trace), [
      ['read', 'skipped', 0],
      ['format', 'skipped', 0],
    ])
    return true
  })
})

test('a final task cannot publish a stale result after cancellation', async () => {
  const controller = new AbortController()
  const graph = dag().node('read', [], () => {
    controller.abort()
    return 'stale'
  })
  await assert.rejects(graph.run(null, who, controller.signal), { code: 'ABORTED' })
})
