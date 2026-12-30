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

test('AbortSignal propagates through unifiedKnowledge, registry, Studio and RAG fetch', async t => {
  const seenSignals = []
  t.mock.method(globalThis, 'fetch', (_url, init) => {
    seenSignals.push(init.signal)
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      }, { once: true })
    })
  })
  const base = {
    tenant: 'alpha',
    apiKey: 'fixture',
    datasetId: 'staff',
    timeoutMs: 30_000,
    authorize: () => true,
  }
  const dify = difyKnowledge({ ...base, baseURL: 'https://dify.example.com' })
  const ragflow = ragflowKnowledge({ ...base, baseURL: 'https://ragflow.example.com' })
  const custom = customRagKnowledge({ ...base, baseURL: 'https://custom.example.com/query' })

  for (const adapter of [dify, ragflow, custom]) {
    await assert.rejects(adapter.search('policy', who, 3, AbortSignal.abort()), { code: 'ABORTED' })
  }
  assert.equal(seenSignals.length, 0, 'pre-aborted signal must not start fetch')

  const controller = new AbortController()
  const group = unifiedKnowledge({
    tenant: 'alpha',
    sources: [
      { ref: 'd', knowledge: dify },
      { ref: 'r', knowledge: ragflow },
      { ref: 'c', knowledge: custom },
    ],
  })
  const pending = group.search('policy', who, 3, controller.signal)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(seenSignals.length, 3)
  assert.equal(seenSignals.every(s => !s.aborted), true)
  controller.abort()
  await assert.rejects(pending, { code: 'ABORTED' })
  assert.equal(seenSignals.every(s => s.aborted), true)

  const registry = parseStudioKnowledgeSettings('alpha', [
    {
      ref: 's1', name: 'S1', revision: 1, apps: ['assistant'], provider: 'dify', scope: 'dataset',
      baseURL: 'https://s1.example.com', datasetId: 'staff', apiKey: 'fixture', readers: ['reader'],
    },
    {
      ref: 's2', name: 'S2', revision: 1, apps: ['assistant'], provider: 'custom', scope: 'dataset',
      baseURL: 'https://s2.example.com/query', datasetId: 'staff', apiKey: 'fixture', readers: ['reader'],
    },
    { ref: 'all', name: 'All', revision: 1, apps: ['assistant'], scope: 'federated', sources: ['s1', 's2'] },
  ])
  const resolved = registry.resolve('alpha', 'assistant', 'all').knowledge
  await assert.rejects(resolved.search('policy', who, 2, AbortSignal.abort()), { code: 'ABORTED' })
})

test('unifiedKnowledge supports rrf merging with deterministic tie-breaking', async () => {
  const passage = (id, text = id) => ({ id, revision: 'r1', text })
  const s1 = { search: async () => [passage('a'), passage('shared'), passage('b')] }
  const s2 = { search: async () => [passage('c'), passage('shared'), passage('d')] }
  const s3 = { search: async () => [passage('e'), passage('f'), passage('shared')] }

  const rrf = unifiedKnowledge({ tenant: 'alpha', sources: [s1, s2, s3], merge: 'rrf' })
  const hits = await rrf.search('q', who, 4)
  // 'shared' appears in all 3 sources (2/62 + 1/63 > 1/61), while a, c, e tie at 1/61 in first-seen order.
  assert.deepEqual(hits.map(p => p.id), ['shared', 'a', 'c', 'e'])

  const rr = unifiedKnowledge({ tenant: 'alpha', sources: [s1, s2, s3], merge: 'round-robin' })
  assert.deepEqual((await rr.search('q', who, 4)).map(p => p.id), ['a', 'c', 'e', 'shared'])

  const conflicting = unifiedKnowledge({
    tenant: 'alpha',
    merge: 'rrf',
    sources: [
      { search: async () => [passage('x', 'one')] },
      { search: async () => [passage('x', 'two')] },
    ],
  })
  await assert.rejects(conflicting.search('q', who), { code: 'INVALID_OUTPUT' })
})

test('unifiedKnowledge rerank validates retrieved passages fail-closed and bounds by limit', async () => {
  const p = (id) => ({ id, revision: 'rev-' + id, text: 'text-' + id })
  const s1 = { search: async () => [p('1'), p('2')] }
  const s2 = { search: async () => [p('3'), p('4')] }

  let seenArgs
  const ranked = unifiedKnowledge({
    tenant: 'alpha',
    sources: [s1, s2],
    rerank: async (query, passages, principal, signal) => {
      seenArgs = { query, ids: passages.map(x => x.id), principal, hasSignal: signal instanceof AbortSignal }
      // Mutate input clone to verify isolation; return reordered subset exceeding limit.
      const copy = passages.map(x => ({ ...x }))
      passages[0].text = 'mutated-input'
      return [copy[3], copy[2], copy[0]]
    },
  })
  const ac = new AbortController()
  const out = await ranked.search('policy', who, 2, ac.signal)
  assert.equal(seenArgs.query, 'policy')
  assert.deepEqual(seenArgs.ids, ['1', '3', '2', '4'])
  assert.deepEqual(seenArgs.principal, who)
  assert.equal(seenArgs.hasSignal, true)
  assert.deepEqual(out, [p('4'), p('2')])

  for (const badRerank of [
    () => [{ id: 'invented', revision: 'rev-1', text: 'text-1' }],
    (_q, passages) => [{ ...passages[0], revision: 'tampered' }],
    (_q, passages) => [{ ...passages[0], text: 'tampered' }],
    (_q, passages) => [passages[0], passages[0]],
    () => 'not-an-array',
  ]) {
    const bad = unifiedKnowledge({ tenant: 'alpha', sources: [s1, s2], rerank: badRerank })
    await assert.rejects(bad.search('policy', who, 2), { code: 'INVALID_OUTPUT' })
  }
})

test('onSourceError degrade tolerates transient failures while failing closed on security errors or total failure', async () => {
  const { AppError } = await import('@yuhangwu97/dsh-app-sdk')
  const degradedEvents = []
  const ok = { search: async () => [{ id: 'ok-1', revision: 'r1', text: 'valid' }] }

  for (const err of [
    new AppError('UPSTREAM_ERROR'),
    new AppError('MODEL_UNAVAILABLE'),
    new AppError('TIMEOUT'),
    new AppError('ABORTED'),
    new Error('secret connection string postgres://user:pass@host'),
  ]) {
    degradedEvents.length = 0
    const kb = unifiedKnowledge({
      tenant: 'alpha',
      sources: [
        { ref: 'flaky', knowledge: { search: async () => { throw err } } },
        { ref: 'healthy', knowledge: ok },
      ],
      onSourceError: 'degrade',
      onDegraded: (info) => {
        degradedEvents.push(info)
        throw new Error('observer failure must be ignored')
      },
    })
    const hits = await kb.search('policy', who, 3)
    assert.deepEqual(hits.map(h => h.id), ['federated:healthy:ok-1'])
    assert.equal(degradedEvents.length, 1)
    assert.equal(degradedEvents[0].ref, 'flaky')
    assert.equal(degradedEvents[0].code, err instanceof AppError ? err.code : 'RUNTIME_FAILED')
    assert.equal(JSON.stringify(degradedEvents).includes('secret'), false)
  }

  for (const code of ['DENIED', 'INVALID_INPUT', 'INVALID_OUTPUT']) {
    degradedEvents.length = 0
    const kb = unifiedKnowledge({
      tenant: 'alpha',
      sources: [
        { ref: 'blocked', knowledge: { search: async () => { throw new AppError(code) } } },
        { ref: 'healthy', knowledge: ok },
      ],
      onSourceError: 'degrade',
      onDegraded: (info) => degradedEvents.push(info),
    })
    await assert.rejects(kb.search('policy', who), { code })
    assert.equal(degradedEvents.length, 0)
  }

  // Caller-initiated abort must fail closed even under onSourceError: 'degrade'.
  degradedEvents.length = 0
  const abortController = new AbortController()
  const abortKb = unifiedKnowledge({
    tenant: 'alpha',
    sources: [
      {
        ref: 'aborted',
        knowledge: {
          search: async (_q, _w, _l, sig) => {
            abortController.abort()
            sig?.throwIfAborted()
            throw new AppError('ABORTED')
          },
        },
      },
      { ref: 'healthy', knowledge: ok },
    ],
    onSourceError: 'degrade',
    onDegraded: (info) => degradedEvents.push(info),
  })
  await assert.rejects(abortKb.search('policy', who, 2, abortController.signal), { code: 'ABORTED' })
  assert.equal(degradedEvents.length, 0)

  // If all sources fail, still throw.
  degradedEvents.length = 0
  const allFail = unifiedKnowledge({
    tenant: 'alpha',
    sources: [
      { ref: 'f1', knowledge: { search: async () => { throw new AppError('TIMEOUT') } } },
      { ref: 'f2', knowledge: { search: async () => { throw new AppError('MODEL_UNAVAILABLE') } } },
    ],
    onSourceError: 'degrade',
    onDegraded: (info) => degradedEvents.push(info),
  })
  await assert.rejects(allFail.search('policy', who), { code: 'TIMEOUT' })
  assert.equal(degradedEvents.length, 0)
})

test('unifiedKnowledge preserves and defensively clones scalar Passage.metadata and rejects metadata collisions', async () => {
  const sourceMetaA = { page: 3, productId: 'prod-a', verified: true }
  const sourceMetaB = { page: 7, productId: 'prod-b', version: 'v2' }
  const s1 = {
    search: async () => [
      { id: 'doc-1', revision: 'r1', text: 'Shared warranty rule', metadata: sourceMetaA },
    ],
  }
  const s2 = {
    search: async () => [
      { id: 'doc-2', revision: 'r2', text: 'Device setup step', metadata: sourceMetaB },
    ],
  }

  const kb = unifiedKnowledge({
    tenant: 'alpha',
    merge: 'rrf',
    sources: [
      { ref: 'kb-a', knowledge: s1 },
      { ref: 'kb-b', knowledge: s2 },
    ],
    rerank: async (_q, passages) => {
      // Returned passage keeps metadata intact and cloned.
      return [passages[1], passages[0]]
    },
  })

  const hits = await kb.search('rule', who, 5)
  assert.deepEqual(hits, [
    {
      id: 'federated:kb-b:doc-2',
      revision: 'r2',
      text: 'Device setup step',
      metadata: { page: 7, productId: 'prod-b', version: 'v2' },
    },
    {
      id: 'federated:kb-a:doc-1',
      revision: 'r1',
      text: 'Shared warranty rule',
      metadata: { page: 3, productId: 'prod-a', verified: true },
    },
  ])

  // Mutating returned metadata must not mutate the source metadata object.
  hits[1].metadata.page = 999
  assert.equal(sourceMetaA.page, 3)

  // Duplicate citation IDs with conflicting metadata must fail closed with INVALID_OUTPUT.
  const collision = unifiedKnowledge({
    tenant: 'alpha',
    sources: [
      { search: async () => [{ id: 'dup', revision: 'r1', text: 'same', metadata: { page: 1 } }] },
      { search: async () => [{ id: 'dup', revision: 'r1', text: 'same', metadata: { page: 2 } }] },
    ],
  })
  await assert.rejects(collision.search('same', who), { code: 'INVALID_OUTPUT' })

  // Non-scalar metadata must be rejected fail-closed.
  const badMeta = unifiedKnowledge({
    tenant: 'alpha',
    sources: [
      { search: async () => [{ id: 'bad', revision: 'r1', text: 'bad', metadata: { nested: { a: 1 } } }] },
    ],
  })
  await assert.rejects(badMeta.search('bad', who), { code: 'INVALID_OUTPUT' })
})
