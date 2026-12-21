import assert from 'node:assert/strict'
import test from 'node:test'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createBudget, createBudgetRouter } from '@yuhangwu97/dsh-app-sdk/governance'

const person = { tenant: 'a', user: 'lin' }
const unit = { department: 'support', application: 'assistant' }
const route = [{ model: 'local', reserve: 30 }]
const config = () => ({
  tenant: 'a',
  period: '2026-12',
  ceiling: 100,
  store: memoryCheckpointStore(),
})

test('one budget across workers, idempotent billing and durable unknown costs', async () => {
  const setup = config()
  const open = () => createBudget(setup)
  const results = await Promise.allSettled(
    Array.from({ length: 9 }, (_, i) => open().reserve(person, 'job' + i, unit, route)),
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3)
  const ledger = open()
  const { held, entries } = await ledger.snapshot()
  assert.equal(held, 90)
  const id = entries[0].requestId
  await assert.rejects(ledger.reserve(person, id, unit, route), { code: 'REVISION_CONFLICT' })
  await ledger.settle(id, 19, 'estimated')
  await ledger.settle(id, 51)
  await open().settle(id, 51)
  assert.equal((await open().snapshot()).remaining, -11)
  await assert.rejects(open().settle(id, 20), { code: 'REVISION_CONFLICT' })
  await assert.rejects(open().reserve(person, 'next', unit, route), { code: 'QUOTA_EXCEEDED' })
  await assert.rejects(createBudget({ ...setup, ceiling: 500 }).snapshot(), {
    code: 'RUNTIME_FAILED',
  })
})
test('tenant, employee, department, application and model caps fail closed', async () => {
  for (const [by, value] of Object.entries({ ...unit, user: person.user, model: 'local' })) {
    const ledger = createBudget({ ...config(), limits: [{ by, value, max: 29 }] })
    await assert.rejects(ledger.reserve(person, 'job', unit, route), { code: 'QUOTA_EXCEEDED' })
    await assert.rejects(ledger.reserve({ ...person, tenant: 'b' }, 'job', unit, route), {
      code: 'DENIED',
    })
    assert.equal((await ledger.snapshot()).entries.length, 0)
  }
  assert.throws(() => createBudget({ ...config(), store: { tenant: 'b' } }), { code: 'DENIED' })
  await assert.rejects(
    createBudget({
      ...config(),
      store: { read: async () => '{}', compareAndSwap: async () => true },
    }).snapshot(),
    { code: 'RUNTIME_FAILED' },
  )
})
test('select a permitted lower cost model before execution and settle once from real runtime usage', async () => {
  let runs = 0
  const budget = createBudget(config())
  const rates = { inputPerMillion: 1, outputPerMillion: 2 }
  const router = createBudgetRouter({
    budget,
    routes: [
      {
        id: 'premium',
        reserve: 120,
        rates,
        model: {
          script: () => {
            throw Error('must not run')
          },
        },
      },
      {
        id: 'local',
        reserve: 50,
        rates,
        model: {
          script: () => {
            runs++
            return 'hello'
          },
        },
      },
    ],
  })
  const { model, result } = await router.run('question', person, 'job', unit)
  assert.equal(model, 'local')
  assert.equal(result.text, 'hello')
  assert.equal(runs, 1)
  assert.equal((await budget.snapshot()).spent, 20)
  await assert.rejects(router.run('question', person, 'job', unit), { code: 'REVISION_CONFLICT' })
  assert.equal(runs, 1)
})

test('rates round once in millionths, including fractional and cached rates', async () => {
  const { estimateMicrounits } = await import('@yuhangwu97/dsh-app-sdk/governance')
  const counts = { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadTokens: 4 }
  assert.equal(estimateMicrounits(counts, { inputPerMillion: 0, outputPerMillion: 51 }), 255)
  assert.equal(
    estimateMicrounits(counts, {
      inputPerMillion: 0.1,
      outputPerMillion: 0.08,
      cachedInputPerMillion: 0,
    }),
    1,
  )
  assert.equal(
    estimateMicrounits(
      { ...counts, cacheReadTokens: null },
      { inputPerMillion: 2, outputPerMillion: 1, cachedInputPerMillion: 0 },
    ),
    null,
  )
})

test('reject malformed commands before charging and withhold a result revoked during settlement', async () => {
  let allowed = true
  const store = memoryCheckpointStore()
  const budget = createBudget({
    ...config(),
    store: {
      read: store.read,
      async compareAndSwap(key, previous, next) {
        if (previous !== null) allowed = false
        return store.compareAndSwap(key, previous, next)
      },
    },
  })
  const router = createBudgetRouter({
    budget,
    agent: {
      checkAccess: async () => {
        if (!allowed) throw Error('membership revoked')
      },
    },
    routes: [
      {
        id: 'small',
        rates: { inputPerMillion: 1, outputPerMillion: 2 },
        reserve: 40,
        model: { script: () => 'ok' },
      },
    ],
  })
  await assert.rejects(router.run(' /invalid', person, 'invalid', unit), { code: 'INVALID_INPUT' })
  assert.equal((await budget.snapshot()).held, 0)
  await assert.rejects(router.run('hello', person, 'valid', unit), /membership revoked/)
  assert.equal((await budget.snapshot()).spent, 20)
})
