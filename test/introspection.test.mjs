import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { createTenantGateway, oauthIntrospection } from '@yuhangwu97/dsh-app-sdk/gateway'

const who = { tenant: 'school', user: 'reader' }
const config = {
  endpoint: 'https://login.example.test/check',
  issuer: 'https://login.example.test',
  audience: 'knowledge',
  clientId: 'sdk:id',
  clientSecret: 'a b&+',
  scopes: { search: ['kb.read', 'school.member'] },
  resolvePrincipal: () => who,
}
const claims = {
  iss: config.issuer, aud: ['other', config.audience], client_id: 'application',
  sub: 'employee', token_type: 'Bearer', exp: 4102444800, active: true,
  scope: 'school.member kb.read', tenant: 'ignored', user: 'ignored',
}
async function serve(t, send) {
  const server = createServer(send)
  t.after(() => { server.close(); server.closeAllConnections() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port + '/check'
}
function respond(res, data) {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

test('form encoding, independent scope snapshot and host membership for each operation', async t => {
  let calls = 0
  const endpoint = await serve(t, async (req, res) => {
    calls++
    assert.equal(req.url, '/check')
    assert.equal(req.method, 'POST')
    assert.equal(req.headers.authorization, 'Basic ' + Buffer.from('sdk%3Aid:a+b%26%2B').toString('base64'))
    let body = ''
    for await (const chunk of req) body += chunk
    assert.equal(new URLSearchParams(body).get('token'), 'test+/==')
    respond(res, claims)
  })
  const scopes = { search: ['kb.read', 'school.member'] }
  let subject
  const auth = oauthIntrospection({ ...config, scopes, endpoint, resolvePrincipal: data => {
    subject = data
    return who
  } })
  scopes.search.push('changed')
  scopes.sync = ['kb.read']
  assert.equal(await auth('test+/==', 'sync'), null)
  assert.equal(await auth('bad token', 'search'), null)
  assert.equal(calls, 0)
  assert.deepEqual(await auth('test+/==', 'search'), who)
  assert.deepEqual(subject, { issuer: config.issuer, subject: 'employee', clientId: 'application' })
  assert.equal(calls, 1)
})

test('invalid identity or scope is rejected before directory lookup', async t => {
  let data, lookups = 0
  const endpoint = await serve(t, (_, res) => respond(res, data))
  const auth = oauthIntrospection({ ...config, endpoint, resolvePrincipal: () => { lookups++; return who } })
  for (const change of [
    { active: false }, { active: 'true' }, { iss: 'other' }, { aud: 'knowledge-extra' },
    { sub: undefined }, { client_id: '' }, { exp: 100 }, { exp: undefined }, { nbf: 4102444800 },
    { scope: 'kb.read' }, { scope: 'school.member kb.reader' }, { token_type: undefined },
    { token_type: 'DPoP' }, { cnf: { jkt: 'key' } },
  ]) {
    data = { ...claims, ...change }
    assert.equal(await auth('session', 'search'), null)
  }
  assert.equal(lookups, 0)
})

test('no redirects, upstream bodies, secrets or backend failures escape authentication', async t => {
  let redirects = 0
  const target = await serve(t, (_, res) => { redirects++; respond(res, claims) })
  const actions = [
    res => res.writeHead(307, { location: target }).end(),
    res => res.writeHead(503).end('sensitive'),
    res => res.writeHead(200).end(JSON.stringify(claims)),
    res => respond(res, { ...claims, pad: 'x'.repeat(65536) }),
    res => res.writeHead(200, { 'content-type': 'application/json' }).end('invalid'),
    res => respond(res, claims),
  ]
  const endpoint = await serve(t, (_, res) => actions.shift()(res))
  const auth = oauthIntrospection({
    ...config, endpoint, resolvePrincipal: () => { throw Error('sensitive') },
  })
  const gateway = createTenantGateway({
    authenticateForOperation: auth,
    tenants: [{ tenant: who.tenant, agent: {}, knowledge: { search: async () => [] } }],
  })
  for (let i = 0; i < 6; i++)
    await assert.rejects(gateway.search('session', 'query'), { code: 'DENIED', message: 'DENIED' })
  assert.equal(redirects, 0)
})

test('deadlines include response and directory. Cancellation reaches the lookup', async t => {
  const waiting = Promise.withResolvers()
  const endpoint = await serve(t, (_, res) => respond(res, claims))
  const auth = oauthIntrospection({
    ...config, endpoint, timeoutMs: 1000, resolvePrincipal: (_, signal) => {
      waiting.resolve(signal)
      return new Promise(() => {})
    },
  })
  const controller = new AbortController()
  const pending = auth('session', 'search', controller.signal)
  const signal = await waiting.promise
  controller.abort()
  assert.equal(await pending, null)
  assert(signal.aborted)
  const stalled = await serve(t, (_, res) => res.write('{'))
  assert.equal(await oauthIntrospection({ ...config, endpoint: stalled, timeoutMs: 50 })('session', 'search'), null)
  const slow = oauthIntrospection({ ...config, endpoint, timeoutMs: 50, resolvePrincipal: () => new Promise(() => {}) })
  assert.equal(await slow('session', 'search'), null)
})

test('configuration rejects ambiguous auth and non-loopback plaintext without disclosing settings', () => {
  for (const changes of [
    { endpoint: 'http://id.example.test' }, { endpoint: 'https://x:y@login.example.test/' },
    { endpoint: 'https://login.example.test/?token=secret' }, { scopes: { search: [] } },
    { scopes: { invalid: ['read'] } }, { scopes: {} }, { scopes: { search: ['a b'] } },
    { timeoutMs: 0 }, { resolvePrincipal: undefined },
  ]) assert.throws(() => oauthIntrospection({ ...config, ...changes }), {
    code: 'INVALID_INPUT', message: 'INVALID_INPUT · Invalid introspection configuration',
  })
  assert.throws(() => createTenantGateway({
    authenticate: () => who, authenticateForOperation: () => who, tenants: [],
  }), { code: 'INVALID_INPUT' })
})
