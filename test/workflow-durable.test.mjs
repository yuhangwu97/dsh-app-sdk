import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryCheckpointStore, workflow } from '@yuhangwu97/dsh-app-sdk'

const localOwner = { tenant: 'local', user: 'lin' }
const manager = { tenant: 'local', user: 'manager' }
const shopOwner = { tenant: 'shop', user: 'lin' }
const INVALID = { code: 'INVALID_INPUT' }
const DENIED = { code: 'DENIED' }

test('durable run completes named steps, parallel and branch, and persists the result', async () => {
  const store = memoryCheckpointStore()
  const calls = []
  const open = () =>
    workflow({ durable: { name: 'order', version: '1', store } })
      .step('prepare', (input, ctx) => {
        calls.push('prepare')
        assert.equal(ctx.principal.user, 'lin')
        assert.equal(ctx.owner.tenant, 'local')
        assert.equal(ctx.name, 'order')
        assert.equal(ctx.version, '1')
        assert.equal(ctx.runId.length > 0, true)
        assert.equal(ctx.step, 'prepare')
        assert.equal(ctx.attempt, 1)
        assert.match(ctx.idempotencyKey, /^[a-f0-9]{64}$/)
        return { ...input, doubled: input.n * 2 }
      })
      .parallel(
        {
          a: (value, ctx) => {
            assert.equal(ctx.principal.tenant, 'local')
            assert.equal(typeof ctx.signal.throwIfAborted, 'function')
            return value.doubled + 1
          },
          b: async (value) => value.doubled + 2,
        },
        { concurrency: 2 },
      )
      .branch(
        ({ a }) => a === 5,
        (value) => ({ ...value, mode: 'fast' }),
        (value) => ({ ...value, mode: 'slow' }),
        { idempotent: true },
      )
      .step('finish', (value) => {
        calls.push('finish')
        return { ...value, done: true }
      })
  const result = await open().run({ n: 2 }, localOwner)
  assert.equal(result.status, 'completed')
  assert.match(result.runId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.equal(result.step, 'finish')
  assert.equal(result.attempt, 1)
  assert.deepEqual(result.output, { a: 5, b: 6, mode: 'fast', done: true })
  assert.deepEqual(calls, ['prepare', 'finish'])

  // A fresh builder instance reads the persisted plan and does not rerun completed steps.
  assert.deepEqual(await open().status(result.runId, localOwner), {
    status: 'completed',
    step: 'finish',
    attempt: 1,
  })
  assert.equal((await open().resume(result.runId, localOwner)).status, 'completed')
  assert.deepEqual(await open().result(result.runId, localOwner), result.output)
  assert.deepEqual(calls, ['prepare', 'finish'])
})

test('approval gates return pending with a runId and enforce owner/reviewer separation', async () => {
  const store = memoryCheckpointStore()
  const financeUser = { tenant: 'local', user: 'finance' }
  const open = () =>
    workflow({ durable: { name: 'approvals', version: '1', store } })
      .step('prepare', (input) => ({ ...input, prepared: true }))
      .approval(
        'release',
        (value, ctx) =>
          value.id === 41 && ctx.reviewer.user === 'manager' && ctx.reviewer.user !== ctx.owner.user,
      )
      .step('quote', (value) => ({ ...value, quote: 4 }))
      .approval('finance', (value, ctx) => value.id === 41 && ctx.reviewer.user === 'finance')
      .step('publish', (value) => ({ ref: 'PO-' + value.id, quote: value.quote }))

  const pending = await open().run({ id: 41 }, localOwner)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.step, 'release')
  assert.equal(pending.attempt, 0)
  assert.equal(typeof pending.runId, 'string')
  assert.equal(pending.output, undefined)
  const runId = pending.runId

  // A different run can be rejected; rejected runs stay rejected and expose no result.
  const other = await open().run({ id: 41 }, localOwner)
  assert.deepEqual(
    await open().review(other.runId, localOwner, { step: 'release', reviewer: manager, decision: 'reject' }),
    { status: 'rejected', step: 'release', attempt: 0 },
  )
  assert.equal((await open().resume(other.runId, localOwner)).status, 'rejected')
  await assert.rejects(open().result(other.runId, localOwner), INVALID)

  // Pending runs cannot advance without a review, even after a restart of the builder.
  assert.deepEqual(await open().status(runId, localOwner), {
    status: 'pending',
    step: 'release',
    attempt: 0,
  })
  assert.deepEqual(await open().resume(runId, localOwner), {
    status: 'pending',
    step: 'release',
    attempt: 0,
  })

  // The owner cannot approve their own gate, an unrelated reviewer fails the predicate,
  // and another principal cannot act on the run at all.
  await assert.rejects(
    open().review(runId, localOwner, { step: 'release', reviewer: localOwner, decision: 'approve' }),
    DENIED,
  )
  await assert.rejects(
    open().review(runId, localOwner, { step: 'release', reviewer: financeUser, decision: 'approve' }),
    DENIED,
  )
  await assert.rejects(
    open().review(runId, { ...localOwner, user: 'intruder' }, { step: 'release', reviewer: manager, decision: 'approve' }),
    DENIED,
  )
  await assert.rejects(
    open().review(runId, localOwner, { step: 'release', reviewer: { ...manager, tenant: 'else' }, decision: 'approve' }),
    DENIED,
  )
  await assert.rejects(
    open().review(runId, localOwner, { step: 'unknown', reviewer: manager, decision: 'approve' }),
    INVALID,
  )
  await assert.rejects(
    open().review(runId, localOwner, { step: 'release', reviewer: manager, decision: 'maybe' }),
    INVALID,
  )

  // Approving the first gate runs the next step and stops at the second gate.
  assert.deepEqual(
    await open().review(runId, localOwner, { step: 'release', reviewer: manager, decision: 'approve' }),
    { status: 'pending', step: 'finance', attempt: 0 },
  )
  await assert.rejects(
    open().review(runId, localOwner, { step: 'finance', reviewer: manager, decision: 'approve' }),
    DENIED,
  )
  assert.deepEqual(
    await open().review(runId, localOwner, { step: 'finance', reviewer: financeUser, decision: 'approve' }),
    { status: 'completed', step: 'publish', attempt: 1 },
  )
  assert.deepEqual(await open().result(runId, localOwner), { ref: 'PO-41', quote: 4 })
  assert.deepEqual(await open().status(runId, localOwner), {
    status: 'completed',
    step: 'publish',
    attempt: 1,
  })
})

test('a fresh builder instance continues a pending run after a restart', async () => {
  const store = memoryCheckpointStore()
  const reviewer = { tenant: 'local', user: 'reviewer' }
  const open = () =>
    workflow({ durable: { name: 'restart', version: '1', store } })
      .step('prepare', (input) => ({ ...input, prepared: true }))
      .approval('release', (value, ctx) => value.prepared && ctx.reviewer.user === 'reviewer')
      .step('publish', (value) => ({ id: value.id }))

  const pending = await open().run({ id: 7 }, localOwner)
  assert.equal(pending.status, 'pending')

  // Simulate a new process: only the store and the run id survive.
  const restarted = () =>
    workflow({ durable: { name: 'restart', version: '1', store } })
      .step('prepare', (input) => ({ ...input, prepared: true }))
      .approval('release', (value, ctx) => value.prepared && ctx.reviewer.user === 'reviewer')
      .step('publish', (value) => ({ id: value.id }))
  assert.deepEqual(await restarted().status(pending.runId, localOwner), {
    status: 'pending',
    step: 'release',
    attempt: 0,
  })
  assert.deepEqual(
    await restarted().review(pending.runId, localOwner, { step: 'release', reviewer, decision: 'approve' }),
    { status: 'completed', step: 'publish', attempt: 1 },
  )
  assert.deepEqual(await restarted().result(pending.runId, localOwner), { id: 7 })
})

test('a failed non-idempotent step is terminal and cannot be retried', async () => {
  const store = memoryCheckpointStore()
  let calls = 0
  const open = () =>
    workflow({ durable: { name: 'write', version: '1', store } })
      .step('write', () => {
        calls++
        throw Error('policy unavailable')
      })
      .step('after', () => 'never')

  const failed = await open().run({}, localOwner)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.step, 'write')
  assert.equal(failed.attempt, 1)
  assert.equal(failed.retryable, false)
  assert.equal('output' in failed, false)
  await assert.rejects(open().retry(failed.runId, localOwner, { step: 'write', attempt: 1 }), INVALID)
  assert.equal((await open().resume(failed.runId, localOwner)).status, 'failed')
  assert.equal(calls, 1)
})

test('an idempotent step can be retried explicitly and keeps its receipt key', async () => {
  const store = memoryCheckpointStore()
  let attempts = 0
  const keys = []
  const open = () =>
    workflow({ durable: { name: 'retry-idempotent', version: '1', store } })
      .step(
        'lookup',
        (value, ctx) => {
          attempts++
          keys.push(ctx.idempotencyKey)
          if (ctx.attempt === 1) throw Error('busy')
          return value + 1
        },
        { idempotent: true },
      )
      .step('finish', (n) => n * 10)

  const failed = await open().run(4, localOwner)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.step, 'lookup')
  assert.equal(failed.attempt, 1)
  assert.equal(failed.retryable, true)
  await assert.rejects(open().retry(failed.runId, localOwner, { step: 'lookup', attempt: 2 }), INVALID)
  const retried = await open().retry(failed.runId, localOwner, { step: 'lookup', attempt: 1 })
  assert.deepEqual(retried, { status: 'completed', step: 'finish', attempt: 1 })
  assert.equal(await open().result(failed.runId, localOwner), 50)
  assert.equal(attempts, 2)
  assert.equal(keys.length, 2)
  assert.equal(keys[0], keys[1])
})

test('reconcileOnError keeps a lost claim running until an authorized receipt settles it', async () => {
  const store = memoryCheckpointStore()
  const controller = new AbortController()
  const claim = { step: 'charge', attempt: 1 }
  let writes = 0
  let reads = 0
  let key
  const open = (readReceipt) =>
    workflow({ durable: { name: 'charge', version: '1', store } })
      .step(
        'charge',
        (_, ctx) => {
          writes++
          key = ctx.idempotencyKey
          controller.abort()
          return 42
        },
        { idempotent: true, reconcileOnError: true, readReceipt },
      )
      .step('publish', (n) => n + 1)

  await assert.rejects(open(() => null).start('r', 5, localOwner, controller.signal), { name: 'AbortError' })
  assert.deepEqual(await open(() => null).status('r', localOwner), {
    status: 'running',
    step: 'charge',
    attempt: 1,
  })
  await assert.rejects(open(() => null).retry('r', localOwner, claim), INVALID)
  await assert.rejects(open(() => null).result('r', localOwner), INVALID)

  const lookup = (ctx) => {
    reads++
    assert.equal(ctx.idempotencyKey, key)
    assert.equal(ctx.attempt, 1)
    return { status: 'completed', output: 42 }
  }
  assert.deepEqual(await open(lookup).reconcile('r', localOwner, claim), {
    status: 'ready',
    step: 'publish',
    attempt: 0,
  })
  assert.equal((await open(lookup).resume('r', localOwner)).status, 'completed')
  assert.equal(await open(lookup).result('r', localOwner), 43)
  assert.equal(reads, 1)
  assert.equal(writes, 1)
})

test('default authorize is local-only; explicit authorize overrides it and a tenant store still binds', async () => {
  const store = memoryCheckpointStore()
  const localOnly = workflow({ durable: { name: 'auth-local', version: '1', store } }).step('x', () => 'ok')
  await assert.rejects(localOnly.run(1, shopOwner), DENIED)
  const local = await localOnly.run(1, localOwner)
  assert.equal(local.status, 'completed')
  assert.equal(local.output, 'ok')

  // Explicit authorize replaces the local-only default, including for a tenantless store.
  const shop = workflow({
    durable: { name: 'auth-shop', version: '1', store, authorize: ({ owner, action }) => owner.tenant === 'shop' && action !== 'result' },
  }).step('x', () => 'ok')
  assert.equal((await shop.start('shop-1', 1, shopOwner)).status, 'completed')
  await assert.rejects(shop.result('shop-1', shopOwner), DENIED)

  const denyAll = workflow({ durable: { name: 'auth-deny', version: '1', store, authorize: () => false } }).step('x', () => 'ok')
  await assert.rejects(denyAll.run(1, localOwner), DENIED)

  // A tenant-bound store rejects a local principal even when the default authorize would allow it.
  const tenanted = { ...memoryCheckpointStore(), tenant: 'shop' }
  const bound = workflow({ durable: { name: 'auth-store', version: '1', store: tenanted } }).step('x', () => 'ok')
  await assert.rejects(bound.start('r', 1, localOwner), DENIED)
  const shopStore = workflow({
    durable: { name: 'auth-store', version: '1', store: tenanted, authorize: ({ owner }) => owner.tenant === 'shop' },
  }).step('x', () => 'ok')
  assert.equal((await shopStore.start('r2', 1, shopOwner)).status, 'completed')
})

test('authorizePending gates pending status reads before a reviewer decides', async () => {
  const store = memoryCheckpointStore()
  const open = () =>
    workflow({
      durable: {
        name: 'pending-status',
        version: '1',
        store,
        authorize: () => true,
        authorizePending: (value, { step, owner }) =>
          value.id === 41 && step === 'release' && owner.user === 'lin',
      },
    })
      .step('prepare', (input) => input)
      .approval('release', () => true)
      .step('publish', (value) => value.id)

  const good = await open().run({ id: 41 }, localOwner)
  assert.equal(good.status, 'pending')
  assert.deepEqual(await open().status(good.runId, localOwner), {
    status: 'pending',
    step: 'release',
    attempt: 0,
  })
  const bad = await open().run({ id: 42 }, localOwner)
  await assert.rejects(open().status(bad.runId, localOwner), DENIED)
})

test('accepts a checkpoint store implemented as a class instance', async () => {
  const base = memoryCheckpointStore()
  class Store {
    read = base.read
    compareAndSwap = base.compareAndSwap
  }
  const result = await workflow({ durable: { name: 'class-store', version: '1', store: new Store() } })
    .step('double', (n) => n * 2)
    .run(21, localOwner)
  assert.equal(result.status, 'completed')
  assert.equal(result.output, 42)
})

test('composite steps default to non-retryable, get deterministic names and accept options', async () => {
  const store = memoryCheckpointStore()

  const autoStep = await workflow({ durable: { name: 'auto-step', version: '1', store } })
    .step((n) => n)
    .step(() => {
      throw Error('x')
    })
    .run(1, localOwner)
  assert.equal(autoStep.status, 'failed')
  assert.equal(autoStep.step, 'step_2')
  assert.equal(autoStep.retryable, false)

  const autoParallel = await workflow({ durable: { name: 'auto-parallel', version: '1', store } })
    .parallel({
      a: () => {
        throw Error('x')
      },
      b: () => 2,
    })
    .run(1, localOwner)
  assert.equal(autoParallel.status, 'failed')
  assert.equal(autoParallel.step, 'parallel_1')
  assert.equal(autoParallel.retryable, false)

  const autoBranch = await workflow({ durable: { name: 'auto-branch', version: '1', store } })
    .branch(
      () => 'not boolean',
      () => 1,
      () => 2,
    )
    .run(1, localOwner)
  assert.equal(autoBranch.status, 'failed')
  assert.equal(autoBranch.step, 'branch_1')
  assert.equal(autoBranch.retryable, false)

  // Custom name + idempotent composite: explicit retry reruns the whole composite step once.
  let attempts = 0
  const custom = () =>
    workflow({ durable: { name: 'custom-parallel', version: '1', store } }).parallel(
      {
        a: () => {
          attempts++
          if (attempts === 1) throw Error('busy')
          return 2
        },
        b: async () => 3,
      },
      { name: 'reads', idempotent: true, concurrency: 2 },
    )
  const failed = await custom().run({}, localOwner)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.step, 'reads')
  assert.equal(failed.retryable, true)
  assert.equal(failed.attempt, 1)
  assert.equal((await custom().retry(failed.runId, localOwner, { step: 'reads', attempt: 1 })).status, 'completed')
  assert.deepEqual(await custom().result(failed.runId, localOwner), { a: 2, b: 3 })
  assert.equal(attempts, 2)

  const namedBranch = await workflow({ durable: { name: 'named-branch', version: '1', store } })
    .branch(
      () => true,
      () => {
        throw Error('x')
      },
      () => 1,
      { name: 'decide' },
    )
    .run(1, localOwner)
  assert.equal(namedBranch.step, 'decide')
  assert.equal(namedBranch.retryable, false)
})

test('invalid durable configuration and builder arguments fail closed', async () => {
  const store = memoryCheckpointStore()
  for (const make of [
    () => workflow({}),
    () => workflow({ durable: null }),
    () => workflow({ durable: [] }),
    () => workflow({ durable: { name: 'x', version: '1', store }, extra: true }),
    () => workflow({ durable: { name: 'x', version: '1', store, extra: true } }),
    () => workflow({ durable: { name: '', version: '1', store } }),
    () => workflow({ durable: { name: '   ', version: '1', store } }),
    () => workflow({ durable: { name: 'x'.repeat(257), version: '1', store } }),
    () => workflow({ durable: { name: 'x', version: '', store } }),
    () => workflow({ durable: { name: 'x', version: '1' } }),
    () => workflow({ durable: { name: 'x', version: '1', store: {} } }),
    () => workflow({ durable: { name: 'x', version: '1', store: { read() {} } } }),
    () => workflow({ durable: { name: 'x', version: '1', store: { ...store, read: 'nope' } } }),
    () => workflow({ durable: { name: 'x', version: '1', store, authorize: true } }),
    () => workflow({ durable: { name: 'x', version: '1', store, authorizePending: 'no' } }),
    () => workflow(null),
    () => workflow('durable'),
  ]) {
    assert.throws(make, INVALID)
  }
  // No argument and an explicit undefined both keep the plain workflow.
  assert.equal(typeof workflow().step, 'function')
  assert.equal(await workflow(undefined).step((n) => n).run(1, localOwner), 1)

  const open = () => workflow({ durable: { name: 'invalid-builder', version: '1', store } })
  for (const make of [
    () => open().step('x', 'not a function'),
    () => open().step('bad name', () => 1),
    () => open().step(42, () => 1),
    () => open().step(() => 1, { idempotent: 'yes' }),
    () => open().step(() => 1, { reconcileOnError: true }),
    () => open().step(() => 1, { extra: true }),
    () => open().step('same', () => 1).step('same', () => 2),
    () => open().parallel({}),
    () => open().parallel({ a: () => 1 }, { concurrency: 0 }),
    () => open().parallel({ a: () => 1 }, { extra: true }),
    () => open().parallel({ a: () => 1 }, { name: 'bad name' }),
    () => open().parallel({ a: () => 1 }, { idempotent: 'yes' }),
    () => open().branch('nope', () => 1, () => 2),
    () => open().branch(() => true, () => 1, () => 2, { extra: true }),
    () => open().branch(() => true, () => 1, () => 2, { idempotent: 1 }),
    () => open().branch(() => true, () => 1, () => 2, { name: 'bad name' }),
    () => open().approval('bad name', () => true),
    () => open().approval('gate', 'nope'),
    () => open().approval('gate', () => true).approval('gate', () => true),
  ]) {
    assert.throws(make, INVALID)
  }
})
