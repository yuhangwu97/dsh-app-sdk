// Real loopback authorization server with temporary client credentials. No customer accounts.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { withDatabase } from '../database.mjs'
import { Provider } from 'oidc-provider'
import {
  markdownKnowledge,
} from '../../../dist/index.js'
import {
  createHttpHandler,
  createTenantGateway,
  oauthIntrospection,
} from '../../../dist/gateway/index.js'
import { postgresKnowledge } from '../../../dist/knowledge/adapters/postgres.js'

if (process.argv[2] === '--postgres') await withDatabase(({ pool }) => run(pool))
else if (process.argv.length === 2) await run()
else throw Error('Only --postgres is supported')

async function run(pool) {
  const server = createServer()
  const api = createServer()
  const listen = async s => {
    s.listen(0, '127.0.0.1')
    await once(s, 'listening')
    return 'http://127.0.0.1:' + s.address().port
  }
  const app = 'https://sdk.example.test'
  const scopes = 'kb.read kb.write'
  const names = ['alpha', 'beta', 'gateway']
  const clients = names.map(client_id => ({
    client_id, client_secret: randomBytes(32).toString('hex'),
    grant_types: ['client_credentials'], redirect_uris: [], response_types: [],
  }))
  const checks = []
  try {
    const issuer = await listen(server)
    const provider = new Provider(issuer, {
      clients,
      cookies: { keys: [randomBytes(32).toString('hex')] },
      features: {
        devInteractions: { enabled: false },
        clientCredentials: { enabled: true },
        introspection: { enabled: true, allowedPolicy: (_, client) => client.clientId === 'gateway' },
        revocation: { enabled: true, allowedPolicy: (_, client, token) => client.clientId === token.clientId },
        resourceIndicators: {
          enabled: true,
          getResourceServerInfo: (_, resource) => ({ scope: scopes, audience: resource }),
        },
      },
      ttl: { ClientCredentials: 300 },
      extraTokenClaims: (_, token) => ({ sub: 'service-' + token.clientId }),
    })
    server.on('request', provider.callback())
    const form = async (path, name, params) => {
      const client = clients.find(c => c.client_id === name)
      const credentials = Buffer.from(name + ':' + client.client_secret).toString('base64')
      const res = await fetch(issuer + path, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { authorization: 'Basic ' + credentials },
        body: new URLSearchParams(params),
      })
      assert.equal(res.status, 200, 'issuer ' + path + ' ' + res.status)
      return res
    }
    const issue = async (name, scope = scopes, resource = app) => {
      const res = await form('/token', name, { grant_type: 'client_credentials', resource, scope })
      const data = await res.json()
      assert(typeof data.access_token === 'string')
      return data.access_token
    }
    const revoke = async (name, token) => {
      const res = await form('/token/revocation', name, { token })
      await res.text()
    }
    const directory = new Map([
      ['alpha', { tenant: 'a', user: 'same' }],
      ['beta', { tenant: 'b', user: 'same' }],
    ])
    const verify = oauthIntrospection({
      endpoint: issuer + '/token/introspection', issuer, audience: app,
      clientId: 'gateway', clientSecret: clients[2].client_secret,
      scopes: { search: ['kb.read'], sync: ['kb.read', 'kb.write'] },
      resolvePrincipal: ({ subject, clientId }) =>
        subject === 'service-' + clientId ? directory.get(clientId) ?? null : null,
    })
    const shared = markdownKnowledge()
    const tenants = ['a', 'b'].map(tenant => ({
      tenant, agent: {},
      knowledge: pool ? postgresKnowledge({
        tenant, reader: pool(tenant, 'read'), writer: pool(tenant, 'ingest'),
      }) : shared,
      ingestion: { source: 'policy', readers: ['same'], authorize: who => who.tenant === tenant },
    }))
    const gateway = createTenantGateway({ tenants, authenticateForOperation: verify })
    api.on('request', createHttpHandler(gateway))
    const url = await listen(api)
    const call = async (token, op, payload, status = 200) => {
      const res = await fetch(url + '/v1/' + op, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      assert.equal(res.status, status, 'gateway ' + op + ' ' + res.status)
      const data = await res.json()
      if (status === 403) assert.deepEqual(data, { error: { code: 'DENIED' } })
      return data
    }
    const alpha = await issue('alpha')
    const beta = await issue('beta')
    const reader = await issue('alpha', 'kb.read')
    const query = { query: 'handbook' }
    const write = name => ({ changes: [{ id: 'manual', op: 'upsert', markdown: 'handbook ' + name }] })
    for (const [name, token] of [['alpha', alpha], ['beta', beta]]) {
      assert.equal((await call(token, 'sync', write(name))).created, 1)
    }
    for (const [name, token] of [['alpha', reader], ['beta', beta]]) {
      const hits = await call(token, 'search', query)
      assert.equal(hits.length, 1)
      assert.equal(hits[0].text, 'handbook ' + name)
    }
    checks.push('same-user-distinct-tenants')
    await call(reader, 'sync', write('wrong'), 403)
    await call(alpha, 'run', { input: 'disabled' }, 403)
    checks.push('read-only-and-unmapped-operations')
    await call(await issue('alpha', scopes, 'https://other.example.test'), 'search', query, 403)
    checks.push('other-audience')
    await revoke('alpha', reader)
    await call(reader, 'search', query, 403)
    checks.push('revoked-token')
    directory.delete('beta')
    await call(beta, 'search', query, 403)
    checks.push('removed-membership')
    const knowledge = tenants[0].knowledge
    const search = knowledge.search.bind(knowledge)
    let withdrawn = false
    knowledge.search = async (...args) => {
      const hits = await search(...args)
      if (!withdrawn) {
        await revoke('alpha', alpha)
        withdrawn = true
      }
      return hits
    }
    await call(alpha, 'search', query, 403)
    assert(withdrawn)
    checks.push('revocation-during-retrieval')
    console.log(JSON.stringify({
      passed: true, backend: pool ? 'postgres' : 'markdown', grant: 'client_credentials', checks,
    }))
  } finally {
    for (const s of [api, server]) {
      s.close()
      s.closeAllConnections()
    }
  }
}
