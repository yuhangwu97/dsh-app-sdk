import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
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
  ['north-admin', { tenant: 'north', user: 'admin' }],
])
const authenticate = (token) => sessions.get(token) ?? null
const historyKey = (tenant) => 'studio.capabilities.notifications.v1.' +
  createHash('sha256').update(JSON.stringify([tenant])).digest('hex')

async function bootConsole(store, tenant) {
  const instance = createEnterpriseConsole({ tenant, store })
  await instance.bootstrap({ members, apps: [] })
  return instance
}

function flakyStore(base) {
  const control = { failHistory: false, failAudit: false }
  const store = {
    ...base,
    read(key) {
      if (control.failHistory && key.startsWith('studio.capabilities.notifications.v1.'))
        throw Error('store unavailable')
      return base.read(key)
    },
    compareAndSwap(key, expected, next) {
      if (control.failHistory && key.startsWith('studio.capabilities.notifications.v1.'))
        throw Error('store unavailable')
      if (control.failAudit && key.startsWith('console.v1.'))
        throw Error('store unavailable')
      return base.compareAndSwap(key, expected, next)
    },
  }
  return { store, control }
}

async function fixture(t, { store, shop, north, env = {}, allowPrivateNotify = false, multi = false } = {}) {
  const state = store ?? memoryCheckpointStore()
  const dir = await mkdtemp(join(tmpdir(), 'studio-capabilities-persist-'))
  const server = createServer()
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await rm(dir, { recursive: true, force: true })
  })
  const shopConsole = shop ?? await bootConsole(state, 'shop')
  const northConsole = north ?? await bootConsole(state, 'north')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const options = { origin, authenticate, capabilities: { root: dir, env, allowPrivateNotify } }
  server.on('request', multi
    ? createMultiTenantConsoleHandler({
        ...options,
        tenants: [{ console: shopConsole, name: 'Shop' }, { console: northConsole, name: 'North' }],
      })
    : createConsoleHandler({ ...options, console: shopConsole }))
  return { origin, store: state, shop: shopConsole, north: northConsole }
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

const postTest = (origin, token, payload = {}, headers = {}) => call(
  origin, token, '/api/capabilities/notifications/test', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-console-tenant': 'shop', ...headers },
    body: JSON.stringify(payload),
  },
)

async function hookFixture(t, { status = 200 } = {}) {
  const requests = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      requests.push({ url: req.url, headers: req.headers, raw })
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: status === 200 }))
    })
  })
  t.after(() => { server.close(); server.closeAllConnections() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { base: 'http://127.0.0.1:' + server.address().port, requests }
}

const noLeak = (value, ...secrets) => {
  const text = JSON.stringify(value)
  for (const secret of secrets) assert.equal(text.includes(secret), false, 'leaked ' + secret)
}

test('notification history persists across handler instances for the same store', async (t) => {
  const store = memoryCheckpointStore()
  const north = await bootConsole(store, 'north')
  const hook = await hookFixture(t)
  const secret = 'p'.repeat(64)
  const url = hook.base + '/hook?token=persist-token'
  const env = { NOTIFY_WEBHOOK_URL: url, NOTIFY_WEBHOOK_SECRET: secret }
  const first = await fixture(t, { store, shop: await bootConsole(store, 'shop'), north, env, allowPrivateNotify: true })
  const sent = await postTest(first.origin, 'admin', { app: 'persist-1' })
  assert.equal(sent.status, 200)
  assert.equal(sent.data.ok, true)
  assert.deepEqual((await call(first.origin, 'admin', '/api/capabilities/notifications')).data.recent, [sent.data])
  const raw = JSON.parse(await store.read(historyKey('shop')))
  assert.deepEqual(raw, [sent.data])
  assert.equal(await store.read(historyKey('north')), null)
  noLeak(raw, url, secret, 'persist-token', '127.0.0.1')

  // A fresh console and handler sharing only the CheckpointStore must see the
  // persisted entry even though their in-memory fallback is empty.
  const restarted = await fixture(t, {
    store,
    shop: createEnterpriseConsole({ tenant: 'shop', store }),
    north,
    env,
    allowPrivateNotify: true,
  })
  assert.deepEqual((await call(restarted.origin, 'admin', '/api/capabilities/notifications')).data.recent, [sent.data])
  const second = await postTest(restarted.origin, 'admin', { app: 'persist-2' })
  assert.equal(second.status, 200)
  assert.equal(second.data.ok, true)
  const expected = [second.data, sent.data]
  assert.deepEqual((await call(first.origin, 'admin', '/api/capabilities/notifications')).data.recent, expected)
  assert.deepEqual((await call(restarted.origin, 'admin', '/api/capabilities/notifications')).data.recent, expected)
  assert.deepEqual(JSON.parse(await store.read(historyKey('shop'))), expected)
  assert.deepEqual(Object.keys(sent.data).sort(), ['app', 'at', 'id', 'ok', 'results', 'type'])
  assert.deepEqual(Object.keys(sent.data.results[0]).sort(), ['attempts', 'channel', 'kind', 'ok', 'status'])

  const third = await fixture(t, {
    store,
    shop: createEnterpriseConsole({ tenant: 'shop', store }),
    north,
    env,
    allowPrivateNotify: true,
  })
  assert.deepEqual((await call(third.origin, 'admin', '/api/capabilities/notifications')).data.recent, expected)
})

test('store-backed history keeps the newest 20 results per tenant', async (t) => {
  const store = memoryCheckpointStore()
  const hook = await hookFixture(t)
  const env = { NOTIFY_WEBHOOK_URL: hook.base + '/hook' }
  const first = await fixture(t, {
    store,
    shop: await bootConsole(store, 'shop'),
    north: await bootConsole(store, 'north'),
    env,
    allowPrivateNotify: true,
  })
  for (let index = 0; index < 21; index++) {
    const sent = await postTest(first.origin, 'admin', { app: 'cap-' + index })
    assert.equal(sent.status, 200)
    assert.equal(sent.data.ok, true)
  }
  const list = await call(first.origin, 'admin', '/api/capabilities/notifications')
  assert.equal(list.data.recent.length, 20)
  assert.equal(list.data.recent[0].app, 'cap-20')
  assert.equal(list.data.recent[19].app, 'cap-1')
  assert.equal(list.data.recent.some((entry) => entry.app === 'cap-0'), false)
  const stored = JSON.parse(await store.read(historyKey('shop')))
  assert.equal(stored.length, 20)
  assert.deepEqual(stored, list.data.recent)

  const restarted = await fixture(t, {
    store,
    shop: createEnterpriseConsole({ tenant: 'shop', store }),
    north: createEnterpriseConsole({ tenant: 'north', store }),
    env,
    allowPrivateNotify: true,
  })
  const after = await call(restarted.origin, 'admin', '/api/capabilities/notifications')
  assert.equal(after.data.recent.length, 20)
  assert.equal(after.data.recent[0].app, 'cap-20')
  assert.equal(after.data.recent[19].app, 'cap-1')
})

test('store-backed history is isolated per tenant across handler instances', async (t) => {
  const store = memoryCheckpointStore()
  const hook = await hookFixture(t)
  const env = { NOTIFY_WEBHOOK_URL: hook.base + '/hook' }
  const multi = await fixture(t, {
    store,
    shop: await bootConsole(store, 'shop'),
    north: await bootConsole(store, 'north'),
    env,
    allowPrivateNotify: true,
    multi: true,
  })
  const shopSent = await postTest(multi.origin, 'admin', { app: 'shop-only' }, { 'x-console-tenant': 'shop' })
  const northSent = await postTest(multi.origin, 'north-admin', { app: 'north-only' }, { 'x-console-tenant': 'north' })
  assert.equal(shopSent.status, 200)
  assert.equal(northSent.status, 200)
  assert.notEqual(historyKey('shop'), historyKey('north'))
  const shopRaw = JSON.parse(await store.read(historyKey('shop')))
  const northRaw = JSON.parse(await store.read(historyKey('north')))
  assert.deepEqual(shopRaw, [shopSent.data])
  assert.deepEqual(northRaw, [northSent.data])
  assert.deepEqual((await call(multi.origin, 'admin', '/api/capabilities/notifications')).data.recent, [shopSent.data])
  assert.deepEqual((await call(multi.origin, 'north-admin', '/api/capabilities/notifications')).data.recent, [northSent.data])

  const restarted = await fixture(t, {
    store,
    shop: createEnterpriseConsole({ tenant: 'shop', store }),
    north: createEnterpriseConsole({ tenant: 'north', store }),
    env,
    allowPrivateNotify: true,
    multi: true,
  })
  assert.deepEqual((await call(restarted.origin, 'admin', '/api/capabilities/notifications')).data.recent, [shopSent.data])
  assert.deepEqual((await call(restarted.origin, 'north-admin', '/api/capabilities/notifications')).data.recent, [northSent.data])
})

test('notification tests append bounded capabilityNotify audit events without URLs or secrets', async (t) => {
  const store = memoryCheckpointStore()
  const hook = await hookFixture(t)
  const secret = 'a'.repeat(64)
  const url = hook.base + '/hook?token=audit-token'
  const env = { NOTIFY_WEBHOOK_URL: url, NOTIFY_WEBHOOK_SECRET: secret }
  const console = await bootConsole(store, 'shop')
  const north = await bootConsole(store, 'north')
  const { origin } = await fixture(t, { store, shop: console, north, env, allowPrivateNotify: true })
  const who = { tenant: 'shop', user: 'admin' }
  const baseline = (await console.view(who)).events.length
  assert.equal((await call(origin, 'admin', '/api/capabilities')).status, 200)
  assert.equal((await call(origin, 'admin', '/api/capabilities/notifications')).status, 200)
  assert.equal((await console.view(who)).events.length, baseline, 'GET reads must not append audit events')

  const scoped = await postTest(origin, 'admin', { app: 'returns' })
  assert.equal(scoped.status, 200)
  assert.equal(scoped.data.ok, true)
  const plain = await postTest(origin, 'admin', {})
  assert.equal(plain.status, 200)
  const spaced = await postTest(origin, 'admin', { app: 'my app' })
  assert.equal(spaced.status, 200)
  assert.equal(spaced.data.app, 'my app')

  const view = await console.view(who)
  assert.equal(view.events.length, baseline + 3)
  const events = view.events.filter((row) => row.action === 'capabilityNotify')
  assert.equal(events.length, 3)
  assert.deepEqual(events[0], {
    actor: 'admin',
    action: 'capabilityNotify',
    target: 'notifications',
    at: events[0].at,
    requestId: spaced.data.id,
    capabilityNotify: {
      ok: true,
      app: 'my app',
      channels: ['webhook'],
      failed: 0,
      results: [{ channel: 'webhook', kind: 'webhook', ok: true, status: 200, attempts: 1 }],
    },
  })
  assert.match(events[0].at, /^\d{4}-\d{2}-\d{2}T/)
  assert.deepEqual(events[1], {
    actor: 'admin',
    action: 'capabilityNotify',
    target: 'notifications',
    at: events[1].at,
    requestId: plain.data.id,
    capabilityNotify: {
      ok: true,
      channels: ['webhook'],
      failed: 0,
      results: [{ channel: 'webhook', kind: 'webhook', ok: true, status: 200, attempts: 1 }],
    },
  })
  assert.equal('app' in events[1].capabilityNotify, false)
  assert.deepEqual(events[2], {
    actor: 'admin',
    action: 'capabilityNotify',
    target: 'returns',
    at: events[2].at,
    requestId: scoped.data.id,
    capabilityNotify: {
      ok: true,
      app: 'returns',
      channels: ['webhook'],
      failed: 0,
      results: [{ channel: 'webhook', kind: 'webhook', ok: true, status: 200, attempts: 1 }],
    },
  })
  assert.equal('subject' in events[0], false)
  assert.equal('text' in events[0], false)

  const state = await call(origin, 'admin', '/api/state')
  assert.equal(state.status, 200)
  assert.deepEqual(state.data.events.slice(0, 3), events)
  noLeak(view, url, secret, 'audit-token', '127.0.0.1')
  noLeak(state.data.events, url, secret, 'audit-token', '127.0.0.1')
})

test('failed per-channel notification tests are audited and refused requests are not', async (t) => {
  const failing = await hookFixture(t, { status: 500 })
  const secret = 'f'.repeat(64)
  const url = failing.base + '/fail?token=fail-token'
  const store = memoryCheckpointStore()
  const console = await bootConsole(store, 'shop')
  const north = await bootConsole(store, 'north')
  const { origin } = await fixture(t, {
    store,
    shop: console,
    north,
    env: { NOTIFY_WEBHOOK_URL: url, NOTIFY_WEBHOOK_SECRET: secret },
    allowPrivateNotify: true,
  })
  const who = { tenant: 'shop', user: 'admin' }
  const baseline = (await console.view(who)).events.length
  const failed = await postTest(origin, 'admin', { app: 'returns' })
  assert.equal(failed.status, 200)
  assert.equal(failed.data.ok, false)
  const events = (await console.view(who)).events.filter((row) => row.action === 'capabilityNotify')
  assert.equal(events.length, 1)
  assert.deepEqual(events[0].capabilityNotify, {
    ok: false,
    app: 'returns',
    channels: ['webhook'],
    failed: 1,
    results: [{ channel: 'webhook', kind: 'webhook', ok: false, status: 500, error: 'TOOL_FAILED', attempts: 1 }],
    code: 'TOOL_FAILED',
  })
  assert.equal(events[0].actor, 'admin')
  assert.equal(events[0].requestId, failed.data.id)
  assert.equal((await console.view(who)).events.length, baseline + 1)
  noLeak(events, url, secret, 'fail-token', '127.0.0.1')

  // No channel configured, SSRF-blocked loopback and invalid channel config are
  // refused before any send: no audit event and no history entry.
  const emptyStore = memoryCheckpointStore()
  const empty = await fixture(t, {
    store: emptyStore,
    shop: await bootConsole(emptyStore, 'shop'),
    north: await bootConsole(emptyStore, 'north'),
  })
  const emptyConsole = empty.shop
  const before = (await emptyConsole.view(who)).events.length
  assert.deepEqual(await postTest(empty.origin, 'admin', {}), { status: 503, data: { code: 'NOT_CONFIGURED' } })
  assert.equal((await emptyConsole.view(who)).events.length, before)
  assert.deepEqual((await call(empty.origin, 'admin', '/api/capabilities/notifications')).data.recent, [])

  const blockedStore = memoryCheckpointStore()
  const blocked = await fixture(t, {
    store: blockedStore,
    shop: await bootConsole(blockedStore, 'shop'),
    north: await bootConsole(blockedStore, 'north'),
    env: { NOTIFY_WEBHOOK_URL: 'http://127.0.0.1:9/hook' },
  })
  assert.deepEqual(await postTest(blocked.origin, 'admin', {}), { status: 403, data: { code: 'DENIED' } })
  assert.equal((await blocked.shop.view(who)).events.filter((row) => row.action === 'capabilityNotify').length, 0)
  assert.deepEqual((await call(blocked.origin, 'admin', '/api/capabilities/notifications')).data.recent, [])

  const invalidStore = memoryCheckpointStore()
  const invalid = await fixture(t, {
    store: invalidStore,
    shop: await bootConsole(invalidStore, 'shop'),
    north: await bootConsole(invalidStore, 'north'),
    env: { FEISHU_WEBHOOK_URL: 'https://example.com/open-apis/bot/v2/hook/abc' },
  })
  assert.deepEqual(await postTest(invalid.origin, 'admin', {}), { status: 400, data: { code: 'INVALID_INPUT' } })
  assert.equal((await invalid.shop.view(who)).events.filter((row) => row.action === 'capabilityNotify').length, 0)
  assert.deepEqual((await call(invalid.origin, 'admin', '/api/capabilities/notifications')).data.recent, [])
})

test('audit and history store failures keep the notification response successful with in-memory fallback', async (t) => {
  const base = memoryCheckpointStore()
  const { store, control } = flakyStore(base)
  const hook = await hookFixture(t)
  const env = { NOTIFY_WEBHOOK_URL: hook.base + '/hook' }
  const console = await bootConsole(store, 'shop')
  const north = await bootConsole(store, 'north')
  const { origin } = await fixture(t, { store, shop: console, north, env, allowPrivateNotify: true })
  const who = { tenant: 'shop', user: 'admin' }

  // Audit store failure must not fail the response; history still persists.
  control.failAudit = true
  const auditFailed = await postTest(origin, 'admin', { app: 'audit-fail' })
  assert.equal(auditFailed.status, 200)
  assert.equal(auditFailed.data.ok, true)
  assert.equal((await console.view(who)).events.filter((row) => row.action === 'capabilityNotify').length, 0)
  assert.deepEqual(JSON.parse(await base.read(historyKey('shop'))), [auditFailed.data])

  control.failAudit = false
  const auditOk = await postTest(origin, 'admin', { app: 'audit-ok' })
  assert.equal(auditOk.status, 200)
  const audited = (await console.view(who)).events.filter((row) => row.action === 'capabilityNotify')
  assert.equal(audited.length, 1)
  assert.equal(audited[0].capabilityNotify.app, 'audit-ok')

  // History store failure must not fail the response; a failed write leaves the
  // entry in the in-memory fallback and it is merged ahead of stored history.
  control.failHistory = true
  const historyFailed = await postTest(origin, 'admin', { app: 'history-fail' })
  assert.equal(historyFailed.status, 200)
  assert.equal(historyFailed.data.ok, true)
  assert.deepEqual((await call(origin, 'admin', '/api/capabilities/notifications')).data.recent.map((entry) => entry.app), [
    'history-fail', 'audit-ok', 'audit-fail',
  ])
  assert.equal(JSON.parse(await base.read(historyKey('shop'))).length, 2)

  control.failHistory = false
  const merged = await call(origin, 'admin', '/api/capabilities/notifications')
  assert.equal(merged.status, 200)
  assert.deepEqual(merged.data.recent.map((entry) => entry.app), ['history-fail', 'audit-ok', 'audit-fail'])
  assert.deepEqual(merged.data.recent.slice(1), JSON.parse(await base.read(historyKey('shop'))))

  // A fresh handler without the unsaved in-memory entry can only serve what the
  // store durably holds; the failed history write was never persisted.
  const restarted = await fixture(t, {
    store: base,
    shop: createEnterpriseConsole({ tenant: 'shop', store: base }),
    north: createEnterpriseConsole({ tenant: 'north', store: base }),
    env,
    allowPrivateNotify: true,
  })
  assert.deepEqual((await call(restarted.origin, 'admin', '/api/capabilities/notifications')).data.recent.map((entry) => entry.app), [
    'audit-ok', 'audit-fail',
  ])
})
