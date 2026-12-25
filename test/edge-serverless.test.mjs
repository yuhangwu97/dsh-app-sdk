import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createApp, createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { AppError, DSH_ERROR_CODES, DSH_ERROR_DEFAULTS } from '../dist/contracts/errors.js'
import {
  createEdgeHandler,
  createFetchHandler,
  createVercelEdgeHandler,
  createCloudflareWorker,
  createDenoHandler,
  createBunHandler,
  createServerlessHandler,
} from '../dist/gateway/edge.js'

const BASE = 'http://edge.test'
const owner = { tenant: 'shop', user: 'lin' }
const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadTokens: null }

function post(path, body, headers = {}) {
  return new Request(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function authPost(path, body, token = 'edge-key', extra = {}) {
  return post(path, body, { authorization: 'Bearer ' + token, ...extra })
}

async function readSse(response) {
  const text = await response.text()
  return text.split('\n\n').filter((block) => block.trim()).map((block) => {
    const name = /^event: (.*)$/m.exec(block)?.[1]
    const data = /^data: (.*)$/m.exec(block)?.[1]
    return { event: name, data: data ? JSON.parse(data) : undefined }
  })
}

function lookupTool(calls = []) {
  return tool({
    name: 'lookup', description: 'Look up an order', input: z.object({ id: z.string() }), output: z.object({ days: z.int() }),
    authorize: (who, args) => who.tenant === 'shop' && who.user === 'lin' && args.id === 'A41',
    execute: (args) => { calls.push(args); return { days: 4 } },
  })
}

test('edge handler serves /v1/run with Bearer auth, validation, 404/405 and JSON projection', async () => {
  const seen = []
  const handler = createEdgeHandler({
    apiKey: 'edge-key', tenant: 'shop',
    run: async (input, context) => {
      seen.push({ input, path: context.path, principal: context.principal, who: context.who })
      return { text: 'echo:' + input, receipts: ['lookup'], modelCalls: 1, usage }
    },
  })
  const ok = await handler(authPost('/v1/run', { input: 'hello' }))
  assert.equal(ok.status, 200)
  assert.match(ok.headers.get('content-type'), /application\/json/)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await ok.json(), { text: 'echo:hello', receipts: ['lookup'], modelCalls: 1, usage })
  assert.deepEqual(seen, [{ input: 'hello', path: '/v1/run', principal: { tenant: 'shop', user: 'api-key' }, who: { tenant: 'shop', user: 'api-key' } }])

  const missing = await handler(post('/v1/run', { input: 'hello' }))
  assert.equal(missing.status, 401)
  assert.equal(missing.headers.get('www-authenticate'), 'Bearer')
  assert.equal((await missing.json()).error.code, 'UNAUTHORIZED')
  const wrong = await handler(authPost('/v1/run', { input: 'hello' }, 'wrong'))
  assert.equal(wrong.status, 401)
  assert.equal((await wrong.json()).error.code, 'UNAUTHORIZED')

  const notFound = await handler(post('/v1/unknown', { input: 'x' }, { authorization: 'Bearer edge-key' }))
  assert.equal(notFound.status, 404)
  assert.equal((await notFound.json()).error.code, 'NOT_FOUND')
  const method = await handler(new Request(BASE + '/v1/run', { method: 'GET' }))
  assert.equal(method.status, 405)
  assert.equal(method.headers.get('allow'), 'POST')
  assert.equal((await method.json()).error.code, 'METHOD_NOT_ALLOWED')
  const options = await handler(new Request(BASE + '/v1/run', { method: 'OPTIONS' }))
  assert.equal(options.status, 405)

  const badType = await handler(post('/v1/run', { input: 'x' }, { authorization: 'Bearer edge-key', 'content-type': 'text/plain' }))
  assert.equal(badType.status, 415)
  assert.equal((await badType.json()).error.code, 'UNSUPPORTED_MEDIA_TYPE')
  const badJson = await handler(post('/v1/run', '{bad', { authorization: 'Bearer edge-key' }))
  assert.equal(badJson.status, 400)
  assert.equal((await badJson.json()).error.code, 'INVALID_INPUT')
  const unknownField = await handler(authPost('/v1/run', { input: 'x', extra: true }))
  assert.equal(unknownField.status, 400)
  const missingInput = await handler(authPost('/v1/run', {}))
  assert.equal(missingInput.status, 400)
  const arrayBody = await handler(post('/v1/run', '[]', { authorization: 'Bearer edge-key' }))
  assert.equal(arrayBody.status, 400)
})

test('edge handler supports authenticate callback, tenant isolation and allowAnonymous', async () => {
  const seen = []
  let authCalls = 0
  const handler = createEdgeHandler({
    tenant: 'shop',
    authenticate: async (request) => {
      authCalls++
      assert.equal(typeof request.headers.get('authorization'), 'string')
      return request.headers.get('authorization') === 'Bearer good' ? owner : null
    },
    run: async (input, context) => { seen.push(context.principal); return { text: input } },
  })
  assert.equal((await handler(post('/v1/run', { input: 'x' }))).status, 401)
  const denied = await handler(post('/v1/run', { input: 'x' }, { authorization: 'Bearer bad' }))
  assert.equal(denied.status, 401)
  assert.equal((await denied.json()).error.code, 'UNAUTHORIZED')
  const ok = await handler(post('/v1/run', { input: 'x' }, { authorization: 'Bearer good' }))
  assert.equal(ok.status, 200)
  assert.deepEqual(seen, [owner])
  assert.equal(authCalls, 3)

  const tenantHandler = createEdgeHandler({
    tenant: 'shop', apiKey: 'key',
    authenticate: async () => ({ tenant: 'other', user: 'mallory' }),
    run: async () => ({ text: 'no' }),
  })
  const cross = await tenantHandler(authPost('/v1/run', { input: 'x' }, 'key'))
  assert.equal(cross.status, 403)
  assert.equal((await cross.json()).error.code, 'DENIED')

  const deniedHandler = createEdgeHandler({
    authenticate: async () => { throw new AppError('DENIED') },
    run: async () => ({ text: 'no' }),
  })
  assert.equal((await deniedHandler(post('/v1/run', { input: 'x' }))).status, 403)
  const throwingHandler = createEdgeHandler({
    authenticate: async () => { throw new Error('auth secret') },
    run: async () => ({ text: 'no' }),
  })
  const thrown = await throwingHandler(post('/v1/run', { input: 'x' }))
  assert.equal(thrown.status, 401)
  assert.doesNotMatch(JSON.stringify(await thrown.json()), /auth secret/)

  const invalidPrincipal = createEdgeHandler({ authenticate: async () => ({ tenant: 'shop', user: '' }), run: async () => ({ text: 'no' }) })
  assert.equal((await invalidPrincipal(post('/v1/run', { input: 'x' }))).status, 401)

  const anonymous = createEdgeHandler({ allowAnonymous: true, run: async (input, context) => ({ text: input + ':' + context.principal.tenant + ':' + context.principal.user }) })
  const anon = await anonymous(post('/v1/run', { input: 'hi' }))
  assert.equal(anon.status, 200)
  assert.equal((await anon.json()).text, 'hi:local:anonymous')
})

test('edge handler runs createAgent/scripted HostModel tool loops and /v1/ask citations', async () => {
  const calls = []
  const agent = createAgent({ tools: [lookupTool(calls)], requiredTools: ['lookup'], model: scripted({ tool: 'lookup', args: { id: 'A41' } }, 'Four days left.') })
  const handler = createEdgeHandler({ agent, apiKey: 'key', tenant: 'shop', authenticate: async () => owner })
  const run = await handler(authPost('/v1/run', { input: 'check A41' }, 'key'))
  assert.equal(run.status, 200)
  const runBody = await run.json()
  assert.equal(runBody.text, 'Four days left.')
  assert.deepEqual(runBody.executedTools, ['lookup'])
  assert.equal(runBody.modelCalls, 2)
  assert.deepEqual(runBody.usage, { inputTokens: 20, outputTokens: 10, totalTokens: 30, cacheReadTokens: null })
  assert.deepEqual(calls, [{ id: 'A41' }])

  const chat = await handler(authPost('/v1/chat', { thread: 't1', input: 'check A41' }, 'key'))
  assert.equal(chat.status, 200)
  assert.equal((await chat.json()).text, 'Four days left.')

  const askAgent = { run: async (input) => ({ text: 'Refund 30 days', citations: [{ id: 'p#p1', revision: 'r1' }] }) }
  const askHandler = createEdgeHandler({ agent: askAgent, allowAnonymous: true })
  const ask = await askHandler(post('/v1/ask', { query: 'refund', question: 'How long?' }))
  assert.equal(ask.status, 200)
  assert.deepEqual(await ask.json(), { answer: 'Refund 30 days', citations: [{ id: 'p#p1', revision: 'r1' }] })
  const askOnly = createEdgeHandler({ run: async (input, context) => ({ text: context.query + '|' + input }), allowAnonymous: true })
  const askBody = await (await askOnly(post('/v1/ask', { query: 'q', question: 'what' }))).json()
  assert.deepEqual(askBody, { answer: 'q|what', citations: [] })
})

test('edge handler wraps createApp with its own session authentication', async () => {
  const calls = []
  const app = await createApp({
    tenant: 'shop',
    authenticate: (session) => session === 'lin-session' ? owner : null,
    model: scripted({ tool: 'lookup', args: { id: 'A41' } }, 'App done.'),
    tools: [lookupTool(calls)],
  })
  const handler = createEdgeHandler({ app })
  const res = await handler(post('/v1/app', { session: 'lin-session', input: 'check A41' }))
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.status, 'completed')
  assert.equal(body.text, 'App done.')
  assert.equal(body.modelCalls, 2)
  assert.deepEqual(body.receipts, ['lookup'])
  assert.deepEqual(calls, [{ id: 'A41' }])
  const badSession = await handler(post('/v1/app', { session: 'bad', input: 'check A41' }))
  assert.equal(badSession.status, 403)
  assert.equal((await badSession.json()).error.code, 'DENIED')
  const viaHeader = await handler(post('/v1/app', { input: 'check A41' }, { 'x-session': 'lin-session' }))
  assert.equal(viaHeader.status, 200)
  const runRoute = await handler(post('/v1/run', { session: 'lin-session', input: 'check A41' }))
  assert.equal(runRoute.status, 200)
})

test('edge SSE streams status/progress/heartbeat/response from a plain run with backpressure and cleanup', async () => {
  let aborted = false
  const handler = createEdgeHandler({
    apiKey: 'key', heartbeatMs: 5,
    run: async (input, context) => {
      context.signal.addEventListener('abort', () => { aborted = true }, { once: true })
      await new Promise((resolve) => setTimeout(resolve, 35))
      return { text: 'streamed text', citations: [{ id: 'p#p1', revision: 'r1' }], usage }
    },
  })
  const res = await handler(authPost('/v1/run', { input: 'hello', stream: true }, 'key'))
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/event-stream/)
  assert.equal(res.headers.get('x-accel-buffering'), 'no')
  const events = await readSse(res)
  const names = events.map((entry) => entry.event)
  assert.equal(names[0], 'status')
  assert.equal(names.includes('heartbeat'), true)
  assert.equal(names.at(-1), 'response')
  const delta = events.find((entry) => entry.event === 'progress' && entry.data.type === 'text.delta')
  assert.equal(delta.data.text, 'streamed text')
  const citation = events.find((entry) => entry.event === 'progress' && entry.data.type === 'citation')
  assert.deepEqual(citation.data.citation, { id: 'p#p1', revision: 'r1' })
  assert.deepEqual(events.at(-1).data, { text: 'streamed text', citations: [{ id: 'p#p1', revision: 'r1' }], usage })
  // Accept header triggers SSE without a body stream flag; reader.cancel() aborts the run.
  let cancelledRun = null
  const cancelHandler = createEdgeHandler({
    allowAnonymous: true, heartbeatMs: 0,
    run: async (input, context) => {
      context.signal.addEventListener('abort', () => { cancelledRun = true }, { once: true })
      await new Promise(() => {})
    },
  })
  const cancelled = await cancelHandler(post('/v1/run', { input: 'wait' }, { accept: 'text/event-stream' }))
  assert.equal(cancelled.status, 200)
  const reader = cancelled.body.getReader()
  const first = await reader.read()
  assert.match(new TextDecoder().decode(first.value), /event: status/)
  await reader.cancel()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(cancelledRun, true)
})

test('edge SSE streams an agent HostModel run and a request abort closes the stream', async () => {
  const agent = createAgent({ tools: [lookupTool()], model: scripted({ tool: 'lookup', args: { id: 'A41' } }, 'SSE final.') })
  const handler = createEdgeHandler({ agent, allowAnonymous: true, heartbeatMs: 0, authenticate: async () => owner })
  const res = await handler(post('/v1/run', { input: 'check', stream: true }))
  assert.equal(res.status, 200)
  const events = await readSse(res)
  const names = events.map((entry) => entry.event)
  assert.equal(names[0], 'status')
  assert.equal(names.at(-1), 'response')
  assert.ok(events.some((entry) => entry.event === 'progress' && entry.data.type === 'text.delta'))
  assert.ok(events.some((entry) => entry.event === 'progress' && entry.data.type === 'run.finish'))
  assert.equal(events.at(-1).data.text, 'SSE final.')

  let aborted = false
  const slow = createEdgeHandler({
    allowAnonymous: true, heartbeatMs: 0,
    run: async (input, context) => {
      context.signal.addEventListener('abort', () => { aborted = true }, { once: true })
      await new Promise(() => {})
    },
  })
  const controller = new AbortController()
  const request = new Request(BASE + '/v1/run', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: 'wait', stream: true }), signal: controller.signal,
  })
  const streaming = await slow(request)
  const reader = streaming.body.getReader()
  await reader.read()
  controller.abort()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(aborted, true)
  await reader.cancel().catch(() => {})
})

test('edge SSE emits error events and non-stream timeout/errors map to fixed codes', async () => {
  const failing = createEdgeHandler({
    allowAnonymous: true, heartbeatMs: 0,
    run: async () => { throw new AppError('TOOL_FAILED') },
  })
  const sse = await failing(post('/v1/run', { input: 'x', stream: true }))
  const events = await readSse(sse)
  assert.equal(events.at(-1).event, 'error')
  assert.equal(events.at(-1).data.error.code, 'TOOL_FAILED')
  assert.doesNotMatch(JSON.stringify(events), /secret/)

  const hanging = createEdgeHandler({ allowAnonymous: true, timeoutMs: 25, run: async () => await new Promise(() => {}) })
  const timed = await hanging(post('/v1/run', { input: 'x' }))
  assert.equal(timed.status, DSH_ERROR_DEFAULTS.TIMEOUT.status)
  assert.equal((await timed.json()).error.code, 'TIMEOUT')

  const unknown = createEdgeHandler({ allowAnonymous: true, run: async () => { throw new Error('upstream secret') } })
  const failed = await unknown(post('/v1/run', { input: 'x' }))
  assert.equal(failed.status, 500)
  const failedBody = await failed.json()
  assert.equal(failedBody.error.code, 'RUNTIME_FAILED')
  assert.doesNotMatch(JSON.stringify(failedBody), /upstream secret/)

  const all = createEdgeHandler({ allowAnonymous: true, run: async () => { throw new AppError('ABORTED') } })
  assert.equal((await all(post('/v1/run', { input: 'x' }))).status, DSH_ERROR_DEFAULTS.ABORTED.status)
})

test('edge handler maps all 26 error codes to status and code JSON without details', async () => {
  for (const code of DSH_ERROR_CODES) {
    const handler = createEdgeHandler({
      allowAnonymous: true,
      run: async () => { throw new AppError(code) },
    })
    const res = await handler(post('/v1/run', { input: 'x' }))
    assert.equal(res.status, DSH_ERROR_DEFAULTS[code].status, code)
    const body = await res.json()
    assert.equal(body.error.code, code)
    assert.equal(typeof body.error.hint, 'string')
    assert.equal(body.error.retryable, DSH_ERROR_DEFAULTS[code].retryable)
    assert.equal(Object.hasOwn(body.error, 'detail'), false)
  }
})

test('edge handler supports custom handler, CORS preflight and anonymous config', async () => {
  const handler = createEdgeHandler({
    allowAnonymous: true, cors: { origin: 'https://app.example', credentials: true },
    handler: async (request, context) => {
      assert.equal(context.path, '/v1/app')
      return new Response(JSON.stringify({ custom: true, user: context.principal.user }), { status: 201, headers: { 'content-type': 'application/json' } })
    },
  })
  const preflight = await handler(new Request(BASE + '/v1/run', {
    method: 'OPTIONS', headers: { origin: 'https://app.example', 'access-control-request-method': 'POST' },
  }))
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://app.example')
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true')
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/)
  const custom = await handler(post('/v1/app', { input: 'x' }))
  assert.equal(custom.status, 201)
  assert.deepEqual(await custom.json(), { custom: true, user: 'anonymous' })
  assert.equal(custom.headers.get('access-control-allow-origin'), 'https://app.example')

  const resultHandler = createEdgeHandler({
    allowAnonymous: true,
    handler: async () => ({ text: 'from handler', modelCalls: 0 }),
  })
  const result = await resultHandler(post('/v1/run', { input: 'x' }))
  assert.deepEqual(await result.json(), { text: 'from handler', modelCalls: 0 })
})

test('edge module is self-contained and edge-safe (no Node-only APIs or imports)', async () => {
  const source = await readFile('src/gateway/edge.ts', 'utf8')
  assert.doesNotMatch(source, /from ['"]node:/)
  assert.doesNotMatch(source, /\bBuffer\b/)
  assert.doesNotMatch(source, /\bprocess\./)
  assert.doesNotMatch(source, /\brequire\(/)
  assert.match(source, /Web Fetch API edge\/serverless adapter/)
  const built = await readFile('dist/gateway/edge.js', 'utf8')
  assert.doesNotMatch(built, /from ['"]node:/)
  assert.doesNotMatch(built, /\bBuffer\b/)
  assert.equal(typeof createFetchHandler, 'function')
  assert.equal(createFetchHandler, createEdgeHandler)
  assert.equal(createVercelEdgeHandler, createEdgeHandler)
  assert.equal(createCloudflareWorker, createEdgeHandler)
  assert.equal(createDenoHandler, createEdgeHandler)
  assert.equal(createBunHandler, createEdgeHandler)
  assert.equal(createServerlessHandler, createEdgeHandler)
})

test('edge handler rejects invalid configuration with INVALID_INPUT/NOT_CONFIGURED', () => {
  assert.throws(() => createEdgeHandler(), { code: 'NOT_CONFIGURED' })
  assert.throws(() => createEdgeHandler({ run: async () => 'x', apiKey: '' }), { code: 'INVALID_INPUT' })
  assert.throws(() => createEdgeHandler({ run: async () => 'x', authenticate: 'nope' }), { code: 'INVALID_INPUT' })
  assert.throws(() => createEdgeHandler({ run: async () => 'x', allowAnonymous: true, maxBodyBytes: 10 }), { code: 'INVALID_INPUT' })
  assert.throws(() => createEdgeHandler({ run: async () => 'x', allowAnonymous: true, timeoutMs: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => createEdgeHandler({ run: async () => 'x', allowAnonymous: true, heartbeatMs: -1 }), { code: 'INVALID_INPUT' })
  assert.throws(() => createEdgeHandler({ run: async () => 'x', allowAnonymous: true, cors: { origin: 'https://x', extra: true } }), { code: 'INVALID_INPUT' })
  assert.throws(() => createEdgeHandler({ run: async () => 'x', allowAnonymous: true, unknown: true }), { code: 'INVALID_INPUT' })
  assert.throws(() => createEdgeHandler({ app: {}, allowAnonymous: true }), { code: 'INVALID_INPUT' })
  assert.throws(() => createEdgeHandler({ agent: { run: 'nope' }, allowAnonymous: true }), { code: 'INVALID_INPUT' })
  assert.throws(() => createEdgeHandler({ run: 'nope', allowAnonymous: true }), { code: 'INVALID_INPUT' })
})
