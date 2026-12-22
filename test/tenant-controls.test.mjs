import test from 'node:test'
import assert from 'node:assert/strict'
import {
  memoryCheckpointStore,
  textKnowledge,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createTenantGateway,
  createHttpHandler,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  createTenantQuota,
} from '@yuhangwu97/dsh-app-sdk/governance'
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

test('operation grants are server-owned and denied routes do not spend quota', async () => {
  const operations = []
  const events = []
  let consumed = 0
  const policy = {
    authorizeOperation: async (principal, operation) => {
      operations.push([principal, operation, Object.isFrozen(principal)])
      return false
    },
    onAudit: (event) => events.push(event.status),
    quota: { tenant: 'one', consume: () => consumed++ },
  }
  const gate = gateway(policy)
  policy.authorizeOperation = () => true
  const requests = {
    run: ['input'],
    team: ['input'],
    chat: ['thread', 'input'],
    search: ['query'],
    ask: ['query', 'question'],
    sync: [{ changes: [{ op: 'upsert', id: 'doc', markdown: 'text' }] }],
  }
  for (const [operation, args] of Object.entries(requests))
    await assert.rejects(gate[operation]('session', ...args), { code: 'DENIED' })
  assert.equal(consumed, 0)
  assert.deepEqual(
    operations,
    Object.keys(requests).map((op) => [who, op, true]),
  )
  assert.deepEqual(events, Array(6).fill('denied'))
  assert.throws(() => gateway({ authorizeOperation: null }), { code: 'INVALID_INPUT' })
})

test('equal user names cannot share operation grants across tenants over HTTP', async () => {
  const grants = new Map([['one', new Set(['search'])]])
  const tenants = ['one', 'two'].map((tenant) => ({
    tenant,
    knowledge,
    agent: {},
    authorizeOperation: (principal, op) => grants.get(principal.tenant)?.has(op),
  }))
  const gate = createTenantGateway({
    tenants,
    authenticate: (token) => ({ ...who, tenant: token === 'alice' ? 'one' : 'two' }),
  })
  await using server = createServer(createHttpHandler(gate)).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const search = (token) =>
    fetch('http://127.0.0.1:' + server.address().port + '/v1/search', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'private-text' }),
    })
  const [allowed, denied] = await Promise.all([search('alice'), search('bob')])
  assert.equal(allowed.status, 200)
  assert.match(await allowed.text(), /private-text/)
  assert.equal(denied.status, 403)
  assert.deepEqual(await denied.json(), { error: { code: 'DENIED' } })
})

test('permission failures deny access and revoked grants suppress in-flight results', async () => {
  for (const authorizeOperation of [
    () => 'true',
    async () => {
      throw Error('private policy backend')
    },
  ]) {
    await assert.rejects(gateway({ authorizeOperation }).search('s', 'private'), {
      code: 'DENIED',
      message: 'DENIED',
    })
  }
  let allowed = true
  let reads = 0
  const gate = gateway({
    authorizeOperation: () => allowed,
    knowledge: {
      async search() {
        reads++
        allowed = false
        return [{ id: 'private', text: 'hidden', revision: '1' }]
      },
    },
  })
  await assert.rejects(gate.search('session', 'hidden'), { code: 'DENIED' })
  assert.equal(reads, 1)
})

test('revocation between the model and a tool blocks execution for an unchanged user', async () => {
  let allowed = true
  let invoked = false
  const gate = gateway({
    authorizeOperation: () => allowed,
    agent: {
      model: {
        script: () => {
          allowed = false
          return { tool: 'lookup', args: {} }
        },
      },
      tools: [
        tool({
          name: 'lookup',
          description: 'Read a document',
          input: z.object({}),
          output: z.string(),
          authorize: () => true,
          execute: () => {
            invoked = true
            return 'hidden'
          },
        }),
      ],
    },
  })
  await assert.rejects(gate.run('session', 'lookup'), { code: 'DENIED' })
  assert.equal(invoked, false)
})

test('official live evaluation produces a redacted configuration failure without a key', async () => {
  const { promisify } = await import('node:util')
  const { execFile } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const run = promisify(execFile)
  await assert.rejects(
    run(
      process.execPath,
      [fileURLToPath(new URL('../examples/live.mjs', import.meta.url)), '--official', '--json'],
      {
        env: {
          PATH: process.env.PATH,
          DSH_APP_BASE_URL: 'http://127.0.0.1:1',
          DSH_APP_MODEL: 'test-model',
          DSH_APP_API_KEY: 'fixture-secret',
        },
      },
    ),
    ({ code, stdout }) => {
      const report = JSON.parse(stdout)
      assert.equal(code, 1)
      assert.equal(report.code, 'NOT_CONFIGURED')
      assert.equal(report.provider, 'deepseek')
      assert.equal(report.passed, false)
      assert.deepEqual(report.checks, [])
      assert.doesNotMatch(stdout, /fixture-secret|test-model|127\.0\.0\.1/)
      return true
    },
  )
})
