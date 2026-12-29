// The live checker is run in a separate process with only synthetic settings.
// Do not inherit developer credentials or contact external providers in the test suite.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const run = promisify(execFile)
const script = resolve('scripts/check-rag.mjs')
const documentId = 'private_document#1'
const segment = {
  id: 'private_part',
  document_id: documentId,
  content: 'private_content',
  dataset_id: 'private_dataset',
}
const other = { ...segment, document_id: 'other_private_document', id: 'other_private_part' }
const config = {
  DSH_RAG_PROVIDER: 'dify',
  DSH_RAG_DATASET: segment.dataset_id,
  DSH_RAG_API_KEY: 'private_key',
  DSH_RAG_QUERY: 'private_query',
  DSH_RAG_EXPECTED_DOCUMENT: documentId,
}

async function check(env, expected) {
  const result = await run(process.execPath, [script], { env, timeout: 15_000 }).catch((e) => e)
  assert.doesNotMatch(result.stdout + result.stderr, /private_|127\.0\.0\.1|file:\/\//)
  if (expected.startsWith('PASS')) {
    assert.equal(result.code, undefined)
    assert.equal(result.stderr, '')
    assert.equal(result.stdout.trim(), expected)
  } else {
    assert.equal(result.code, 1)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr.trim(), 'FAIL ' + expected)
  }
}

async function fixture(t, respond) {
  const calls = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    calls.push({
      path: req.url,
      method: req.method,
      token: req.headers.authorization,
      body: JSON.parse(raw),
    })
    const result = respond(req.url)
    res.writeHead(result.status ?? 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(result))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  const env = {
    ...config,
    DSH_RAG_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/private_proxy',
  }
  return { env, calls }
}

test('live checker sends one search, restricts the result to the expected document and redacts success', async (t) => {
  const { env, calls } = await fixture(t, (url) =>
    url.endsWith('/retrieve')
      ? { records: [{ segment: other }, { segment }] }
      : { code: 0, data: { chunks: [other, segment] } },
  )
  await check(env, 'PASS dify retrieval')
  await check(
    { ...env, DSH_RAG_PROVIDER: 'ragflow', DSH_RAG_ALLOW_HTTP: '1' },
    'PASS ragflow retrieval',
  )
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/private_proxy/v1/datasets/private_dataset/retrieve', '/private_proxy/api/v1/retrieval'],
  )
  for (const call of calls) {
    assert.equal(call.method, 'POST')
    assert.equal(call.token, 'Bearer ' + config.DSH_RAG_API_KEY)
    assert.equal(call.body.query ?? call.body.question, config.DSH_RAG_QUERY)
    assert.ok(!JSON.stringify(call.body).includes(documentId))
  }
})

test('live checker never sends an incomplete or invalid configuration', async (t) => {
  const { env, calls } = await fixture(t, () => ({ records: [] }))
  await check(
    { ...env, DSH_RAG_API_KEY: ' ', DSH_RAG_EXPECTED_DOCUMENT: '' },
    'NOT_CONFIGURED · DSH_RAG_API_KEY, DSH_RAG_EXPECTED_DOCUMENT',
  )
  for (const patch of [
    { DSH_RAG_PROVIDER: 'private_unknown' },
    { DSH_RAG_ALLOW_HTTP: 'true' },
    { DSH_RAG_DATASET: '../private_dataset' },
    { DSH_RAG_EXPECTED_DOCUMENT: ' untrimmed' },
  ])
    await check({ ...env, ...patch }, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('live checker rejects misses and provider failures without exposing responses', async (t) => {
  let result
  const { env } = await fixture(t, () => result)
  result = { records: [{ segment: other }] }
  await check(env, 'INSUFFICIENT_EVIDENCE')
  result = { records: [] }
  await check(env, 'INSUFFICIENT_EVIDENCE')
  result = { code: 23, message: 'private_error' }
  await check({ ...env, DSH_RAG_PROVIDER: 'ragflow' }, 'INVALID_OUTPUT')
  result = { status: 403, message: 'private_error' }
  await check(env, 'RUNTIME_FAILED')
})

const digest = (text) => 'sha256:' + createHash('sha256').update(text).digest('hex')

async function report(env, code) {
  const result = await run(process.execPath, [script, '--json'], { env, timeout: 15_000 }).catch((e) => e)
  assert.equal(result.code, code ? 1 : undefined)
  assert.equal(result.stderr, '')
  assert.doesNotMatch(result.stdout, /private_|127\.0\.0\.1|file:\/\/|sha256:|[0-9a-f]{64}/)
  const data = JSON.parse(result.stdout)
  assert.equal(data.passed, !code)
  assert.equal(data.code, code)
  assert.ok(Number.isFinite(Date.parse(data.checkedAt)))
  assert.ok(Number.isInteger(data.durationMs) && data.durationMs >= 0)
  return data
}

test('JSON checks separate a single upstream retrieval from local denials, recheck and revocation', async (t) => {
  const answer = 'private_answer'
  const { env, calls } = await fixture(t, (url) =>
    url.endsWith('/retrieve')
      ? { records: [{ segment: other }, { segment: { ...segment, answer } }] }
      : { code: 0, data: { chunks: [other, segment] } },
  )
  for (const provider of ['dify', 'ragflow']) {
    const text = provider === 'dify' ? segment.content + '\n' + answer : segment.content
    const data = await report({
      ...env, DSH_RAG_PROVIDER: provider, DSH_RAG_EXPECTED_REVISION: digest(text),
    })
    assert.equal(data.provider, provider)
    assert.deepEqual(data.checks, [
      { scope: 'host', scenario: 'unlisted-user', passed: true },
      { scope: 'retrieval', scenario: 'expected-document', passed: true },
      { scope: 'retrieval', scenario: 'expected-revision', passed: true },
      { scope: 'host', scenario: 'authorize-after-filter', passed: true },
      { scope: 'host', scenario: 'revoked-reader', passed: true },
    ])
    assert.equal(calls.length, 1)
    const { body } = calls.pop()
    assert.equal(body.query ?? body.question, config.DSH_RAG_QUERY)
    assert.doesNotMatch(JSON.stringify(body), /sha256:|private_document|reader|guest/)
  }
})

test('JSON distinguishes a stale expected passage from a miss or upstream failure', async (t) => {
  let result = { records: [{ segment: { ...other, content: 'private_old' } }, { segment }] }
  const { env, calls } = await fixture(t, () => result)
  const stale = await report(
    { ...env, DSH_RAG_EXPECTED_REVISION: digest('private_old') },
    'INSUFFICIENT_EVIDENCE',
  )
  assert.deepEqual(stale.checks.at(-1), { scope: 'retrieval', scenario: 'expected-revision', passed: false })
  result = { records: [{ segment: other }] }
  const miss = await report(env, 'INSUFFICIENT_EVIDENCE')
  assert.deepEqual(miss.checks.at(-1), { scope: 'retrieval', scenario: 'expected-document', passed: false })
  result = { status: 403, message: 'private_failure' }
  const failed = await report(env, 'RUNTIME_FAILED')
  assert.deepEqual(failed.checks, [
    { scope: 'host', scenario: 'unlisted-user', passed: true },
    { scope: 'retrieval', scenario: 'expected-document', passed: false },
  ])
  assert.equal(calls.length, 3)
})

test('JSON rejects missing and invalid settings before sending any request', async (t) => {
  const { env, calls } = await fixture(t, () => ({ records: [] }))
  const missing = await report({ ...env, DSH_RAG_API_KEY: '' }, 'NOT_CONFIGURED')
  assert.deepEqual(missing.missing, ['DSH_RAG_API_KEY'])
  assert.deepEqual(missing.checks, [])
  const invalid = await report({ ...env, DSH_RAG_PROVIDER: 'private_unknown' }, 'INVALID_INPUT')
  assert.equal(invalid.provider, null)
  await report({ ...env, DSH_RAG_EXPECTED_REVISION: 'private_bad' }, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('custom checker sends the synthetic authorized principal to the full configured URL', async (t) => {
  const { env, calls } = await fixture(t, () => ({ dataset_id: segment.dataset_id, hits: [other, segment] }))
  const result = await report({
    ...env, DSH_RAG_PROVIDER: 'custom', DSH_RAG_BASE_URL: env.DSH_RAG_BASE_URL + '/company/query/',
  })
  assert.equal(result.provider, 'custom')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/private_proxy/company/query/')
  assert.deepEqual(calls[0].body, {
    query: config.DSH_RAG_QUERY, dataset_id: segment.dataset_id, limit: 5,
    tenant: 'rag-check', user: 'reader',
  })
})
