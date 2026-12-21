import assert from 'node:assert/strict'
import test from 'node:test'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createBudget, createBudgetRouter } from '@yuhangwu97/dsh-app-sdk/governance'
import { billingSchema, checkBilling } from '../dist/tooling/enterprise/production-billing.js'

const run = (input) => checkBilling(input, new AbortController().signal)
function statement() {
  return {
    account: 'account-private',
    currency: 'CNY',
    period: '2026-12',
    totalMicrounits: 535673,
    entries: [
      {
        requestId: 'first-private',
        model: 'model-private',
        inputTokens: 10,
        outputTokens: 5,
        amountMicrounits: 20,
      },
      {
        requestId: 'second-private',
        model: 'other-private',
        inputTokens: 16,
        cacheReadTokens: 4,
        outputTokens: 2,
        amountMicrounits: 535653,
      },
    ],
  }
}
const config = () => ({ ledger: statement(), provider: statement() })
const success = {
  passed: true,
  metrics: {
    ledgerRows: 2,
    providerRows: 2,
    matched: 2,
    duplicates: 0,
    missing: 0,
    unpriced: 0,
    mismatched: 0,
    amountMismatches: 0,
    totalMismatch: 0,
    scopeMismatch: 0,
  },
}

test('reconcile an SDK budget snapshot and usage against normalized detail without settling it', async () => {
  const budget = createBudget({
    tenant: 'tenant-private',
    period: '2026-12',
    ceiling: 100,
    store: memoryCheckpointStore(),
  })
  const router = createBudgetRouter({
    budget,
    routes: [
      {
        id: 'model-private',
        reserve: 40,
        rates: { inputPerMillion: 1, outputPerMillion: 2 },
        model: { script: () => 'answer' },
      },
    ],
  })
  const { result } = await router.run(
    'question',
    { tenant: 'tenant-private', user: 'employee-private' },
    'first-private',
    { department: 'fin-private', application: 'app-private' },
  )
  const snapshot = await budget.snapshot()
  const { inputTokens, outputTokens } = result.usage
  const ledger = {
    account: 'account-private',
    currency: 'CNY',
    period: snapshot.period,
    totalMicrounits: snapshot.spent,
    entries: snapshot.entries.map(({ requestId, model, estimated }) => ({
      requestId,
      model,
      inputTokens,
      outputTokens,
      amountMicrounits: estimated,
    })),
  }
  const provider = statement()
  provider.entries.pop()
  provider.totalMicrounits = 20
  assert.equal((await run({ ledger, provider })).passed, true)
  assert.deepEqual(await budget.snapshot(), snapshot)
  assert.equal(snapshot.entries[0].billed, null)
})
test('unordered statements match by request and expose only fixed aggregate counts', async () => {
  const input = config()
  input.provider.entries.reverse()
  assert.deepEqual(await run(input), success)
  for (const [key, value] of [
    ['account', 'different-private'],
    ['period', '2027-01'],
    ['currency', 'USD'],
  ]) {
    const bad = config()
    bad.provider[key] = value
    const result = await run(bad)
    assert.equal(result.passed, false)
    assert.equal(result.metrics.scopeMismatch, 1)
    assert.equal(result.metrics.matched, 0)
    assert.doesNotMatch(JSON.stringify(result), /private|5356|2026|CNY|USD/)
  }
})
test('per-request limits catch offsetting charges and total limits catch accumulated rounding', async () => {
  const input = config()
  input.provider.entries[0].amountMicrounits++
  input.provider.entries[1].amountMicrounits--
  let result = await run(input)
  assert.equal(result.passed, false)
  assert.equal(result.metrics.amountMismatches, 2)
  assert.equal(result.metrics.totalMismatch, 0)
  assert.doesNotMatch(JSON.stringify(result), /private|5356|2026|CNY/)
  input.maxEntryDeltaMicrounits = 1
  assert.deepEqual(await run(input), success)
  input.provider.entries[1].amountMicrounits += 2
  input.provider.totalMicrounits += 2
  input.maxTotalDeltaMicrounits = 1
  result = await run(input)
  assert.equal(result.passed, false)
  assert.equal(result.metrics.matched, 2)
  assert.equal(result.metrics.totalMismatch, 1)
  input.maxTotalDeltaMicrounits = 2
  assert.deepEqual(await run(input), success)
  input.provider.totalMicrounits--
  assert.equal((await run(input)).passed, false)
  input.ledger.totalMicrounits = input.provider.totalMicrounits
  assert.equal((await run(input)).passed, false)
})
test('duplicates, missing IDs and model or usage discrepancies fail even with identical totals', async () => {
  for (const side of ['ledger', 'provider']) {
    const input = config()
    input[side].entries[0].requestId = 'second-private'
    const result = await run(input)
    assert.equal(result.passed, false)
    assert.equal(result.metrics.duplicates, 1)
    assert.equal(result.metrics.missing, 1)
    assert.equal(result.metrics.matched, 0)
    for (const [patch, field, n] of [
      [{ requestId: 'other-private' }, 'missing', 2],
      [{ model: 'different-private' }, 'mismatched', 1],
      [{ inputTokens: 15, outputTokens: 3 }, 'mismatched', 1],
      [{ cacheReadTokens: 5 }, 'mismatched', 1],
    ]) {
      const bad = config()
      Object.assign(bad[side].entries[1], patch)
      const report = await run(bad)
      assert.equal(report.passed, false)
      assert.equal(report.metrics[field], n)
      assert.equal(report.metrics.matched, 1)
    }
  }
})
test('a missing price never becomes a verified zero or a tolerable difference', async () => {
  const input = config()
  for (const s of [input.ledger, input.provider]) {
    s.entries[0].amountMicrounits = 0
    s.totalMicrounits -= 20
  }
  assert.deepEqual(await run(input), success)
  for (const [index, s] of [input.ledger, input.provider].entries()) {
    s.entries[0].amountMicrounits = null
    const report = await run({ ...input, maxEntryDeltaMicrounits: 500 })
    assert.equal(report.passed, false)
    assert.equal(report.metrics.unpriced, index + 1)
    assert.equal(report.metrics.totalMismatch, 0)
  }
})
test('strict statement shapes reject missing usage, malformed scopes and unsafe numbers', async () => {
  const original = config()
  for (const patch of [
    { account: ' ' },
    { period: '2026-00' },
    { period: '2026-13' },
    { currency: 'cny' },
    { entries: [] },
    { totalMicrounits: -1 },
    { extra: 'private' },
    { entries: Array(10001).fill(statement().entries[0]) },
    ...[
      { inputTokens: 0, outputTokens: 0 },
      { requestId: '\t' },
      { amountMicrounits: 1.5 },
      { cacheReadTokens: 11 },
      { inputTokens: Number.MAX_SAFE_INTEGER },
      { amountMicrounits: 2 ** 53 },
      { inputTokens: undefined },
      { amountMicrounits: undefined },
      { user: 'private' },
    ].map((entry) => ({ entries: [{ ...statement().entries[0], ...entry }] })),
  ]) {
    const bad = { ...original, provider: { ...original.provider, ...patch } }
    assert.equal(billingSchema.safeParse(bad).success, false)
    assert.equal((await run(bad)).passed, false)
  }
  for (const bad of [
    undefined,
    {},
    { ...original, maxTotalDeltaMicrounits: -1 },
    { ...original, maxEntryDeltaMicrounits: 0.5 },
    { ...original, apiKey: 'private' },
  ]) {
    assert.equal((await run(bad)).passed, false)
  }
  const overflow = config()
  for (const s of [overflow.ledger, overflow.provider]) {
    s.totalMicrounits = Number.MAX_SAFE_INTEGER
    s.entries[0].amountMicrounits = Number.MAX_SAFE_INTEGER
  }
  const report = await run(overflow)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.totalMismatch, 1)
})
test('cancellation before or during reconciliation returns a failed result', async () => {
  assert.equal((await checkBilling(config(), AbortSignal.abort())).passed, false)
  const controller = new AbortController()
  const pending = checkBilling(config(), controller.signal)
  controller.abort()
  assert.equal((await pending).passed, false)
})
