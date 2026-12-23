import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-studio'

const tenant = 'east'
const admin = { tenant, user: 'admin' }
const alice = { tenant, user: 'alice' }
const bob = { tenant, user: 'bob' }
const allow = async () => true
const signal = () => AbortSignal.timeout(5000)

async function fixture() {
  const store = memoryCheckpointStore()
  const instance = createEnterpriseConsole({
    tenant, store,
    studio: { recovery: true, agent: async () => 'checkpoint result' },
  })
  await instance.bootstrap({
    members: [
      { id: 'admin', name: 'admin', department: 'ops', role: 'admin', active: true },
      { id: 'alice', name: 'alice', department: 'ops', role: 'member', active: true },
      { id: 'bob', name: 'bob', department: 'ops', role: 'member', active: true },
    ],
    apps: [],
  })
  await instance.apply(admin, { type: 'install', version: 1, template: 'summary', id: 'summary', name: 'Summary', budget: 100 })
  await instance.apply(admin, {
    type: 'flow', version: 2, id: 'summary', publish: true,
    steps: [{ kind: 'agent', instruction: 'Summarize', label: 'Summarize' }],
  })
  return { instance, store }
}

test('checkpoint request IDs are namespaced per member so another member cannot pre-occupy them', async () => {
  const { instance } = await fixture()
  const request = { id: 'summary', input: 'hello', requestId: 'r1', checkpoint: 'start' }
  const first = await instance.runPublished(alice, request, allow, signal())
  assert.equal(first.checkpoint.status, 'complete')
  const second = await instance.runPublished(bob, request, allow, signal())
  assert.equal(second.checkpoint.status, 'complete')
  assert.notEqual(second.checkpoint.expiresAt, first.checkpoint.expiresAt)
  await assert.rejects(instance.runPublished(alice, request, allow, signal()), { code: 'REVISION_CONFLICT' })
})

test('the stored scope still binds the full owner and input for the same request ID', async () => {
  const { instance } = await fixture()
  await instance.runPublished(alice, { id: 'summary', input: 'hello', requestId: 'r2', checkpoint: 'start' }, allow, signal())
  await assert.rejects(
    instance.runPublished(alice, { id: 'summary', input: 'different', requestId: 'r2', checkpoint: 'resume' }, allow, signal()),
    { code: 'DENIED' },
  )
  await assert.rejects(
    instance.runPublished(bob, { id: 'summary', input: 'different', requestId: 'r2', checkpoint: 'resume' }, allow, signal()),
    { code: 'REVISION_CONFLICT' },
  )
})

test('legacy tenant/app checkpoint keys are unreachable and do not block a new member run', async () => {
  const { instance, store } = await fixture()
  const legacy = 'console.recovery.v1.' + createHash('sha256')
    .update(JSON.stringify([tenant, 'summary', 'r3'])).digest('hex')
  await store.compareAndSwap(legacy, null, '{"legacy":"pending"}')
  const result = await instance.runPublished(alice, {
    id: 'summary', input: 'hello', requestId: 'r3', checkpoint: 'start',
  }, allow, signal())
  assert.equal(result.checkpoint.status, 'complete')
  assert.equal(await store.read(legacy), '{"legacy":"pending"}')
})
