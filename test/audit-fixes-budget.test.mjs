import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createStudioBudget } from '@yuhangwu97/dsh-app-studio'

const tenant = 'east'
const alice = { tenant, user: 'alice' }
const bob = { tenant, user: 'bob' }
const app = 'summary'
const usage = { inputTokens: 10, outputTokens: 10, totalTokens: 20, cacheReadTokens: null }
const context = (principal, requestId) => ({
  principal, app, requestId, nodeId: 'node-1', input: 'hello', instruction: 'Summarize',
  signal: AbortSignal.timeout(5000), checkAccess: async () => {},
})
const provider = {
  id: 'local', name: 'Local', model: 'local-model', apps: [app],
  rates: { inputPerMillion: 1, outputPerMillion: 2 },
  async execute() { return { text: 'ok', usage } },
}
function budget() {
  const store = memoryCheckpointStore()
  return createStudioBudget({
    tenant, store, providers: [provider],
    budget: { period: '2026-12', ceiling: 1_000_000, reserve: 100 },
  })
}
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

test('budget claims are namespaced per member so another member cannot pre-occupy a request ID', async () => {
  const instance = budget()
  const wrapped = instance.providers[0]
  await wrapped.execute(context(bob, 'r1'), { revision: 1, id: 'run-bob' })
  const result = await wrapped.execute(context(alice, 'r1'), { revision: 1, id: 'run-alice' })
  assert.equal(result.text, 'ok')
  const summary = await instance.summary()
  assert.equal(summary.count, 2)
  assert.equal(summary.spent, 60)
})

test('the same member still cannot reuse a request ID with a different run or revision', async () => {
  const instance = budget()
  const wrapped = instance.providers[0]
  await wrapped.execute(context(alice, 'r2'), { revision: 1, id: 'run-1' })
  await assert.rejects(
    wrapped.execute(context(alice, 'r2'), { revision: 1, id: 'run-2' }),
    { code: 'REVISION_CONFLICT' },
  )
  await assert.rejects(
    wrapped.execute(context(alice, 'r2'), { revision: 2, id: 'run-1' }),
    { code: 'REVISION_CONFLICT' },
  )
})

test('legacy tenant/app budget claim rows are unreachable and do not block a member run', async () => {
  const store = memoryCheckpointStore()
  await store.compareAndSwap(
    'console.budget.run.v1.' + hash([tenant, app, 'r3']), null, '["legacy"]',
  )
  const instance = createStudioBudget({
    tenant, store, providers: [provider],
    budget: { period: '2026-12', ceiling: 1_000_000, reserve: 100 },
  })
  const result = await instance.providers[0].execute(context(alice, 'r3'), { revision: 1, id: 'run-1' })
  assert.equal(result.text, 'ok')
  assert.equal(await store.read('console.budget.run.v1.' + hash([tenant, app, 'r3'])), '["legacy"]')
})
