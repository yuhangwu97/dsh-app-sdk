import test from 'node:test'
import assert from 'node:assert/strict'
import { AppError, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createEnterpriseConsole, signStudioWebhook } from '@yuhangwu97/dsh-app-studio'

const tenant = 'east'
const admin = { tenant, user: 'admin' }
const employee = { tenant, user: 'employee' }
const secret = 's'.repeat(64)
const body = JSON.stringify({ input: 'Order A1 arrived.' })
const allow = async () => true
const headers = (event, key = secret, signedBody = body) => signStudioWebhook(key, { tenant, endpoint: 'orders', event, body: signedBody })

async function fixture(agent) {
  const store = memoryCheckpointStore()
  const instance = createEnterpriseConsole({
    tenant, store,
    studio: { agent },
    webhooks: { sources: [{ id: 'orders', name: 'Orders', app: 'summary', user: 'employee', secret }] },
  })
  await instance.bootstrap({
    members: [
      { id: 'admin', name: 'admin', department: 'ops', role: 'admin', active: true },
      { id: 'employee', name: 'employee', department: 'ops', role: 'member', active: true },
    ],
    apps: [],
  })
  await instance.apply(admin, { type: 'install', version: 1, template: 'summary', id: 'summary', name: 'Summary', budget: 100 })
  await instance.apply(admin, {
    type: 'flow', version: 2, id: 'summary', publish: true,
    steps: [{ kind: 'agent', instruction: 'Summarize', label: 'Summarize' }],
  })
  return instance
}

test('a failed webhook run is retryable and duplicate completed events return the stored result once', async () => {
  let calls = 0
  let fail = true
  const instance = await fixture(async () => {
    calls++
    if (fail) { fail = false; throw new AppError('MODEL_UNAVAILABLE') }
    return 'summary result'
  })
  await assert.rejects(instance.receiveWebhook('orders', headers('evt-1'), body, allow), { code: 'MODEL_UNAVAILABLE' })
  const first = await instance.receiveWebhook('orders', headers('evt-1'), body, allow)
  assert.equal(first.requestId, 'wh_' + (await import('node:crypto')).createHash('sha256')
    .update(JSON.stringify([tenant, 'orders', 'evt-1'])).digest('hex').slice(0, 48))
  assert.equal(first.revision, 3)
  assert.equal(calls, 2)
  const duplicate = await instance.receiveWebhook('orders', headers('evt-1'), body, allow)
  assert.deepEqual(duplicate, first)
  assert.equal(calls, 2)
})

test('a duplicate while the original event is running conflicts instead of executing twice', async () => {
  let calls = 0
  let release
  let started
  const gate = new Promise(resolve => { release = resolve })
  const ready = new Promise(resolve => { started = resolve })
  const instance = await fixture(async () => {
    calls++
    started()
    await gate
    return 'summary result'
  })
  const first = instance.receiveWebhook('orders', headers('evt-2'), body, allow)
  await ready
  await assert.rejects(instance.receiveWebhook('orders', headers('evt-2'), body, allow), { code: 'REVISION_CONFLICT' })
  release()
  const result = await first
  assert.equal(result.revision, 3)
  assert.equal(calls, 1)
  const duplicate = await instance.receiveWebhook('orders', headers('evt-2'), body, allow)
  assert.deepEqual(duplicate, result)
  assert.equal(calls, 1)
})

test('completed outcomes stay idempotent beyond 610 seconds while failed attempts can retry after expiry', async () => {
  const originalNow = Date.now
  let offset = 0
  Date.now = () => originalNow() + offset
  try {
    let calls = 0
    let fail = false
    const instance = await fixture(async () => {
      calls++
      if (fail) { fail = false; throw new AppError('MODEL_UNAVAILABLE') }
      return 'summary result'
    })
    const first = await instance.receiveWebhook('orders', headers('evt-3'), body, allow)
    offset = 700_000
    const duplicate = await instance.receiveWebhook('orders', headers('evt-3'), body, allow)
    assert.deepEqual(duplicate, first)
    assert.equal(calls, 1)

    fail = true
    await assert.rejects(instance.receiveWebhook('orders', headers('evt-4'), body, allow), { code: 'MODEL_UNAVAILABLE' })
    offset = 1_400_000
    const retried = await instance.receiveWebhook('orders', headers('evt-4'), body, allow)
    assert.equal(retried.revision, 3)
    assert.equal(calls, 3)
  } finally {
    Date.now = originalNow
  }
})

test('invalid signatures and body are rejected before any event is claimed', async () => {
  let calls = 0
  const instance = await fixture(async () => { calls++; return 'summary result' })
  await assert.rejects(instance.receiveWebhook('orders', headers('evt-5', 'x'.repeat(64)), body, allow), { code: 'DENIED' })
  const badBody = JSON.stringify({ input: ' ' })
  await assert.rejects(instance.receiveWebhook('orders', headers('evt-5', secret, badBody), badBody, allow), { code: 'INVALID_INPUT' })
  const result = await instance.receiveWebhook('orders', headers('evt-5'), body, allow)
  assert.equal(result.revision, 3)
  assert.equal(calls, 1)
})
