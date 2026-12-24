import test from 'node:test'
import assert from 'node:assert/strict'
import { AppError } from '@yuhangwu97/dsh-app-sdk'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import {
  createSaga, defineSaga, sleep, waitForSignal, waitForTimer,
} from '@yuhangwu97/dsh-app-sdk/orchestration'

const owner = { tenant: 'shop', user: 'lin' }
const peer = { tenant: 'shop', user: 'kai' }
const foreign = { tenant: 'other', user: 'lin' }
const invalid = { code: 'INVALID_INPUT' }

function fakeClock(start = 1000) {
  let time = start
  return {
    now: () => time,
    advance(ms) { time += ms },
    set(value) { time = value },
    at() { return time },
  }
}

async function rejectsWith(promise, code) {
  let captured
  await assert.rejects(promise, (error) => {
    captured = error
    return error?.code === code
  })
  return captured
}

test('steps run in order, persist named results and replay/resume idempotently', async () => {
  const store = memoryCheckpointStore()
  const calls = []
  const seen = []
  const open = () => createSaga({
    name: 'orders',
    version: '1',
    store,
    steps: [
      {
        name: 'reserve',
        action: (ctx) => {
          calls.push('reserve')
          seen.push({
            runId: ctx.runId, step: ctx.step, stepName: ctx.stepName, stepIndex: ctx.stepIndex,
            attempt: ctx.attempt, input: ctx.input, results: ctx.results, outputs: ctx.outputs,
            previous: ctx.previous, owner: ctx.owner, principal: ctx.principal,
            key: ctx.idempotencyKey, now: ctx.now(),
          })
          return { id: 'R1' }
        },
        idempotencyKey: (input) => 'reserve:' + input.id,
      },
      {
        name: 'charge',
        action: (ctx) => {
          calls.push('charge')
          assert.deepEqual(ctx.results, [{ id: 'R1' }])
          assert.equal(ctx.results.reserve.id, 'R1')
          assert.equal(ctx.outputs.reserve.id, 'R1')
          assert.equal(ctx.previous.id, 'R1')
          assert.equal(ctx.attempt, 1)
          assert.equal(ctx.idempotencyKey.length > 0, true)
          return { id: 'C1', reserved: ctx.results[0].id }
        },
      },
      { name: 'notify', action: () => { calls.push('notify'); return 'sent' } },
    ],
  })
  const result = await open().run({ id: 41 }, { principal: owner, runId: 'run-1' })
  assert.equal(result.status, 'completed')
  assert.equal(result.runId, 'run-1')
  assert.deepEqual(result.results, [{ id: 'R1' }, { id: 'C1', reserved: 'R1' }, 'sent'])
  assert.deepEqual(result.results[0], { id: 'R1' })
  assert.equal(result.results.reserve.id, 'R1')
  assert.equal(result.results.charge.id, 'C1')
  assert.deepEqual(result.outputs, { reserve: { id: 'R1' }, charge: { id: 'C1', reserved: 'R1' }, notify: 'sent' })
  assert.deepEqual(result.byStep, result.outputs)
  assert.equal(result.result, 'sent')
  assert.equal(result.compensations, undefined)
  assert.equal(result.errors, undefined)
  assert.equal(result.waitingFor, undefined)
  assert.deepEqual(calls, ['reserve', 'charge', 'notify'])
  assert.equal(seen[0].runId, 'run-1')
  assert.equal(seen[0].step, 'reserve')
  assert.equal(seen[0].stepIndex, 0)
  assert.equal(seen[0].attempt, 1)
  assert.deepEqual(seen[0].input, { id: 41 })
  assert.deepEqual(seen[0].results, [])
  assert.deepEqual(seen[0].owner, owner)
  assert.deepEqual(seen[0].principal, owner)
  assert.equal(seen[0].key, 'reserve:41')
  assert.equal(seen[0].now, seen[0].now)

  // Reusing the run id / resuming a completed run never re-executes steps.
  const replayed = await open().run({ id: 41 }, { principal: owner, runId: 'run-1' })
  assert.deepEqual(replayed.results, result.results)
  assert.equal(replayed.status, 'completed')
  const resumed = await open().resume('run-1', { principal: owner })
  assert.equal(resumed.status, 'completed')
  assert.deepEqual(calls, ['reserve', 'charge', 'notify'])
  const status = await open().status('run-1', { principal: owner })
  assert.equal(status.status, 'completed')
  assert.deepEqual(status.results, result.results)
  assert.equal((await open().events('run-1', { principal: owner })).every((e) => e.status === 'started' || e.status === 'completed'), true)

  // Same run id with a different input or owner fails closed; an unknown run is DENIED.
  await rejectsWith(open().run({ id: 42 }, { principal: owner, runId: 'run-1' }), 'INVALID_INPUT')
  await rejectsWith(open().run({ id: 41 }, { principal: peer, runId: 'run-1' }), 'DENIED')
  await rejectsWith(open().resume('missing', { principal: owner }), 'DENIED')
  await rejectsWith(open().status('missing', { principal: owner }), 'DENIED')
  await rejectsWith(open().events('missing', { principal: owner }), 'DENIED')
  await rejectsWith(open().cancel('missing', { principal: owner }), 'DENIED')
})

test('a crashed run resumes from the checkpoint and skips completed steps', async () => {
  const store = memoryCheckpointStore()
  const calls = []
  let writes = 0
  const crashing = {
    ...store,
    async compareAndSwap(key, expected, next) {
      writes += 1
      if (writes === 4) throw new AppError('RUNTIME_FAILED', 'simulated crash')
      return store.compareAndSwap(key, expected, next)
    },
  }
  const base = {
    name: 'crash',
    steps: [
      { name: 'first', action: () => { calls.push('first'); return 'A' } },
      { name: 'second', action: () => { calls.push('second'); return 'B' } },
    ],
  }
  const crashed = createSaga({ ...base, store: crashing })
  await rejectsWith(crashed.run({}, { principal: owner, runId: 'r-crash' }), 'RUNTIME_FAILED')
  assert.deepEqual(calls, ['first'])
  // The checkpoint has the completed first step (writes: start, step start, step complete, step2 start).
  const reopened = createSaga({ ...base, store })
  const waiting = await reopened.status('r-crash', { principal: owner })
  assert.equal(waiting.status, 'waiting')
  assert.deepEqual(waiting.results, ['A'])
  const result = await reopened.resume('r-crash', { principal: owner })
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.results, ['A', 'B'])
  assert.deepEqual(calls, ['first', 'second'])
})

test('a failing step compensates completed steps in reverse order and records errors', async () => {
  const store = memoryCheckpointStore()
  const calls = []
  const compCtx = []
  const saga = createSaga({
    name: 'refund',
    store,
    steps: [
      {
        name: 'reserve',
        action: () => { calls.push('reserve'); return { reservation: 'R1' } },
        compensate: (ctx, result) => {
          calls.push('comp-reserve')
          compCtx.push({ input: ctx.input, step: ctx.step, result, results: [...ctx.results], error: ctx.error })
        },
      },
      {
        name: 'charge',
        action: () => { calls.push('charge'); return { charge: 'C1', secret: 'SECRET_CHARGE' } },
        compensate: (_ctx, result) => { calls.push('comp-charge:' + result.charge) },
      },
      { name: 'ship', action: () => { calls.push('ship'); throw new Error('warehouse down SECRET_FAIL') } },
      { name: 'never', action: () => { calls.push('never'); return 'N' } },
    ],
  })
  const result = await saga.run({ order: 'A41' }, { principal: owner })
  assert.equal(result.status, 'compensated')
  assert.equal(result.compensated, true)
  assert.deepEqual(calls, ['reserve', 'charge', 'ship', 'comp-charge:C1', 'comp-reserve'])
  assert.deepEqual(result.results, [{ reservation: 'R1' }, { charge: 'C1', secret: 'SECRET_CHARGE' }])
  assert.equal(result.results.reserve.reservation, 'R1')
  assert.deepEqual(result.compensations, [
    { step: 'charge', status: 'compensated', attempts: 1 },
    { step: 'reserve', status: 'compensated', attempts: 1 },
  ])
  assert.equal(result.errors.length, 1)
  assert.equal(result.errors[0].step, 'ship')
  assert.equal(result.errors[0].phase, 'action')
  assert.equal(result.errors[0].code, 'ACTION_FAILED')
  assert.match(result.errors[0].message, /warehouse down/)
  assert.equal(compCtx[0].step, 'reserve')
  assert.deepEqual(compCtx[0].input, { order: 'A41' })
  assert.deepEqual(compCtx[0].result, { reservation: 'R1' })

  // Failing on the first step leaves nothing to compensate.
  const early = createSaga({
    name: 'early',
    store,
    steps: [
      { name: 'a', action: () => { throw new AppError('TOOL_FAILED', 'first failed') } },
      { name: 'b', action: () => 'B', compensate: () => { throw Error('must not run') } },
    ],
  })
  const failed = await early.run({}, { principal: owner })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.compensations, undefined)
  assert.equal(failed.errors[0].code, 'TOOL_FAILED')
  assert.equal(failed.errors[0].phase, 'action')

  // A completed step without a compensate hook is skipped; the saga still reports failed.
  const partial = createSaga({
    name: 'partial',
    store,
    steps: [
      { name: 'a', action: () => 'A' },
      { name: 'b', action: () => { throw Error('nope') } },
    ],
  })
  const partialResult = await partial.run({}, { principal: owner })
  assert.equal(partialResult.status, 'failed')
  assert.equal(partialResult.compensations, undefined)
})

test('compensation retries are bounded, idempotent and report failures without swallowing them', async () => {
  const store = memoryCheckpointStore()
  let compAttempts = 0
  const retried = createSaga({
    name: 'retry-comp',
    store,
    steps: [
      {
        name: 'a',
        action: () => 'A',
        compensate: () => {
          compAttempts += 1
          if (compAttempts < 3) throw new AppError('TOOL_FAILED', 'flaky comp')
        },
        compensateRetry: { retries: 2, backoffMs: 0 },
      },
      { name: 'b', action: () => { throw Error('fail') } },
    ],
  })
  const okResult = await retried.run({}, { principal: owner, runId: 'comp-ok' })
  assert.equal(okResult.status, 'compensated')
  assert.equal(compAttempts, 3)
  assert.deepEqual(okResult.compensations, [{ step: 'a', status: 'compensated', attempts: 3 }])

  // Failing compensation: bounded attempts, failed record, both errors recorded, no silent swallow.
  let alwaysAttempts = 0
  const broken = createSaga({
    name: 'broken-comp',
    store,
    steps: [
      {
        name: 'a',
        action: () => 'A',
        compensate: () => {
          alwaysAttempts += 1
          throw new AppError('TOOL_FAILED', 'comp broke')
        },
      },
      {
        name: 'b',
        action: () => 'B',
        compensate: () => { throw new Error('other comp') },
        retry: { retries: 1, backoffMs: 0 },
      },
      { name: 'c', action: () => { throw Error('root cause') } },
    ],
  })
  const result = await broken.run({}, { principal: owner, runId: 'comp-bad' })
  assert.equal(result.status, 'failed')
  assert.equal(result.compensated, undefined)
  assert.equal(alwaysAttempts, 1)
  assert.deepEqual(result.compensations, [
    { step: 'b', status: 'failed', attempts: 2, errorCode: 'ACTION_FAILED' },
    { step: 'a', status: 'failed', attempts: 1, errorCode: 'TOOL_FAILED' },
  ])
  assert.deepEqual(result.errors.map((error) => [error.step, error.phase, error.code]), [
    ['c', 'action', 'ACTION_FAILED'],
    ['b', 'compensation', 'ACTION_FAILED'],
    ['a', 'compensation', 'TOOL_FAILED'],
  ])
  // A failed run whose compensation already ran is terminal for resume (no re-execution).
  const resumed = await broken.resume('comp-bad', { principal: owner })
  assert.equal(resumed.status, 'failed')
  assert.equal(alwaysAttempts, 1)
})

test('retries follow the policy, keep the idempotency key stable and never retry ABORTED', async () => {
  const store = memoryCheckpointStore()
  const sleepCalls = []
  const clock = fakeClock()
  let attempts = 0
  const keys = []
  const events = []
  const saga = createSaga({
    name: 'retry',
    store,
    clock: { now: clock.now, sleep: async (ms) => { sleepCalls.push(ms); clock.advance(ms) } },
    steps: [
      {
        name: 'flaky',
        action: (ctx) => {
          attempts += 1
          keys.push(ctx.idempotencyKey)
          if (attempts < 3) throw new AppError('TOOL_FAILED', 'try again')
          return { attempts }
        },
        retry: { retries: 2, backoffMs: 25 },
        idempotencyKey: 'flaky-key',
      },
    ],
  })
  const result = await saga.run({}, { principal: owner })
  assert.equal(result.status, 'completed')
  assert.equal(attempts, 3)
  assert.deepEqual(keys, ['flaky-key', 'flaky-key', 'flaky-key'])
  assert.deepEqual(sleepCalls, [25, 25])
  assert.deepEqual(result.results, [{ attempts: 3 }])

  const retryEvents = await saga.events(result.runId, { principal: owner })
  assert.equal(retryEvents.filter((event) => event.action === 'step' && event.status === 'started').length, 3)
  assert.equal(retryEvents.filter((event) => event.status === 'failed').length, 2)
  assert.equal(retryEvents.filter((event) => event.errorCode === 'TOOL_FAILED').length, 2)

  // Custom retryable predicate stops retries.
  let custom = 0
  const predicate = createSaga({
    name: 'retry-pred',
    store,
    steps: [{
      name: 'a',
      action: () => { custom += 1; throw new AppError('TOOL_FAILED', 'stop') },
      retry: { retries: 5, backoffMs: 0, retryable: (error) => error?.message !== 'TOOL_FAILED · stop' },
    }],
  })
  assert.equal((await predicate.run({}, { principal: owner })).status, 'failed')
  assert.equal(custom, 1)

  // ABORTED and policy errors are never retried.
  for (const error of [new AppError('ABORTED'), new AppError('DENIED'), new Error('plain error')]) {
    let calls = 0
    const step = createSaga({
      name: 'no-retry',
      store,
      steps: [{
        name: 'a',
        action: () => { calls += 1; throw error },
        retry: { retries: 3, backoffMs: 0 },
      }],
    })
    await step.run({}, { principal: owner })
    if (error.code === 'ABORTED' || error.code === 'DENIED') assert.equal(calls, 1, error.code + ' must not retry')
    else assert.equal(calls, 4, 'plain errors retry up to the bound')
  }
  void events
})

test('resume retries a failed step without re-running completed steps', async () => {
  const store = memoryCheckpointStore()
  const calls = []
  const make = (failSecond) => createSaga({
    name: 'resume-retry',
    store,
    steps: [
      { name: 'first', action: () => { calls.push('first'); return 'A' } },
      {
        name: 'second',
        action: () => {
          calls.push('second')
          if (failSecond) throw new AppError('TOOL_FAILED', 'still failing')
          return 'B'
        },
      },
      { name: 'third', action: () => { calls.push('third'); return 'C' } },
    ],
  })
  const failed = await make(true).run({}, { principal: owner, runId: 'r-retry' })
  assert.equal(failed.status, 'failed')
  assert.deepEqual(calls, ['first', 'second'])
  assert.deepEqual(failed.results, ['A'])
  // Retry policy exhaustion was at step second; resume with the fixed step skips first.
  const result = await make(false).resume('r-retry', { principal: owner })
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.results, ['A', 'B', 'C'])
  assert.deepEqual(calls, ['first', 'second', 'second', 'third'])
})

test('timers are host-driven: waiting snapshots, fake clock resume, until/delay and injected sleep', async () => {
  const store = memoryCheckpointStore()
  const clock = fakeClock(1000)
  const calls = []
  const waitingSaga = createSaga({
    name: 'timer',
    store,
    clock: { now: clock.now },
    steps: [
      { name: 'a', action: () => { calls.push('a'); return 'A' } },
      { name: 'pause', ...waitForTimer(100) },
      {
        name: 'b',
        action: (ctx) => { calls.push('b'); return { previous: ctx.previous } },
      },
    ],
  })
  const waiting = await waitingSaga.run({}, { principal: owner, runId: 't1' })
  assert.equal(waiting.status, 'waiting')
  assert.deepEqual(waiting.results, ['A'])
  assert.equal(waiting.step, 'pause')
  assert.deepEqual(waiting.waitingFor, { kind: 'timer', step: 'pause', stepIndex: 1, dueAt: 1100, since: 1000 })
  assert.deepEqual(calls, ['a'])
  clock.advance(99)
  const still = await waitingSaga.resume('t1', { principal: owner })
  assert.equal(still.status, 'waiting')
  assert.equal(still.waitingFor.dueAt, 1100)
  clock.advance(1)
  const done = await waitingSaga.resume('t1', { principal: owner })
  assert.equal(done.status, 'completed')
  assert.deepEqual(calls, ['a', 'b'])
  assert.deepEqual(done.results, ['A', { timer: true, at: 1100 }, { previous: { timer: true, at: 1100 } }])
  assert.equal((await waitingSaga.status('t1', { principal: owner })).status, 'completed')

  // `until` targets: waiting snapshot then resume after the host clock reaches the target.
  const untilClock = fakeClock(5000)
  const untilSaga = createSaga({
    name: 'until',
    store,
    clock: { now: untilClock.now },
    steps: [
      { name: 'wait-until', waitForTimer: { until: 5200 } },
      { name: 'end', action: () => 'ok' },
    ],
  })
  const untilWaiting = await untilSaga.run({}, { principal: owner })
  assert.equal(untilWaiting.status, 'waiting')
  assert.equal(untilWaiting.waitingFor.step, 'wait-until')
  assert.equal(untilWaiting.waitingFor.dueAt, 5200)
  untilClock.set(6000)
  const untilDone = await untilSaga.resume(untilWaiting.runId, { principal: owner })
  assert.equal(untilDone.status, 'completed')
  assert.deepEqual(untilDone.results, [{ timer: true, at: 6000 }, 'ok'])

  // Injected sleep advances the fake clock so run completes without returning waiting;
  // `sleep()` and direct unnamed wait steps are accepted and auto-named.
  const sleepClock = fakeClock(7000)
  let slept = 0
  const fast = createSaga({
    name: 'fast-timer',
    store,
    clock: { now: sleepClock.now, sleep: async (ms) => { slept += 1; sleepClock.advance(ms) } },
    steps: [
      { name: 'sleep', ...sleep(50) },
      waitForTimer(25),
      { name: 'done', action: (ctx) => ({ wait: ctx.waitValue, previous: ctx.previous }) },
    ],
  })
  const fastResult = await fast.run({}, { principal: owner })
  assert.equal(fastResult.status, 'completed')
  assert.equal(slept, 2)
  assert.equal(sleepClock.at(), 7075)
  assert.deepEqual(fastResult.results, [
    { timer: true, at: 7050 }, { timer: true, at: 7075 }, { previous: { timer: true, at: 7075 } },
  ])
  assert.deepEqual(fast.stepNames, ['sleep', 'wait_2', 'done'])

  // A timer that would fire after its timeout fails with ABORTED and does not execute later steps.
  const timeoutClock = fakeClock(9000)
  let after = false
  const timedOut = createSaga({
    name: 'timer-timeout',
    store,
    clock: { now: timeoutClock.now },
    steps: [
      { name: 'pause', waitForTimer: 100, timeoutMs: 10 },
      { name: 'after', action: () => { after = true; return 'never' } },
    ],
  })
  const timeoutWaiting = await timedOut.run({}, { principal: owner })
  assert.equal(timeoutWaiting.status, 'waiting')
  timeoutClock.advance(10)
  const timeoutResult = await timedOut.resume(timeoutWaiting.runId, { principal: owner })
  assert.equal(timeoutResult.status, 'failed')
  assert.equal(timeoutResult.errors[0].phase, 'wait')
  assert.equal(timeoutResult.errors[0].code, 'ABORTED')
  assert.equal(after, false)

  // Action timeout is bounded by step.timeoutMs and recorded as ABORTED.
  const actionTimeout = createSaga({
    name: 'action-timeout',
    store,
    steps: [{
      name: 'slow',
      timeoutMs: 15,
      action: () => new Promise((resolve) => setTimeout(() => resolve('late'), 150)),
      retry: { retries: 2, backoffMs: 0 },
    }],
  })
  const slowResult = await actionTimeout.run({}, { principal: owner })
  assert.equal(slowResult.status, 'failed')
  assert.equal(slowResult.errors[0].phase, 'action')
  assert.equal(slowResult.errors[0].code, 'ABORTED')
  assert.equal(slowResult.errors.length, 1, 'ABORTED is not retried')
})

test('signals wait for external events, deliver payloads on resume and time out deterministically', async () => {
  const store = memoryCheckpointStore()
  const clock = fakeClock(2000)
  const calls = []
  const saga = createSaga({
    name: 'approval',
    store,
    clock: { now: clock.now },
    steps: [
      { name: 'prepare', action: () => { calls.push('prepare'); return 'P' } },
      {
        name: 'gate',
        ...waitForSignal('approved', { timeoutMs: 100 }),
        action: (ctx) => { calls.push('apply'); return { payload: ctx.waitValue, input: ctx.input } },
      },
    ],
  })
  const waiting = await saga.run({ order: 'A41' }, { principal: owner, runId: 'sig-1' })
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.step, 'gate')
  assert.deepEqual(waiting.waitingFor, {
    kind: 'signal', step: 'gate', stepIndex: 1, name: 'approved', timeoutAt: 2100, since: 2000,
  })
  const early = await saga.resume('sig-1', { principal: owner })
  assert.equal(early.status, 'waiting')
  // A different signal name does not satisfy the wait.
  await saga.signal('sig-1', 'other', { ignored: true }, { principal: owner })
  assert.equal((await saga.resume('sig-1', { principal: owner })).status, 'waiting')
  // Deliver with the owner principal; payload is stored and returned when resumed.
  const signalled = await saga.signal('sig-1', 'approved', { by: 'manager', secret: 'SECRET_SIGNAL_PAYLOAD' }, { principal: owner })
  assert.equal(signalled.status, 'waiting')
  const duplicate = await saga.signal('sig-1', 'approved', { by: 'attacker' }, { principal: owner })
  assert.equal(duplicate.status, 'waiting', 'first signal wins')
  const done = await saga.resume('sig-1', { principal: owner })
  assert.equal(done.status, 'completed')
  assert.deepEqual(calls, ['prepare', 'apply'])
  assert.deepEqual(done.results[1], {
    payload: { by: 'manager', secret: 'SECRET_SIGNAL_PAYLOAD' },
    input: { order: 'A41' },
  })
  const events = await saga.events('sig-1', { principal: owner })
  assert.equal(JSON.stringify(events).includes('SECRET_SIGNAL_PAYLOAD'), false)
  assert.equal(events.some((event) => event.action === 'signal' && event.status === 'received'), true)
  // Events/status are readable without a principal and denied for another owner when one is supplied.
  assert.equal((await saga.status('sig-1')).status, 'completed')
  await rejectsWith(saga.status('sig-1', { principal: peer }), 'DENIED')
  await rejectsWith(saga.signal('sig-1', 'late', {}, { principal: peer }), 'DENIED')
  await rejectsWith(saga.events('sig-1', { principal: foreign }), 'DENIED')

  // Signal timeout: advance the fake clock past timeoutMs and resume.
  const timeoutClock = fakeClock(3000)
  const timedOut = createSaga({
    name: 'approval-timeout',
    store,
    clock: { now: timeoutClock.now },
    steps: [
      { name: 'prepare', action: () => 'P', compensate: () => { calls.push('comp-prepare') } },
      { name: 'gate', ...waitForSignal('approved', { timeoutMs: 50 }) },
    ],
  })
  const wait2 = await timedOut.run({}, { principal: owner, runId: 'sig-timeout' })
  assert.equal(wait2.status, 'waiting')
  timeoutClock.advance(50)
  const failed = await timedOut.resume('sig-timeout', { principal: owner })
  assert.equal(failed.status, 'compensated')
  assert.equal(failed.errors[0].phase, 'wait')
  assert.equal(failed.errors[0].code, 'ABORTED')
  assert.deepEqual(failed.compensations, [{ step: 'prepare', status: 'compensated', attempts: 1 }])
  assert.equal(calls.includes('comp-prepare'), true)

  // `waitFor` object/string aliases and payload bounds.
  const aliasClock = fakeClock(4000)
  const alias = createSaga({
    name: 'aliases',
    store,
    clock: { now: aliasClock.now },
    steps: [
      { name: 'one', waitFor: { signal: 'go', timeoutMs: 1000 } },
      { name: 'two', waitFor: 'done' },
    ],
  })
  const aliasWait = await alias.run({}, { principal: owner })
  assert.equal(aliasWait.status, 'waiting')
  assert.equal(aliasWait.waitingFor.name, 'go')
  await alias.signal(aliasWait.runId, 'go', 'yes', { principal: owner })
  const aliasWait2 = await alias.resume(aliasWait.runId, { principal: owner })
  assert.equal(aliasWait2.status, 'waiting')
  assert.equal(aliasWait2.waitingFor.name, 'done')
  await alias.signal(aliasWait.runId, 'done', { ok: true }, { principal: owner })
  const aliasDone = await alias.resume(aliasWait.runId, { principal: owner })
  assert.equal(aliasDone.status, 'completed')
  assert.deepEqual(aliasDone.results, ['yes', { ok: true }])
  await rejectsWith(alias.signal(aliasWait.runId, 'big', 'x'.repeat(20 * 1024), { principal: owner }), 'INVALID_INPUT')
})

test('event logs contain bounded step metadata only: no inputs, args, outputs, payloads or secret messages', async () => {
  const store = memoryCheckpointStore()
  const clock = fakeClock(1234)
  let failures = 0
  const saga = createSaga({
    name: 'events',
    store,
    clock: { now: clock.now },
    maxEvents: 4,
    steps: [
      {
        name: 'pay',
        action: (ctx) => {
          failures += 1
          if (failures < 2) throw new AppError('TOOL_FAILED', 'SECRET_ERROR_MESSAGE')
          return { secret: 'SECRET_RESULT' }
        },
        retry: { retries: 1, backoffMs: 0 },
        compensate: () => 'compensated',
      },
      { name: 'boom', action: () => { throw Error('SECRET_FAILURE_MESSAGE') } },
    ],
  })
  const result = await saga.run({ secret: 'SECRET_INPUT' }, { principal: owner, runId: 'ev-1' })
  assert.equal(result.status, 'compensated')
  const events = await saga.events('ev-1', { principal: owner })
  assert.ok(events.length <= 4, 'event log is bounded by maxEvents')
  assert.ok(events.length > 0)
  for (const event of events) {
    assert.deepEqual(Object.keys(event).sort().filter((key) => !['step', 'action', 'status', 'attempt', 'timestamp', 'errorCode'].includes(key)), [])
    assert.equal(typeof event.step, 'string')
    assert.equal(typeof event.action, 'string')
    assert.equal(typeof event.status, 'string')
    assert.ok(Number.isSafeInteger(event.attempt) && event.attempt >= 0)
    assert.equal(event.timestamp, 1234)
    if (event.errorCode !== undefined) assert.match(event.errorCode, /^[A-Z][A-Z0-9_]*$/)
  }
  const serialized = JSON.stringify(events)
  for (const secret of ['SECRET_INPUT', 'SECRET_RESULT', 'SECRET_ERROR_MESSAGE', 'SECRET_FAILURE_MESSAGE'])
    assert.equal(serialized.includes(secret), false, 'events must not contain ' + secret)
  assert.equal(events.some((event) => event.action === 'step' && event.step === 'pay' && event.attempt === 1), false, 'oldest events are trimmed')
  assert.equal(events.some((event) => event.step === 'boom' && event.action === 'step'), true)
  assert.equal(events.some((event) => event.action === 'compensate' && event.step === 'pay'), true)
  // The event view is a clone: mutating it does not change the checkpoint.
  events[0].status = 'cancelled'
  events.length = 0
  assert.ok((await saga.events('ev-1', { principal: owner })).length > 0)
})

test('cancel and rollback compensate completed steps in reverse, persist rolled_back and are idempotent', async () => {
  const store = memoryCheckpointStore()
  const calls = []
  const clock = fakeClock(500)
  const saga = createSaga({
    name: 'cancel',
    store,
    clock: { now: clock.now },
    steps: [
      { name: 'a', action: () => { calls.push('a'); return 'A' }, compensate: () => { calls.push('comp-a') } },
      { name: 'b', action: () => { calls.push('b'); return 'B' }, compensate: () => { calls.push('comp-b') } },
      { name: 'gate', ...waitForSignal('go', { timeoutMs: 10000 }) },
      { name: 'c', action: () => { calls.push('c'); return 'C' } },
    ],
  })
  const waiting = await saga.run({}, { principal: owner, runId: 'cancel-1' })
  assert.equal(waiting.status, 'waiting')
  const cancelled = await saga.cancel('cancel-1', { principal: owner })
  assert.equal(cancelled.status, 'rolled_back')
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.rolledBack, true)
  assert.deepEqual(calls, ['a', 'b', 'comp-b', 'comp-a'])
  assert.deepEqual(cancelled.compensations, [
    { step: 'b', status: 'compensated', attempts: 1 },
    { step: 'a', status: 'compensated', attempts: 1 },
  ])
  // Resume/signal/cancel after cancellation do not execute steps or compensate twice.
  assert.equal((await saga.resume('cancel-1', { principal: owner })).status, 'rolled_back')
  assert.equal((await saga.cancel('cancel-1', { principal: owner })).status, 'rolled_back')
  assert.deepEqual(calls, ['a', 'b', 'comp-b', 'comp-a'])
  await saga.signal('cancel-1', 'go', {}, { principal: owner })
  assert.equal((await saga.resume('cancel-1', { principal: owner })).status, 'rolled_back')
  const events = await saga.events('cancel-1', { principal: owner })
  assert.equal(events.some((event) => event.action === 'cancel' && event.status === 'cancelled'), true)

  // Cancel a completed run (explicit rollback) and the rollback alias.
  const completed = createSaga({
    name: 'rollback',
    store,
    steps: [
      { name: 'a', action: () => 'A', compensate: () => { calls.push('rb-a') } },
      { name: 'b', action: () => 'B', compensate: () => { calls.push('rb-b') } },
    ],
  })
  const run = await completed.run({}, { principal: owner, runId: 'rb-1' })
  assert.equal(run.status, 'completed')
  const rolled = await completed.rollback('rb-1', { principal: owner })
  assert.equal(rolled.status, 'rolled_back')
  assert.deepEqual(rolled.results, ['A', 'B'])
  assert.deepEqual(calls.slice(-2), ['rb-b', 'rb-a'])

  // A failing compensation during cancel records errors and fails the cancel.
  const broken = createSaga({
    name: 'cancel-broken',
    store,
    steps: [
      { name: 'a', action: () => 'A', compensate: () => { throw new AppError('TOOL_FAILED', 'comp failed') } },
      { name: 'gate', ...waitForSignal('go') },
    ],
  })
  const waitingBroken = await broken.run({}, { principal: owner, runId: 'cancel-broken' })
  const failedCancel = await broken.cancel(waitingBroken.runId, { principal: owner })
  assert.equal(failedCancel.status, 'failed')
  assert.equal(failedCancel.cancelled, true)
  assert.equal(failedCancel.errors.some((error) => error.phase === 'compensation' && error.code === 'TOOL_FAILED'), true)
})

test('authorization and tenant boundaries gate runs, steps, reads, signals and cancellation', async () => {
  const store = memoryCheckpointStore()
  const observed = []
  const calls = []
  const saga = createSaga({
    name: 'guarded',
    store,
    authorize: (access) => {
      observed.push({ action: access.action, step: access.step, user: access.user, owner: access.owner.user })
      if (access.owner.user !== 'lin') return false
      if (access.action === 'cancel') return false
      if (access.step === 'blocked') return false
      return true
    },
    steps: [
      { name: 'a', action: () => { calls.push('a'); return 'A' }, compensate: () => { calls.push('comp-a') } },
      { name: 'blocked', action: () => { calls.push('blocked'); return 'B' } },
    ],
  })
  const result = await saga.run({}, { principal: owner })
  assert.equal(result.status, 'compensated')
  assert.deepEqual(calls, ['a', 'comp-a'])
  assert.ok(observed.some((entry) => entry.action === 'run' && entry.step === 'a' && entry.user === 'lin' && entry.owner === 'lin'))
  assert.ok(observed.some((entry) => entry.action === 'run' && entry.step === 'blocked'))
  assert.equal(result.errors[0].code, 'DENIED')
  await rejectsWith(saga.cancel(result.runId, { principal: owner }), 'DENIED')
  await rejectsWith(saga.run({}, { principal: peer }), 'DENIED')
  assert.equal(calls.includes('blocked'), false)

  // Authorize denial for run creates no checkpoint row.
  const counting = memoryCheckpointStore()
  const writes = []
  const denyAll = createSaga({
    name: 'deny-all',
    store: {
      ...counting,
      async compareAndSwap(key, expected, next) { writes.push(key); return counting.compareAndSwap(key, expected, next) },
    },
    authorize: () => false,
    steps: [{ name: 'a', action: () => 'A' }],
  })
  await rejectsWith(denyAll.run({}, { principal: owner }), 'DENIED')
  assert.deepEqual(writes, [])
  await rejectsWith(denyAll.run({}, { principal: owner, runId: 'denied-run' }), 'DENIED')
  assert.equal(await counting.read('saga.v1.denied'), null)

  // An authorize policy that only allows its run operation still runs steps (operation action + step field).
  const runOnly = createSaga({
    name: 'run-only',
    store,
    authorize: ({ action, owner: runOwner }) => action === 'run' && runOwner.user === 'lin',
    steps: [{ name: 'a', action: () => 'A' }],
  })
  const runOnlyResult = await runOnly.run({}, { principal: owner })
  assert.equal(runOnlyResult.status, 'completed')

  // Cross-tenant/cross-user access is denied for status, resume, events, cancel and signal.
  const open = createSaga({ name: 'tenant', store, steps: [{ name: 'a', action: () => 'A' }] })
  const started = await open.run({}, { principal: owner, runId: 'tenant-run' })
  assert.equal(started.status, 'completed')
  for (const principal of [peer, foreign]) {
    await rejectsWith(open.status('tenant-run', { principal }), 'DENIED')
    await rejectsWith(open.events('tenant-run', { principal }), 'DENIED')
    await rejectsWith(open.resume('tenant-run', { principal }), 'DENIED')
    await rejectsWith(open.cancel('tenant-run', { principal }), 'DENIED')
    await rejectsWith(open.signal('tenant-run', 'x', {}, { principal }), 'DENIED')
    await rejectsWith(open.run({}, { principal, runId: 'tenant-run' }), 'DENIED')
  }
  // store.tenant binds every operation to that tenant.
  const tenantStore = { ...memoryCheckpointStore(), tenant: 'shop' }
  const bound = createSaga({ name: 'bound', store: tenantStore, steps: [{ name: 'a', action: () => 'A' }] })
  assert.equal((await bound.run({}, { principal: owner })).status, 'completed')
  await rejectsWith(bound.run({}, { principal: foreign }), 'DENIED')
  await rejectsWith(createSaga({
    name: 'bound2', store: tenantStore, steps: [{ name: 'a', action: () => 'A' }],
  }).run({}, { principal: foreign }), 'DENIED')
})

test('reconcile hooks resolve uncertain actions, fall back to failure and record their own failures', async () => {
  const store = memoryCheckpointStore()
  let commits = 0
  const external = new Map()
  const seen = []
  const saga = createSaga({
    name: 'reconcile',
    store,
    steps: [
      {
        name: 'charge',
        action: (ctx) => {
          commits += 1
          external.set(ctx.idempotencyKey, { receipt: 'R1', commits })
          throw new Error('response lost after commit')
        },
        idempotencyKey: 'order:A41',
        reconcile: (ctx) => {
          seen.push({
            step: ctx.step, phase: ctx.phase, code: ctx.errorCode, attempt: ctx.attempt,
            key: ctx.idempotencyKey, runId: ctx.runId, input: ctx.input, error: ctx.error,
            errorMessage: ctx.errorMessage, results: [...ctx.results],
          })
          return external.get(ctx.idempotencyKey) ?? null
        },
      },
      { name: 'ship', action: () => 'shipped' },
    ],
  })
  const result = await saga.run({ order: 'A41' }, { principal: owner })
  assert.equal(result.status, 'completed')
  assert.equal(commits, 1)
  assert.deepEqual(result.results, [{ receipt: 'R1', commits: 1 }, 'shipped'])
  assert.equal(result.errors, undefined)
  assert.equal(seen[0].step, 'charge')
  assert.equal(seen[0].phase, 'reconcile')
  assert.equal(seen[0].code, 'ACTION_FAILED')
  assert.equal(seen[0].key, 'order:A41')
  assert.equal(seen[0].runId, result.runId)
  assert.deepEqual(seen[0].input, { order: 'A41' })
  assert.match(seen[0].errorMessage, /response lost/)
  assert.equal((await saga.events(result.runId, { principal: owner })).some((event) => event.action === 'reconcile' && event.status === 'completed'), true)

  // Reconcile returning null keeps the failure and compensates completed steps.
  const calls = []
  const unresolved = createSaga({
    name: 'reconcile-null',
    store,
    reconcile: () => null,
    steps: [
      { name: 'a', action: () => 'A', compensate: () => { calls.push('comp-a') } },
      { name: 'b', action: () => { throw new Error('uncertain') } },
    ],
  })
  const failed = await unresolved.run({}, { principal: owner })
  assert.equal(failed.status, 'compensated')
  assert.deepEqual(calls, ['comp-a'])
  assert.equal(failed.errors[0].code, 'ACTION_FAILED')

  // A throwing reconcile records the reconcile failure and still fails/compensates.
  const throwing = createSaga({
    name: 'reconcile-throw',
    store,
    steps: [
      {
        name: 'a',
        action: () => { throw new Error('uncertain') },
        reconcile: () => { throw new AppError('TOOL_FAILED', 'reconcile failed') },
      },
    ],
  })
  const reconciled = await throwing.run({}, { principal: owner })
  assert.equal(reconciled.status, 'failed')
  assert.deepEqual(reconciled.errors.map((error) => [error.step, error.phase, error.code]), [
    ['a', 'action', 'ACTION_FAILED'],
    ['a', 'reconcile', 'TOOL_FAILED'],
  ])

  // Policy/abort errors are not reconciled.
  for (const error of [new AppError('ABORTED'), new AppError('DENIED')]) {
    let called = 0
    const noReconcile = createSaga({
      name: 'no-reconcile',
      store,
      reconcile: () => { called += 1; return 'should not' },
      steps: [{ name: 'a', action: () => { throw error } }],
    })
    const outcome = await noReconcile.run({}, { principal: owner })
    assert.equal(called, 0)
    assert.equal(outcome.status, 'failed')
    assert.equal(outcome.errors[0].code, error.code)
  }
})

test('definitions validate strictly, inputs/results are bounded and corrupt checkpoints fail closed', async () => {
  const store = memoryCheckpointStore()
  const invalidConfigs = [
    null,
    {},
    { name: '', steps: [] },
    { name: 'x', steps: [] },
    { name: 'x', steps: 'no' },
    { name: 'x', steps: [{ name: 'a' }] },
    { name: 'x', steps: [{ name: 'a', action: () => 'A' }, { name: 'a', action: () => 'B' }] },
    { name: 'x', steps: [{ name: 'a', action: 'not-a-function' }] },
    { name: 'x', steps: [{ name: 'a', action: () => 'A', retry: { retries: -1 } }] },
    { name: 'x', steps: [{ name: 'a', action: () => 'A', retry: { retries: 1, backoffMs: -1 } }] },
    { name: 'x', steps: [{ name: 'a', action: () => 'A', waitForTimer: -1 }] },
    { name: 'x', steps: [{ name: 'a', action: () => 'A', waitForSignal: '' }] },
    { name: 'x', steps: [{ name: 'a', action: () => 'A', timeoutMs: -1 }] },
    { name: 'x', steps: [{ name: 'a', action: () => 'A', idempotencyKey: 5 }] },
    { name: 'x', store: {}, steps: [{ name: 'a', action: () => 'A' }] },
    { name: 'x', authorize: 'no', steps: [{ name: 'a', action: () => 'A' }] },
    { name: 'x', reconcile: 'no', steps: [{ name: 'a', action: () => 'A' }] },
    { name: 'x', now: 'no', steps: [{ name: 'a', action: () => 'A' }] },
    { name: 'x', maxEvents: 0, steps: [{ name: 'a', action: () => 'A' }] },
  ]
  for (const config of invalidConfigs)
    assert.throws(() => createSaga(config), invalid, 'expected invalid: ' + JSON.stringify(config))
  assert.equal(typeof defineSaga, 'function')
  const alias = defineSaga({ name: 'alias', store, steps: [{ name: 'a', action: () => 'A' }] })
  assert.equal(alias.name, 'alias')
  assert.equal(alias.version, '1')
  assert.deepEqual(alias.stepNames, ['a'])
  assert.equal((await alias.run({}, { principal: owner })).status, 'completed')

  // Invalid input and oversized input/result/signal fail closed without executing later steps.
  const saga = createSaga({ name: 'bounds', store, steps: [{ name: 'a', action: () => 'A' }] })
  await rejectsWith(saga.run({ bad: () => true }, { principal: owner }), 'INVALID_INPUT')
  await rejectsWith(saga.run('x'.repeat(70 * 1024), { principal: owner }), 'INVALID_INPUT')
  const bigResult = createSaga({
    name: 'big-result',
    store,
    steps: [{ name: 'a', action: () => 'x'.repeat(70 * 1024) }],
  })
  const big = await bigResult.run({}, { principal: owner })
  assert.equal(big.status, 'failed')
  assert.equal(big.errors[0].code, 'INVALID_INPUT')

  // Corrupt checkpoints and CAS conflicts fail closed with fixed errors.
  const corrupt = createSaga({
    name: 'corrupt',
    store: { ...memoryCheckpointStore(), read: async () => '{not json', compareAndSwap: async () => true },
    steps: [{ name: 'a', action: () => 'A' }],
  })
  await rejectsWith(corrupt.run({}, { principal: owner }), 'RUNTIME_FAILED')
  await rejectsWith(corrupt.status('x', { principal: owner }), 'RUNTIME_FAILED')
  const wrongShape = createSaga({
    name: 'corrupt',
    store: { ...memoryCheckpointStore(), read: async () => JSON.stringify({ saga: 'corrupt', version: '1', runId: 'x' }), compareAndSwap: async () => true },
    steps: [{ name: 'a', action: () => 'A' }],
  })
  await rejectsWith(wrongShape.status('x', { principal: owner }), 'RUNTIME_FAILED')
  const conflicting = createSaga({
    name: 'conflict',
    store: { ...memoryCheckpointStore(), compareAndSwap: async () => false },
    steps: [{ name: 'a', action: () => 'A' }],
  })
  await rejectsWith(conflicting.run({}, { principal: owner }), 'INVALID_INPUT')
  // A different saga version cannot continue the same run id.
  await saga.run({}, { principal: owner, runId: 'ver-1' })
  const otherVersion = createSaga({ name: 'bounds', version: '2', store, steps: [{ name: 'a', action: () => 'A' }] })
  await rejectsWith(otherVersion.resume('ver-1', { principal: owner }), 'DENIED')
})
