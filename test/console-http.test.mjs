import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import test from 'node:test'
import {
  memoryCheckpointStore,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createHttpHandler,
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import { createConsoleHandler, createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'
import { verifyEnterprise } from '../dist/tooling/enterprise/verify.js'

const principal = (user, tenant = 'a') => ({ tenant, user })
const member = (id, role = id) => ({ id, role, name: id, department: 'ops', active: true })
const app = { id: 'policy', name: 'Policy assistant', enabled: true, budget: 100 }
const seed = {
  members: [member('admin'), member('auditor'), member('reviewer'), member('employee', 'member')],
  apps: [app],
}
const sessions = new Map(seed.members.map((m) => [m.id, principal(m.id)]))
sessions.set('other', principal('admin', 'b'))
const authenticate = (token) => sessions.get(token) ?? null
const appAction = (version, changes = {}) => ({ type: 'app', ...app, version, ...changes })
const memberAction = (version, changes = {}) => ({
  type: 'member',
  ...member('employee', 'member'),
  version,
  ...changes,
})

async function listen(t, handler) {
  const server = createServer()
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  server.on('request', handler(origin))
  return origin
}

async function fixture(t, options = {}) {
  const store = options.store ?? memoryCheckpointStore()
  const admin = createEnterpriseConsole({ tenant: 'a', store })
  await admin.bootstrap(seed)
  const origin = await listen(t, (origin) =>
    createConsoleHandler({
      console: admin,
      origin,
      authenticate: options.authenticate ?? authenticate,
    }),
  )
  async function call(token, action, options = {}) {
    const write = action !== undefined
    const response = await fetch(
      origin + (options.path ?? (write ? '/api/action' : '/api/state')),
      {
        method: write ? 'POST' : 'GET',
        headers: {
          ...(token ? { authorization: 'Bearer ' + token } : {}),
          ...(write ? { 'content-type': 'application/json', origin } : {}),
          ...options.headers,
        },
        body: write ? (options.raw ?? JSON.stringify(action)) : undefined,
        signal: AbortSignal.timeout(5000),
      },
    )
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
    return { status: response.status, data: await response.json() }
  }
  return { origin, call, admin, store }
}
const denied = { status: 403, data: { code: 'DENIED' } }
const invalid = { status: 400, data: { code: 'INVALID_INPUT' } }
const conflict = { status: 409, data: { code: 'REVISION_CONFLICT' } }

test('production console requires a live session on its dedicated origin and rejects demo access', async (t) => {
  const { origin, call, admin } = await fixture(t)
  for (const unsafe of [
    'http://admin.example.org',
    'https://admin.example.org/path',
    origin + '/',
  ]) {
    assert.throws(() => createConsoleHandler({ console: admin, authenticate, origin: unsafe }), {
      code: 'INVALID_INPUT',
    })
  }
  assert.deepEqual(await call(null, undefined, { path: '/api/info' }), {
    status: 200,
    data: { demo: false },
  })
  for (const token of [null, 'demo-admin', 'unknown', 'bad token']) {
    assert.deepEqual(await call(token), { status: 401, data: { code: 'DENIED' } })
  }
  assert.deepEqual(
    await call('admin', appAction(1), { headers: { origin: 'https://elsewhere.example.org' } }),
    denied,
  )
  assert.deepEqual(
    await call('admin', undefined, { headers: { 'sec-fetch-site': 'cross-site' } }),
    denied,
  )
  const req = request(origin + '/api/state', {
    headers: { host: 'bad.example.org', authorization: 'Bearer admin' },
  })
  req.end()
  const [res] = await once(req, 'response')
  res.resume()
  assert.equal(res.statusCode, 403)
  for (const path of ['/api/action', '/api/state?tenant=b', '/api/other']) {
    assert.equal((await call('admin', undefined, { path })).status, 404)
  }
  assert.equal((await call('admin', appAction(1), { path: '/api/state' })).status, 404)
  assert.equal((await call('admin')).data.version, 1)
})

test('strict JSON intake rejects malformed, oversized and privileged server-only fields without writes', async (t) => {
  const { call } = await fixture(t)
  for (const options of [
    { headers: { 'content-type': 'text/plain' } },
    { raw: '{' },
    { raw: Buffer.from([0xff]) },
    { raw: JSON.stringify(appAction(1)) + ' '.repeat(65536) },
  ])
    assert.deepEqual(await call('admin', appAction(1), options), invalid)
  for (const action of [
    appAction(1, { tenant: 'b' }),
    appAction(1, { budget: -1 }),
    appAction(1, { spent: 0 }),
    memberAction(1, { role: 'owner' }),
    { type: 'settle', version: 1, id: 'fake', billed: 0 },
  ])
    assert.deepEqual(await call('admin', action), invalid)
  assert.equal((await call('admin')).data.version, 1)
})

test('same user in another tenant, inactive members and non-admin writers cannot change this tenant', async (t) => {
  const { call, store } = await fixture(t)
  const other = createEnterpriseConsole({ tenant: 'b', store })
  await other.bootstrap(seed)
  for (const actor of ['employee', 'other']) {
    assert.deepEqual(await call(actor), denied)
    assert.deepEqual(await call(actor, memberAction(1)), denied)
  }
  for (const actor of ['auditor', 'reviewer']) {
    const result = await call(actor)
    assert.equal(result.data.role, actor)
    assert.equal(result.data.actor, actor)
    assert.deepEqual(await call(actor, appAction(1)), denied)
    assert.deepEqual(await call(actor, memberAction(1, { role: 'admin' })), denied)
  }
  for (const change of [{ active: false }, { role: 'member' }]) {
    assert.deepEqual(
      await call('admin', memberAction(1, { ...member('admin'), ...change })),
      denied,
    )
  }
  const result = await call('admin', memberAction(1, { ...member('reviewer'), active: false }))
  assert.equal(result.status, 200)
  assert.equal(result.data.tenant, 'a')
  assert.equal(result.data.version, 2)
  assert.deepEqual(await call('reviewer'), denied)
  assert.equal((await other.view(principal('admin', 'b'))).version, 1)
})

test('changed sessions are checked again before CAS and response; backend details stay private', async (t) => {
  const counts = new Map()
  const { call } = await fixture(t, {
    authenticate(token, signal) {
      assert.ok(signal instanceof AbortSignal)
      if (token === 'error') throw Error('private identity details')
      if (token === 'admin') return principal('admin')
      counts.set(token, (counts.get(token) ?? 0) + 1)
      if (counts.get(token) === 1) return principal('admin')
      return token === 'revoked' ? null : principal('admin', 'b')
    },
  })
  assert.deepEqual(await call('revoked', appAction(1)), denied)
  assert.deepEqual(await call('changed'), denied)
  assert.deepEqual(await call('error'), { status: 503, data: { code: 'RUNTIME_FAILED' } })
  assert.equal((await call('admin')).data.version, 1)
})

test('two HTTP writes at the same revision race at CAS; only one survives reopening', async (t) => {
  const store = memoryCheckpointStore()
  const swap = store.compareAndSwap
  let arrivals = 0,
    release
  const both = new Promise((resolve) => {
    release = resolve
  })
  store.compareAndSwap = async (key, expected, next) => {
    if (expected !== null) {
      if (++arrivals === 2) release()
      await both
    }
    return swap(key, expected, next)
  }
  const { call } = await fixture(t, { store })
  const responses = await Promise.all(
    [50, 75].map((budget) => call('admin', appAction(1, { budget }))),
  )
  assert.deepEqual(
    responses.find((r) => r.status !== 200),
    conflict,
  )
  assert.equal(arrivals, 2)
  const winner = responses.find((r) => r.status === 200).data
  assert.equal(winner.version, 2)
  assert.equal(winner.events.filter((e) => e.action === 'app').length, 1)
  assert.deepEqual(await call('admin', appAction(1)), conflict)
  const reopened = createEnterpriseConsole({ tenant: 'a', store })
  assert.deepEqual(await reopened.view(principal('admin')), winner)
})

test('the applicant cannot self-approve; HTTP decisions are scoped, final and auditable', async (t) => {
  const { call, admin } = await fixture(t)
  const who = principal('reviewer')
  await admin.submit(who, { id: 'claim', app: app.id, amount: 20, summary: 'Business trip' })
  const action = { version: 2, type: 'review', id: 'claim', decision: 'approve' }
  for (const actor of ['reviewer', 'other', 'employee', 'auditor']) {
    assert.deepEqual(await call(actor, action), denied)
  }
  const result = await call('admin', action)
  assert.equal(result.status, 200)
  assert.equal(result.data.events[0].action, 'approve')
  assert.equal(result.data.events[0].actor, 'admin')
  assert.equal((await admin.decision(who, app.id, 'claim')).status, 'approved')
  await assert.rejects(admin.decision(principal('employee'), app.id, 'claim'), { code: 'DENIED' })
  assert.deepEqual(await call('admin', { ...action, version: 3, decision: 'reject' }), conflict)
  await admin.submit(principal('employee'), {
    id: 'second',
    app: app.id,
    amount: 10,
    summary: 'Meal',
  })
  await call('admin', memberAction(4, { active: false }))
  assert.deepEqual(await call('reviewer', { ...action, version: 5, id: 'second' }), denied)
  const rejected = await call('reviewer', {
    ...action,
    version: 5,
    id: 'second',
    decision: 'reject',
  })
  assert.equal(rejected.data.approvals[0].status, 'rejected')
})

test('budget holds, provider settlement and imported reports stay consistent in HTTP snapshots', async (t) => {
  const { call, admin } = await fixture(t)
  await admin.reserve(principal('employee'), app.id, 'order', 80)
  const view = await call('auditor')
  assert.deepEqual(view.data.apps, [{ ...app, held: 80, spent: 0 }])
  assert.equal('charges' in view.data, false)
  assert.deepEqual(await call('admin', appAction(2, { budget: 79 })), {
    status: 409,
    data: { code: 'QUOTA_EXCEEDED' },
  })
  await admin.settle('order', 70)
  const updated = await call('admin', appAction(3, { budget: 75 }))
  assert.deepEqual(updated.data.apps, [{ ...app, budget: 75, held: 0, spent: 70 }])
  await assert.rejects(admin.reserve(principal('employee'), app.id, 'next', 6), {
    code: 'QUOTA_EXCEEDED',
  })
  const report = JSON.parse(JSON.stringify(await verifyEnterprise()))
  const action = { type: 'report', version: 4, report }
  assert.deepEqual(await call('auditor', action), denied)
  assert.deepEqual(
    await call('admin', { ...action, report: { ...report, complete: true } }),
    invalid,
  )
  assert.equal((await call('admin', action)).status, 200)
  assert.deepEqual((await call('auditor')).data.report, report)
})

test('HTTP member and application changes revoke business gateway access, including in-flight reads', async (t) => {
  const { call, admin } = await fixture(t)
  let allow = true,
    disableOnRead = false,
    reads = 0
  const rows = [{ id: 'handbook', revision: '1', text: 'Policy' }]
  const gateway = createTenantGateway({
    authenticate,
    tenants: [
      {
        tenant: 'a',
        agent: {},
        authorizeOperation: admin.grant(app.id, (_p, op) => allow && op === 'search'),
        knowledge: {
          async search() {
            reads++
            if (disableOnRead) {
              disableOnRead = false
              await call('admin', memberAction(1, { active: false }))
            }
            return rows
          },
        },
      },
    ],
  })
  const origin = await listen(t, () => createHttpHandler(gateway))
  async function search(token, expected) {
    const response = await fetch(origin + '/v1/search', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'Policy', limit: 5 }),
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(response.status, expected)
    assert.deepEqual(await response.json(), expected === 200 ? rows : { error: { code: 'DENIED' } })
  }
  await search('employee', 200)
  disableOnRead = true
  await search('employee', 403)
  const count = reads
  await search('employee', 403)
  assert.equal((await call('admin', memberAction(2))).status, 200)
  assert.equal((await call('admin', appAction(3, { enabled: false }))).status, 200)
  await search('employee', 403)
  assert.equal((await call('admin', appAction(4))).status, 200)
  await search('auditor', 403)
  await search('other', 403)
  allow = false
  await search('employee', 403)
  assert.equal(reads, count)
  allow = true
  await search('employee', 200)
})
