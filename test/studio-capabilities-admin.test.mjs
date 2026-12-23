import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import {
  createConsoleHandler,
  createMultiTenantConsoleHandler,
  createEnterpriseConsole,
} from '@yuhangwu97/dsh-app-studio'

const members = [
  { id: 'admin', name: 'admin', department: 'ops', role: 'admin', active: true },
  { id: 'reviewer', name: 'reviewer', department: 'ops', role: 'reviewer', active: true },
  { id: 'employee', name: 'employee', department: 'ops', role: 'member', active: true },
]
const sessions = new Map([
  ['admin', { tenant: 'shop', user: 'admin' }],
  ['reviewer', { tenant: 'shop', user: 'reviewer' }],
  ['employee', { tenant: 'shop', user: 'employee' }],
  ['north-admin', { tenant: 'north', user: 'admin' }],
])
const authenticate = (token) => sessions.get(token) ?? null
const who = { tenant: 'shop', user: 'admin' }

async function bootConsole(store, tenant) {
  const instance = createEnterpriseConsole({ tenant, store })
  await instance.bootstrap({ members, apps: [] })
  return instance
}

function flakyStore(base) {
  const control = { failAudit: false }
  const store = {
    ...base,
    compareAndSwap(key, expected, next) {
      if (control.failAudit && key.startsWith('console.v1.')) throw Error('store unavailable')
      return base.compareAndSwap(key, expected, next)
    },
  }
  return { store, control }
}

async function fixture(t, { store, shop, north, env = {}, allowPrivateNotify = false, multi = false, policy } = {}) {
  const state = store ?? memoryCheckpointStore()
  const root = await mkdtemp(join(tmpdir(), 'studio-capabilities-admin-'))
  const server = createServer()
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  })
  if (policy !== undefined)
    await writeFile(join(root, 'dsh.capabilities.json'), typeof policy === 'string' ? policy : JSON.stringify(policy))
  const shopConsole = shop ?? await bootConsole(state, 'shop')
  const northConsole = north ?? await bootConsole(state, 'north')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const options = { origin, authenticate, capabilities: { root, env, allowPrivateNotify } }
  server.on('request', multi
    ? createMultiTenantConsoleHandler({
        ...options,
        tenants: [{ console: shopConsole, name: 'Shop' }, { console: northConsole, name: 'North' }],
      })
    : createConsoleHandler({ ...options, console: shopConsole }))
  return { origin, root, store: state, shop: shopConsole, north: northConsole }
}

async function call(origin, token, path, { method = 'GET', headers = {}, body } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers },
    ...(body !== undefined ? { body } : {}),
    signal: AbortSignal.timeout(30000),
  })
  return { status: response.status, data: await response.json() }
}

const postPolicy = (origin, token, payload, headers = {}) => call(
  origin, token, '/api/capabilities/policy', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-console-tenant': 'shop', ...headers },
    body: JSON.stringify(payload),
  },
)

const postNotify = (origin, token, payload = {}, headers = {}) => call(
  origin, token, '/api/capabilities/notifications/test', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-console-tenant': 'shop', ...headers },
    body: JSON.stringify(payload),
  },
)

async function hookFixture(t) {
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })
  })
  t.after(() => { server.close(); server.closeAllConnections() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port + '/hook'
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const noLeak = (value, ...secrets) => {
  const text = JSON.stringify(value)
  for (const secret of secrets) assert.equal(text.includes(secret), false, 'leaked ' + secret)
}

test('policy API requires an admin session and rejects invalid requests', async (t) => {
  const { origin } = await fixture(t)
  const denied = { status: 403, data: { code: 'DENIED' } }
  assert.deepEqual(await call(origin, null, '/api/capabilities/policy'), { status: 401, data: { code: 'DENIED' } })
  for (const token of ['reviewer', 'employee']) {
    assert.deepEqual(await call(origin, token, '/api/capabilities/policy'), denied)
    assert.deepEqual(await postPolicy(origin, token, { expectedRevision: null, policy: { version: 1 } }), denied)
  }
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/policy', {
    headers: { origin: 'https://elsewhere.example.org' },
  }), denied)
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/policy', {
    headers: { 'sec-fetch-site': 'cross-site' },
  }), denied)

  const missing = await call(origin, 'admin', '/api/capabilities/policy')
  assert.equal(missing.status, 200)
  assert.deepEqual(missing.data, {
    ok: true,
    file: 'dsh.capabilities.json',
    present: false,
    revision: null,
    policy: { version: 1 },
  })
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/policy?x=1'), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })

  assert.deepEqual(await postPolicy(origin, 'admin', { expectedRevision: null, policy: { version: 1 } }, {
    origin: 'https://elsewhere.example.org',
  }), denied)
  assert.deepEqual(await postPolicy(origin, 'admin', { expectedRevision: null, policy: { version: 1 } }, {
    'x-console-tenant': 'north',
  }), denied)
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/policy', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: '{}',
  }), denied)

  const saved = await postPolicy(origin, 'admin', { expectedRevision: null, policy: { version: 1 } })
  assert.equal(saved.status, 200)
  assert.deepEqual(Object.keys(saved.data).sort(), ['ok', 'policy', 'revision'])
  assert.equal(saved.data.ok, true)
  assert.match(saved.data.revision, /^[a-f0-9]{64}$/)
  assert.deepEqual(saved.data.policy, { version: 1 })
})

test('policy API creates a 0600 policy file and reports its CAS revision', async (t) => {
  const { origin, root } = await fixture(t)
  const saved = await postPolicy(origin, 'admin', { expectedRevision: null, policy: { version: 1 } })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.ok, true)
  assert.match(saved.data.revision, /^[a-f0-9]{64}$/)
  const raw = await readFile(join(root, 'dsh.capabilities.json'), 'utf8')
  assert.equal(saved.data.revision, sha256(raw))
  assert.deepEqual(JSON.parse(raw), { version: 1 })
  assert.equal((await stat(join(root, 'dsh.capabilities.json'))).mode & 0o777, 0o600)
  const listed = await call(origin, 'admin', '/api/capabilities/policy')
  assert.equal(listed.status, 200)
  assert.equal(listed.data.present, true)
  assert.equal(listed.data.revision, saved.data.revision)
  assert.deepEqual(listed.data.policy, { version: 1 })
  assert.equal(JSON.stringify(listed.data).includes(root), false)
  assert.equal(JSON.stringify(saved.data).includes(root), false)
  assert.deepEqual(Object.keys(listed.data).sort(), ['file', 'ok', 'policy', 'present', 'revision'])
})

test('policy API rejects invalid, oversized and corrupt policy requests without writing', async (t) => {
  const { origin, root, shop } = await fixture(t)
  const baseline = (await shop.view(who)).events.length
  const bodyCall = (payload, headers = {}) => call(origin, 'admin', '/api/capabilities/policy', {
    method: 'POST',
    headers: { origin, 'x-console-tenant': 'shop', ...headers },
    body: payload,
  })
  assert.deepEqual(await bodyCall(JSON.stringify({ expectedRevision: null, policy: { version: 1 } })), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })
  assert.deepEqual(await bodyCall('not json', { 'content-type': 'application/json' }), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })
  for (const payload of [
    [],
    'x',
    null,
    {},
    { expectedRevision: null },
    { policy: { version: 1 } },
    { expectedRevision: null, policy: { version: 1 }, extra: 1 },
    { expectedRevision: 'bogus', policy: { version: 1 } },
    { expectedRevision: '', policy: { version: 1 } },
    { expectedRevision: 'A'.repeat(64), policy: { version: 1 } },
    { expectedRevision: 1, policy: { version: 1 } },
    { expectedRevision: null, policy: { version: 2 } },
    { expectedRevision: null, policy: { version: 1, unknown: true } },
    { expectedRevision: null, policy: { version: 1, deny: 'x' } },
    { expectedRevision: null, policy: { version: 1, tenants: { shop: { allow: ['not a tool'] } } } },
    { expectedRevision: null, policy: { version: 1, approval: ['bad name'] } },
    { expectedRevision: null, policy: { version: 1, tenants: { ' ': {} } } },
  ]) {
    assert.deepEqual(await postPolicy(origin, 'admin', payload), {
      status: 400,
      data: { code: 'INVALID_INPUT' },
    }, 'payload ' + JSON.stringify(payload))
  }
  const oversized = JSON.stringify({ expectedRevision: null, policy: { version: 1 }, padding: 'x'.repeat(70 * 1024) })
  assert.equal(oversized.length > 64 * 1024, true)
  const oversizeCall = await call(origin, 'admin', '/api/capabilities/policy', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-console-tenant': 'shop' },
    body: oversized,
  })
  assert.ok([400, 413].includes(oversizeCall.status))
  assert.equal(oversizeCall.status, 400)
  assert.equal(oversizeCall.data.code, 'INVALID_INPUT')
  assert.equal(await readFile(join(root, 'dsh.capabilities.json')).catch(() => null), null)
  assert.equal((await call(origin, 'admin', '/api/capabilities/policy')).data.present, false)
  assert.equal((await shop.view(who)).events.length, baseline)

  const corrupt = await fixture(t, { policy: '{not json' })
  assert.deepEqual(await call(corrupt.origin, 'admin', '/api/capabilities/policy'), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })
  assert.deepEqual(await postPolicy(corrupt.origin, 'admin', { expectedRevision: null, policy: { version: 1 } }), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })
  assert.equal(await readFile(join(corrupt.root, 'dsh.capabilities.json'), 'utf8'), '{not json')
  assert.equal((await corrupt.shop.view(who)).events.filter((row) => row.action === 'capabilityPolicy').length, 0)

  const invalidShape = await fixture(t, { policy: JSON.stringify({ version: 1, deny: 'x' }) })
  assert.deepEqual(await call(invalidShape.origin, 'admin', '/api/capabilities/policy'), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })
  assert.deepEqual(await postPolicy(invalidShape.origin, 'admin', { expectedRevision: null, policy: { version: 1 } }), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })
})

test('policy API reads an existing policy and rejects stale CAS writes without overwriting', async (t) => {
  const policy = { version: 1, tenants: { shop: { allow: ['evaluate_expression'] } } }
  const raw = JSON.stringify(policy) + '\n'
  const present = await fixture(t, { policy: raw })
  const read = await call(present.origin, 'admin', '/api/capabilities/policy')
  assert.equal(read.status, 200)
  assert.equal(read.data.present, true)
  assert.equal(read.data.revision, sha256(raw))
  assert.deepEqual(read.data.policy, policy)

  const { origin, root, shop } = await fixture(t)
  const first = await postPolicy(origin, 'admin', {
    expectedRevision: null,
    policy: { version: 1, deny: ['global_blocked'] },
  })
  assert.equal(first.status, 200)
  assert.match(first.data.revision, /^[a-f0-9]{64}$/)
  const firstRaw = await readFile(join(root, 'dsh.capabilities.json'), 'utf8')
  assert.equal(first.data.revision, sha256(firstRaw))
  assert.deepEqual(JSON.parse(firstRaw), { version: 1, deny: ['global_blocked'] })

  // Creating again with a null revision conflicts and must not overwrite.
  assert.deepEqual(await postPolicy(origin, 'admin', {
    expectedRevision: null,
    policy: { version: 1, deny: ['stale'] },
  }), { status: 409, data: { code: 'REVISION_CONFLICT' } })
  assert.equal(await readFile(join(root, 'dsh.capabilities.json'), 'utf8'), firstRaw)
  assert.equal((await call(origin, 'admin', '/api/capabilities/policy')).data.revision, first.data.revision)

  const second = await postPolicy(origin, 'admin', {
    expectedRevision: first.data.revision,
    policy: { version: 1, deny: ['updated'], tenants: { shop: { allow: ['evaluate_expression'] } } },
  })
  assert.equal(second.status, 200)
  assert.notEqual(second.data.revision, first.data.revision)
  const secondRaw = await readFile(join(root, 'dsh.capabilities.json'), 'utf8')
  assert.equal(second.data.revision, sha256(secondRaw))
  assert.deepEqual(JSON.parse(secondRaw), second.data.policy)

  // Stale revision from before the second write conflicts; invalid policy with the
  // current revision is rejected; neither changes the file or appends audit events.
  assert.deepEqual(await postPolicy(origin, 'admin', {
    expectedRevision: first.data.revision,
    policy: { version: 1, deny: ['stale'] },
  }), { status: 409, data: { code: 'REVISION_CONFLICT' } })
  assert.deepEqual(await postPolicy(origin, 'admin', {
    expectedRevision: second.data.revision,
    policy: { version: 1, unknown: true },
  }), { status: 400, data: { code: 'INVALID_INPUT' } })
  assert.deepEqual(await postPolicy(origin, 'admin', {
    expectedRevision: 'f'.repeat(64),
    policy: { version: 1, deny: ['stale'] },
  }), { status: 409, data: { code: 'REVISION_CONFLICT' } })
  assert.equal(await readFile(join(root, 'dsh.capabilities.json'), 'utf8'), secondRaw)
  const events = (await shop.view(who)).events.filter((row) => row.action === 'capabilityPolicy')
  assert.equal(events.length, 2)
  assert.equal(events[0].capabilityPolicy.revision, second.data.revision)
  assert.equal(events[1].capabilityPolicy.revision, first.data.revision)
})

test('policy saves append bounded capabilityPolicy audit events without tool names or secrets', async (t) => {
  const policy = {
    version: 1,
    deny: ['global_blocked'],
    approval: ['approve_write', 'approve_other'],
    tenants: {
      north: { allow: ['north_tool'], deny: ['north_deny'] },
      shop: {
        allow: ['evaluate_expression', 'second_tool'],
        deny: ['shop_deny'],
        apps: {
          calc: { allow: ['basic_arithmetic'], deny: ['calc_deny'] },
          other: { allow: [] },
        },
      },
    },
  }
  const { origin, root, shop } = await fixture(t)
  const saved = await postPolicy(origin, 'admin', { expectedRevision: null, policy })
  assert.equal(saved.status, 200)
  const events = (await shop.view(who)).events.filter((row) => row.action === 'capabilityPolicy')
  assert.equal(events.length, 1)
  assert.deepEqual(events[0], {
    actor: 'admin',
    action: 'capabilityPolicy',
    target: 'policy',
    at: events[0].at,
    capabilityPolicy: {
      revision: saved.data.revision,
      tenants: ['north', 'shop'],
      approval: 2,
      allow: 4,
      deny: 4,
    },
  })
  assert.match(events[0].at, /^\d{4}-\d{2}-\d{2}T/)
  assert.deepEqual(Object.keys(events[0].capabilityPolicy).sort(), ['allow', 'approval', 'deny', 'revision', 'tenants'])
  assert.deepEqual(Object.keys(events[0]).sort(), ['action', 'actor', 'at', 'capabilityPolicy', 'target'])
  const text = JSON.stringify(events)
  for (const forbidden of [
    'global_blocked', 'approve_write', 'approve_other', 'north_tool', 'evaluate_expression',
    'basic_arithmetic', 'calc_deny', 'shop_deny', root,
  ]) assert.equal(text.includes(forbidden), false, 'audit leaked ' + forbidden)

  const state = await call(origin, 'admin', '/api/state')
  assert.equal(state.status, 200)
  assert.deepEqual(state.data.events[0], events[0])
})

test('policy audit failures do not fail the durable policy write', async (t) => {
  const base = memoryCheckpointStore()
  const { store, control } = flakyStore(base)
  const shop = await bootConsole(store, 'shop')
  const north = await bootConsole(store, 'north')
  const { origin, root } = await fixture(t, { store, shop, north })
  control.failAudit = true
  const first = await postPolicy(origin, 'admin', {
    expectedRevision: null,
    policy: { version: 1, deny: ['audited_later'] },
  })
  assert.equal(first.status, 200)
  assert.equal(first.data.ok, true)
  assert.match(first.data.revision, /^[a-f0-9]{64}$/)
  assert.deepEqual(JSON.parse(await readFile(join(root, 'dsh.capabilities.json'), 'utf8')), first.data.policy)
  assert.equal((await shop.view(who)).events.filter((row) => row.action === 'capabilityPolicy').length, 0)

  control.failAudit = false
  const second = await postPolicy(origin, 'admin', {
    expectedRevision: first.data.revision,
    policy: { version: 1, deny: ['audited'] },
  })
  assert.equal(second.status, 200)
  assert.equal(second.data.ok, true)
  const events = (await shop.view(who)).events.filter((row) => row.action === 'capabilityPolicy')
  assert.equal(events.length, 1)
  assert.equal(events[0].capabilityPolicy.revision, second.data.revision)
})

test('capability audit list filters, orders, limits and isolates tenants', async (t) => {
  const store = memoryCheckpointStore()
  const hook = await hookFixture(t)
  const env = { NOTIFY_WEBHOOK_URL: hook }
  const { origin, root, shop, north } = await fixture(t, {
    store,
    shop: await bootConsole(store, 'shop'),
    north: await bootConsole(store, 'north'),
    env,
    allowPrivateNotify: true,
    multi: true,
  })
  const notify = await postNotify(origin, 'admin', { app: 'shop-notify' }, { 'x-console-tenant': 'shop' })
  assert.equal(notify.status, 200)
  assert.equal(notify.data.ok, true)
  const shopPolicy = await postPolicy(origin, 'admin', {
    expectedRevision: null,
    policy: { version: 1, deny: ['shop_tool'] },
  }, { 'x-console-tenant': 'shop' })
  assert.equal(shopPolicy.status, 200)
  const northRead = await call(origin, 'north-admin', '/api/capabilities/policy')
  assert.equal(northRead.data.revision, shopPolicy.data.revision)
  const northPolicy = await postPolicy(origin, 'north-admin', {
    expectedRevision: northRead.data.revision,
    policy: { version: 1, deny: ['north_tool'] },
  }, { 'x-console-tenant': 'north' })
  assert.equal(northPolicy.status, 200)

  const shopAudit = await call(origin, 'admin', '/api/capabilities/audit')
  assert.equal(shopAudit.status, 200)
  assert.deepEqual(Object.keys(shopAudit.data).sort(), ['events', 'limit', 'ok'])
  assert.equal(shopAudit.data.limit, 50)
  assert.equal(shopAudit.data.events.length, 2)
  assert.deepEqual(shopAudit.data.events.map((event) => event.action), ['capabilityPolicy', 'capabilityNotify'])
  assert.equal(shopAudit.data.events[0].target, 'policy')
  assert.equal(shopAudit.data.events[0].actor, 'admin')
  assert.equal(shopAudit.data.events[0].capabilityPolicy.revision, shopPolicy.data.revision)
  assert.equal(shopAudit.data.events[1].target, 'shop-notify')
  assert.equal(shopAudit.data.events[1].requestId, notify.data.id)
  assert.equal(shopAudit.data.events[1].capabilityNotify.app, 'shop-notify')
  assert.deepEqual(Object.keys(shopAudit.data.events[1]).sort(), ['action', 'actor', 'at', 'capabilityNotify', 'requestId', 'target'])
  assert.deepEqual(Object.keys(shopAudit.data.events[0]).sort(), ['action', 'actor', 'at', 'capabilityPolicy', 'target'])
  const text = JSON.stringify(shopAudit.data)
  for (const forbidden of ['shop_tool', 'north_tool', '127.0.0.1', root])
    assert.equal(text.includes(forbidden), false, 'audit leaked ' + forbidden)

  const northAudit = await call(origin, 'north-admin', '/api/capabilities/audit')
  assert.equal(northAudit.status, 200)
  assert.equal(northAudit.data.events.length, 1)
  assert.equal(northAudit.data.events[0].capabilityPolicy.revision, northPolicy.data.revision)
  assert.equal(northAudit.data.events.some((event) => event.requestId === notify.data.id), false)

  for (const limit of [1, 2, 100]) {
    const limited = await call(origin, 'admin', '/api/capabilities/audit?limit=' + limit)
    assert.equal(limited.status, 200)
    assert.equal(limited.data.limit, limit)
    assert.equal(limited.data.events.length, Math.min(limit, 2))
  }
  for (const query of [
    '?limit=0', '?limit=101', '?limit=-1', '?limit=abc', '?limit=1.5', '?limit=01', '?limit=',
    '?limit=1&limit=2', '?x=1', '?limit=1&x=1',
  ]) {
    assert.deepEqual(await call(origin, 'admin', '/api/capabilities/audit' + query), {
      status: 400,
      data: { code: 'INVALID_INPUT' },
    }, query)
  }
  assert.deepEqual(await call(origin, null, '/api/capabilities/audit'), { status: 401, data: { code: 'DENIED' } })
  assert.deepEqual(await call(origin, 'reviewer', '/api/capabilities/audit'), { status: 403, data: { code: 'DENIED' } })
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/audit', {
    headers: { origin: 'https://elsewhere.example.org' },
  }), { status: 403, data: { code: 'DENIED' } })
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/audit/unknown'), {
    status: 404,
    data: { code: 'NOT_FOUND' },
  })
})

test('capabilities panel asset includes the policy editor and audit view', async (t) => {
  const { origin } = await fixture(t)
  const response = await fetch(origin + '/app.js', { signal: AbortSignal.timeout(5000) })
  assert.equal(response.status, 200)
  const source = await response.text()
  for (const text of [
    "capabilities: ['Capabilities', capabilities]",
    'Send test notification',
    'Policy editor',
    'Save policy',
    '/api/capabilities/policy',
    '/api/capabilities/audit?limit=50',
    'Capability audit',
    'expectedRevision',
    'REVISION_CONFLICT',
    'Capability policy saved.',
    'textarea',
    'originalName',
  ]) assert.ok(source.includes(text), 'missing ' + text)
  assert.equal(source.includes('innerHTML'), false)
})
