import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { createHttpHandler } from '../dist/gateway/http.js'
import { createTenantGateway } from '../dist/gateway/tenant.js'
import { textKnowledge } from '../dist/knowledge/adapters/memory.js'
import {
  checkDirectory,
  checkExternalKnowledge,
  directorySchema,
  externalKnowledgeSchema,
} from '../dist/tooling/enterprise/production-access.js'

const hash = (text) => createHash('sha256').update(text).digest('hex')
const signal = () => new AbortController().signal
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function service(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  return 'http://127.0.0.1:' + server.address().port
}
async function request(req) {
  let body = ''
  for await (const data of req) body += data
  return {
    endpoint: req.url,
    method: req.method,
    bearer: req.headers.authorization,
    body: JSON.parse(body),
  }
}

async function directory(t, mutate = () => {}) {
  const session = 'employee-session-private'
  const observerToken = 'observer-private'
  let reads = 0
  const row = {
    tenant: 'shop',
    user: 'employee',
    subject: 'user-private',
    issuer: 'https://company.example',
    sessionSha256: hash(session),
    active: true,
    exp: Math.floor(Date.now() / 1000) + 600,
  }
  const gateway = createHttpHandler(
    createTenantGateway({
      authenticate: (token) => (row.active && token === session ? row : null),
      tenants: [
        {
          tenant: 'shop',
          agent: {},
          knowledge: textKnowledge([
            {
              tenant: 'shop',
              id: 'policy-private',
              text: 'information-private',
              revision: '42',
              readers: ['employee'],
            },
          ]),
        },
      ],
    }),
  )
  const records = []
  const root = await service(t, async (req, res) => {
    if (req.url === '/v1/search') {
      records.push({ endpoint: req.url, bearer: req.headers.authorization })
      if (!row.active && mutate(row, 'search', res)) return
      return gateway(req, res)
    }
    records.push(await request(req))
    row.active = ++reads === 1
    if (mutate(row, reads, res)) return
    json(res, 200, row)
  })
  const config = {
    gatewayURL: root,
    session,
    directoryURL: root + '/observer',
    observerToken,
    tenant: row.tenant,
    user: row.user,
    subject: row.subject,
    issuer: row.issuer,
    query: 'information-private',
    passageId: 'policy-private',
    revision: '42',
    pollMs: 100,
    waitMs: 2000,
  }
  return { config, records }
}

test('real SDK HTTP gateway serves only the mapped employee, then blocks the same session', async (t) => {
  const { config, records } = await directory(t)
  const report = await checkDirectory(config, signal())
  assert.deepEqual(report, {
    passed: true,
    metrics: { activeReads: 1, directoryReads: 3, disabled: 1, deniedReads: 1 },
  })
  assert.equal(records.length, 5)
  for (const call of records.filter((r) => r.endpoint === '/observer')) {
    assert.equal(call.method, 'POST')
    assert.equal(call.bearer, 'Bearer ' + config.observerToken)
    assert.deepEqual(call.body, { sessionSha256: hash(config.session) })
  }
  const access = records.filter((r) => r.endpoint === '/v1/search')
  assert.deepEqual(
    access.map((c) => c.bearer),
    Array(2).fill('Bearer ' + config.session),
  )
  assert.doesNotMatch(JSON.stringify(report), /employee|company|private|policy|observer|session/)
})
test('directory verifies expiry, actual mapping, grant, original token and document revision', async (t) => {
  const { config } = await directory(t)
  assert.equal((await checkDirectory({ ...config, session: 'invalid' }, signal())).passed, false)
  for (const property of ['tenant', 'subject', 'issuer', 'user', 'revision', 'passageId']) {
    const { config } = await directory(t)
    const report = await checkDirectory({ ...config, [property]: 'unknown' }, signal())
    assert.equal(report.passed, false, property)
  }
  for (const mutate of [
    (r, n) => {
      if (n === 1) r.exp = 1
    },
    (r, n) => {
      if (n === 2) r.exp++
    },
    (r, n) => {
      if (n === 2) r.user = 'another'
    },
    (r, n) => {
      if (n === 3) r.active = true
    },
    (r, n) => {
      if (n === 2) r.sessionSha256 = '1'.repeat(64)
    },
    (r, n, res) => {
      if (n === 'search') {
        json(res, 401, { error: { code: 'UNAUTHORIZED' } })
        return true
      }
    },
    (r, n, res) => {
      if (n === 'search') {
        json(res, 403, { error: { code: 'DENIED' }, data: 'private' })
        return true
      }
    },
    (r, n, res) => {
      if (n === 'search') {
        json(res, 200, [])
        return true
      }
    },
  ]) {
    const { config } = await directory(t, mutate)
    const report = await checkDirectory(config, signal())
    assert.equal(report.passed, false)
    assert.doesNotMatch(JSON.stringify(report), /private|employee/)
  }
})
test('directory validates complete configuration before dispatch and fails on timeout without a departure', async (t) => {
  const { config, records } = await directory(t, (row) => {
    row.active = true
  })
  for (const patch of [
    { gatewayURL: 'http://example.org' },
    { directoryURL: 'https://a:b@host' },
    { session: config.observerToken },
    { directoryURL: 'https://host?token=private' },
    { waitMs: 100, pollMs: 100 },
    { user: '' },
    { unexpected: true },
  ]) {
    assert.equal(directorySchema.safeParse({ ...config, ...patch }).success, false)
    assert.equal((await checkDirectory({ ...config, ...patch }, signal())).passed, false)
  }
  assert.equal((await checkDirectory(config, AbortSignal.abort())).passed, false)
  assert.equal(records.length, 0)
  const report = await checkDirectory({ ...config, waitMs: 250 }, signal())
  assert.equal(report.passed, false)
  assert.equal(report.metrics.deniedReads, 0)
})

async function pair(t, modify = () => {}) {
  const calls = []
  function known(datasetId) {
    return {
      datasetId,
      documentId: datasetId + '-doc',
      query: datasetId + '-query',
      revision: 'sha256:' + hash(datasetId + '-private'),
    }
  }
  const root = await service(t, async (req, res) => {
    const call = await request(req)
    calls.push(call)
    if (modify(calls.length, res)) return
    const dify = call.endpoint.startsWith('/dify/')
    const provider = dify ? 'dify' : 'ragflow'
    const ds = dify ? call.endpoint.split('/')[4] : call.body.dataset_ids[0]
    const group = ds.split('_')[1]
    if (call.bearer === 'Bearer ' + provider + '-restricted' && group === 'target') {
      json(res, 403, { code: 'forbidden', status: 403, message: 'private' })
      return
    }
    const content = ds + '-private'
    const hit = { document_id: ds + '-doc', id: 'chunk', content, dataset_id: ds }
    json(res, 200, dify ? { records: [{ segment: hit }] } : { code: 0, data: { chunks: [hit] } })
  })
  const profile = (provider) => ({
    baseURL: root + '/' + provider + '/',
    apiKey: provider + '-full',
    restrictedApiKey: provider + '-restricted',
    ...known(provider + '_target'),
    control: known(provider + '_control'),
  })
  return { calls, config: { dify: profile('dify'), ragflow: profile('ragflow') } }
}

test('Dify and RAGFlow verify approved content plus a live restricted principal before and after denial', async (t) => {
  const { config, calls } = await pair(t)
  const report = await checkExternalKnowledge(config, signal())
  assert.deepEqual(report, {
    passed: true,
    metrics: { difyReads: 3, difyDenied: 1, ragflowReads: 3, ragflowDenied: 1 },
  })
  assert.doesNotMatch(JSON.stringify(report), /restricted|private|query|chunk/)
  assert.equal(calls.length, 8)
  for (const [i, call] of calls.entries()) {
    const provider = i < 4 ? 'dify' : 'ragflow'
    const doc = i % 2 ? config[provider].control : config[provider]
    assert.equal(call.method, 'POST')
    assert.equal(call.bearer, 'Bearer ' + provider + (i % 4 ? '-restricted' : '-full'))
    assert.equal(
      call.endpoint,
      i < 4 ? '/dify/v1/datasets/' + doc.datasetId + '/retrieve' : '/ragflow/api/v1/retrieval',
    )
    assert.equal(call.body.query ?? call.body.question, doc.query)
    if (i >= 4) assert.deepEqual(call.body.dataset_ids, [doc.datasetId])
  }
})
test('invalid, identical or misrouted credentials and missing revisions never start retrieval', async (t) => {
  const { config, calls } = await pair(t)
  for (const patch of [
    { baseURL: 'http://remote.org' },
    { baseURL: 'https://a:b@api.test' },
    { unexpected: 'private' },
    { restrictedApiKey: config.ragflow.apiKey },
    { apiKey: 'untrusted\r\nvalue' },
    { datasetId: '../target' },
    { revision: '1' },
    { control: { ...config.ragflow.control, datasetId: config.ragflow.datasetId } },
  ]) {
    const failed = { ...config, ragflow: { ...config.ragflow, ...patch } }
    assert.equal(externalKnowledgeSchema.safeParse(failed).success, false)
    assert.equal((await checkExternalKnowledge(failed, signal())).passed, false)
  }
  assert.equal((await checkExternalKnowledge(config, AbortSignal.abort())).passed, false)
  assert.equal(calls.length, 0)
})
test('a denied lookup cannot be inferred from empty results, leaked data, a redirect or a failed key', async (t) => {
  for (const [step, status, data] of [
    [3, 200, { records: [] }],
    [3, 403, { code: 'forbidden', records: [{}] }],
    [3, 403, { code: 'expired' }],
    [4, 403, { code: 'forbidden' }],
    [5, 200, { code: 0, data: { chunks: [] } }],
    [6, 403, { code: 'forbidden' }],
    [7, 401, { code: 'forbidden' }],
    [7, 502, {}],
    [7, 200, { code: 109, message: 'private' }],
    [7, 403, { error: { code: 'DENIED' }, data: { chunks: [{}] } }],
    [8, 401, {}],
    [3, 302, {}],
  ]) {
    const { config, calls } = await pair(t, (i, res) => {
      if (i !== step) return
      if (status === 302) res.setHeader('location', '/redirect')
      json(res, status, data)
      return true
    })
    const report = await checkExternalKnowledge(config, signal())
    assert.equal(report.passed, false)
    assert.equal(calls.length, step)
    assert.doesNotMatch(JSON.stringify(report), /private|expired|records/)
  }
  const { config } = await pair(t)
  config.dify.revision = 'sha256:' + '0'.repeat(64)
  assert.equal((await checkExternalKnowledge(config, signal())).passed, false)
})
test('aborted or stalled provider checks fail without starting another request', async (t) => {
  const { config, calls } = await pair(t, () => true)
  config.dify.timeoutMs = 300
  assert.equal((await checkExternalKnowledge(config, signal())).passed, false)
  assert.equal(calls.length, 1)
  config.dify.timeoutMs = 10000
  const cancel = new AbortController()
  const pending = checkExternalKnowledge(config, cancel.signal)
  cancel.abort()
  assert.equal((await pending).passed, false)
})
