import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createTenantGateway,
  createTenantQuota,
  memoryCheckpointStore,
  textKnowledge,
  createHttpHandler,
} from '@yuhangwu97/dsh-app-sdk'
import { createServer } from 'node:http'
import { once } from 'node:events'

const who = { tenant: 'one', user: 'private-user' }
const knowledge = textKnowledge([{ ...who, id: 'policy', text: 'private-text', revision: '1' }])
const options = { tenant: 'one', windowMs: 60000, limit: 1, now: () => 1750000000000 }
function gateway(extra, authenticate = () => who) {
  return createTenantGateway({
    authenticate,
    tenants: [{ tenant: 'one', agent: {}, knowledge, ...extra }],
  })
}
test('gateways share one quota across routes and return HTTP 429 without request contents', async () => {
  const events = [],
    store = memoryCheckpointStore()
  const create = () =>
    gateway({
      quota: createTenantQuota({ ...options, store }),
      onAudit: async (event) => {
        events.push(event)
        throw Error('observer failure')
      },
    })
  const first = create(),
    second = create()
  assert.equal((await first.search('private-session', 'private-text')).length, 1)
  await using server = createServer(createHttpHandler(second)).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/v1/run', {
    method: 'POST',
    headers: { authorization: 'Bearer private-session', 'content-type': 'application/json' },
    body: JSON.stringify({ input: 'private-input' }),
  })
  assert.equal(response.status, 429)
  assert.deepEqual(await response.json(), { error: { code: 'QUOTA_EXCEEDED' } })
  assert.deepEqual(
    events.map((e) => [e.operation, e.status]),
    [
      ['search', 'succeeded'],
      ['run', 'throttled'],
    ],
  )
  assert.notEqual(events[0].requestId, events[1].requestId)
  assert.doesNotMatch(JSON.stringify(events), /private|policy|one|observer/)
})
test('login is checked again after waiting for quota, busy callers do not spend quota', async () => {
  const entered = Promise.withResolvers(),
    finish = Promise.withResolvers(),
    events = []
  let live = true,
    admissions = 0
  const gate = gateway(
    {
      maxConcurrent: 1,
      quota: {
        tenant: 'one',
        async consume() {
          admissions++
          entered.resolve()
          await finish.promise
        },
      },
      onAudit: (e) => {
        events.push(e.status)
      },
    },
    () => (live ? who : null),
  )
  const action = gate.search('private', 'private-text')
  await entered.promise
  await assert.rejects(gate.chat('private', 't', 'input'), { code: 'TENANT_BUSY' })
  live = false
  finish.resolve()
  await assert.rejects(action, { code: 'DENIED' })
  assert.deepEqual(events, ['throttled', 'denied'])
  assert.equal(admissions, 1)
  live = true
  assert.equal((await gate.search('private', 'private-text')).length, 1)
})
test('bad bindings are rejected, failed requests still consume admission', async () => {
  const store = memoryCheckpointStore()
  assert.throws(
    () => gateway({ quota: createTenantQuota({ ...options, tenant: 'other', store }) }),
    { code: 'INVALID_INPUT' },
  )
  const events = []
  const gate = gateway({
    quota: createTenantQuota({ ...options, store }),
    onAudit: (e) => {
      events.push(e.status)
    },
  })
  await assert.rejects(gate.team('s', 'input'), { code: 'NOT_CONFIGURED' })
  await assert.rejects(gate.ask('s', 'q', '?'), { code: 'QUOTA_EXCEEDED' })
  assert.deepEqual(events, ['failed', 'throttled'])
})
