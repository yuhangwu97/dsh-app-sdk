import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createEnterpriseSso, createSharedEnterpriseSso } from '@yuhangwu97/dsh-app-studio'
import { loginBucket, sharedSessions } from '../studio/dist/console/shared-sso.js'

const secret = 'c'.repeat(64)
const config = {
  tenant: 'east', issuer: 'https://id.example.org',
  authorizationEndpoint: 'https://id.example.org/authorize',
  tokenEndpoint: 'https://id.example.org/token',
  jwksUri: 'https://id.example.org/jwks',
  console: { origin: 'https://console.example.org', clientId: 'studio', clientSecret: secret, resolveUser: (sub) => sub === 'sub-1' ? 'employee' : null },
  app: { origin: 'https://apps.example.org', clientId: 'apps', clientSecret: 'd'.repeat(64), resolveUser: (sub) => sub === 'sub-1' ? 'employee' : null },
}
const host = 'console.example.org'
const origin = 'https://console.example.org'

function request({ remote = '198.51.100.7', url = '/sso/login', cookie } = {}) {
  return {
    method: 'GET', url, socket: { remoteAddress: remote },
    headers: { host, 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}) },
    headersDistinct: { host: [host] },
  }
}
function response() {
  return {
    headers: {}, statusCode: 0, headersSent: false, destroyed: false, ended: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    writeHead(status, headers) {
      this.statusCode = status
      this.headersSent = true
      for (const [name, value] of Object.entries(headers)) this.headers[name.toLowerCase()] = value
      return this
    },
    end(body) { this.body = body; this.ended = true },
  }
}
async function call(sso, options) {
  const res = response()
  await sso.wrapConsole(() => {})(request(options), res)
  return res
}
function cookieValue(res, name) {
  const values = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'] : [res.headers['set-cookie']]
  const found = values.find(value => value?.startsWith(name + '='))
  return found ? found.slice(name.length + 1).split(';')[0] : ''
}
function stateOf(res) {
  return new URL(res.headers.location).searchParams.get('state')
}
function loginCookie(sso, remote = '198.51.100.7') {
  return call(sso, { remote })
}

async function idp() {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
  const original = globalThis.fetch
  let tokens = 0
  globalThis.fetch = async (url, init) => {
    const href = String(url)
    if (href === config.jwksUri)
      return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'content-type': 'application/json' } })
    if (href === config.tokenEndpoint) {
      tokens++
      const nonce = globalThis.__ssoNonce
      const token = await new SignJWT({ nonce }).setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(config.issuer).setAudience('studio').setSubject('sub-1').setIssuedAt().setExpirationTime('5m').sign(privateKey)
      return new Response(JSON.stringify({ id_token: token }), { headers: { 'content-type': 'application/json' } })
    }
    throw Error('unexpected fetch')
  }
  return {
    tokens: () => tokens,
    restore: () => { globalThis.fetch = original },
  }
}

function callbackOptions(login, code = 'code-1') {
  globalThis.__ssoNonce = new URL(login.headers.location).searchParams.get('nonce')
  return {
    url: '/sso/callback?code=' + code + '&state=' + stateOf(login),
    cookie: '__Host-dsh-login=' + cookieValue(login, '__Host-dsh-login'),
  }
}

for (const [name, make] of [
  ['memory', () => createEnterpriseSso(config)],
  ['shared', () => createSharedEnterpriseSso(config, { store: memoryCheckpointStore(), key: 'a'.repeat(64) })],
]) {
  test(`${name} SSO bounds pending logins per source and evicts the oldest without exhausting capacity`, async () => {
    const sso = make()
    const logins = []
    for (let i = 0; i < 40; i++) {
      const res = await loginCookie(sso)
      assert.equal(res.statusCode, 302, 'source A login ' + i)
      logins.push(res)
    }
    const other = await loginCookie(sso, '198.51.100.8')
    assert.equal(other.statusCode, 302)

    const idpMock = await idp()
    try {
      const oldest = await call(sso, callbackOptions(logins[0]))
      assert.equal(oldest.statusCode, 403, 'oldest source-A login is evicted')
      assert.equal(idpMock.tokens(), 0, 'evicted login never reaches the IdP')
      const newest = await call(sso, callbackOptions(logins[39]))
      assert.equal(newest.statusCode, 200)
      assert.ok(cookieValue(newest, '__Host-dsh-session'))
      assert.equal(idpMock.tokens(), 1)
    } finally {
      idpMock.restore()
    }
  })
}

test('shared SSO completes a login on another replica and serves the session there', async () => {
  const store = memoryCheckpointStore()
  const loginReplica = createSharedEnterpriseSso(config, { store, key: 'a'.repeat(64) })
  const callbackReplica = createSharedEnterpriseSso(config, { store, key: 'a'.repeat(64) })
  const login = await loginCookie(loginReplica)
  assert.equal(login.statusCode, 302)
  const idpMock = await idp()
  try {
    const done = await call(callbackReplica, callbackOptions(login))
    assert.equal(done.statusCode, 200)
    const session = cookieValue(done, '__Host-dsh-session')
    assert.ok(session)
    const info = await call(callbackReplica, {
      remote: '198.51.100.9', url: '/api/info', cookie: '__Host-dsh-session=' + session,
    })
    assert.equal(info.statusCode, 200)
    const payload = JSON.parse(info.body)
    assert.equal(payload.sso.user, 'employee')
    assert.match(payload.sso.csrf, /^dsh_sso_/)
  } finally {
    idpMock.restore()
  }
})

test('shared login buckets keep the per-source cap and reclaim expired entries', async () => {
  const store = memoryCheckpointStore()
  const sessions = sharedSessions('east', ['binding'], { store, key: 'a'.repeat(64) })
  const service = sessions.service('console')
  const tx = (state) => ({ state, nonce: 'n', verifier: 'v', expires: Date.now() + 300_000, destination: '/' })
  const handles = []
  for (let i = 0; i < 40; i++) {
    const handle = loginBucket('10.0.0.1') + i.toString(36).padStart(2, '0') + 'x'.repeat(41)
    await service.begin('', handle, tx('s' + i), '10.0.0.1')
    handles.push(handle)
  }
  assert.equal(await service.consume(handles[0], 's0'), undefined)
  assert.equal((await service.consume(handles[39], 's39'))?.state, 's39')

  const originalNow = Date.now
  Date.now = () => originalNow() + 301_000
  try {
    const fresh = loginBucket('10.0.0.1') + 'zz' + 'y'.repeat(41)
    await service.begin('', fresh, tx('fresh'), '10.0.0.1')
    assert.equal((await service.consume(fresh, 'fresh'))?.state, 'fresh')
  } finally {
    Date.now = originalNow
  }
})
