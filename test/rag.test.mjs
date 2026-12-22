import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  AppError,
  askKnowledge,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  difyKnowledge,
  ragDocumentId,
  ragflowKnowledge,
} from '@yuhangwu97/dsh-app-sdk/knowledge'

const who = { tenant: 'store', user: 'lin' }
const key = 'LOCAL_ONLY_FIXTURE'
const options = {
  baseURL: 'http://127.0.0.1',
  tenant: who.tenant,
  apiKey: key,
  datasetId: 'returns',
  authorize: (p) => p.user === who.user,
}

function chunk(id = 'p1', document_id = 'public', content = 'Return within seven days.') {
  return { id, document_id, dataset_id: options.datasetId, content }
}
const ragflow = (...chunks) => ({ code: 0, data: { chunks } })
const dify = (...segments) => ({ records: segments.map((segment) => ({ segment })) })

async function host(t, handler) {
  const calls = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    calls.push({
      method: req.method,
      path: req.url,
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    })
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    const response = handler(res)
    if (response !== undefined) res.end(JSON.stringify(response))
  })
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseURL = 'http://127.0.0.1:' + server.address().port + '/proxy/rag/'
  return { config: { ...options, baseURL }, calls }
}

function error(code) {
  return (e) => {
    assert.ok(e instanceof AppError)
    assert.equal(e.code, code)
    assert.equal(e.message, code)
    assert.equal(e.cause, undefined)
    assert.doesNotMatch(e.stack, /LOCAL_ONLY_FIXTURE|private question/)
    return true
  }
}

test('Dify uses the stored policy, passes no principal, filters documents in rank order and projects only public passage fields', async (t) => {
  const documentId = 'manual #3/中文'
  const segment = {
    id: 'part:1',
    document_id: documentId,
    document: { id: documentId, name: key },
    enabled: true,
    status: 'completed',
    disabled_at: null,
    content: 'How many days?',
    answer: 'Seven.',
    metadata: { key },
  }
  const { config, calls } = await host(t, () =>
    dify(chunk('p0', 'private', key), segment, { ...segment, id: '2' }, chunk('p3', 'other')),
  )
  const checked = []
  let authorizations = 0
  config.authorize = async (p) => {
    assert.ok(Object.isFrozen(p))
    assert.deepEqual(p, who)
    authorizations++
    return true
  }
  config.allowDocument = async (p, id) => {
    assert.deepEqual(p, who)
    checked.push(id)
    return id !== 'private'
  }
  const index = difyKnowledge(config)
  Object.assign(config, { datasetId: 'other', allowDocument: () => true, apiKey: 'changed' })
  const hits = await index.search('private question', who, 2)
  assert.equal(authorizations, 2)
  assert.deepEqual(checked, ['private', documentId])
  const text = 'How many days?\nSeven.'
  const revision = 'sha256:' + createHash('sha256').update(text).digest('hex')
  assert.deepEqual(
    hits,
    ['part%3A1', '2'].map((chunk) => ({
      id: 'dify:returns:' + encodeURIComponent(documentId) + '#' + chunk,
      revision,
      text,
    })),
  )
  assert.equal(ragDocumentId(hits[0].id), documentId)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].path, '/proxy/rag/v1/datasets/returns/retrieve')
  assert.equal(calls[0].headers.authorization, 'Bearer ' + key)
  assert.equal(calls[0].headers['content-type'], 'application/json')
  assert.deepEqual(calls[0].body, { query: 'private question' })
})

test('RAGFlow requests a page of ordinary chunks from one dataset, uses content and rechecks access during tenant gateway reads', async (t) => {
  let row = { ...chunk(), similarity: 0.9, highlight: key }
  const { config, calls } = await host(t, () => ragflow(row))
  const knowledge = ragflowKnowledge(config)
  const gateway = createTenantGateway({
    authenticate: (token) => (token === 'demo' ? who : null),
    tenants: [{ tenant: who.tenant, knowledge, agent: { model: { script: () => '' } } }],
  })
  const [hit] = await gateway.search('demo', 'returns', 4)
  assert.equal(hit.id, 'ragflow:returns:public#p1')
  assert.equal(ragDocumentId(hit.id), 'public')
  assert.equal(hit.text, row.content)
  assert.ok(!JSON.stringify(hit).includes(key))
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].path, '/proxy/rag/api/v1/retrieval')
  assert.equal(calls[0].headers.authorization, 'Bearer ' + key)
  assert.deepEqual(calls[0].body, {
    question: 'returns',
    dataset_ids: ['returns'],
    page: 1,
    page_size: 4,
    include_knowledge_compilation: false,
  })
  row = { ...row, similarity: 0.2 }
  assert.deepEqual((await knowledge.search('returns', who))[0], hit)
  row = { ...row, content: 'Ten days.' }
  const [changed] = await knowledge.search('returns', who)
  assert.equal(changed.id, hit.id)
  assert.notEqual(changed.revision, hit.revision)
})

test('ragDocumentId rejects invalid, noncanonical and unrelated citation IDs', () => {
  for (const bad of [
    null,
    {},
    '',
    'local#p1',
    'unknown:db:doc#chunk',
    'dify:db:doc',
    'ragflow:db:#id',
    'dify:../db:doc#id',
    'dify:db:doc#',
    'dify:db:doc#id#2',
    'dify:db:doc#bad%ZZ',
    'dify:db:%00#id',
    'dify:db:%EF#id',
    'dify:db:doc#%31',
    'ragflow:db:doc:2#id',
  ])
    assert.throws(() => ragDocumentId(bad), error('INVALID_INPUT'))
})

test('credentials and dataset are server configuration, and plain HTTP outside loopback needs explicit opt-in', () => {
  for (const init of [difyKnowledge, ragflowKnowledge]) {
    for (const baseURL of ['https://kb.internal/prefix', 'http://[::1]:8800', 'http://localhost'])
      assert.doesNotThrow(() => init({ ...options, baseURL }))
    assert.doesNotThrow(() =>
      init({ ...options, baseURL: 'http://kb.internal/proxy', allowInsecureHttp: true }),
    )
    for (const patch of [
      { baseURL: 'http://kb.internal' },
      { baseURL: 'file:///data' },
      { baseURL: 'https://user:' + key + '@kb.example' },
      { baseURL: 'https://kb.example?debug=1' },
      { baseURL: 'https://kb.example#state' },
      { apiKey: '' },
      { apiKey: key + '\r\nOther: value' },
      { datasetId: '../secret' },
      { datasetId: '../' },
      { tenant: '' },
      { authorize: undefined },
      { allowDocument: 'invalid' },
      { timeoutMs: 0 },
      { maxResponseBytes: 0 },
      { allowInsecureHttp: 'true' },
      { allowDocuments: () => true },
    ])
      assert.throws(() => init({ ...options, ...patch }), error('INVALID_INPUT'))
  }
})

test('reject invalid queries and denied principals before sending a request', async (t) => {
  const { config, calls } = await host(t, () => dify())
  const index = difyKnowledge(config)
  for (const [query, limit] of [
    [' ', 1],
    ['q', 51],
    ['q', 0],
    ['q', 1.5],
    ['a'.repeat(16385), 2],
  ])
    await assert.rejects(index.search(query, who, limit), error('INVALID_INPUT'))
  for (const denied of [null, { ...who, tenant: 'foreign' }, { ...who, user: 'unlisted' }])
    await assert.rejects(index.search('q', denied), error('DENIED'))
  for (const authorize of [
    () => 1,
    () => {
      throw new AppError('INVALID_OUTPUT', key)
    },
  ])
    await assert.rejects(difyKnowledge({ ...config, authorize }).search('q', who), error('DENIED'))
  assert.equal(calls.length, 0)
  assert.deepEqual(await index.search('q', who), [])
})

test('revocation, changed caller and malformed ACL responses never release passages', async (t) => {
  let allowed = true
  const { config } = await host(t, () => {
    allowed = false
    return ragflow(chunk())
  })
  const query = (patch) => ragflowKnowledge({ ...config, ...patch }).search('q', who)
  await assert.rejects(query({ authorize: () => allowed }), error('DENIED'))
  for (const allowDocument of [() => undefined, () => Promise.reject(Error(key))])
    await assert.rejects(query({ allowDocument }), error('DENIED'))
  assert.deepEqual(await query({ allowDocument: () => false }), [])
  const mutable = { ...who }
  const index = ragflowKnowledge({
    ...config,
    allowDocument: () => {
      mutable.user = 'guest'
      return true
    },
  })
  await assert.rejects(index.search('q', mutable), error('DENIED'))
})

test('answer generation re-runs the authorized query and drops changed or withdrawn evidence', async (t) => {
  let content = 'Seven days.'
  let read = true
  const { config, calls } = await host(t, () => dify(chunk('p1', 'public', content)))
  const knowledge = difyKnowledge({ ...config, allowDocument: () => read })
  const answer = (change) =>
    askKnowledge(
      {
        knowledge,
        query: 'return',
        question: 'How long?',
        agent: {
          run: async () => {
            change()
            return { text: '{"answer":"Seven","citations":[1]}' }
          },
        },
      },
      who,
    )
  assert.equal((await answer(() => {})).citations[0].id, 'dify:returns:public#p1')
  await assert.rejects(
    answer(() => {
      content = 'Changed'
    }),
    error('INSUFFICIENT_EVIDENCE'),
  )
  await assert.rejects(
    answer(() => {
      read = false
    }),
    error('INSUFFICIENT_EVIDENCE'),
  )
  assert.equal(calls.length, 6)
})

test('bad payloads, ambiguous chunks and cross-dataset results fail as a unit', async (t) => {
  let body
  const { config } = await host(t, () => body)
  for (const [init, invalid] of [
    [
      difyKnowledge,
      [
        { records: [{ content: 'no segment' }] },
        dify({ ...chunk(), enabled: false }),
        dify({ ...chunk(), status: 'pending' }),
        dify({ ...chunk(), document: { id: 'other' } }),
        dify(chunk(), { ...chunk(), dataset_id: 'other' }),
        dify(chunk(), chunk()),
        { records: [], code: 'error', message: key },
        { records: Array(1001).fill(null) },
      ],
    ],
    [
      ragflowKnowledge,
      [
        { code: 401, message: key },
        { code: 1, data: { chunks: [chunk()] } },
        { data: { chunks: [] } },
        ragflow({ ...chunk(), dataset_id: 'wrong' }),
        ragflow({ ...chunk(), dataset_id: undefined }),
        ragflow({ ...chunk(), document_id: '' }),
        ragflow({ ...chunk(), id: null }),
        ragflow({ ...chunk(), content: ' ' }),
      ],
    ],
  ]) {
    const index = init(config)
    for (body of invalid)
      await assert.rejects(index.search('private question', who, 1), error('INVALID_OUTPUT'))
  }
})

test('redirects and non-OK responses never forward credentials or surface provider errors', async (t) => {
  const second = await host(t, () => dify())
  let status = 307
  const { config } = await host(t, (res) => {
    res.statusCode = status
    res.setHeader('Location', second.config.baseURL)
    return { message: key }
  })
  const index = difyKnowledge(config)
  for (status of [307, 401, 503])
    await assert.rejects(index.search('private question', who), error('RUNTIME_FAILED'))
  assert.equal(second.calls.length, 0)
})

test('body validation covers streaming byte limits, invalid UTF-8 and media types', async (t) => {
  let respond
  const { config } = await host(t, (res) => {
    respond(res)
  })
  const index = difyKnowledge({ ...config, maxResponseBytes: 64 })
  for (respond of [
    (res) => res.end(' '.repeat(65)),
    (res) => {
      res.write(' '.repeat(60))
      res.end('{"records":[]}')
    },
    (res) => res.end(Buffer.from([255])),
    (res) => res.end('{' + key),
    (res) => {
      res.setHeader('Content-Type', 'text/html')
      res.end('{"records":[]}')
    },
  ])
    await assert.rejects(index.search('q', who), error('INVALID_OUTPUT'))
})

test('the deadline applies to pending authorization as well as an unfinished response body', async (t) => {
  const { config, calls } = await host(t, (res) => {
    res.write('{"records":[')
  })
  const wait = async () => new Promise(() => {})
  await assert.rejects(
    difyKnowledge({ ...config, timeoutMs: 40, authorize: wait }).search('q', who),
    error('ABORTED'),
  )
  assert.equal(calls.length, 0)
  await assert.rejects(
    difyKnowledge({ ...config, timeoutMs: 300 }).search('q', who),
    error('ABORTED'),
  )
  assert.equal(calls.length, 1)
})
