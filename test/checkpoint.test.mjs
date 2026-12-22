import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { approvalCheckpoint } from '@yuhangwu97/dsh-app-sdk/orchestration'

const owner = { tenant: 'shop', user: 'customer' }
const reviewer = { tenant: 'shop', user: 'supervisor' }
const approval = { reviewer, decision: 'approve' }
const reject = { reviewer, decision: 'reject' }
function setup(overrides = {}) {
  return approvalCheckpoint({
    store: memoryCheckpointStore(),
    name: 'review',
    version: '1',
    authorize: ({ reviewer }) => reviewer.user === 'supervisor',
    execute: ({ id }) => ({ ticket: id }),
    ...overrides,
  })
}

test('resume a stored snapshot from another instance and replay a copy', async () => {
  const store = memoryCheckpointStore()
  const draft = { id: 123 }
  const pending = await setup({ store }).pause('run', draft, owner)
  draft.id = 456
  pending.state.id = 789
  let calls = 0
  const gate = setup({
    store,
    authorize: ({ state }) => {
      state.id = 0
      return true
    },
    execute: (state, ctx) => {
      calls++
      assert.match(ctx.idempotencyKey, /^[a-f0-9]{64}$/)
      assert.deepEqual(ctx.owner, owner)
      assert.deepEqual(ctx.reviewer, reviewer)
      return { ticket: state.id }
    },
  })
  const result = await gate.resume('run', owner, approval)
  assert.deepEqual(result, { status: 'completed', output: { ticket: 123 } })
  result.output.ticket = 0
  assert.deepEqual(await gate.resume('run', owner, approval), {
    status: 'completed',
    output: { ticket: 123 },
  })
  assert.equal(calls, 1)
  await assert.rejects(setup({ store, authorize: () => false }).resume('run', owner, approval), {
    code: 'DENIED',
  })
})

test('two concurrent approvals have one claimant, and an in-progress replay does not execute', async () => {
  const store = memoryCheckpointStore()
  const release = Promise.withResolvers()
  let calls = 0
  const execute = async () => {
    calls++
    await release.promise
    return 'issued'
  }
  const a = setup({ store, execute })
  const b = setup({ store, execute })
  await a.pause('run', { id: 1 }, owner)
  const requests = [a.resume('run', owner, approval), b.resume('run', owner, approval)]
  assert.deepEqual(await Promise.race(requests), { status: 'running' })
  assert.deepEqual(await b.status('run', owner), { status: 'running' })
  assert.equal(calls, 1)
  release.resolve()
  const results = await Promise.all(requests)
  assert.equal(results.filter((r) => r.status === 'completed').length, 1)
  assert.deepEqual(await b.status('run', owner), { status: 'completed', output: 'issued' })
})

test('reject is terminal, cannot be reversed or submitted by another reviewer', async () => {
  let calls = 0
  const gate = setup({ authorize: () => true, execute: () => calls++ })
  await gate.pause('run', { id: 1 }, owner)
  assert.deepEqual(await gate.resume('run', owner, reject), { status: 'rejected' })
  assert.deepEqual(await gate.resume('run', owner, reject), { status: 'rejected' })
  await assert.rejects(gate.resume('run', owner, approval), { code: 'DENIED' })
  await assert.rejects(
    gate.resume('run', owner, { ...reject, reviewer: { ...reviewer, user: 'another' } }),
    { code: 'DENIED' },
  )
  assert.equal(calls, 0)
})

test('scope guards enforce owner, reviewer tenant, checkpoint name, run and workflow version', async () => {
  const store = memoryCheckpointStore()
  const gate = setup({ store })
  await gate.pause('run', { id: 1 }, owner)
  for (const other of [
    { ...owner, user: 'stranger' },
    { ...owner, tenant: 'other' },
  ]) {
    await assert.rejects(gate.status('run', other), { code: 'DENIED' })
    await assert.rejects(gate.resume('run', other, approval), { code: 'DENIED' })
  }
  await assert.rejects(gate.resume('run', owner, { ...approval, reviewer: owner }), { code: 'DENIED' })
  await assert.rejects(
    gate.resume('run', owner, { ...approval, reviewer: { ...reviewer, tenant: 'other' } }),
    { code: 'DENIED' },
  )
  await assert.rejects(gate.resume('run', owner, { ...approval, decision: 'yes' }), {
    code: 'INVALID_INPUT',
  })
  await assert.rejects(gate.resume('other', owner, approval), { code: 'DENIED' })
  await assert.rejects(setup({ store, name: 'other' }).resume('run', owner, approval), {
    code: 'DENIED',
  })
  await assert.rejects(setup({ store, version: '2' }).resume('run', owner, approval), { code: 'DENIED' })
  await assert.rejects(setup({ store, version: '2' }).pause('run', { id: 2 }, owner), {
    code: 'INVALID_INPUT',
  })
  const second = { ...owner, tenant: 'other' }
  await gate.pause('run', { id: 3 }, second)
  assert.deepEqual(await gate.status('run', owner), { status: 'pending', state: { id: 1 } })
  assert.deepEqual(await gate.status('run', second), { status: 'pending', state: { id: 3 } })
})

test('continuation errors produce a terminal failure with no automatic retry or error disclosure', async () => {
  let calls = 0
  const gate = setup({
    execute: () => {
      calls++
      throw Error('private failure')
    },
  })
  await gate.pause('run', { id: 1 }, owner)
  assert.deepEqual(await gate.resume('run', owner, approval), { status: 'failed' })
  assert.deepEqual(await gate.resume('run', owner, approval), { status: 'failed' })
  assert.equal(calls, 1)
})

test('lost result write leaves a running checkpoint for host reconciliation', async () => {
  const base = memoryCheckpointStore()
  let calls = 0
  const gate = setup({
    store: {
      ...base,
      compareAndSwap: async (key, expected, next) =>
        JSON.parse(next).status === 'completed' ? false : base.compareAndSwap(key, expected, next),
    },
    execute: () => ++calls,
  })
  await gate.pause('run', { id: 1 }, owner)
  await assert.rejects(gate.resume('run', owner, approval), { code: 'RUNTIME_FAILED' })
  assert.deepEqual(await gate.resume('run', owner, approval), { status: 'running' })
  assert.equal(calls, 1)
})

test('no lossy JSON conversion or invalid identifiers', async () => {
  const gate = setup()
  for (const state of [{ id: NaN }, { missing: undefined }, new Date(), 1n]) {
    await assert.rejects(gate.pause('run', state, owner), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(gate.pause(' ', {}, owner), { code: 'INVALID_INPUT' })
  assert.throws(() => setup({ name: '' }), { code: 'INVALID_INPUT' })
  assert.throws(() => setup({ version: '' }), { code: 'INVALID_INPUT' })
})

test('corrupt rows fail before authorization, writes or execution and do not leak stored data', async () => {
  const scope = { name: 'review', version: '1', runId: 'run', owner }
  const pending = { ...scope, status: 'pending', state: { id: 'private' } }
  const running = { ...pending, ...approval, status: 'running' }
  const corrupt = [
    '{"private":',
    'null',
    ...[
      { ...scope, status: 'pending' },
      { ...pending, owner: { tenant: 'shop' } },
      { ...pending, version: ' ' },
      { ...pending, status: 'unknown' },
      { ...pending, ...approval },
      { ...pending, output: false },
      { ...running, reviewer: { ...reviewer, user: ' ' } },
      { ...running, reviewer: { ...reviewer, tenant: 'other' } },
      { ...running, decision: 'reject' },
      { ...running, status: 'rejected' },
      { ...running, status: 'completed' },
      { ...running, status: 'failed', output: null },
    ].map((row) => JSON.stringify(row)),
  ]
  let calls = 0
  for (const raw of corrupt) {
    const gate = setup({
      store: { read: async () => raw, compareAndSwap: async () => ++calls },
      authorize: () => ++calls,
      execute: () => ++calls,
    })
    const failure = { code: 'RUNTIME_FAILED', message: 'RUNTIME_FAILED · invalid checkpoint record' }
    await assert.rejects(gate.status('run', owner), failure)
    await assert.rejects(gate.resume('run', owner, approval), failure)
  }
  assert.equal(calls, 0)
})

test('a lost claim validates the winning record before replay', async () => {
  const store = memoryCheckpointStore()
  let calls = 0
  const gate = setup({
    store: {
      ...store,
      async compareAndSwap(key, expected, next) {
        if (expected === null) return store.compareAndSwap(key, expected, next)
        await store.compareAndSwap(
          key,
          expected,
          JSON.stringify({ ...JSON.parse(next), status: 'completed' }),
        )
        return false
      },
    },
    execute: () => ++calls,
  })
  await gate.pause('run', 0, owner)
  await assert.rejects(gate.resume('run', owner, approval), { code: 'RUNTIME_FAILED' })
  assert.equal(calls, 0)
})

test('falsy JSON values are valid state and output, including on replay', async () => {
  const gate = setup({ execute: (state) => state })
  for (const state of [null, false, 0, '']) {
    const id = JSON.stringify(state)
    await gate.pause(id, state, owner)
    assert.deepEqual(await gate.status(id, owner), { status: 'pending', state })
    const expected = { status: 'completed', output: state }
    assert.deepEqual(await gate.resume(id, owner, approval), expected)
    assert.deepEqual(await gate.resume(id, owner, approval), expected)
  }
})
