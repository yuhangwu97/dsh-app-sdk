import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'

const owner = { tenant: 'shop', user: 'lin' }
const reviewer = { tenant: 'shop', user: 'manager' }
const approve = { step: 'release', reviewer, decision: 'approve' }
const denied = { code: 'DENIED' }
const invalid = { code: 'INVALID_INPUT' }
const broken = { code: 'RUNTIME_FAILED' }
const pending = { status: 'pending', step: 'release', attempt: 0 }
const done = { status: 'completed', step: 'publish', attempt: 1 }

function flow(store, options = {}) {
  return durableWorkflow({
    store,
    name: 'returns',
    version: '1',
    authorize: () => true,
    ...options,
  })
}
function build(store, issue, options) {
  return flow(store, options)
    .step('prepare', ({ id }) => ({ id, private: 'context' }))
    .approval('release', (value, ctx) => value.id === 41 && ctx.reviewer.user === 'manager')
    .step('publish', issue)
}

test('recreate a flow across approvals and expose only the separately authorized final result', async () => {
  const store = memoryCheckpointStore()
  const calls = []
  let canRead = false
  const open = () =>
    flow(store, { authorize: ({ action }) => action !== 'result' || canRead })
      .step('prepare', (value, ctx) => {
        calls.push('prepare')
        assert.deepEqual(ctx.principal, owner)
        assert.equal(ctx.attempt, 1)
        assert.equal(ctx.step, 'prepare')
        return value
      })
      .approval('release', (value, ctx) => {
        const allowed = value.id === 41 && ctx.reviewer.user === 'manager'
        value.id = 0
        return allowed
      })
      .step('sign', (value) => {
        calls.push('sign')
        return { ...value, signed: true }
      })
      .approval(
        'finance',
        (value, ctx) => value.id === 41 && value.signed && ctx.reviewer.user === 'finance',
      )
      .step('publish', (value) => {
        calls.push('publish')
        return { ticket: value.id }
      })
  const input = { id: 41, private: 'private' }
  const started = open().start('r', input, owner)
  input.id = 99
  assert.deepEqual(await started, pending)
  assert.deepEqual(await open().resume('r', owner), pending)
  assert.deepEqual(await open().review('r', owner, approve), {
    status: 'pending',
    step: 'finance',
    attempt: 0,
  })
  await assert.rejects(open().review('r', owner, approve), invalid)
  await assert.rejects(open().review('r', owner, { ...approve, step: 'finance' }), denied)
  const second = { ...approve, step: 'finance', reviewer: { ...reviewer, user: 'finance' } }
  assert.deepEqual(await open().review('r', owner, second), done)
  assert.deepEqual(await open().resume('r', owner), done)
  assert.deepEqual(await open().status('r', owner), done)
  await assert.rejects(open().result('r', owner), denied)
  canRead = true
  const result = await open().result('r', owner)
  result.ticket = 'changed'
  assert.deepEqual(await open().result('r', owner), { ticket: 41 })
  assert.deepEqual(calls, ['prepare', 'sign', 'publish'])
})

test('scope, version, manifest, reviewer and decision are bound to the stored request', async () => {
  const store = memoryCheckpointStore()
  const run = build(store, assert.fail)
  await run.start('r', { id: 41 }, owner)
  for (const other of [
    { ...owner, tenant: 'else' },
    { ...owner, user: 'other' },
  ]) {
    await assert.rejects(run.status('r', other), denied)
    await assert.rejects(run.resume('r', other), denied)
  }
  await assert.rejects(run.review('r', owner, { ...approve, reviewer: owner }), denied)
  await assert.rejects(
    run.review('r', owner, { ...approve, reviewer: { ...reviewer, tenant: 'else' } }),
    denied,
  )
  await assert.rejects(run.review('r', owner, { ...approve, decision: 'yes' }), invalid)
  await assert.rejects(run.review('r', owner, { ...approve, state: {} }), invalid)
  await assert.rejects(run.result('r', owner), invalid)
  await assert.rejects(build(store, assert.fail, { version: '2' }).resume('r', owner), denied)
  await assert.rejects(build(store, assert.fail, { version: '2' }).start('r', {}, owner), invalid)
  await assert.rejects(flow(store).step('changed', assert.fail).resume('r', owner), denied)
  await assert.rejects(build({ ...store, tenant: 'other' }, assert.fail).status('r', owner), denied)
  assert.deepEqual(await run.review('r', owner, { ...approve, decision: 'reject' }), {
    status: 'rejected',
    step: 'release',
    attempt: 0,
  })
  await assert.rejects(run.review('r', owner, approve), invalid)
  assert.equal((await run.resume('r', owner)).status, 'rejected')
})

test('concurrent reviews claim one execution and running work cannot be taken over', async () => {
  const store = memoryCheckpointStore()
  const release = Promise.withResolvers()
  const started = Promise.withResolvers()
  let calls = 0
  const open = () =>
    build(store, async () => {
      calls++
      started.resolve()
      await release.promise
      return true
    })
  await open().start('r', { id: 41 }, owner)
  const batch = Promise.allSettled([
    open().review('r', owner, approve),
    open().review('r', owner, approve),
  ])
  await started.promise
  const running = { status: 'running', step: 'publish', attempt: 1 }
  assert.deepEqual(await open().resume('r', owner), running)
  await assert.rejects(open().retry('r', owner, { step: 'publish', attempt: 1 }), invalid)
  release.resolve()
  const results = await batch
  assert.deepEqual(results.find((r) => r.status === 'fulfilled').value, done)
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'INVALID_INPUT')
  assert.equal(calls, 1)
})

test('a restart after a committed step resumes the next ready step without rerunning prior work', async () => {
  const base = memoryCheckpointStore()
  const calls = []
  const open = (store) =>
    flow(store)
      .step('first', () => {
        calls.push('first')
        return 5
      })
      .step('next', (n) => {
        calls.push('next')
        return n + 1
      })
  const disconnected = {
    ...base,
    async compareAndSwap(key, expected, next) {
      const ok = await base.compareAndSwap(key, expected, next)
      if (ok && expected !== null && JSON.parse(next).status === 'ready')
        throw Error('connection lost')
      return ok
    },
  }
  await assert.rejects(open(disconnected).start('r', {}, owner), /connection lost/)
  assert.deepEqual(await open(base).status('r', owner), {
    status: 'ready',
    step: 'next',
    attempt: 0,
  })
  assert.equal((await open(base).resume('r', owner)).status, 'completed')
  assert.equal(await open(base).result('r', owner), 6)
  assert.deepEqual(calls, ['first', 'next'])
})

test('only the matching failed idempotent step can be retried, with a stable downstream key', async () => {
  const store = memoryCheckpointStore()
  const attempts = []
  const keys = []
  let first = 0
  const open = () =>
    flow(store)
      .step('first', () => ++first)
      .step(
        'lookup',
        async (n, ctx) => {
          await ctx.checkAccess()
          attempts.push(ctx.attempt)
          keys.push(ctx.idempotencyKey)
          if (ctx.attempt < 3) throw Error('private failure')
          return n + 3
        },
        { idempotent: true },
      )
      .step('publish', (n) => n + 1)
  const failed = { status: 'failed', step: 'lookup', retryable: true, attempt: 1 }
  assert.deepEqual(await open().start('r', 1, owner), failed)
  assert.deepEqual(await open().resume('r', owner), failed)
  await assert.rejects(open().retry('r', owner, { step: 'first', attempt: 1 }), invalid)
  const retry = { step: 'lookup', attempt: 1 }
  const requests = await Promise.allSettled([
    open().retry('r', owner, retry),
    open().retry('r', owner, retry),
  ])
  assert.equal(requests.filter((r) => r.status === 'fulfilled').length, 1)
  assert.deepEqual(await open().status('r', owner), { ...failed, attempt: 2 })
  await assert.rejects(open().retry('r', owner, retry), invalid)
  assert.deepEqual(await open().retry('r', owner, { ...retry, attempt: 2 }), done)
  assert.equal(await open().result('r', owner), 5)
  assert.equal(first, 1)
  assert.deepEqual(attempts, [1, 2, 3])
  assert.equal(new Set(keys).size, 1)
  assert.match(keys[0], /^[a-f0-9]{64}$/)
})

test('a failed write stays failed, even if a new definition tries to enable retry', async () => {
  const store = memoryCheckpointStore()
  let calls = 0
  const write = () => {
    calls++
    throw Error('private error')
  }
  const flow1 = flow(store).step('write', write)
  const failed = { status: 'failed', step: 'write', attempt: 1, retryable: false }
  assert.deepEqual(await flow1.start('r', null, owner), failed)
  const retry = { step: 'write', attempt: 1 }
  await assert.rejects(flow1.retry('r', owner, retry), invalid)
  const changed = flow(store).step('write', write, { idempotent: true })
  await assert.rejects(changed.retry('r', owner, retry), denied)
  assert.deepEqual(await flow1.resume('r', owner), failed)
  assert.equal(calls, 1)
})

test('review and retry permissions stay scoped to their original step after progress', async () => {
  const graph = flow(memoryCheckpointStore(), {
    authorize: ({ action, step }) => {
      if (action === 'review') return step === 'release'
      if (action === 'retry') return step === 'quote'
      if (action === 'execute') return step === 'quote' || step === 'publish'
      return true
    },
  })
    .approval('release', () => true)
    .step(
      'quote',
      (_, { attempt }) => {
        if (attempt === 1) throw Error('busy')
        return 4
      },
      { idempotent: true },
    )
    .step('publish', (value) => value)
  await graph.start('r', {}, owner)
  assert.equal((await graph.review('r', owner, approve)).status, 'failed')
  assert.deepEqual(await graph.retry('r', owner, { step: 'quote', attempt: 1 }), done)
})

test('lost finalization and cancellation leave an uncertain claim, even for an idempotent step', async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    const base = memoryCheckpointStore()
    let calls = 0
    const store = {
      ...base,
      async compareAndSwap(key, expected, next) {
        if (!cancel && JSON.parse(next).status === 'completed') return false
        return base.compareAndSwap(key, expected, next)
      },
    }
    const graph = flow(store).step(
      'charge',
      () => {
        calls++
        if (cancel) controller.abort()
        return 'private'
      },
      { idempotent: true },
    )
    await assert.rejects(
      graph.start('r', 1, owner, controller.signal),
      cancel ? { name: 'AbortError' } : broken,
    )
    assert.equal((await graph.resume('r', owner)).status, 'running')
    await assert.rejects(graph.retry('r', owner, { step: 'charge', attempt: 1 }), invalid)
    await assert.rejects(graph.result('r', owner), invalid)
    assert.equal(calls, 1)
  }
})

test('permission checks run before reading and after slow storage or business work', async () => {
  const base = memoryCheckpointStore()
  let reads = 0
  let allowed = true
  const options = { authorize: () => allowed }
  const graph = flow(
    {
      ...base,
      async read(key) {
        reads++
        allowed = false
        return base.read(key)
      },
    },
    options,
  ).step('read', () => 'private')
  await graph.start('r', null, owner)
  allowed = false
  await assert.rejects(graph.result('r', owner), denied)
  assert.equal(reads, 0)
  allowed = true
  await assert.rejects(graph.result('r', owner), denied)
  assert.equal(reads, 1)
  allowed = true
  const long = flow(base, options).step('calculate', () => {
    allowed = false
    return 'private'
  })
  await assert.rejects(long.start('other', 1, owner), denied)
  allowed = true
  assert.equal((await long.status('other', owner)).status, 'running')
})

test('approval revocation during a step prevents publishing or continuing its output', async () => {
  let allowed = true
  let calls = 0
  const graph = flow(memoryCheckpointStore())
    .approval('release', () => allowed)
    .step('issue', () => {
      allowed = false
      return 'private'
    })
    .step('publish', () => ++calls)
  await graph.start('r', 1, owner)
  await assert.rejects(graph.review('r', owner, approve), denied)
  await assert.rejects(graph.status('r', owner), denied)
  allowed = true
  assert.equal((await graph.resume('r', owner)).status, 'running')
  assert.equal(calls, 0)
})

test('strict snapshots reject lossy or oversized values and corrupted storage fails closed', async () => {
  const base = memoryCheckpointStore()
  let corrupt = (raw) => raw
  const store = { ...base, read: async (key) => corrupt(await base.read(key)) }
  const graph = build(store, assert.fail)
  for (const input of [undefined, { field: undefined }, new Date(), NaN, 1n, '中'.repeat(22_000)]) {
    await assert.rejects(graph.start('r', input, owner), invalid)
  }
  await graph.start('r', { id: 41 }, owner)
  for (const change of [
    () => '{"private":',
    (raw) => JSON.stringify({ ...JSON.parse(raw), index: 99 }),
    (raw) => JSON.stringify({ ...JSON.parse(raw), state: undefined }),
    (raw) => JSON.stringify({ ...JSON.parse(raw), status: 'running' }),
    (raw) => JSON.stringify({ ...JSON.parse(raw), attempt: 1 }),
    (raw) => JSON.stringify({ ...JSON.parse(raw), private: 'private' }),
  ]) {
    corrupt = change
    await assert.rejects(graph.resume('r', owner), (error) => {
      assert.equal(error.code, 'RUNTIME_FAILED')
      assert.doesNotMatch(error.message, /private/)
      return true
    })
  }
  const empty = flow(base)
  await assert.rejects(empty.start('x', 1, owner), invalid)
  await assert.rejects(empty.approval('gate', () => true).start('x', 1, owner), invalid)
  assert.throws(
    () => empty.step('duplicate', assert.fail).approval('duplicate', assert.fail),
    invalid,
  )
  assert.throws(() => empty.step('bad', assert.fail, { idempotent: 'true' }), invalid)
  const badOutput = empty.step('bad', () => ({ impossible: undefined }))
  assert.equal((await badOutput.start('x', 1, owner)).status, 'failed')
})

test('only an authorized host receipt can settle a lost claim, without running the next step', async () => {
  const store = memoryCheckpointStore()
  const controller = new AbortController()
  const claim = { step: 'charge', attempt: 1 }
  let key
  let calls = 0
  let next = 0
  let reads = 0
  let allowed = true
  let approved = true
  const open = (readReceipt) =>
    flow(store, {
      authorize: ({ action, step }) => action !== 'reconcile' || (allowed && step === 'charge'),
    })
      .approval('release', () => approved)
      .step(
        'charge',
        (_, ctx) => {
          calls++
          key = ctx.idempotencyKey
          controller.abort()
          return 42
        },
        { readReceipt },
      )
      .step('publish', (n) => {
        next++
        return n + 1
      })
  await open().start('r', 1, owner)
  await assert.rejects(open().review('r', owner, approve, controller.signal), { name: 'AbortError' })
  await assert.rejects(open().reconcile('r', owner, claim), { code: 'NOT_CONFIGURED' })
  const run = open(async (ctx) => {
    reads++
    assert.equal(ctx.idempotencyKey, key)
    assert.equal(ctx.attempt, 1)
    assert.deepEqual(ctx.owner, owner)
    await ctx.checkAccess()
    return { status: 'completed', output: 42 }
  })
  await assert.rejects(run.reconcile('r', owner, { ...claim, step: 'publish' }), denied)
  for (const bad of [{ attempt: 2 }, { output: 9 }])
    await assert.rejects(run.reconcile('r', owner, { ...claim, ...bad }), invalid)
  allowed = false
  await assert.rejects(run.reconcile('r', owner, claim), denied)
  assert.equal(reads, 0)
  allowed = true
  const revoke = open(() => {
    approved = false
    return { status: 'completed', output: 42 }
  })
  await assert.rejects(revoke.reconcile('r', owner, claim), denied)
  approved = true
  const settle = (fn) => open(fn).reconcile('r', owner, claim)
  await assert.rejects(
    settle(() => {
      throw Error('secret')
    }),
    (error) => error.code === broken.code && !error.message.includes('secret'),
  )
  await assert.rejects(settle(() => ({ status: 'completed', output: NaN })), invalid)
  assert.equal((await settle(() => null)).status, 'running')
  const results = await Promise.allSettled([
    run.reconcile('r', owner, claim),
    run.reconcile('r', owner, claim),
  ])
  assert.deepEqual(results.find((x) => x.status === 'fulfilled').value, {
    status: 'ready',
    step: 'publish',
    attempt: 0,
  })
  assert.equal(results.find((x) => x.status === 'rejected').reason.code, 'INVALID_INPUT')
  assert.equal(calls, 1)
  assert.equal(next, 0)
  assert.deepEqual(await run.resume('r', owner), done)
  assert.equal(await run.result('r', owner), 43)
})

test('a terminal receipt settles the last step and never automatically retries a failure', async () => {
  for (const status of ['completed', 'failed']) {
    const controller = new AbortController()
    let calls = 0
    const run = flow(memoryCheckpointStore()).step(
      'charge',
      () => {
        calls++
        controller.abort()
        return false
      },
      { readReceipt: () => (status === 'completed' ? { status, output: false } : { status }) },
    )
    await assert.rejects(run.start('r', 1, owner, controller.signal), { name: 'AbortError' })
    const claim = { step: 'charge', attempt: 1 }
    const state = await run.reconcile('r', owner, claim)
    assert.equal(state.status, status)
    if (status === 'completed') assert.equal(await run.result('r', owner), false)
    else assert.equal(state.retryable, false)
    await assert.rejects(run.reconcile('r', owner, claim), invalid)
    assert.equal(calls, 1)
  }
})

test('receipt-required steps keep a lost response or invalid output claimed until explicit settlement', async () => {
  for (const lost of ['timeout', 'invalid output']) {
    const store = memoryCheckpointStore()
    const claim = { step: 'charge', attempt: 1 }
    const running = { ...claim, status: 'running' }
    let writes = 0
    let reads = 0
    let key
    const open = (readReceipt, reconcileOnError = true) =>
      flow(store)
        .step(
          'charge',
          (_, ctx) => {
            writes++
            key = ctx.idempotencyKey
            if (lost === 'timeout') throw Error('connection closed after commit')
            return { reference: undefined }
          },
          { idempotent: true, reconcileOnError, readReceipt },
        )
        .step('publish', (receipt) => receipt.reference)
    const lookup = (ctx) => {
      reads++
      assert.equal(ctx.idempotencyKey, key)
      assert.equal(ctx.attempt, 1)
      return { status: 'completed', output: { reference: 'A41' } }
    }
    assert.deepEqual(await open(lookup).start('r', 42, owner), running)
    assert.deepEqual(await open(lookup).resume('r', owner), running)
    assert.equal(reads, 0)
    await assert.rejects(open(lookup, false).status('r', owner), denied)
    assert.deepEqual(await open(() => null).reconcile('r', owner, claim), running)
    await assert.rejects(open(lookup).retry('r', owner, claim), invalid)
    await assert.rejects(open(lookup).result('r', owner), invalid)
    assert.deepEqual(await open(lookup).reconcile('r', owner, claim), {
      step: 'publish', attempt: 0, status: 'ready',
    })
    assert.deepEqual(await open(lookup).resume('r', owner), done)
    assert.equal(await open(lookup).result('r', owner), 'A41')
    assert.equal(reads, 1)
    assert.equal(writes, 1)
  }
})

test('a confirmed failure permits only an explicit retry of the exact idempotent attempt', async () => {
  const graph = flow(memoryCheckpointStore())
  assert.throws(() => graph.step('charge', assert.fail, { reconcileOnError: true }), invalid)
  const attempts = []
  const run = graph.step(
    'charge',
    (_, ctx) => {
      attempts.push(ctx.attempt)
      if (ctx.attempt === 1) throw Error('no response')
      return 42
    },
    { idempotent: true, reconcileOnError: true, readReceipt: () => ({ status: 'failed' }) },
  )
  const claim = { step: 'charge', attempt: 1 }
  const failed = { ...claim, status: 'failed', retryable: true }
  assert.deepEqual(await run.start('r', 1, owner), { ...claim, status: 'running' })
  assert.deepEqual(await run.reconcile('r', owner, claim), failed)
  assert.deepEqual(await run.resume('r', owner), failed)
  assert.deepEqual(attempts, [1])
  await assert.rejects(run.retry('r', owner, { ...claim, attempt: 2 }), invalid)
  assert.equal((await run.retry('r', owner, claim)).status, 'completed')
  assert.deepEqual(attempts, [1, 2])
  assert.equal(await run.result('r', owner), 42)
})
