import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import {
  AppError,
  markdownKnowledge,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createHttpHandler,
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  SyncConflictError,
} from '@yuhangwu97/dsh-app-sdk/knowledge'
import api from '../docs/openapi.json' with { type: 'json' }

const json = 'application/json'
const sse = 'text/event-stream'
const routes = Object.entries(api.paths)
const resolve = ({ $ref }) =>
  $ref
    .split('/')
    .slice(1)
    .reduce((node, part) => node[part], api)
const request = (operation) => operation.requestBody.content[json]
const success = (operation) => resolve(operation.responses[200]).content
const codes = (operation, status) =>
  resolve(operation.responses[status]).content[json].schema.allOf.find((s) => s.properties)
    .properties.error.properties.code.enum

async function listen(gateway) {
  const server = createServer(createHttpHandler(gateway)).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

function post(server, path, input, accept = json, authorization = 'Bearer example-session') {
  return fetch('http://127.0.0.1:' + server.address().port + path, {
    method: 'POST',
    headers: { authorization, 'content-type': json, accept },
    body: JSON.stringify(input),
  })
}

function events(body) {
  return body
    .trim()
    .split('\n\n')
    .map((frame) => {
      const [name, data] = frame.split('\n')
      return [name.slice(7), JSON.parse(data.slice(6))]
    })
}

function exactFields(schema, example) {
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(example).sort())
  assert.deepEqual([...schema.required].sort(), Object.keys(example).sort())
}

test('OpenAPI examples dispatch all six POSTs and match the public JSON and SSE projections', async () => {
  assert.match(api.openapi, /^3\.1\./)
  assert.deepEqual(api.security, [{ bearerSession: [] }])
  assert.equal(api.components.securitySchemes.bearerSession.scheme, 'bearer')
  const inputs = {
    sync: (b) => [b],
    run: (b) => [b.input],
    chat: (b) => [b.thread, b.input],
    team: (b) => [b.input],
    search: (b) => [b.query, b.limit ?? 5],
    ask: (b) => [b.query, b.question],
  }
  assert.deepEqual(
    Object.keys(api.paths).sort(),
    Object.keys(inputs)
      .map((k) => '/v1/' + k)
      .sort(),
  )
  for (const [path, spec] of routes) {
    assert.deepEqual(Object.keys(spec), ['post'])
    const op = spec.post
    const name = op.operationId
    assert.equal(path, '/v1/' + name)
    assert.equal(op.requestBody.required, true)
    const { schema, example } = request(op)
    const input = resolve(schema)
    assert.equal(input.additionalProperties, false)
    assert.deepEqual([...input.required].sort(), Object.keys(example).sort())
    const output = success(op)
    assert.equal(resolve(output[sse].schema).type, 'string')
    const expected = output[json].example
    const result = resolve(output[json].schema)
    const privateData = { internal: 'hidden' }
    let raw
    if (name === 'sync') {
      exactFields(result, expected)
      raw = {
        ...expected,
        ...privateData,
        results: expected.results.map((row) => ({ ...row, ...privateData })),
      }
    } else if (name === 'search') {
      exactFields(resolve(result.items), expected[0])
      raw = expected.map((p) => ({ ...p, ...privateData }))
    } else if (name === 'ask') {
      exactFields(result, expected)
      exactFields(resolve(result.properties.citations.items), expected.citations[0])
      raw = {
        ...expected,
        ...privateData,
        citations: expected.citations.map((c) => ({ ...c, ...privateData })),
      }
    } else {
      exactFields(result, expected)
      raw = { ...expected, runtimeStatus: 'completed', trace: privateData, ...privateData }
    }
    const calls = []
    await using server = await listen({
      [name](...args) {
        assert.ok(args.pop() instanceof AbortSignal)
        calls.push(args)
        return raw
      },
    })
    const normal = await post(server, path, example)
    assert.equal(normal.status, 200)
    assert.deepEqual(await normal.json(), expected)
    const stream = await post(server, path, example, sse)
    assert.equal(stream.status, 200)
    assert.match(stream.headers.get('content-type'), /^text\/event-stream/)
    const documented = events(output[sse].examples.completed.value)
    assert.deepEqual(documented[1], ['heartbeat', {}])
    assert.deepEqual(events(await stream.text()), [documented[0], documented[2]])
    for (const bad of [{}, { ...example, tenant: 'untrusted' }]) {
      const rejected = await post(server, path, bad, sse)
      assert.equal(rejected.status, 400)
      assert.deepEqual(await rejected.json(), { error: { code: 'INVALID_INPUT' } })
    }
    const args = ['example-session', ...inputs[name](example)]
    assert.deepEqual(calls, [args, args])
  }
})

test('search bounds, chat length and nullable usage match handler behavior', async () => {
  const schemas = api.components.schemas
  const { minimum, maximum, default: fallback } = schemas.SearchInput.properties.limit
  assert.deepEqual([minimum, maximum, fallback], [1, 50, 5])
  const length = schemas.ChatInput.properties.thread.maxLength
  assert.equal(length, 256)
  const usage = { inputTokens: 2, outputTokens: 1, totalTokens: 3, cacheReadTokens: null }
  exactFields(schemas.Usage, usage)
  const run = success(api.paths['/v1/run'].post)[json].example
  await using server = await listen({
    run: () => ({ ...run, runtimeStatus: 'completed', usage: { ...usage, internal: 'hidden' } }),
    search: () => [],
    chat: () => ({ ...run, runtimeStatus: 'completed' }),
  })
  const result = await post(server, '/v1/run', { input: 'test' })
  assert.deepEqual(await result.json(), { ...run, usage })
  for (const limit of [minimum, maximum, minimum - 1, maximum + 1]) {
    const res = await post(server, '/v1/search', { query: 'test', limit })
    assert.equal(res.status, limit < minimum || limit > maximum ? 400 : 200)
    await res.text()
  }
  for (const n of [length, length + 1]) {
    const res = await post(server, '/v1/chat', { thread: 'x'.repeat(n), input: 'test' })
    assert.equal(res.status, n === length ? 200 : 400)
    await res.text()
  }
})

test('documented failures use JSON before streaming and a terminal error after HTTP 200', async () => {
  const run = api.paths['/v1/run'].post
  const mapped = Object.keys(run.responses)
    .filter((status) => status !== '200')
    .flatMap((status) => codes(run, status))
  const error = api.components.schemas.GatewayError
  exactFields(error, { error: {} })
  exactFields(error.properties.error, { code: '' })
  assert.deepEqual(mapped.sort(), [...error.properties.error.properties.code.enum].sort())
  await using server = await listen({
    run(_session, code) {
      throw new AppError(code, 'hidden')
    },
    chat() {
      throw new AppError('MEMORY_CONFLICT', 'hidden')
    },
  })
  const noSession = await post(server, '/v1/run', { input: 'test' }, sse, '')
  assert.equal(noSession.status, 401)
  assert.deepEqual(await noSession.json(), { error: { code: codes(run, 401)[0] } })
  for (const [code, status] of [
    ['MEMORY_CONFLICT', 409],
    ['QUOTA_EXCEEDED', 429],
    ['TENANT_BUSY', 429],
    ['DELEGATION_LIMIT', 502],
    ['DENIED', 403],
    ['INSUFFICIENT_EVIDENCE', 422],
    ['NOT_CONFIGURED', 503],
    ['ABORTED', 504],
    ['RUNTIME_FAILED', 500],
  ]) {
    const path = status === 409 ? '/v1/chat' : '/v1/run'
    const op = api.paths[path].post
    assert.ok(codes(op, status).includes(code))
    const body = status === 409 ? request(op).example : { input: code }
    const rejected = await post(server, path, body)
    assert.equal(rejected.status, status)
    assert.deepEqual(await rejected.json(), { error: { code } })
    const stream = await post(server, path, body, sse)
    assert.equal(stream.status, 200)
    assert.deepEqual(events(await stream.text()), [
      ['status', { status: 'processing' }],
      ['error', { error: { code } }],
    ])
  }
})

test('opt-in sync receipts match the 409 example and the terminal SSE error', async () => {
  const path = '/v1/sync'
  const op = api.paths[path].post
  const expected = resolve(op.responses[409]).content[json].example
  assert.equal(resolve(request(op).schema).properties.reportPartial.default, false)
  const upsert = { op: 'upsert', id: 'b', markdown: 'initial' }
  for (const accept of [json, sse]) {
    const knowledge = markdownKnowledge()
    const gateway = createTenantGateway({
      authenticate: () => ({ tenant: 't', user: 'editor' }),
      tenants: [
        {
          tenant: 't',
          agent: {},
          knowledge,
          ingestion: { source: 'docs', readers: ['editor'], authorize: () => true },
        },
      ],
    })
    await using server = await listen(gateway)
    const { results } = await gateway.sync('x', { changes: [{ ...upsert, id: 'old' }, upsert] })
    const changes = [
      { op: 'remove', id: 'old', expectedRevision: results[0].revision },
      { ...upsert, markdown: 'new', expectedRevision: results[1].revision },
    ]
    // A second editor removes B between preflight and this batch's second write.
    const remove = knowledge.remove.bind(knowledge)
    knowledge.remove = (...args) => {
      const removed = remove(...args)
      remove('t', 'b', results[1].revision)
      return removed
    }
    const response = await post(server, path, { changes, reportPartial: true }, accept)
    if (accept === json) {
      assert.equal(response.status, 409)
      assert.deepEqual(await response.json(), expected)
    } else {
      assert.equal(response.status, 200)
      assert.deepEqual(events(await response.text()).at(-1), ['error', expected])
    }
    const retry = await post(server, path, { changes, reportPartial: true })
    assert.equal(retry.status, 409)
    assert.deepEqual(await retry.json(), { error: { code: 'REVISION_CONFLICT' } })
    const legacy = await post(server, path, { changes })
    assert.equal(legacy.status, 400)
    assert.deepEqual(await legacy.json(), { error: { code: 'INVALID_INPUT' } })
  }
})

test('custom gateway conflict receipts are projected and must match the request prefix', async () => {
  const path = '/v1/sync'
  const changes = ['first', 'second'].map((id) => ({ id, op: 'remove', expectedRevision: 'old' }))
  const input = { changes, reportPartial: true }
  const row = { id: 'first', status: 'removed' }
  let completed = [{ ...row, readers: ['hidden'], markdown: 'hidden' }]
  await using server = await listen({
    sync() {
      throw new SyncConflictError(completed)
    },
  })
  const response = await post(server, path, input, sse)
  assert.deepEqual(events(await response.text()).at(-1), [
    'error',
    { error: { code: 'REVISION_CONFLICT', completed: [row] } },
  ])
  for (completed of [[{ ...row, id: 'wrong' }], [row, { ...row, id: 'second' }]]) {
    const invalid = await post(server, path, input)
    assert.equal(invalid.status, 502)
    assert.deepEqual(await invalid.json(), { error: { code: 'INVALID_OUTPUT' } })
  }
})
