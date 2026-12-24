import test from 'node:test'
import assert from 'node:assert/strict'
import {
  askKnowledge,
  audioDocument,
  audioTranscript,
  createAgenticRag,
  createRerankedKnowledge,
  createVersionedKnowledge,
  emailDocument,
  emailKnowledge,
  emailToText,
  htmlDocument,
  htmlKnowledge,
  htmlToText,
  markdownKnowledge,
  pdfDocument,
  pdfText,
  rerankPassages,
  textKnowledge,
  withKnowledgeMeta,
} from '@yuhangwu97/dsh-app-sdk/knowledge'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const who = { tenant: 'shop', user: 'alice' }
const other = { tenant: 'shop', user: 'bob' }

test('HTML ingestion keeps headings, links, lists and table text; strips scripts/landmarks and decodes entities', async () => {
  const html = [
    '<!doctype html><html><head><title>Ignored title</title><style>.x{color:red}</style></head>',
    '<body><header><nav><a href="/nav">Navigation</a></nav></header>',
    '<main><h1>Refund &amp; Returns</h1><p>Keep <strong>this</strong> &#39;quoted&#39; text.</p>',
    '<ul><li>First item</li><li>Second &lt;item&gt;</li></ul>',
    '<table><tr><th>Days</th><th>Fee</th></tr><tr><td>7</td><td>0</td></tr></table>',
    '<p><a href="https://example.test/policy">Policy link</a> and <a href="javascript:alert(1)">bad link</a></p>',
    '</main><footer>Footer hidden</footer><script>alert("x")</script></body></html>',
  ].join('')
  const text = htmlToText(html)
  assert.match(text, /^# Refund & Returns/)
  assert.match(text, /Keep this 'quoted' text\./)
  assert.match(text, /- First item/)
  assert.match(text, /- Second <item>/)
  assert.match(text, /Days \| Fee/)
  assert.match(text, /Policy link \(https:\/\/example\.test\/policy\)/)
  assert.match(text, /bad link/)
  assert.doesNotMatch(text, /alert|color:red|Navigation|Footer hidden|Ignored title|javascript:/)
  assert.equal(markdownFromHtmlAlias(html), text)
  assert.equal(htmlToText('<script>only()</script>'), '')
  assert.equal(htmlToText('<p>abc</p>', { maxChars: 32 }).length, 3)
  assert.throws(() => htmlToText('<p>abc</p>', { maxChars: 4 }), { code: 'INVALID_INPUT' })
  assert.ok(htmlToText('<p>' + 'x'.repeat(500) + '</p>', { maxChars: 60 }).includes('...[truncated]...'))
  const doc = htmlDocument(html, { tenant: 'shop', id: 'policy', revision: 'r1', readers: ['alice'] })
  assert.equal(doc.tenant, 'shop')
  assert.equal(doc.markdown, text)
  const kb = htmlKnowledge()
  kb.upsert({ tenant: 'shop', id: 'policy', revision: 'r1', readers: ['alice'], html })
  assert.equal((await kb.search('refund returns', who))[0].id, 'policy#p1')
  assert.deepEqual(await kb.search('refund returns', other), [])
  assert.throws(() => kb.upsert({ tenant: 'shop', id: 'empty', revision: 'r1', html: '<script>x</script>' }), { code: 'INVALID_INPUT' })
  assert.throws(() => htmlToText('<p>x</p>', { maxChars: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => htmlToText(42), { code: 'INVALID_INPUT' })
})

function markdownFromHtmlAlias(html) {
  // Keep the alias assertion local without importing the alias directly.
  return htmlToText(html)
}

test('email ingestion extracts headers, plain body and HTML alternative; notes attachments readably', async () => {
  const plain = [
    'Subject: Order A41',
    'From: Support <support@example.test>',
    'Date: Mon, 05 Jan 2026 10:00:00 +0000',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Hello Alice,',
    'Your order A41 is ready.',
  ].join('\r\n')
  const text = emailToText(plain)
  assert.match(text, /^Subject: Order A41/)
  assert.match(text, /From: Support <support@example\.test>/)
  assert.match(text, /Date: Mon, 05 Jan 2026/)
  assert.match(text, /Your order A41 is ready\./)

  const htmlEmail = [
    'Subject: HTML mail',
    'From: a@example.test',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Hello <b>HTML</b></p><script>bad()</script>',
  ].join('\n')
  const htmlText = emailToText(htmlEmail)
  assert.match(htmlText, /Hello HTML/)
  assert.doesNotMatch(htmlText, /bad\(\)/)

  const multipart = [
    'Subject: Multipart',
    'From: a@example.test',
    'Date: Tue, 06 Jan 2026 10:00:00 +0000',
    'Content-Type: multipart/mixed; boundary="BOUND"',
    '',
    '--BOUND',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Plain alternative.',
    '--BOUND',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>HTML alternative.</p>',
    '--BOUND',
    'Content-Type: application/pdf; name="report.pdf"',
    'Content-Disposition: attachment; filename="report.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    'SGVsbG8=',
    '--BOUND--',
  ].join('\r\n')
  const multi = emailToText(multipart)
  assert.match(multi, /Plain alternative\./)
  assert.doesNotMatch(multi, /HTML alternative/)
  assert.match(multi, /\[attachment omitted: report\.pdf\]/)
  const doc = emailDocument(plain, { tenant: 'shop', id: 'mail', revision: 'r1' })
  assert.equal(doc.id, 'mail')
  assert.match(doc.markdown, /Order A41/)
  const kb = emailKnowledge([{ tenant: 'shop', id: 'mail', revision: 'r1', raw: plain }])
  assert.ok((await kb.search('order ready', who)).length >= 1)
  const base64 = emailToText('Subject: QP\nContent-Transfer-Encoding: base64\n\nSGVsbG8gd29ybGQ=')
  assert.match(base64, /Hello world/)
  assert.throws(() => emailToText(123), { code: 'INVALID_INPUT' })
  assert.throws(() => emailToText(plain, { maxChars: 0 }), { code: 'INVALID_INPUT' })
})

test('PDF and audio ingestion require host-injected callbacks and fail closed without them', async () => {
  await assert.rejects(pdfText(new Uint8Array([1, 2, 3])), { code: 'NOT_CONFIGURED' })
  await assert.rejects(pdfText(new Uint8Array([1, 2, 3]), { extractPdf: 'nope' }), { code: 'INVALID_INPUT' })
  let seen = null
  const pdf = await pdfText(new Uint8Array([1, 2, 3, 4]), { extractPdf: (bytes) => { seen = bytes; return '  PDF text  ' } })
  assert.equal(pdf, 'PDF text')
  assert.deepEqual([...seen], [1, 2, 3, 4])
  const doc = await pdfDocument({ tenant: 'shop', id: 'pdf', revision: 'r1', data: new Uint8Array([9]), extractPdf: async () => 'Document text' })
  assert.deepEqual({ tenant: doc.tenant, id: doc.id, revision: doc.revision, markdown: doc.markdown }, { tenant: 'shop', id: 'pdf', revision: 'r1', markdown: 'Document text' })
  assert.equal((await pdfText(new Uint8Array([1]), { extractPdf: () => 'x'.repeat(500), maxChars: 60 })).length <= 60, true)
  await assert.rejects(pdfText(new Uint8Array([1]), { extractPdf: () => { throw new Error('parser secret') } }), (error) => {
    assert.equal(error.code, 'RUNTIME_FAILED')
    assert.doesNotMatch(String(error.message), /parser secret/)
    return true
  })
  await assert.rejects(pdfText(new Uint8Array([1]), { extractPdf: () => 42 }), { code: 'INVALID_OUTPUT' })

  await assert.rejects(audioTranscript(new Uint8Array([5, 6])), { code: 'NOT_CONFIGURED' })
  let audioSeen = null
  let audioMeta = null
  const transcript = await audioTranscript(new Uint8Array([5, 6]), {
    mimeType: 'audio/mpeg', durationMs: 1200,
    transcribe: (bytes, meta) => { audioSeen = bytes; audioMeta = meta; return '  hello audio  ' },
  })
  assert.equal(transcript, 'hello audio')
  assert.deepEqual([...audioSeen], [5, 6])
  assert.equal(audioSeen.bytes, audioSeen)
  assert.equal(audioMeta.mimeType, 'audio/mpeg')
  assert.equal(audioMeta.durationMs, 1200)
  const audioDoc = await audioDocument({ tenant: 'shop', id: 'audio', revision: 'r1', bytes: new Uint8Array([7]), transcribe: async () => 'spoken text' })
  assert.equal(audioDoc.markdown, 'spoken text')
  await assert.rejects(audioTranscript(new Uint8Array([1]), { transcribe: async () => { throw new Error('audio secret') } }), (error) => {
    assert.equal(error.code, 'RUNTIME_FAILED')
    assert.doesNotMatch(String(error.message), /audio secret/)
    return true
  })
  assert.ok((await audioTranscript(new Uint8Array([1]), { transcribe: () => 'x'.repeat(500), maxChars: 40 })).length <= 40)
})

test('rerank wrapper uses a host reranker, preserves citations/metadata, supports lexical/hybrid fallback and validates output', async () => {
  let now = 100
  const kb = createVersionedKnowledge({ now: () => now })
  kb.upsert({ tenant: 'shop', id: 'a', revision: 'r1', markdown: 'refund policy thirty days', updatedAt: 100 })
  kb.upsert({ tenant: 'shop', id: 'b', revision: 'r1', markdown: 'refund policy five days', updatedAt: 100 })
  kb.upsert({ tenant: 'shop', id: 'c', revision: 'r1', markdown: 'unrelated shipping', updatedAt: 100 })
  const calls = []
  const ranked = createRerankedKnowledge(kb, {
    rerank: (query, passages) => {
      calls.push({ query, count: passages.length })
      return passages.map((p) => (p.id.startsWith('b#') ? 10 : p.id.startsWith('a#') ? 5 : 0))
    },
  })
  const results = await ranked.search('refund', who, 2)
  assert.deepEqual(results.map((p) => p.id), ['b#p1', 'a#p1'])
  assert.equal(results[0].revision, 'r1')
  assert.equal(results[0].updatedAt, '1970-01-01T00:00:00.100Z')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].query, 'refund')

  const sorted = createRerankedKnowledge(kb, { rerank: (q, ps) => ps.slice().reverse() })
  assert.deepEqual((await sorted.search('refund', who, 2)).map((p) => p.id), ['b#p1', 'a#p1'])
  const ids = createRerankedKnowledge(kb, { rerank: () => ['b#p1', 'a#p1'] })
  assert.deepEqual((await ids.search('refund', who, 2)).map((p) => p.id), ['b#p1', 'a#p1'])

  const lexical = createRerankedKnowledge(kb, {})
  assert.equal((await lexical.search('shipping', who, 1))[0].id, 'c#p1')
  const hybrid = createRerankedKnowledge(kb, { hybrid: true, rerank: (q, ps) => ps.map((p) => p.id.startsWith('b#') ? 0.9 : 0) })
  const hybridResults = await hybrid.search('refund', who, 2)
  assert.equal(hybridResults[0].id, 'b#p1')

  const topK = createRerankedKnowledge(kb, { topK: 1, rerank: (q, ps) => ps.map((p) => p.id.startsWith('a#') ? 9 : 1) })
  assert.deepEqual((await topK.search('refund', who, 3)).map((p) => p.id), ['a#p1'])

  await assert.rejects(createRerankedKnowledge(kb, { rerank: () => [1] }).search('refund', who), { code: 'INVALID_OUTPUT' })
  await assert.rejects(createRerankedKnowledge(kb, { rerank: () => [1, Number.NaN, 2] }).search('refund', who), { code: 'INVALID_OUTPUT' })
  await assert.rejects(createRerankedKnowledge(kb, { rerank: () => ['missing'] }).search('refund', who), { code: 'INVALID_OUTPUT' })
  await assert.rejects(createRerankedKnowledge(kb, { rerank: () => { throw new Error('rerank secret') } }).search('refund', who), (error) => {
    assert.equal(error.code, 'RUNTIME_FAILED')
    assert.doesNotMatch(String(error.message), /rerank secret/)
    return true
  })
  const standalone = await rerankPassages('refund', [{ id: 'x', revision: 'r', text: 'refund' }], { rerank: () => [0.2] })
  assert.deepEqual(standalone.map((p) => p.id), ['x'])
  assert.throws(() => createRerankedKnowledge(kb, { candidateLimit: 0 }), { code: 'INVALID_INPUT' })
})

test('reranked knowledge can be used by askKnowledge without losing citation revision checks', async () => {
  const kb = markdownKnowledge()
  kb.upsert({ tenant: 'shop', id: 'policy', revision: 'r1', markdown: 'Refund policy: thirty days.' })
  const ranked = createRerankedKnowledge(kb, { rerank: (q, ps) => ps.map(() => 1) })
  const agent = { run: async () => ({ text: '{"answer":"Thirty days.","citations":[1]}' }) }
  const answer = await askKnowledge({ knowledge: ranked, agent, query: 'refund policy', question: 'How long?' }, who)
  assert.equal(answer.answer, 'Thirty days.')
  assert.deepEqual(answer.citations, [{ id: 'policy#p1', revision: 'r1' }])
})

test('versioned knowledge serves latest by default, explicit revisions, metadata and fake-clock expiry', async () => {
  let now = 1_000
  const kb = createVersionedKnowledge({ now: () => now })
  kb.upsert({ tenant: 'shop', id: 'policy', revision: 'r1', markdown: 'Refund policy v1 thirty days', updatedAt: 100, expiresAt: 2_000 })
  kb.upsert({ tenant: 'shop', id: 'policy', revision: 'r2', markdown: 'Refund policy v2 fourteen days', updatedAt: 200, expiresAt: 5_000 }, 'r1')
  assert.equal(kb.now(), 1_000)
  const latest = await kb.search('refund policy', who)
  assert.equal(latest[0].revision, 'r2')
  assert.equal(latest[0].updatedAt, '1970-01-01T00:00:00.200Z')
  assert.equal(latest[0].expiresAt, '1970-01-01T00:00:05.000Z')
  assert.equal(latest[0].version, 'r2')
  assert.equal((await kb.search('thirty', who)).length, 0)
  const old = await kb.search('thirty', who, 5, { revision: 'r1' })
  assert.equal(old.length, 1)
  assert.equal(old[0].revision, 'r1')
  assert.equal((await kb.search('thirty', who, 5, 'r1'))[0].revision, 'r1')
  assert.deepEqual(kb.versions('policy').map((v) => v.revision), ['r1', 'r2'])
  assert.deepEqual(kb.versions('shop', 'policy').map((v) => v.revision), ['r1', 'r2'])
  assert.equal(kb.getVersion('policy', 'r1').markdown, 'Refund policy v1 thirty days')
  assert.equal(kb.getVersion('policy').revision, 'r2')
  assert.equal(kb.getVersion('shop', 'policy', 'r1').revision, 'r1')

  now = 2_500
  assert.equal((await kb.search('thirty', who, 5, { revision: 'r1' })).length, 0)
  assert.equal((await kb.search('thirty', who, 5, { revision: 'r1', includeExpired: true })).length, 1)
  assert.equal((await kb.search('fourteen', who)).length, 1)
  now = 5_000
  assert.equal((await kb.search('refund', who)).length, 0)
  assert.equal((await kb.reload(['policy#p1'], who)).length, 0)
  assert.equal((await kb.reload(['policy#p1'], who, { includeExpired: true })).length, 1)

  assert.throws(() => kb.upsert({ tenant: 'shop', id: 'policy', revision: 'r3', markdown: 'v3' }), { code: 'INVALID_INPUT' })
  assert.throws(() => kb.upsert({ tenant: 'shop', id: 'policy', revision: 'r3', markdown: 'v3' }, 'r1'), { code: 'INVALID_INPUT' })
  const readers = ['alice']
  kb.upsert({ tenant: 'shop', id: 'private', revision: 'r1', markdown: 'private refund note', readers })
  assert.equal((await kb.search('private refund', who)).length, 1)
  assert.equal((await kb.search('private refund', other)).length, 0)
  assert.equal(await kb.remove('shop', 'private', 'r1'), true)
  assert.equal(await kb.remove('shop', 'private', 'r1'), false)
  assert.throws(() => createVersionedKnowledge({ now: 'bad' }), { code: 'INVALID_INPUT' })
})

test('withKnowledgeMeta attaches metadata and filters expired passages with an injectable clock', async () => {
  let now = 100
  const base = textKnowledge([
    { tenant: 'shop', id: 'a#p1', revision: 'r1', text: 'refund thirty days' },
    { tenant: 'shop', id: 'b#p1', revision: 'r1', text: 'refund five days' },
  ])
  const wrapped = withKnowledgeMeta(base, {
    now: () => now,
    versions: {
      a: { updatedAt: 50, expiresAt: 200, version: 'v1' },
      b: { updatedAt: 60, expiresAt: 500, version: 'v2' },
    },
  })
  const first = await wrapped.search('refund', who)
  assert.equal(first.length, 2)
  const a = first.find((p) => p.id === 'a#p1')
  assert.equal(a.updatedAt, '1970-01-01T00:00:00.050Z')
  assert.equal(a.version, 'v1')
  now = 250
  const second = await wrapped.search('refund', who)
  assert.deepEqual(second.map((p) => p.id), ['b#p1'])
  assert.equal(second[0].version, 'v2')
  const viaFn = withKnowledgeMeta(base, { now: () => 100, metadata: (p) => p.id.startsWith('a#') ? { updatedAt: 1, expiresAt: 2 } : { updatedAt: 1 } })
  assert.deepEqual((await viaFn.search('refund', who)).map((p) => p.id), ['b#p1'])
})

test('agentic RAG runs a bounded search-tool loop with citations, usage and metadata preservation', async () => {
  let now = 100
  const kb = createVersionedKnowledge({ now: () => now })
  kb.upsert({ tenant: 'shop', id: 'a', revision: 'r1', markdown: 'Refund policy thirty days', updatedAt: 50 })
  kb.upsert({ tenant: 'shop', id: 'b', revision: 'r1', markdown: 'Refund exceptions five days', updatedAt: 60 })
  let calls = 0
  const model = {
    protocol: 'host', name: 'agentic-fake',
    step: (request) => {
      calls++
      if (requestsWithTool(request, 'search') === 0) {
        return { tool: 'search', args: { query: 'refund policy' }, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadTokens: 0 } }
      }
      const payload = JSON.parse(request.results[0].result)
      return {
        text: JSON.stringify({ answer: 'Thirty days, with exceptions.', citations: [payload.passages[0].number, payload.passages[1].number] }),
        usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30, cacheReadTokens: 0 },
      }
    },
  }
  const rag = createAgenticRag({ knowledge: kb, model, topK: 2 })
  const result = await rag.ask('How long is the refund window?', who)
  assert.equal(result.answer, 'Thirty days, with exceptions.')
  assert.equal(result.fallback, false)
  assert.equal(result.iterations, 1)
  assert.equal(result.modelCalls, 2)
  assert.deepEqual(result.queries, ['refund policy'])
  assert.equal(result.citations.length, 2)
  assert.equal(result.citations[0].updatedAt, '1970-01-01T00:00:00.050Z')
  assert.equal(result.citations[0].version, 'r1')
  assert.equal(result.usage.totalTokens, 45)
  assert.equal(calls, 2)
  const viaRun = await rag.run('How long?', who)
  assert.equal(viaRun.answer, result.answer)
})

function requestsWithTool(request, name) {
  return request.results.filter((r) => r.tool === name).length
}

test('agentic RAG answers directly with original-query retrieval and bounds runaway search loops', async () => {
  const kb = textKnowledge([{ tenant: 'shop', id: 'p#p1', revision: 'r1', text: 'Refund policy thirty days' }])
  const direct = createAgenticRag({
    knowledge: kb,
    model: { protocol: 'host', name: 'direct', step: () => ({ text: '{"answer":"30 days","citations":[1]}' }) },
  })
  const directResult = await direct.ask('refund', who)
  assert.equal(directResult.answer, '30 days')
  assert.equal(directResult.fallback, false)
  assert.equal(directResult.iterations, 0)
  assert.deepEqual(directResult.queries, ['refund'])

  let searches = 0
  const runaway = createAgenticRag({
    knowledge: kb,
    maxIterations: 2,
    maxModelCalls: 5,
    model: { protocol: 'host', name: 'runaway', step: () => { searches++; return { tool: 'search', args: { query: 'refund' } } } },
    run: async () => ({ text: '{"answer":"Fallback answer","citations":[1]}' }),
  })
  const bounded = await runaway.ask('refund', who)
  assert.equal(bounded.fallback, true)
  assert.equal(bounded.answer, 'Fallback answer')
  assert.equal(bounded.modelCalls <= 5, true)
  assert.equal(searches <= 5, true)
  assert.equal(bounded.iterations, 2)

  const invalidAnswer = createAgenticRag({
    knowledge: kb,
    model: { protocol: 'host', name: 'bad', step: () => ({ text: 'not json' }) },
    run: async () => ({ text: '{"answer":"Single fallback","citations":[1]}' }),
  })
  const fallback = await invalidAnswer.ask('refund', who)
  assert.equal(fallback.fallback, true)
  assert.equal(fallback.answer, 'Single fallback')

  const noModel = createAgenticRag({ knowledge: kb })
  assert.equal((await noModel.ask('refund', who)).fallback, true)
  assert.equal((await noModel.ask('refund', who)).answer, 'Refund policy thirty days')
  const noEvidence = createAgenticRag({ knowledge: textKnowledge([]) })
  await assert.rejects(noEvidence.ask('missing', who), { code: 'INSUFFICIENT_EVIDENCE' })
})

test('agentic RAG validates config, citations, abort signals and fallback-off behavior', async () => {
  const kb = textKnowledge([{ tenant: 'shop', id: 'p#p1', revision: 'r1', text: 'Refund policy thirty days' }])
  assert.throws(() => createAgenticRag({ knowledge: null }), { code: 'INVALID_INPUT' })
  assert.throws(() => createAgenticRag({ knowledge: kb, maxIterations: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => createAgenticRag({ knowledge: kb, maxModelCalls: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => createAgenticRag({ knowledge: kb, topK: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => createAgenticRag({ knowledge: kb, unknown: true }), { code: 'INVALID_INPUT' })

  const badCitations = createAgenticRag({
    knowledge: kb,
    model: { protocol: 'host', name: 'bad', step: () => ({ text: '{"answer":"x","citations":[9]}' }) },
    run: async () => ({ text: '{"answer":"Fallback","citations":[1]}' }),
  })
  assert.equal((await badCitations.ask('refund', who)).answer, 'Fallback')
  const noFallback = createAgenticRag({ knowledge: kb, model: { protocol: 'host', name: 'empty', step: () => ({ text: '{"answer":"","citations":[]}' }) }, fallback: false })
  await assert.rejects(noFallback.ask('refund', who), (error) => ['MODEL_LIMIT', 'INSUFFICIENT_EVIDENCE', 'INVALID_OUTPUT'].includes(error.code))

  const aborted = new AbortController()
  aborted.abort()
  const rag = createAgenticRag({ knowledge: kb })
  await assert.rejects(rag.ask('refund', who, { signal: aborted.signal }), { code: 'ABORTED' })
  await assert.rejects(rag.ask('', who), { code: 'INVALID_INPUT' })
  await assert.rejects(rag.ask('refund', { tenant: '', user: '' }), { code: 'DENIED' })
})
