import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { AppError } from '@yuhangwu97/dsh-app-sdk'
import { createHttpHandler, createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { startDemoServer } from '../examples/server.mjs'

const headers = { authorization: 'Bearer demo-session', 'content-type': 'application/json' }
const sse = { accept: 'text/event-stream' }
const search = { query: 'returns' }
const passage = { id: 'returns#p1', revision: '1', text: '7 days' }

async function listen(gateway, options) {
  const server = createServer(createHttpHandler(gateway, options)).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

function url(server, path) {
  return 'http://127.0.0.1:' + server.address().port + path
}

function post(server, path, body, extra) {
  return fetch(url(server, path), {
    method: 'POST',
    headers: { ...headers, ...extra },
    body: body instanceof Buffer ? body : JSON.stringify(body),
  })
}

function events(text) {
  return text
    .trim()
    .split('\n\n')
    .map((frame) => {
      const [event, data] = frame.split('\n')
      return [event.slice(7), JSON.parse(data.slice(6))]
    })
}

test('loopback demo runs DSH, a real host tool, optional plugins and cited knowledge offline', async () => {
  await using server = await startDemoServer()
  assert.equal(server.address().address, '127.0.0.1')
  const run = await post(server, '/v1/run', { input: 'Check order A41' })
  assert.equal(run.status, 200)
  const result = await run.json()
  assert.deepEqual(result.receipts, ['lookup_order'])
  assert.equal(result.modelCalls, 2)
  const hits = await post(server, '/v1/search', { ...search, limit: 1 })
  assert.equal((await hits.json())[0].id, passage.id)
  const ask = await post(server, '/v1/ask', { ...search, question: 'How long?' }, sse)
  const frames = events(await ask.text())
  assert.equal(frames.at(-1)[0], 'response')
  assert.deepEqual(frames.at(-1)[1].citations, [{ id: passage.id, revision: '1' }])
  assert.match(frames.at(-1)[1].answer, /7 days/)

  await using plugins = await startDemoServer({ plugins: true })
  const computed = await post(plugins, '/v1/run', { input: 'A41' })
  assert.deepEqual((await computed.json()).executedTools, ['lookup_order', 'evaluate_expression'])
})

test('rejects unexpected routes, credentials, content types and client identity or configuration', async () => {
  let calls = 0
  const gateway = createTenantGateway({
    tenants: [],
    authenticate: () => {
      calls++
      return null
    },
  })
  await using server = await listen(gateway)
  const path = '/v1/search'
  const method = await fetch(url(server, path))
  assert.equal(method.status, 405)
  assert.equal(method.headers.get('allow'), 'POST')
  assert.equal((await post(server, path + '?tenant=shop', search)).status, 404)
  const missing = await fetch(url(server, path), { method: 'POST' })
  assert.equal(missing.status, 401)
  assert.equal(missing.headers.get('www-authenticate'), 'Bearer')
  assert.equal((await post(server, path, search, { authorization: 'Bearer one two' })).status, 401)
  assert.equal((await post(server, path, search, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post(server, path, search, { 'content-encoding': 'gzip' })).status, 415)
  for (const [route, data] of [
    [path, { ...search, user: 'x' }],
    [path, { ...search, tenant: 'x' }],
    [path, { ...search, limit: 0 }],
    [path, { ...search, limit: 51 }],
    [path, { ...search, limit: '1' }],
    [path, null],
    [path, []],
    [path, Buffer.from('{')],
    [path, Buffer.concat([Buffer.from('{"query":"'), Buffer.from([255]), Buffer.from('"}')])],
    ['/v1/ask', { ...search, question: ' ', principal: {} }],
    ['/v1/run', { input: 'x', model: {} }],
    ['/v1/run', { input: 'x', session: 'other' }],
    ['/v1/chat', { input: 'x' }],
    ['/v1/chat', { thread: ' ', input: 'x' }],
    ['/v1/chat', { thread: 'x'.repeat(257), input: 'x' }],
    ['/v1/chat', { thread: 't', input: 'x', tenant: 'other' }],
    ['/v1/chat', { thread: 't', input: 'x', memory: { turns: [] } }],
    ['/v1/chat', { thread: 't', input: 'x', preferences: { role: 'admin' } }],
    ['/v1/team', { input: ' ' }],
    ['/v1/team', { input: 'x', user: 'other' }],
    ['/v1/team', { input: 'x', agents: ['other'] }],
    ['/v1/team', { input: 'x', maxDelegations: 100 }],
    ['/v1/team', { input: 'x', trace: true }],
  ]) {
    const response = await post(server, route, data, sse)
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: { code: 'INVALID_INPUT' } })
  }
  assert.equal(calls, 0)
})

const optionalRoutes = [
  ['/v1/chat', { thread: 'thread-a', input: 'What next?' }, 'MEMORY_CONFLICT', 409],
  ['/v1/team', { input: 'Check stock' }, 'DELEGATION_LIMIT', 502],
]

test('chat and team dispatch the bearer session and project only completed public fields', async () => {
  const visible = {
    text: 'done',
    receipts: ['lookup'],
    executedTools: ['lookup'],
    modelCalls: 2,
    usage: null,
  }
  const calls = []
  function reply(...args) {
    assert.ok(args.pop() instanceof AbortSignal)
    calls.push(args)
    return {
      ...visible,
      runtimeStatus: 'completed',
      trace: { runId: 'private' },
      delegations: [{ prompt: 'private' }],
      turns: ['private'],
      preferences: { role: 'private' },
    }
  }
  await using server = await listen({
    chat: (...args) => reply('chat', ...args),
    team: (...args) => reply('team', ...args),
  })
  for (const [route, body] of optionalRoutes) {
    const json = await post(server, route, body)
    assert.equal(json.status, 200)
    assert.deepEqual(await json.json(), visible)
    const stream = await post(server, route, body, sse)
    assert.deepEqual(events(await stream.text()), [
      ['status', { status: 'processing' }],
      ['response', visible],
    ])
  }
  const chat = ['chat', 'demo-session', 'thread-a', 'What next?']
  const team = ['team', 'demo-session', 'Check stock']
  assert.deepEqual(calls, [chat, chat, team, team])
})

test('chat and team return safe errors for missing capabilities, conflicts, limits and partial results', async () => {
  await using legacy = await listen({ run: assert.fail, ask: assert.fail, search: assert.fail })
  await using rejected = await listen({
    chat() {
      throw new AppError('MEMORY_CONFLICT', 'private')
    },
    team() {
      throw new AppError('DELEGATION_LIMIT', 'private')
    },
  })
  const partial = () => ({
    runtimeStatus: 'running',
    text: 'private',
    receipts: [],
    executedTools: [],
    modelCalls: 1,
    usage: null,
  })
  await using incomplete = await listen({ chat: partial, team: partial })
  for (const [route, body, code, status] of optionalRoutes) {
    for (const [server, expectedCode, expectedStatus] of [
      [legacy, 'NOT_CONFIGURED', 503],
      [rejected, code, status],
      [incomplete, 'INVALID_OUTPUT', 502],
    ]) {
      const json = await post(server, route, body)
      const payload = { error: { code: expectedCode } }
      assert.equal(json.status, expectedStatus)
      assert.deepEqual(await json.json(), payload)
      const stream = await post(server, route, body, sse)
      assert.deepEqual(events(await stream.text()), [
        ['status', { status: 'processing' }],
        ['error', payload],
      ])
    }
  }
})

test('body limit counts bytes, including streamed uploads, and duplicate credentials fail closed', async () => {
  await using server = await listen({}, { maxBodyBytes: 16 })
  const path = '/v1/search'
  assert.equal((await post(server, path, { query: '退货' })).status, 413)
  for (const duplicate of [true, false]) {
    const req = request(url(server, path), {
      method: 'POST',
      headers: duplicate ? { ...headers, authorization: ['Bearer one', 'Bearer two'] } : headers,
    })
    const received = once(req, 'response')
    req.write('{"query":"')
    req.end('abcdefgh"}')
    const [response] = await received
    response.resume()
    assert.equal(response.statusCode, duplicate ? 401 : 413)
  }
})

test('bearer maps to the host session and a revoked result never enters the event stream', async () => {
  let active = true
  const gateway = createTenantGateway({
    authenticate: (token) =>
      active && token === 'demo-session' ? { tenant: 'host', user: 'lin' } : null,
    tenants: [
      {
        tenant: 'host',
        agent: {},
        knowledge: {
          async search(_query, principal, limit) {
            assert.deepEqual(principal, { tenant: 'host', user: 'lin' })
            assert.equal(limit, 1)
            active = false
            return [{ ...passage, text: 'private' }]
          },
        },
      },
    ],
  })
  await using server = await listen(gateway)
  const res = await post(
    server,
    '/v1/search',
    { ...search, limit: 1 },
    { ...sse, 'x-user': 'other' },
  )
  assert.equal(res.status, 200)
  assert.deepEqual(events(await res.text()), [
    ['status', { status: 'processing' }],
    ['error', { error: { code: 'DENIED' } }],
  ])
  const stale = await post(server, '/v1/search', search)
  assert.equal(stale.status, 403)
  assert.deepEqual(await stale.json(), { error: { code: 'DENIED' } })
})

test('SSE heartbeats precede a single projected result, with no intermediate model or tool data', async () => {
  const ready = Promise.withResolvers()
  await using server = await listen(
    {
      async run() {
        await ready.promise
        return {
          text: 'complete\n\nevent: error',
          receipts: ['lookup'],
          executedTools: ['lookup'],
          modelCalls: 1,
          runtimeStatus: 'completed',
          args: 'private',
          prompt: 'private',
          usage: {
            inputTokens: 1,
            outputTokens: 1,
            totalTokens: 2,
            cacheReadTokens: null,
            secret: 'private',
          },
        }
      },
    },
    { heartbeatMs: 10, timeoutMs: 3000 },
  )
  const response = await post(server, '/v1/run', { input: 'private' }, sse)
  assert.match(response.headers.get('content-type'), /^text\/event-stream/)
  assert.match(response.headers.get('cache-control'), /no-store/)
  let raw = ''
  for await (const chunk of response.body) {
    raw += Buffer.from(chunk).toString()
    if (raw.includes('event: heartbeat')) ready.resolve()
  }
  assert.doesNotMatch(raw, /private|demo-session/)
  const frames = events(raw)
  assert.equal(frames[0][0], 'status')
  assert.equal(frames[1][0], 'heartbeat')
  assert.equal(frames.filter(([type]) => type === 'response').length, 1)
  assert.equal(frames.at(-1)[1].text, 'complete\n\nevent: error')
})

test('failure codes are allowlisted and malformed upstream responses never escape', async () => {
  for (const [error, status, code] of [
    [new AppError('TENANT_BUSY', 'private'), 429, 'TENANT_BUSY'],
    [new AppError('INSUFFICIENT_EVIDENCE'), 422, 'INSUFFICIENT_EVIDENCE'],
    [new AppError('private'), 500, 'RUNTIME_FAILED'],
    [Error('private'), 500, 'RUNTIME_FAILED'],
    [null, 502, 'INVALID_OUTPUT'],
  ]) {
    await using server = await listen({
      async search() {
        if (error) throw error
        return [{ id: 'private' }]
      },
    })
    const res = await post(server, '/v1/search', search, {
      accept: 'text/event-stream;q=0, application/json',
    })
    assert.equal(res.status, status)
    assert.deepEqual(await res.json(), { error: { code } })
  }
})

test('deadline covers incomplete uploads and callbacks that ignore abort', async () => {
  let signal
  const release = Promise.withResolvers()
  await using server = await listen(
    {
      async search(_session, _query, _limit, stop) {
        signal = stop
        await release.promise
        return [passage]
      },
    },
    { timeoutMs: 60 },
  )
  const req = request(url(server, '/v1/search'), { method: 'POST', headers })
  const received = once(req, 'response')
  req.write('{')
  const [response] = await received
  response.resume()
  req.end()
  assert.equal(response.statusCode, 504)
  assert.equal(signal, undefined)
  const stream = await post(server, '/v1/search', search, sse)
  const frames = events(await stream.text())
  release.resolve()
  assert.equal(signal.aborted, true)
  assert.deepEqual(frames.at(-1), ['error', { error: { code: 'TIMEOUT' } }])
})

test('closing a response cancels in-flight gateway work', { timeout: 5000 }, async () => {
  const stopped = Promise.withResolvers()
  await using server = await listen({
    async ask(_session, _query, _question, signal) {
      await once(signal, 'abort')
      stopped.resolve()
      throw new AppError('ABORTED')
    },
  })
  const response = await post(server, '/v1/ask', { ...search, question: 'How long?' }, sse)
  await response.body.cancel()
  await stopped.promise
})

test('HTTP limits must be positive integers', () => {
  for (const options of [{ timeoutMs: -1 }, { maxBodyBytes: 0 }, { heartbeatMs: 1.5 }])
    assert.throws(() => createHttpHandler({}, options), { code: 'INVALID_INPUT' })
})

test('demo team remembers only a selected order in the original thread and responds over SSE', async () => {
  await using server = await startDemoServer()
  const chat = (thread, input, extra) => post(server, '/v1/chat', { thread, input }, extra)
  const first = await chat('one', 'Remember order A41')
  assert.equal(first.status, 200)
  const next = await chat('one', 'When was it delivered?', sse)
  const [event, result] = events(await next.text()).at(-1)
  assert.equal(event, 'response')
  assert.match(result.text, /delivered 3 days ago/)
  assert.deepEqual(result.receipts, ['delegate'])
  assert.equal(result.modelCalls, 4)
  assert.ok(!('trace' in result || 'delegations' in result))
  const other = await chat('two', 'When was it delivered?')
  assert.equal(other.status, 400)
  assert.deepEqual(await other.json(), { error: { code: 'INVALID_INPUT' } })
})
