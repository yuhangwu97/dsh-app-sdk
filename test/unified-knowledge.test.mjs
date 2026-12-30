import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { customRagKnowledge, difyKnowledge, ragflowKnowledge, unifiedKnowledge }
  from '@yuhangwu97/dsh-app-sdk/knowledge'
import { parseStudioKnowledgeSettings } from '@yuhangwu97/dsh-app-studio'

const who = { tenant: 'alpha', user: 'reader' }

test('local protocol services federate with a writable index and enforce source ACLs', async (t) => {
  const requests = []
  const doc = (id) => ({ id, document_id: id, dataset_id: id, content: id + ' evidence' })
  let allowed = true
  let customDataset = 'http'
  const server = createServer(async (req, res) => {
    const body = JSON.parse(await Array.fromAsync(req).then(parts => Buffer.concat(parts)))
    requests.push([req.url, body])
    const reply = req.url === '/v1/datasets/dify/retrieve'
      ? { records: [{ segment: doc('dify') }] }
      : req.url === '/api/v1/retrieval'
        ? { code: 0, data: { chunks: [doc('ragflow')] } }
        : req.url === '/private/query/'
          ? { dataset_id: customDataset, hits: [doc('http')] }
          : null
    res.writeHead(reply ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(reply))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const baseURL = 'http://127.0.0.1:' + server.address().port
  const config = datasetId => ({
    baseURL, datasetId, tenant: 'alpha', apiKey: 'fixture',
    authorize: (principal) => allowed && principal.user === 'reader',
  })
  const local = markdownKnowledge()
  const index = unifiedKnowledge({
    tenant: 'alpha', local,
    sources: [
      difyKnowledge(config('dify')),
      ragflowKnowledge({ ...config('ragflow'), documentIds: () => ['ragflow'] }),
      customRagKnowledge({ ...config('http'), baseURL: baseURL + '/private/query/' }),
    ],
  })
  await index.upsert({ tenant: 'alpha', id: 'handbook', revision: '1', markdown: 'evidence local' })
  const found = await index.search('evidence', who, 4)
  assert.equal(found.length, 4)
  assert.deepEqual(found.slice(1).map(p => p.id.split(':')[0]), ['dify', 'ragflow', 'custom'])
  assert.deepEqual(requests.find(([url]) => url === '/private/query/')[1],
    { query: 'evidence', dataset_id: 'http', limit: 4, tenant: 'alpha', user: 'reader' })
  assert.deepEqual(requests.find(([url]) => url === '/api/v1/retrieval')[1].document_ids, ['ragflow'])
  assert.throws(() => index.remove('beta', 'handbook', '1'), { code: 'DENIED' })
  await assert.rejects(index.search('evidence', { ...who, tenant: 'beta' }), { code: 'DENIED' })
  allowed = false
  await assert.rejects(index.search('evidence', who), { code: 'DENIED' })
  assert.equal(requests.length, 3)
  allowed = true
  customDataset = 'other'
  await assert.rejects(index.search('evidence', who), { code: 'INVALID_OUTPUT' })
})

test('Studio pins federated members and cannot extend their application grants', () => {
  const common = { name: 'Knowledge', revision: 1, apps: ['assistant'] }
  const source = (ref, provider) => ({
    ...common, ref, provider, scope: 'dataset', baseURL: 'https://rag.example.com/query/',
    datasetId: ref, apiKey: 'fixture', readers: ['reader'],
  })
  const group = { ...common, ref: 'all', scope: 'federated', sources: ['dify', 'http'] }
  const config = [source('dify', 'dify'), source('http', 'custom'), group]
  const binding = settings => parseStudioKnowledgeSettings('alpha', settings)
    .resolve('alpha', 'assistant', 'all').knowledge.bindingId
  assert.notEqual(binding(config), binding([config[0], { ...config[1], revision: 2 }, group]))
  assert.notEqual(binding(config), binding([config[0], { ...config[1], readers: ['other'] }, group]))
  assert.equal(binding(config), binding([config[0], { ...config[1], apiKey: 'rotated' }, group]))
  assert.throws(() => binding([config[0], { ...config[1], apps: ['other'] }, group]),
    { code: 'INVALID_INPUT' })
})

test('named sources preserve both citations when upstream document identifiers coincide', async () => {
  const source = text => ({
    search: async () => [{ id: 'dify:staff:policy#section', revision: '1', text }],
  })
  const first = source('Regional policy A')
  const second = source('Regional policy B')
  const named = [
    { ref: 'region-a', knowledge: first },
    { ref: 'region-b', knowledge: second },
  ]
  const combined = unifiedKnowledge({ tenant: 'alpha', sources: named })
  assert.deepEqual((await combined.search('policy', who)).map(({ id }) => id), [
    'federated:region-a:dify:staff:policy#section',
    'federated:region-b:dify:staff:policy#section',
  ])
  const legacy = unifiedKnowledge({ tenant: 'alpha', sources: [first, second] })
  await assert.rejects(legacy.search('policy', who), { code: 'INVALID_OUTPUT' })
  assert.throws(() => unifiedKnowledge({
    tenant: 'alpha', sources: [named[0], { ...named[1], ref: 'region-a' }],
  }), { code: 'INVALID_INPUT' })
})

test('Studio checks every member grant before an authorized source can receive a group query', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    records: [{ segment: { id: 'section', document_id: 'policy', content: 'policy' } }],
  }))
  const common = { name: 'Knowledge', revision: 1, apps: ['assistant'] }
  const source = (ref, readers) => ({
    ...common, ref, provider: 'dify', scope: 'dataset',
    baseURL: 'https://' + ref + '.example.com', datasetId: 'staff', apiKey: 'fixture', readers,
  })
  const registry = parseStudioKnowledgeSettings('alpha', [
    source('region-a', ['reader', 'only-a']),
    source('region-b', ['reader']),
    { ...common, ref: 'all', scope: 'federated', sources: ['region-a', 'region-b'] },
  ])
  const group = registry.resolve('alpha', 'assistant', 'all').knowledge
  assert.equal(group.revalidateHistory, true)
  await assert.rejects(group.search('policy', { ...who, user: 'only-a' }), { code: 'DENIED' })
  assert.equal(fetch.mock.callCount(), 0)
  const hits = await group.search('policy', who)
  assert.equal(fetch.mock.callCount(), 2)
  assert.deepEqual(hits.map(hit => hit.id), [
    'federated:region-a:dify:staff:policy#section',
    'federated:region-b:dify:staff:policy#section',
  ])
})
