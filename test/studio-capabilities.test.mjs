import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { verifyNotifySignature } from '../dist/capabilities/index.js'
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
const pluginsExample = readFileSync(resolve('examples/plugins.json'), 'utf8')

async function fixture(t, { policy, plugins, env = {}, allowPrivateNotify = false, multi = false, linkModules = false, dshPlugins } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-capabilities-'))
  const server = createServer()
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await unlink(join(dir, 'node_modules')).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  })
  if (policy !== undefined)
    await writeFile(join(dir, 'dsh.capabilities.json'), typeof policy === 'string' ? policy : JSON.stringify(policy))
  if (plugins !== undefined)
    await writeFile(join(dir, 'plugins.json'), typeof plugins === 'string' ? plugins : JSON.stringify(plugins))
  if (linkModules) await symlink(resolve('node_modules'), join(dir, 'node_modules'), 'dir')
  const store = memoryCheckpointStore()
  const boot = async (tenant) => {
    const instance = createEnterpriseConsole({ tenant, store })
    await instance.bootstrap({ members, apps: [] })
    return instance
  }
  const shop = await boot('shop')
  const north = await boot('north')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const options = { origin, authenticate, capabilities: { root: dir, env, allowPrivateNotify, ...(dshPlugins !== undefined && { dshPlugins }) } }
  server.on('request', multi
    ? createMultiTenantConsoleHandler({
        ...options,
        tenants: [{ console: shop, name: 'Shop' }, { console: north, name: 'North' }],
      })
    : createConsoleHandler({ ...options, console: shop }))
  return { origin, dir }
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
      requests.push({ url: req.url, method: req.method, headers: req.headers, raw })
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
  for (const secret of secrets) assert.equal(text.includes(secret), false, 'response leaked ' + secret)
}

test('capabilities API requires an admin session and rejects invalid query and body input', async (t) => {
  const { origin } = await fixture(t)
  assert.deepEqual(await call(origin, null, '/api/capabilities'), { status: 401, data: { code: 'DENIED' } })
  assert.deepEqual(await call(origin, 'unknown', '/api/capabilities'), { status: 401, data: { code: 'DENIED' } })
  for (const token of ['reviewer', 'employee']) {
    assert.deepEqual(await call(origin, token, '/api/capabilities'), { status: 403, data: { code: 'DENIED' } })
    assert.deepEqual(await call(origin, token, '/api/capabilities/notifications'), { status: 403, data: { code: 'DENIED' } })
    assert.deepEqual(await postTest(origin, token, {}), { status: 403, data: { code: 'DENIED' } })
  }
  const denied = { status: 403, data: { code: 'DENIED' } }
  assert.deepEqual(
    await call(origin, 'admin', '/api/capabilities', { headers: { origin: 'https://elsewhere.example.org' } }),
    denied,
  )
  assert.deepEqual(
    await call(origin, 'admin', '/api/capabilities', { headers: { 'sec-fetch-site': 'cross-site' } }),
    denied,
  )
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities?app='), { status: 400, data: { code: 'INVALID_INPUT' } })
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities?app=a&app=b'), { status: 400, data: { code: 'INVALID_INPUT' } })
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities?tenant=shop'), { status: 400, data: { code: 'INVALID_INPUT' } })
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities?app=' + 'x'.repeat(129)), { status: 400, data: { code: 'INVALID_INPUT' } })
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/notifications?x=1'), { status: 400, data: { code: 'INVALID_INPUT' } })
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/unknown'), { status: 404, data: { code: 'NOT_FOUND' } })

  const body = (payload, headers = {}) => call(origin, 'admin', '/api/capabilities/notifications/test', {
    method: 'POST',
    headers: { origin, 'x-console-tenant': 'shop', ...headers },
    body: payload,
  })
  assert.deepEqual(await postTest(origin, 'admin', {}, { origin: 'https://elsewhere.example.org' }), denied)
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/notifications/test', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: '{}',
  }), denied)
  assert.deepEqual(await body(JSON.stringify({})), { status: 400, data: { code: 'INVALID_INPUT' } })
  assert.deepEqual(await body('not json', { 'content-type': 'application/json' }), { status: 400, data: { code: 'INVALID_INPUT' } })
  for (const payload of [{ foo: 1 }, { app: '' }, { app: '   ' }, { app: 'x'.repeat(129) }, [], 'x'])
    assert.deepEqual(await postTest(origin, 'admin', payload), { status: 400, data: { code: 'INVALID_INPUT' } })
  assert.deepEqual(
    await postTest(origin, 'admin', {}, { origin: 'https://elsewhere.example.org' }),
    denied,
  )
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities/notifications/test?x=1', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-console-tenant': 'shop' },
    body: '{}',
  }), { status: 400, data: { code: 'INVALID_INPUT' } })
})

test('capabilities list native web tools and enforce tenant and app policy allow state', async (t) => {
  const policy = {
    version: 1,
    tenants: {
      shop: { deny: ['web_fetch'], apps: { strict: { deny: ['web_search'] } } },
      north: {},
    },
  }
  const { origin } = await fixture(t, { policy, multi: true })
  const shop = await call(origin, 'admin', '/api/capabilities')
  assert.equal(shop.status, 200)
  assert.equal(shop.data.ok, true)
  assert.equal(shop.data.tenant, 'shop')
  assert.equal(shop.data.app, null)
  assert.deepEqual(shop.data.manifest, { file: 'plugins.json', present: false })
  assert.deepEqual(shop.data.policy, { file: 'dsh.capabilities.json', present: true, version: 1 })
  assert.equal(shop.data.truncated, false)
  assert.deepEqual(shop.data.counts, { providers: 1, tools: 2, allowed: 1, blocked: 0 })
  assert.equal(shop.data.providers.length, 1)
  const provider = shop.data.providers[0]
  assert.equal(provider.id, 'web')
  assert.equal(provider.source, 'native')
  assert.equal(provider.health.state, 'ready')
  assert.deepEqual(provider.tools.map((tool) => [tool.name, tool.readOnly, tool.allowed]), [
    ['web_search', true, true],
    ['web_fetch', true, false],
  ])
  assert.ok(provider.tools.every((tool) => typeof tool.description === 'string' && tool.description.length > 0))
  assert.equal('inputSchema' in provider.tools[0], false)

  const strict = await call(origin, 'admin', '/api/capabilities?app=strict')
  assert.equal(strict.status, 200)
  assert.equal(strict.data.app, 'strict')
  assert.deepEqual(strict.data.tools.map((tool) => [tool.name, tool.allowed]), [
    ['web_search', false],
    ['web_fetch', false],
  ])
  assert.deepEqual(strict.data.counts, { providers: 1, tools: 2, allowed: 0, blocked: 0 })

  const north = await call(origin, 'north-admin', '/api/capabilities')
  assert.equal(north.status, 200)
  assert.equal(north.data.tenant, 'north')
  assert.deepEqual(north.data.tools.map((tool) => [tool.name, tool.allowed]), [
    ['web_search', true],
    ['web_fetch', true],
  ])
  const northStrict = await call(origin, 'north-admin', '/api/capabilities?app=strict')
  assert.deepEqual(northStrict.data.tools.map((tool) => [tool.name, tool.allowed]), [
    ['web_search', true],
    ['web_fetch', true],
  ])
})

test('capabilities reject an invalid policy file without exposing capabilities', async (t) => {
  const { origin } = await fixture(t, { policy: '{not json' })
  assert.deepEqual(await call(origin, 'admin', '/api/capabilities'), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })
  const invalid = await fixture(t, {
    policy: { version: 1, tenants: { shop: { allow: ['NOT A TOOL'] } } },
  })
  assert.deepEqual(await call(invalid.origin, 'admin', '/api/capabilities'), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })
})

test('capabilities adopt DSH plugin tools under tenant and app allowlists', async (t) => {
  const policy = {
    version: 1,
    tenants: {
      shop: { allow: ['evaluate_expression'], apps: { calc: { allow: ['basic_arithmetic'] } } },
      north: {},
    },
  }
  const { origin, dir } = await fixture(t, { policy, plugins: pluginsExample, linkModules: true, dshPlugins: { readOnlyPlugins: ['calculator'] } })
  const result = await call(origin, 'admin', '/api/capabilities')
  assert.equal(result.status, 200)
  assert.equal(result.data.manifest.present, true)
  assert.equal(result.data.providers.length, 2)
  const dsh = result.data.providers.find((provider) => provider.source === 'dsh-plugin')
  assert.ok(dsh, 'missing DSH plugin provider')
  assert.equal(dsh.health.state, 'ready')
  assert.match(dsh.version, /^\d+\.\d+\.\d+/)
  const tools = new Map(result.data.tools.map((tool) => [tool.name, tool]))
  assert.equal(tools.get('web_search').allowed, true)
  assert.equal(tools.get('evaluate_expression').allowed, true)
  assert.equal(tools.get('evaluate_expression').readOnly, false)
  assert.equal(tools.get('basic_arithmetic').allowed, false)
  assert.equal(result.data.counts.tools, 6)
  assert.equal(result.data.counts.allowed, 3)
  assert.equal(JSON.stringify(result.data).includes(dir), false)
  assert.ok(JSON.stringify(result.data).length < 20000)

  const scoped = await call(origin, 'admin', '/api/capabilities?app=calc')
  const scopedTools = new Map(scoped.data.tools.map((tool) => [tool.name, tool]))
  assert.equal(scopedTools.get('evaluate_expression').allowed, false)
  assert.equal(scopedTools.get('basic_arithmetic').allowed, true)
  assert.equal(scopedTools.get('web_search').allowed, true)
})

test('capabilities degrade to the native web pack when DSH or its manifest is unavailable', async (t) => {
  const webOnly = await fixture(t)
  const direct = await call(webOnly.origin, 'admin', '/api/capabilities')
  assert.deepEqual(direct.data.providers.map((provider) => [provider.id, provider.health.state]), [['web', 'ready']])
  assert.equal(direct.data.manifest.present, false)
  assert.deepEqual(direct.data.counts, { providers: 1, tools: 2, allowed: 2, blocked: 0 })

  const broken = await fixture(t, { plugins: '{not json' })
  const degraded = await call(broken.origin, 'admin', '/api/capabilities')
  assert.equal(degraded.status, 200)
  assert.deepEqual(degraded.data.providers.map((provider) => [provider.id, provider.health.state]), [
    ['web', 'ready'],
    ['dsh-plugins', 'unavailable'],
  ])
  assert.equal(degraded.data.providers[1].health.code, 'DSH_UNAVAILABLE')
  assert.deepEqual(degraded.data.tools.map((tool) => [tool.name, tool.allowed]), [
    ['web_search', true],
    ['web_fetch', true],
  ])
  assert.deepEqual(degraded.data.counts, { providers: 2, tools: 2, allowed: 2, blocked: 0 })

  // Simulate a machine without the optional @deepseek-ai packages by hiding them
  // from module resolution in a child process, with a valid plugins.json present.
  const dir = await mkdtemp(join(tmpdir(), 'studio-capabilities-dsh-'))
  t.after(async () => {
    await unlink(join(dir, 'node_modules')).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  })
  await writeFile(join(dir, 'plugins.json'), pluginsExample)
  await symlink(resolve('node_modules'), join(dir, 'node_modules'), 'dir')
  const hook = join(dir, 'hide-dsh.cjs')
  await writeFile(hook, `const Module = require('node:module')
const original = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (typeof request === 'string' && request.startsWith('@deepseek-ai/')) {
    const error = new Error("Cannot find module '" + request + "'")
    error.code = 'MODULE_NOT_FOUND'
    throw error
  }
  return original.call(this, request, ...args)
}
`)
  const script = join(dir, 'probe.mjs')
  await writeFile(script, `import { createCapabilitiesService } from ${JSON.stringify(
    pathToFileURL(resolve('studio/dist/console/capabilities.js')).href)} 
const service = createCapabilitiesService({ root: ${JSON.stringify(dir)} })
const view = await service.view({ tenant: 'shop', user: 'admin' })
console.log(JSON.stringify(view))
`)
  const child = spawnSync(process.execPath, ['-r', hook, script], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(child.status, 0, child.stderr)
  const absent = JSON.parse(child.stdout.trim().split('\n').pop())
  assert.deepEqual(absent.providers.map((provider) => [provider.id, provider.health.state]), [
    ['web', 'ready'],
    ['dsh-plugins', 'unavailable'],
  ])
  assert.deepEqual(absent.tools.map((tool) => [tool.name, tool.allowed]), [
    ['web_search', true],
    ['web_fetch', true],
  ])
  assert.deepEqual(absent.counts, { providers: 2, tools: 2, allowed: 2, blocked: 0 })
})

test('notifications list configured channel labels and test sends require configured channels', async (t) => {
  const { origin } = await fixture(t)
  const list = await call(origin, 'admin', '/api/capabilities/notifications')
  assert.equal(list.status, 200)
  assert.equal(list.data.ok, true)
  assert.equal(list.data.tenant, 'shop')
  assert.equal(list.data.configured, false)
  assert.deepEqual(list.data.channels, [])
  assert.deepEqual(list.data.recent, [])
  assert.equal(list.data.retention, 20)
  assert.equal(list.data.env.webhookUrl, 'NOTIFY_WEBHOOK_URL')
  assert.equal(list.data.env.feishuWebhookUrl, 'FEISHU_WEBHOOK_URL')
  assert.deepEqual(await postTest(origin, 'admin', {}), {
    status: 503,
    data: { code: 'NOT_CONFIGURED' },
  })
  assert.deepEqual((await call(origin, 'admin', '/api/capabilities/notifications')).data.recent, [])
})

test('notification test sends a signed system event to a loopback webhook only when allowed', async (t) => {
  const hook = await hookFixture(t)
  const secret = 's'.repeat(64)
  const url = hook.base + '/hook?token=url-token'
  const { origin } = await fixture(t, {
    env: { NOTIFY_WEBHOOK_URL: url, NOTIFY_WEBHOOK_SECRET: secret },
    allowPrivateNotify: true,
  })
  const list = await call(origin, 'admin', '/api/capabilities/notifications')
  assert.equal(list.data.configured, true)
  assert.deepEqual(list.data.channels, [{ kind: 'webhook', name: 'webhook' }])
  assert.deepEqual(list.data.recent, [])
  noLeak(list.data, url, secret, 'url-token', '127.0.0.1')

  const sent = await postTest(origin, 'admin', {})
  assert.equal(sent.status, 200)
  assert.equal(sent.data.ok, true)
  assert.equal(sent.data.type, 'system')
  assert.match(sent.data.id, /^[A-Za-z0-9._:-]+$/)
  assert.deepEqual(sent.data.results, [
    { channel: 'webhook', kind: 'webhook', ok: true, status: 200, attempts: 1 },
  ])
  noLeak(sent.data, url, secret, 'url-token', '127.0.0.1')
  assert.equal(hook.requests.length, 1)
  const request = hook.requests[0]
  assert.equal(request.url, '/hook?token=url-token')
  assert.equal(request.method, 'POST')
  assert.equal(verifyNotifySignature(request.headers, request.raw, secret), true)
  const payload = JSON.parse(request.raw)
  const event = payload.event
  assert.equal(payload.id, sent.data.id)
  assert.equal(event.type, 'system')
  assert.equal(event.tenant, 'shop')
  assert.equal(typeof event.subject, 'string')
  assert.equal(typeof event.text, 'string')
  assert.equal(event.id, sent.data.id)

  const scoped = await postTest(origin, 'admin', { app: 'returns' })
  assert.equal(scoped.status, 200)
  assert.equal(scoped.data.app, 'returns')
  assert.equal(JSON.parse(hook.requests[1].raw).event.app, 'returns')

  const recent = await call(origin, 'admin', '/api/capabilities/notifications')
  assert.equal(recent.data.recent.length, 2)
  assert.equal(recent.data.recent[0].ok, true)
  assert.equal(recent.data.recent[0].id, scoped.data.id)
  assert.equal(recent.data.recent[1].id, sent.data.id)
  assert.deepEqual(recent.data.channels, [{ kind: 'webhook', name: 'webhook' }])
  noLeak(recent.data, url, secret, 'url-token', '127.0.0.1')

  // The default Studio configuration blocks loopback targets and keeps SSRF protection.
  const blocked = await fixture(t, { env: { NOTIFY_WEBHOOK_URL: url, NOTIFY_WEBHOOK_SECRET: secret } })
  assert.deepEqual(await postTest(blocked.origin, 'admin', {}), {
    status: 403,
    data: { code: 'DENIED' },
  })
  const blockedList = await call(blocked.origin, 'admin', '/api/capabilities/notifications')
  assert.equal(blockedList.data.configured, true)
  assert.deepEqual(blockedList.data.channels, [{ kind: 'webhook', name: 'webhook' }])
  assert.deepEqual(blockedList.data.recent, [])
  noLeak(blockedList.data, url, secret, 'url-token', '127.0.0.1')
})

test('notification test captures per-channel failures and exposes Feishu labels only', async (t) => {
  const failing = await hookFixture(t, { status: 500 })
  const secret = 'f'.repeat(64)
  const url = failing.base + '/fail?token=fail-token'
  const { origin } = await fixture(t, {
    env: { NOTIFY_WEBHOOK_URL: url, NOTIFY_WEBHOOK_SECRET: secret },
    allowPrivateNotify: true,
  })
  const result = await postTest(origin, 'admin', {})
  assert.equal(result.status, 200)
  assert.equal(result.data.ok, false)
  assert.equal(result.data.results.length, 1)
  assert.equal(result.data.results[0].channel, 'webhook')
  assert.equal(result.data.results[0].kind, 'webhook')
  assert.equal(result.data.results[0].ok, false)
  assert.equal(result.data.results[0].status, 500)
  assert.equal(typeof result.data.results[0].error, 'string')
  assert.ok(result.data.results[0].error.length > 0)
  assert.equal(result.data.results[0].attempts, 1)
  noLeak(result.data, url, secret, 'fail-token', '127.0.0.1')
  const list = await call(origin, 'admin', '/api/capabilities/notifications')
  assert.equal(list.data.recent.length, 1)
  assert.equal(list.data.recent[0].ok, false)
  noLeak(list.data, url, secret, 'fail-token', '127.0.0.1')

  const feishu = await fixture(t, {
    env: {
      FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc-123',
      FEISHU_WEBHOOK_SECRET: 'feishu-secret',
    },
  })
  const feishuList = await call(feishu.origin, 'admin', '/api/capabilities/notifications')
  assert.equal(feishuList.data.configured, true)
  assert.deepEqual(feishuList.data.channels, [{ kind: 'feishu', name: 'feishu' }])
  assert.deepEqual(feishuList.data.recent, [])
  noLeak(feishuList.data, 'open.feishu.cn', 'abc-123', 'feishu-secret')
  const invalidFeishu = await fixture(t, {
    env: { FEISHU_WEBHOOK_URL: 'https://example.com/open-apis/bot/v2/hook/abc-123' },
  })
  assert.deepEqual(await postTest(invalidFeishu.origin, 'admin', {}), {
    status: 400,
    data: { code: 'INVALID_INPUT' },
  })
})

test('notification recent results are bounded to 20 and isolated per tenant', async (t) => {
  const hook = await hookFixture(t)
  const { origin } = await fixture(t, {
    env: { NOTIFY_WEBHOOK_URL: hook.base + '/hook' },
    allowPrivateNotify: true,
    multi: true,
  })
  const tenantHeaders = (tenant) => ({ 'x-console-tenant': tenant })
  assert.deepEqual(await postTest(origin, 'admin', {}, { 'x-console-tenant': 'north' }), {
    status: 403,
    data: { code: 'DENIED' },
  })
  assert.deepEqual(await postTest(origin, 'north-admin', {}, {}), {
    status: 403,
    data: { code: 'DENIED' },
  })
  const first = await postTest(origin, 'admin', { app: 'shop-test' }, tenantHeaders('shop'))
  assert.equal(first.status, 200)
  assert.equal(first.data.ok, true)
  const north = await postTest(origin, 'north-admin', { app: 'north-test' }, tenantHeaders('north'))
  assert.equal(north.status, 200)
  assert.equal(north.data.ok, true)

  const shopList = await call(origin, 'admin', '/api/capabilities/notifications')
  assert.equal(shopList.data.recent.length, 1)
  assert.equal(shopList.data.recent[0].app, 'shop-test')
  const northList = await call(origin, 'north-admin', '/api/capabilities/notifications')
  assert.equal(northList.data.recent.length, 1)
  assert.equal(northList.data.recent[0].app, 'north-test')

  for (let index = 1; index < 21; index++) {
    const sent = await postTest(origin, 'admin', { app: 'run-' + index }, tenantHeaders('shop'))
    assert.equal(sent.status, 200)
    assert.equal(sent.data.ok, true)
  }
  const capped = await call(origin, 'admin', '/api/capabilities/notifications')
  assert.equal(capped.data.recent.length, 20)
  assert.equal(capped.data.recent[0].app, 'run-20')
  assert.equal(capped.data.recent[19].app, 'run-1')
  assert.equal(capped.data.recent.some((entry) => entry.app === 'shop-test'), false)
})

test('console serves the Capabilities panel asset', async (t) => {
  const { origin } = await fixture(t)
  const response = await fetch(origin + '/app.js', { signal: AbortSignal.timeout(5000) })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /javascript/)
  const source = await response.text()
  assert.ok(source.includes("capabilities: ['Capabilities', capabilities]"))
  assert.ok(source.includes('/api/capabilities/notifications/test'))
  assert.ok(source.includes('Send test notification'))
  assert.equal(source.includes('innerHTML'), false)
})
