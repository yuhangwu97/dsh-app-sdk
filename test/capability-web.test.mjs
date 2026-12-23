import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import {
  WEB_MAX_RESULTS,
  WEB_OUTPUT_MAX_BYTES,
  fetchWeb,
  isPrivateAddress,
  searchWeb,
  webFetch,
  webSearch,
  webTools,
} from '../dist/connectors/web.js'

const owner = Object.freeze({ tenant: 'shop', user: 'lin' })
const other = Object.freeze({ tenant: 'shop', user: 'kai' })

function context(principal = owner) {
  return { principal, signal: new AbortController().signal }
}

async function invoke(tool, args, principal = owner) {
  return JSON.parse(await tool.invoke(args, context(principal)))
}

async function rejectsWith(promise, code) {
  let captured
  await assert.rejects(promise, (error) => {
    captured = error
    return error?.code === code
  })
  return captured
}

const requests = []
let server
let base

const ddgHtml = `<!doctype html><html><body>
<div class="result results_links web-result">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.example.org%2Freturns%3Fa%3D1%26b%3D2&amp;rut=abc">Returns &amp; Refunds</a></h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.example.org%2Freturns">Seven-day returns &amp; exchanges.</a>
</div>
<div class="result results_links web-result">
  <a class="result__a" href="https://example.com/guide">Guide</a>
  <div class="result__snippet">Direct <b>guide</b> snippet.</div>
</div>
<div class="result results_links web-result">
  <a class="result__a" href="//duckduckgo.com/l/?uddg=javascript%3Aalert(1)">Bad scheme</a>
  <div class="result__snippet">Should be skipped.</div>
</div>
<div class="result results_links web-result">
  <a class="result__a" href="/l/?uddg=https%3A%2F%2Frelative.example%2Fpage">Relative wrapper</a>
  <div class="result__snippet">Relative uddg.</div>
</div>
<div class="result results_links web-result">
  <a class="result__a" href="https://example.com/five">Fifth</a>
  <div class="result__snippet">Fifth snippet.</div>
</div>
<div class="result results_links web-result">
  <a class="result__a" href="https://example.com/six">Sixth</a>
  <div class="result__snippet">Sixth snippet.</div>
</div>
<div class="result results_links web-result">
  <a class="result__a" href="https://example.com/seven">Seventh</a>
  <div class="result__snippet">Seventh snippet.</div>
</div>
<div class="result results_links web-result">
  <a class="result__a" href="https://example.com/eight">Eighth</a>
  <div class="result__snippet">Eighth snippet.</div>
</div>
<div class="result results_links web-result">
  <a class="result__a" href="https://example.com/nine">Ninth</a>
  <div class="result__snippet">Ninth snippet.</div>
</div>
</body></html>`

const pageHtml = `<!doctype html><html><head>
<title>Returns &amp; Refunds</title>
<style>.x{color:red}</style>
<script>var secret = 'script text'</script>
</head><body>
<h1>Returns Policy</h1>
<p>You can return items within <strong>seven days</strong> &amp; get a full refund.</p>
<noscript>Enable JavaScript &amp; reload.</noscript>
<ul><li>Keep the receipt.</li><li>Use the <a href="/returns/help">help page</a>.</li></ul>
<p>External <a href="https://docs.example.org/help?x=1&amp;y=2">docs</a> and <a href="javascript:alert(0)">bad link</a> and <a href="https://docs.example.org/help?x=1&amp;y=2">duplicate</a>.</p>
</body></html>`

function sendJson(res, status, value, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(typeof value === 'string' ? value : JSON.stringify(value))
}

before(async () => {
  server = createServer(async (req, res) => {
    res.on('error', () => {})
    const url = new URL(req.url, 'http://127.0.0.1')
    requests.push({ path: url.pathname, url: url.href, method: req.method, headers: { ...req.headers } })
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    const delay = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
    try {
      if (url.pathname === '/ddg') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(ddgHtml)
        return
      }
      if (url.pathname === '/ddg-big') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<a class="result__a" href="https://example.com/long">' + 'T'.repeat(1000) +
          '</a><div class="result__snippet">' + 'S'.repeat(1000) + '</div>' +
          '<a class="result__a" href="https://example.com/' + 'u'.repeat(3000) + '">Long URL</a>')
        return
      }
      if (url.pathname === '/custom-search') {
        sendJson(res, 200, { data: { items: [
          { name: 'Custom A', link: 'https://custom.example/a', desc: 'Desc A' },
          { name: 'Custom B', link: 'https://custom.example/b', desc: 'Desc B' },
          { name: 'Bad link', link: 'javascript:alert(1)', desc: 'bad' },
          { name: 'Custom C', link: 'https://custom.example/c', desc: 'Desc C' },
        ] } })
        return
      }
      if (url.pathname === '/custom-array') {
        sendJson(res, 200, [
          { title: 'Array A', url: 'https://array.example/a', snippet: 'Array snippet' },
        ])
        return
      }
      if (url.pathname === '/custom-map') {
        sendJson(res, 200, { payload: { hits: [{ t: 'Mapped', u: 'https://mapped.example/1', s: 'Mapped snippet' }] } })
        return
      }
      if (url.pathname === '/custom-bad') {
        sendJson(res, 200, '{"results":[')
        return
      }
      if (url.pathname === '/custom-500') {
        sendJson(res, 500, { error: 'provider failed secret-key-123' })
        return
      }
      if (url.pathname === '/custom-large') {
        sendJson(res, 200, { results: [{ title: 'x'.repeat(4096), url: 'https://large.example/', snippet: 's' }] })
        return
      }
      if (url.pathname === '/custom-slow') {
        await delay(500)
        sendJson(res, 200, { results: [] })
        return
      }
      if (url.pathname === '/brave') {
        assert.equal(req.headers['x-subscription-token'], 'brave-key')
        sendJson(res, 200, { web: { results: [
          { title: 'Brave A', url: 'https://brave.example/a', description: 'Brave snippet' },
        ] } })
        return
      }
      if (url.pathname === '/tavily') {
        assert.equal(req.headers.authorization, 'Bearer tavily-key')
        assert.deepEqual(JSON.parse(body), { query: 'hello', max_results: 2 })
        sendJson(res, 200, { results: [
          { title: 'Tavily A', url: 'https://tavily.example/a', content: 'Tavily snippet' },
        ] })
        return
      }
      if (url.pathname === '/serper') {
        assert.equal(req.headers['x-api-key'], 'serper-key')
        assert.deepEqual(JSON.parse(body), { q: 'hello', num: 2 })
        sendJson(res, 200, { organic: [
          { title: 'Serper A', link: 'https://serper.example/a', snippet: 'Serper snippet' },
        ] })
        return
      }
      if (url.pathname === '/exa') {
        assert.equal(req.headers['x-api-key'], 'exa-key')
        assert.deepEqual(JSON.parse(body), { query: 'hello', numResults: 2 })
        sendJson(res, 200, { results: [
          { title: 'Exa A', url: 'https://exa.example/a', text: 'Exa snippet' },
        ] })
        return
      }
      if (url.pathname === '/page') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(pageHtml)
        return
      }
      if (url.pathname === '/plain-page') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('hello &amp; world\r\nsecond line')
        return
      }
      if (url.pathname === '/json-page') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end('{"hello":"world"}')
        return
      }
      if (url.pathname === '/long-page') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<html><body><p>' + 'A'.repeat(5000) + '</p></body></html>')
        return
      }
      if (url.pathname === '/huge-page') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<html><body><p>' + 'B'.repeat(30000) + '</p></body></html>')
        return
      }
      if (url.pathname === '/escaped-page') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<html><body><p>' + '&quot;'.repeat(40000) + '</p></body></html>')
        return
      }
      if (url.pathname === '/redirect') {
        res.writeHead(302, { location: '/page' })
        res.end()
        return
      }
      if (url.pathname === '/binary') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.end(Buffer.from([1, 2, 3, 4]))
        return
      }
      if (url.pathname === '/large') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('x'.repeat(4096))
        return
      }
      if (url.pathname === '/large-chunked') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'transfer-encoding': 'chunked' })
        for (let i = 0; i < 8; i++) res.write('x'.repeat(512))
        res.end()
        return
      }
      if (url.pathname === '/bad-utf8') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(Buffer.from([0xff, 0xfe, 0x00]))
        return
      }
      if (url.pathname === '/notfound') {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('missing')
        return
      }
      if (url.pathname === '/slow-page') {
        await delay(500)
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<html><body>slow</body></html>')
        return
      }
      if (url.pathname === '/slow-body') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        res.write('early')
        await delay(500)
        res.end('late')
        return
      }
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
    } catch {
      res.destroy()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port
})

beforeEach(() => {
  requests.length = 0
})

after(async () => {
  server.closeAllConnections()
  await new Promise((resolvePromise) => server.close(resolvePromise))
})

test('webTools builds read-only host tools and rejects invalid options', () => {
  const tools = webTools({ search: { provider: 'duckduckgo' }, fetch: { allow: ['docs.example.org'] } })
  assert.deepEqual(tools.map((tool) => tool.name), ['web_search', 'web_fetch'])
  assert.equal(tools[0].requiresApproval, undefined)
  assert.equal(tools[1].requiresApproval, undefined)
  assert.equal(tools[0].parameters.query.required, true)
  assert.deepEqual(tools[0].parameters.count, { type: 'integer' })
  assert.equal(tools[1].parameters.url.required, true)
  assert.deepEqual(tools[1].parameters.format.enum, ['text', 'markdown'])
  assert.equal(webSearch().name, 'web_search')
  assert.equal(webFetch().name, 'web_fetch')
  assert.equal(webSearch({ name: 'search_web' }).name, 'search_web')
  assert.throws(() => webSearch({ provider: 'unknown' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webSearch({ name: 'bad name' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webSearch({ endpoint: 'ftp://example.com/' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webSearch({ endpoint: 'https://user:pass@example.com/' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webSearch({ timeoutMs: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => webFetch({ allow: 'example.org' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webFetch({ deny: ['bad host'] }), { code: 'INVALID_INPUT' })
  assert.throws(() => webFetch({ timeoutMs: 60_001 }), { code: 'INVALID_INPUT' })
  assert.throws(() => webFetch({ maxBytes: 5 * 1024 * 1024 }), { code: 'INVALID_INPUT' })
  assert.throws(() => webFetch({ allowPrivate: 'yes' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webFetch({ contentTypes: [] }), { code: 'INVALID_INPUT' })
  assert.throws(() => webFetch({ contentTypes: ['not-a-type'] }), { code: 'INVALID_INPUT' })
  assert.throws(() => webFetch({ fetchImpl: 'fetch' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webTools(null), { code: 'INVALID_INPUT' })
  assert.throws(() => webTools({ search: 'duckduckgo' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webTools({ authorize: 'yes' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webTools({ search: { authorize: 5 } }), { code: 'INVALID_INPUT' })
  assert.throws(() => webSearch({ apiKey: 'bad key' }), { code: 'INVALID_INPUT' })
  assert.throws(() => webFetch({ userAgent: 'bad\nagent' }), { code: 'INVALID_INPUT' })
})

test('web_search parses DuckDuckGo HTML, decodes uddg links and bounds count', async () => {
  const tool = webSearch({ endpoint: base + '/ddg' })
  const output = await invoke(tool, { query: '退货 policy' })
  assert.equal(output.query, '退货 policy')
  assert.equal(output.results.length, 5)
  assert.deepEqual(output.results[0], {
    title: 'Returns & Refunds',
    url: 'https://docs.example.org/returns?a=1&b=2',
    snippet: 'Seven-day returns & exchanges.',
  })
  assert.deepEqual(output.results[1], {
    title: 'Guide',
    url: 'https://example.com/guide',
    snippet: 'Direct guide snippet.',
  })
  assert.equal(output.results[2].url, 'https://relative.example/page')
  assert.equal(output.results.some((entry) => entry.url.startsWith('javascript:')), false)
  assert.equal(requests[0].path, '/ddg')
  assert.match(requests[0].url, /q=%E9%80%80%E8%B4%A7\+policy/)
  // No cookies or host credentials are sent.
  assert.equal(requests[0].headers.cookie, undefined)
  assert.equal(requests[0].headers.authorization, undefined)

  assert.equal((await invoke(tool, { query: 'x', count: 10 })).results.length, 8)
  assert.equal((await invoke(tool, { query: 'x', count: 1 })).results.length, 1)
  assert.equal((await invoke(tool, { query: 'x', count: WEB_MAX_RESULTS })).results.length, 8)

  // Direct helper returns the same structured shape.
  const direct = await searchWeb({ query: 'x', count: 2 }, { endpoint: base + '/ddg' })
  assert.equal(direct.results.length, 2)
  assert.equal(direct.results[0].title, 'Returns & Refunds')

  // Input and option validation.
  await rejectsWith(tool.invoke({ query: '' }, context()), 'INVALID_INPUT')
  await rejectsWith(tool.invoke({ query: 'x'.repeat(501) }, context()), 'INVALID_INPUT')
  await rejectsWith(tool.invoke({ query: '   ' }, context()), 'INVALID_INPUT')
  await rejectsWith(tool.invoke({ query: 'x', count: 0 }, context()), 'INVALID_INPUT')
  await rejectsWith(tool.invoke({ query: 'x', count: 11 }, context()), 'INVALID_INPUT')
  await rejectsWith(tool.invoke({ query: 'x', extra: true }, context()), 'INVALID_INPUT')
})

test('web_search bounds long titles, snippets and URLs in the output', async () => {
  const tool = webSearch({ endpoint: base + '/ddg-big' })
  const output = await invoke(tool, { query: 'long', count: 10 })
  assert.equal(output.results.length, 1)
  assert.equal(output.results[0].title.length, 300)
  assert.ok(output.results[0].title.endsWith('...'))
  assert.equal(output.results[0].snippet.length, 500)
  assert.ok(output.results[0].snippet.endsWith('...'))
  assert.ok(output.results[0].url.length <= 2048)
})

test('web_search custom JSON providers support paths, mapping, headers and host keys', async () => {
  const custom = webSearch({
    provider: 'custom',
    endpoint: base + '/custom-search',
    resultsPath: 'data.items',
    titlePath: 'name',
    urlPath: 'link',
    snippetPath: 'desc',
    queryParam: 'query',
    countParam: 'limit',
    headers: { 'x-test': 'yes' },
  })
  const output = await invoke(custom, { query: 'hello', count: 2 })
  assert.equal(output.results.length, 2)
  assert.deepEqual(output.results[0], {
    title: 'Custom A',
    url: 'https://custom.example/a',
    snippet: 'Desc A',
  })
  assert.equal(requests[0].headers['x-test'], 'yes')
  assert.equal(requests[0].headers.authorization, undefined)
  assert.match(requests[0].url, /query=hello/)
  assert.match(requests[0].url, /limit=2/)

  // Root array, default results path and map() are all supported.
  const arrayTool = webSearch({ provider: 'custom', endpoint: base + '/custom-array' })
  assert.equal((await invoke(arrayTool, { query: 'x' })).results[0].title, 'Array A')
  const mapTool = webSearch({
    provider: 'custom',
    endpoint: base + '/custom-map',
    map: (data) => data.payload.hits.map((hit) => ({ title: hit.t, url: hit.u, snippet: hit.s })),
  })
  assert.equal((await invoke(mapTool, { query: 'x' })).results[0].title, 'Mapped')

  // Host-owned API key: sent as Bearer, never read from the URL or echoed in errors.
  const keyTool = webSearch({
    provider: 'custom',
    endpoint: base + '/custom-search',
    resultsPath: 'data.items',
    apiKey: 'secret-key-123',
  })
  assert.equal((await invoke(keyTool, { query: 'x' })).results.length, 3)
  assert.equal(requests.at(-1).headers.authorization, 'Bearer secret-key-123')
  const failing = webSearch({ provider: 'custom', endpoint: base + '/custom-500', apiKey: 'secret-key-123' })
  const failure = await rejectsWith(invoke(failing, { query: 'x' }), 'TOOL_FAILED')
  assert.equal(failure.message.includes('secret-key-123'), false)

  process.env.DSH_TEST_WEB_KEY = 'env-key-456'
  try {
    const envTool = webSearch({
      provider: 'custom',
      endpoint: base + '/custom-search',
      resultsPath: 'data.items',
      apiKeyEnv: 'DSH_TEST_WEB_KEY',
    })
    await invoke(envTool, { query: 'x' })
    assert.equal(requests.at(-1).headers.authorization, 'Bearer env-key-456')
  } finally {
    delete process.env.DSH_TEST_WEB_KEY
  }

  // Malformed JSON, oversized response and timeout fail with fixed codes.
  await rejectsWith(invoke(webSearch({ provider: 'custom', endpoint: base + '/custom-bad' }), { query: 'x' }), 'INVALID_OUTPUT')
  await rejectsWith(
    invoke(webSearch({ provider: 'custom', endpoint: base + '/custom-large', maxBytes: 1024 }), { query: 'x' }),
    'INVALID_OUTPUT',
  )
  const slow = webSearch({ provider: 'custom', endpoint: base + '/custom-slow', timeoutMs: 100 })
  await rejectsWith(invoke(slow, { query: 'x' }), 'ABORTED')
})

test('web_search thin adapters send host keys to brave, tavily, serper and exa', async () => {
  const brave = await invoke(
    webSearch({ provider: 'brave', endpoint: base + '/brave', apiKey: 'brave-key' }),
    { query: 'hello', count: 2 },
  )
  assert.equal(brave.results[0].title, 'Brave A')
  assert.equal(brave.results[0].snippet, 'Brave snippet')

  const tavily = await invoke(
    webSearch({ provider: 'tavily', endpoint: base + '/tavily', apiKey: 'tavily-key' }),
    { query: 'hello', count: 2 },
  )
  assert.equal(tavily.results[0].snippet, 'Tavily snippet')

  const serper = await invoke(
    webSearch({ provider: 'serper', endpoint: base + '/serper', apiKey: 'serper-key' }),
    { query: 'hello', count: 2 },
  )
  assert.equal(serper.results[0].url, 'https://serper.example/a')

  const exa = await invoke(
    webSearch({ provider: 'exa', endpoint: base + '/exa', apiKey: 'exa-key' }),
    { query: 'hello', count: 2 },
  )
  assert.equal(exa.results[0].snippet, 'Exa snippet')

  // A missing host key fails closed with NOT_CONFIGURED, not a network request.
  requests.length = 0
  const missing = webSearch({ provider: 'tavily', endpoint: base + '/tavily', apiKeyEnv: 'DSH_TEST_MISSING_KEY' })
  await rejectsWith(invoke(missing, { query: 'hello' }), 'NOT_CONFIGURED')
  assert.equal(requests.length, 0)
})

test('web_fetch converts HTML to text and Markdown with title, entities and links', async () => {
  const tool = webFetch({ allowPrivate: true })
  const output = await invoke(tool, { url: base + '/page' })
  assert.equal(output.url, base + '/page')
  assert.equal(output.title, 'Returns & Refunds')
  assert.equal(output.format, 'text')
  assert.equal(output.truncated, false)
  assert.match(output.text, /Returns Policy/)
  assert.match(output.text, /You can return items within seven days & get a full refund\./)
  assert.match(output.text, /- Keep the receipt\./)
  assert.match(output.text, /Use the help page \(http:\/\/127\.0\.0\.1:\d+\/returns\/help\)\./)
  assert.match(output.text, /External docs \(https:\/\/docs\.example\.org\/help\?x=1&y=2\) and bad link/)
  assert.equal(output.text.includes('script text'), false)
  assert.equal(output.text.includes('color:red'), false)
  assert.equal(output.text.includes('Enable JavaScript'), false)
  assert.equal(output.text.includes('javascript:'), false)
  assert.deepEqual(output.links, [
    base + '/returns/help',
    'https://docs.example.org/help?x=1&y=2',
  ])

  const markdown = await invoke(tool, { url: base + '/page', format: 'markdown' })
  assert.equal(markdown.format, 'markdown')
  assert.match(markdown.text, /# Returns Policy/)
  assert.match(markdown.text, /\*\*seven days\*\*/)
  assert.match(markdown.text, /\[help page\]\(http:\/\/127\.0\.0\.1:\d+\/returns\/help\)/)
  assert.match(markdown.text, /\[docs\]\(https:\/\/docs\.example\.org\/help\?x=1&y=2\)/)
  assert.equal(markdown.text.includes('javascript:'), false)

  // Plain text and JSON are returned as text without HTML decoding or links.
  const plain = await invoke(tool, { url: base + '/plain-page' })
  assert.equal(plain.text, 'hello &amp; world\nsecond line')
  assert.equal(plain.title, '')
  assert.deepEqual(plain.links, [])
  const json = await invoke(tool, { url: base + '/json-page' })
  assert.equal(json.text, '{"hello":"world"}')
  assert.equal(json.title, '')
})

test('web_fetch blocks private addresses, credentials and non-http URLs by default', async () => {
  for (const address of [
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.5',
    '169.254.169.254', '100.64.0.1', '0.0.0.0', '198.18.0.1', '224.0.0.1',
    '255.255.255.255', '::1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '2001:db8::1',
  ]) {
    assert.equal(isPrivateAddress(address), true, address)
  }
  for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700::1111']) {
    assert.equal(isPrivateAddress(address), false, address)
  }

  const tool = webFetch()
  // Loopback literal URLs are rejected before any network request.
  await rejectsWith(invoke(tool, { url: base + '/page' }), 'DENIED')
  assert.equal(requests.length, 0)
  for (const url of [
    'http://10.0.0.1/', 'http://192.168.1.5/', 'http://172.16.0.1/', 'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/', 'http://0.0.0.0/', 'http://[::1]/', 'http://[fc00::1]/', 'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
  ]) {
    await rejectsWith(invoke(tool, { url }), 'DENIED')
  }
  // Non-IP hostnames are resolved and loopback/private answers are rejected.
  await rejectsWith(invoke(tool, { url: 'http://localhost:' + server.address().port + '/page' }), 'DENIED')
  // Credentials in the URL and non-http schemes are policy-blocked (even with allowPrivate).
  const open = webFetch({ allowPrivate: true })
  await rejectsWith(invoke(open, { url: 'http://user:pass@127.0.0.1:' + server.address().port + '/page' }), 'DENIED')
  for (const url of ['file:///etc/passwd', 'ftp://example.com/x', 'javascript:alert(1)', 'data:text/plain,x']) {
    await rejectsWith(invoke(open, { url }), 'DENIED')
  }
  await rejectsWith(invoke(open, { url: 'not a url' }), 'INVALID_INPUT')
  await rejectsWith(invoke(open, { url: 'https://example.com/' + 'a'.repeat(2100) }), 'INVALID_INPUT')
  await rejectsWith(invoke(open, { url: base + '/page', format: 'html' }), 'INVALID_INPUT')
  await rejectsWith(invoke(open, { url: base + '/page', maxChars: 60_001 }), 'INVALID_INPUT')
  assert.equal(requests.filter((entry) => entry.path === '/page').length, 0)
})

test('web_fetch enforces host allow/deny lists and allowPrivate opt-in', async () => {
  const allowed = webFetch({ allow: ['127.0.0.1'], allowPrivate: true })
  assert.equal((await invoke(allowed, { url: base + '/page' })).title, 'Returns & Refunds')

  const wrongHost = webFetch({ allow: ['docs.example.org'], allowPrivate: true })
  await rejectsWith(invoke(wrongHost, { url: base + '/page' }), 'DENIED')
  const suffixMismatch = webFetch({ allow: ['.example.org'], allowPrivate: true })
  await rejectsWith(invoke(suffixMismatch, { url: base + '/page' }), 'DENIED')
  const denied = webFetch({ allowPrivate: true, deny: ['127.0.0.1'] })
  await rejectsWith(invoke(denied, { url: base + '/page' }), 'DENIED')
  const denyWins = webFetch({ allow: ['127.0.0.1'], deny: ['127.0.0.1'], allowPrivate: true })
  await rejectsWith(invoke(denyWins, { url: base + '/page' }), 'DENIED')
  assert.equal(requests.filter((entry) => entry.path === '/page').length, 1)

  // Exact host vs `.suffix` matching, with a mocked transport and DNS answer.
  const respond = async (url) => new Response('<html><body>ok</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  })
  const lookupImpl = async () => [{ address: '93.184.216.34', family: 4 }]
  const exact = webFetch({ allow: ['example.org'], fetchImpl: respond, lookupImpl })
  await rejectsWith(invoke(exact, { url: 'https://sub.example.org/' }), 'DENIED')
  const suffix = webFetch({ allow: ['.example.org'], fetchImpl: respond, lookupImpl })
  assert.match((await invoke(suffix, { url: 'https://sub.example.org/' })).text, /ok/)
  const wildcard = webFetch({ allow: ['*.example.org'], fetchImpl: respond, lookupImpl })
  assert.match((await invoke(wildcard, { url: 'https://sub.example.org/' })).text, /ok/)
  const denySuffix = webFetch({ deny: ['.example.org'], fetchImpl: respond, lookupImpl })
  await rejectsWith(invoke(denySuffix, { url: 'https://sub.example.org/' }), 'DENIED')
  // DNS answers that resolve to a private address are blocked even for an allowlisted host.
  const resolvedPrivate = webFetch({
    allow: ['.example.org'],
    fetchImpl: respond,
    lookupImpl: async () => [{ address: '10.0.0.5', family: 4 }],
  })
  await rejectsWith(invoke(resolvedPrivate, { url: 'https://sub.example.org/' }), 'DENIED')
})

test('web_fetch rejects redirects, disallowed content types, oversized bodies and errors', async () => {
  const tool = webFetch({ allowPrivate: true, maxBytes: 1024 })
  await rejectsWith(invoke(tool, { url: base + '/redirect' }), 'DENIED')
  assert.equal(requests.some((entry) => entry.path === '/page'), false, 'redirect must not be followed')
  await rejectsWith(invoke(tool, { url: base + '/binary' }), 'INVALID_OUTPUT')
  await rejectsWith(invoke(tool, { url: base + '/notfound' }), 'TOOL_FAILED')
  await rejectsWith(invoke(tool, { url: base + '/large' }), 'INVALID_OUTPUT')
  await rejectsWith(invoke(tool, { url: base + '/large-chunked' }), 'INVALID_OUTPUT')
  await rejectsWith(invoke(tool, { url: base + '/bad-utf8' }), 'INVALID_OUTPUT')
  // The default 4 MiB cap accepts the small page.
  const normal = webFetch({ allowPrivate: true })
  assert.match((await invoke(normal, { url: base + '/page' })).text, /Returns Policy/)
})

test('web_fetch bounds maxChars and the encoded output with an explicit truncation', async () => {
  const tool = webFetch({ allowPrivate: true })
  const short = await invoke(tool, { url: base + '/long-page', maxChars: 100 })
  assert.equal(short.truncated, true)
  assert.ok(short.text.length <= 100)
  assert.ok(short.text.includes('[truncated]'))
  assert.ok(short.text.startsWith('AAAA'))

  const defaultCap = await invoke(tool, { url: base + '/huge-page' })
  assert.equal(defaultCap.truncated, true)
  assert.ok(defaultCap.text.length <= 20_000)
  assert.ok(defaultCap.text.includes('[truncated]'))
  assert.ok(Buffer.byteLength(JSON.stringify(defaultCap)) <= WEB_OUTPUT_MAX_BYTES)

  // JSON escaping expands a 30k-quote page beyond the tool runtime's 64 KiB output limit;
  // the fitter trims the text and keeps an explicit truncation marker.
  const largeCap = await invoke(tool, { url: base + '/escaped-page', maxChars: 60_000 })
  assert.equal(largeCap.truncated, true)
  assert.ok(largeCap.text.length <= 60_000)
  assert.ok(largeCap.text.includes('[truncated]'))
  assert.ok(Buffer.byteLength(JSON.stringify(largeCap)) <= WEB_OUTPUT_MAX_BYTES)

  // Direct helper applies the same bounds.
  const direct = await fetchWeb({ url: base + '/long-page', maxChars: 80 }, { allowPrivate: true })
  assert.equal(direct.truncated, true)
  assert.ok(direct.text.length <= 80)
})

test('web_fetch timeout and caller abort map to ABORTED', async () => {
  const slow = webFetch({ allowPrivate: true, timeoutMs: 100 })
  await rejectsWith(invoke(slow, { url: base + '/slow-page' }), 'ABORTED')
  await rejectsWith(invoke(slow, { url: base + '/slow-body' }), 'ABORTED')
  const searchSlow = webSearch({ provider: 'custom', endpoint: base + '/custom-slow', timeoutMs: 100 })
  await rejectsWith(invoke(searchSlow, { query: 'x' }), 'ABORTED')

  const tool = webFetch({ allowPrivate: true, timeoutMs: 5000 })
  const controller = new AbortController()
  const pending = tool.invoke({ url: base + '/slow-page' }, { principal: owner, signal: controller.signal })
  setTimeout(() => controller.abort(), 50)
  await rejectsWith(pending, 'ABORTED')
  await rejectsWith(tool.invoke({ url: base + '/page' }, { principal: owner, signal: controller.signal }), 'ABORTED')
  const searchController = new AbortController()
  const searchPending = webSearch({ endpoint: base + '/ddg' }).invoke(
    { query: 'x' },
    { principal: owner, signal: searchController.signal },
  )
  searchController.abort()
  await rejectsWith(searchPending, 'ABORTED')
})

test('authorization hooks deny before any provider or network access', async () => {
  const seen = []
  const search = webSearch({
    endpoint: base + '/ddg',
    authorize: async (principal, input, name) => {
      seen.push({ principal, input, name })
      return principal.user === 'lin'
    },
  })
  await rejectsWith(invoke(search, { query: 'x' }, other), 'DENIED')
  assert.equal(requests.length, 0)
  assert.deepEqual(seen[0].principal, other)
  assert.equal(seen[0].name, 'web_search')
  assert.equal(seen[0].input.query, 'x')
  const allowed = await invoke(search, { query: 'x' }, owner)
  assert.equal(allowed.results.length, 5)

  const fetch = webFetch({
    allowPrivate: true,
    authorize: (principal, input, name) => {
      seen.push({ principal, input, name })
      return principal.user === 'lin' && name === 'web_fetch'
    },
  })
  await rejectsWith(invoke(fetch, { url: base + '/page' }, other), 'DENIED')
  assert.equal(requests.some((entry) => entry.path === '/page'), false)
  assert.equal((await invoke(fetch, { url: base + '/page' }, owner)).title, 'Returns & Refunds')

  // Throwing or non-true authorizers fail closed.
  const throwing = webFetch({ allowPrivate: true, authorize: () => { throw new Error('no') } })
  await rejectsWith(invoke(throwing, { url: base + '/page' }), 'DENIED')
  const nonBoolean = webSearch({ endpoint: base + '/ddg', authorize: () => 'yes' })
  await rejectsWith(invoke(nonBoolean, { query: 'x' }), 'DENIED')

  // webTools combines the shared hook with tool-specific hooks: both must allow.
  const combined = webTools({
    authorize: (principal, input, name) => name !== 'web_fetch' || input.url.endsWith('/page'),
    search: { endpoint: base + '/ddg' },
    fetch: { allowPrivate: true },
  })
  assert.equal((await invoke(combined[0], { query: 'x' })).results.length, 5)
  assert.equal((await invoke(combined[1], { url: base + '/page' })).title, 'Returns & Refunds')
  await rejectsWith(invoke(combined[1], { url: base + '/plain-page' }), 'DENIED')
  const both = webTools({
    authorize: () => false,
    search: { endpoint: base + '/ddg', authorize: () => true },
  })
  await rejectsWith(invoke(both[0], { query: 'x' }), 'DENIED')

  // Direct helpers enforce the same authorizer.
  await rejectsWith(
    searchWeb({ query: 'x' }, { endpoint: base + '/ddg', authorize: () => false }),
    'DENIED',
  )
  await rejectsWith(
    fetchWeb({ url: base + '/page' }, { allowPrivate: true, authorize: () => false }),
    'DENIED',
  )

  // An allowlist revoked between the pre-check and the post-call re-check still denies.
  let checks = 0
  const revoked = webFetch({
    allowPrivate: true,
    authorize: async () => {
      checks += 1
      return checks <= 1
    },
  })
  await rejectsWith(invoke(revoked, { url: base + '/page' }), 'DENIED')
  assert.equal(checks, 2)
})
