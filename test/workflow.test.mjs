import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { workflow } from '@yuhangwu97/dsh-app-sdk'

const who = { tenant: 'shop', user: 'lin' }

test('branch awaits the predicate and calls only the matching handler', async () => {
  const calls = []
  const route = workflow()
    .step((s) => s.trim())
    .branch(
      async (id, { principal }) => id === principal.user,
      (id) => calls.push('allow ' + id),
      (id) => calls.push('deny ' + id),
    )
    .step((n) => n + 10)
  assert.equal(await route.run(' lin ', who), 11)
  assert.equal(await route.run('unknown', who), 12)
  assert.deepEqual(calls, ['allow lin', 'deny unknown'])
})

test('invalid or cancelled predicates cannot start either branch', async () => {
  const guard = (test) => workflow().branch(test, assert.fail, assert.fail)
  await assert.rejects(guard(() => 'false').run(null, who), { code: 'INVALID_OUTPUT' })
  const controller = new AbortController()
  const flow = guard(async () => {
    controller.abort()
    return true
  })
  await assert.rejects(flow.run(null, who, controller.signal), { name: 'AbortError' })
})

test('parallel bounds active reads and preserves keys despite out-of-order completion', async () => {
  const gate = Promise.withResolvers()
  const start = []
  const tasks = Object.fromEntries(
    ['a', 'b', 'c'].map((name) => [
      name,
      async (n, { principal }) => {
        start.push(name)
        if (name === 'a') await gate.promise
        if (name === 'b') await setImmediate()
        return principal.tenant + name + n
      },
    ]),
  )
  const flow = workflow().parallel(tasks, { concurrency: 2 })
  const result = flow.run(5, who)
  await setImmediate()
  assert.deepEqual(start, ['a', 'b'])
  await setImmediate()
  assert.deepEqual(start, ['a', 'b', 'c'])
  gate.resolve()
  const value = await result
  assert.deepEqual(Object.keys(value), ['a', 'b', 'c'])
  assert.deepEqual(value, { a: 'shopa5', b: 'shopb5', c: 'shopc5' })
})

test('parallel failure cancels siblings, skips queued work, waits for cleanup and preserves the cause', async () => {
  const error = Error('policy unavailable')
  const calls = []
  const flow = workflow()
    .parallel(
      {
        slow: async (_, { signal }) => {
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
          await setImmediate()
          calls.push('cleaned')
          throw Error('secondary error')
        },
        failed: () => {
          throw error
        },
        waiting: () => calls.push('queued'),
      },
      { concurrency: 2 },
    )
    .step(() => calls.push('next'))
  await assert.rejects(flow.run({}, who), (e) => e === error)
  assert.deepEqual(calls, ['cleaned'])
})

test('caller cancellation propagates and a new run has independent state', async () => {
  const controller = new AbortController()
  const stopped = Error('client left')
  const flow = workflow().parallel({
    read: async (n, { signal }) => {
      if (n === 1) controller.abort(stopped)
      signal.throwIfAborted()
      return n
    },
    tenant: (_, { principal }) => principal.tenant,
  })
  const a = flow.run(1, who, controller.signal)
  const b = flow.run(2, { ...who, tenant: 'another' })
  await assert.rejects(a, (e) => e === stopped)
  assert.deepEqual(await b, { read: 2, tenant: 'another' })
})

test('even a final plain step cannot return a stale result after cancellation', async () => {
  const controller = new AbortController()
  const flow = workflow().step(() => {
    controller.abort()
    return 'stale'
  })
  await assert.rejects(flow.run({}, who, controller.signal), { name: 'AbortError' })
})

test('invalid parallel specifications fail before execution', () => {
  for (const concurrency of [0, -1, 1.5, Infinity]) {
    assert.throws(() => workflow().parallel({ read: assert.fail }, { concurrency }), {
      code: 'INVALID_INPUT',
    })
  }
  for (const tasks of [{}, { read: false }]) {
    assert.throws(() => workflow().parallel(tasks), { code: 'INVALID_INPUT' })
  }
})

test('named steps and durable-only approval behaviour in plain workflows', async () => {
  const named = workflow()
    .step('trim', (value) => value.trim())
    .step('upper', (value) => value.toUpperCase())
    .step('add', (value) => value + '!', { idempotent: true })
  assert.equal(await named.run(' hi ', who), 'HI!')
  assert.equal(await named.run(' there ', who), 'THERE!')
  for (const make of [
    () => workflow().step('bad name', () => 1),
    () => workflow().step('', () => 1),
    () => workflow().step('ok', 'not a function'),
    () => workflow().step(42, () => 1),
  ]) {
    assert.throws(make, { code: 'INVALID_INPUT' })
  }
  const plain = workflow()
  assert.throws(
    () => plain.approval('gate', () => true),
    (error) => {
      assert.equal(error.code, 'NOT_CONFIGURED')
      assert.equal(error.hint, 'approval requires workflow({ durable })')
      return true
    },
  )
})
