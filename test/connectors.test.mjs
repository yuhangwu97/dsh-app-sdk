import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgent, z } from '@yuhangwu97/dsh-app-sdk'
import {
  feishuDocumentTool,
  giteaIssueTool,
  openApiGetTool,
  postgresLookupTool,
  readConnector,
} from '../dist/connectors/index.js'

const who = { tenant: 'shop', user: 'kai' }
const ctx = { principal: who, signal: new AbortController().signal }
const args = { id: 'A41' }
const policy = {
  name: 'get_claim',
  description: 'Look up a claim',
  tenant: 'shop',
  authorize: (principal, id) => principal.user === 'kai' && id === args.id,
}
const output = z.object({ state: z.string() })
const row = { id: 'A41', state: 'paid', notes: 'private' }
const custom = { ...policy, output, read: () => row }
const http = { ...policy, token: () => 'ephemeral' }
const gitea = {
  ...http,
  baseURL: 'https://git.example.org',
  owner: 'example-org',
  repo: 'shop',
  authorize: () => true,
}
const path = '/claims/{id}'
const operation = {
  operationId: 'getClaim',
  parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
  responses: { 200: { description: 'An expense' } },
}
const spec = (get = operation) => ({
  openapi: '3.1.0',
  info: { title: 'Claims', version: '1' },
  servers: [{ url: 'https://unused.invalid' }],
  paths: { [path]: { get } },
})
const api = {
  ...http,
  baseURL: 'https://api.example.org',
  path,
  operationId: 'getClaim',
  output,
  document: spec(),
}

test('read connectors expose one strict scalar and project named fields before the model sees them', async () => {
  const connector = readConnector({ ...custom, output: z.looseObject({ state: z.string() }) })
  assert.deepEqual(Object.keys(connector.parameters), ['id'])
  let seen
  const agent = createAgent({
    tools: [connector],
    requiredTools: [connector.name],
    model: {
      script(request, step) {
        if (!step) return { tool: connector.name, args }
        seen = JSON.stringify(request.messages)
        return 'Done'
      },
    },
  })
  const result = await agent.run('Claim A41?', who)
  assert.deepEqual(result.receipts, [connector.name])
  assert.match(seen, /paid/)
  // The tool result carries only the projected scalar field. DSH 0.3 injects a
  // <system-reminder> with the session working directory (a host temp path on
  // macOS); strip that runtime-context block before checking that the row's
  // notes/private fields never reach the model.
  const messages = JSON.parse(seen)
  const toolResult = messages
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .find((block) => block?.type === 'tool_result')
  assert.equal(toolResult?.tool_use_id, 'call_0')
  assert.deepEqual(JSON.parse(toolResult.content[0].text), { state: 'paid' })
  const withoutRuntimeContext = seen.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
  assert.doesNotMatch(withoutRuntimeContext, /notes|private/)
  assert.doesNotMatch(seen, /"notes"|"private"/)
})

test('a connector binds its tenant and resource before contacting the source', async () => {
  let calls = 0
  const connector = readConnector({
    ...custom,
    read: () => {
      calls++
      return row
    },
  })
  for (const principal of [
    { ...who, tenant: 'other' },
    { ...who, user: 'other' },
  ])
    await assert.rejects(connector.invoke(args, { ...ctx, principal }), { code: 'DENIED' })
  await assert.rejects(connector.invoke({ id: 'A42' }, ctx), { code: 'DENIED' })
  for (const input of [{ ...args, tenant: 'shop' }, { id: '..' }, { id: 'A%2f' }, { id: 'a/b' }])
    await assert.rejects(connector.invoke(input, ctx), { code: 'INVALID_INPUT' })
  assert.equal(calls, 0)
  for (const changes of [{ authorize: null }, { timeoutMs: 0 }, { output: z.object({}) }])
    assert.throws(() => readConnector({ ...custom, ...changes }), { code: 'INVALID_INPUT' })
})

test('both the host grant and gateway session are rechecked before disclosure', async () => {
  let active = true
  const connector = readConnector({
    ...custom,
    authorize: () => active,
    read: () => {
      active = false
      return row
    },
  })
  await assert.rejects(connector.invoke(args, ctx), { code: 'DENIED' })
  let checks = 0
  const checkAccess = async () => {
    if (++checks === 2) throw Error('session details')
  }
  await assert.rejects(readConnector(custom).invoke(args, { ...ctx, checkAccess }), {
    code: 'TOOL_FAILED',
    message: 'TOOL_FAILED',
  })
  assert.equal(checks, 2)
  const fail = () => {
    throw Error('secret')
  }
  await assert.rejects(readConnector({ ...custom, authorize: fail }).invoke(args, ctx), {
    code: 'DENIED',
    message: 'DENIED',
  })
  await assert.rejects(readConnector({ ...custom, read: fail }).invoke(args, ctx), {
    code: 'TOOL_FAILED',
    message: 'TOOL_FAILED',
  })
})

test('cancellation and deadline also cover unresponsive host code', async () => {
  const read = () => new Promise(() => {})
  const connector = readConnector({ ...custom, read, timeoutMs: 20 })
  await assert.rejects(connector.invoke(args, ctx), { code: 'ABORTED' })
  const controller = new AbortController()
  const call = connector.invoke(args, { ...ctx, signal: controller.signal })
  controller.abort()
  await assert.rejects(call, { code: 'ABORTED' })
  await assert.rejects(connector.invoke(args, { ...ctx, signal: controller.signal }), {
    code: 'ABORTED',
  })
  for (const state of [null, 'a'.repeat(64001)]) {
    const bad = readConnector({ ...custom, read: () => ({ state }) })
    await assert.rejects(bad.invoke(args, ctx), { code: 'INVALID_OUTPUT' })
  }
})

test('OpenAPI and Gitea dispatch one same-origin GET each and never follow redirects', async (t) => {
  const calls = []
  let redirect = false
  const server = createServer((req, res) => {
    calls.push([req.method, req.url, req.headers.authorization])
    if (redirect) return res.writeHead(302, { location: '/elsewhere' }).end()
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify(
        req.url.startsWith('/internal/')
          ? row
          : {
              title: 'Claim',
              state: 'open',
              number: 9,
              repository: { full_name: 'example-org/shop' },
              pull_request: null,
              body: 'private',
            },
      ),
    )
  })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const host = 'http://127.0.0.1:' + server.address().port
  const config = { ...api, baseURL: host + '/internal/' }
  const claim = openApiGetTool(config)
  config.baseURL = 'https://unused.invalid'
  config.token = () => 'changed'
  assert.equal(await claim.invoke(args, ctx), '{"state":"paid"}')
  const issue = giteaIssueTool({ ...gitea, baseURL: host + '/git' })
  assert.deepEqual(JSON.parse(await issue.invoke({ id: '9' }, ctx)), {
    title: 'Claim',
    number: 9,
    state: 'open',
  })
  redirect = true
  await assert.rejects(claim.invoke(args, ctx), { code: 'TOOL_FAILED', message: 'TOOL_FAILED' })
  assert.deepEqual(calls, [
    ['GET', '/internal/claims/A41', 'Bearer ephemeral'],
    ['GET', '/git/api/v1/repos/example-org/shop/issues/9', 'token ephemeral'],
    ['GET', '/internal/claims/A41', 'Bearer ephemeral'],
  ])
})

test('only supported local OpenAPI definitions and fixed endpoints can be bound', () => {
  for (const baseURL of [
    'http://plain.example',
    'https://user:pass@example.com',
    'https://host/#',
    'https://host/?token=secret',
    'file:///path',
    'https://host\\@other',
  ]) {
    assert.throws(() => openApiGetTool({ ...api, baseURL }), { code: 'INVALID_INPUT' })
  }
  for (const changes of [
    { operationId: 'different' },
    { document: spec({ ...operation, parameters: [] }) },
    { document: spec({ ...operation, requestBody: {} }) },
    { document: { openapi: '3.0.0', paths: { [path]: { post: operation } } } },
    { document: { openapi: '3.1.1', paths: { [path]: { $ref: 'other', get: operation } } } },
  ])
    assert.throws(() => openApiGetTool({ ...api, ...changes }), { code: 'INVALID_INPUT' })
  for (const path of ['/../{id}', '/{id}/{id}', '//alt/{id}', '/%2f/{id}', '/{id}?secret']) {
    const document = { openapi: '3.1.1', paths: { [path]: { get: operation } } }
    assert.throws(() => openApiGetTool({ ...api, document, path }), { code: 'INVALID_INPUT' })
  }
  assert.throws(() => giteaIssueTool({ ...gitea, repo: '../repo' }), { code: 'INVALID_INPUT' })
})

test('HTTP checks credentials, error privacy, media type, bytes and response identity', async (t) => {
  const responses = [
    new Response('secret', { status: 403 }),
    new Response('secret', { status: 502 }),
    new Response('{}'),
    Response.json({ ...row, id: 'A42' }),
    Response.json({ ...row, notes: 'a'.repeat(256 * 1024) }),
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => responses.shift())
  const brokenToken = openApiGetTool({ ...api, token: () => 'bad\r\nheader' })
  await assert.rejects(brokenToken.invoke(args, ctx), { code: 'DENIED' })
  assert.equal(mock.mock.callCount(), 0)
  const connector = openApiGetTool(api)
  for (const code of [
    'DENIED',
    'TOOL_FAILED',
    'INVALID_OUTPUT',
    'INVALID_OUTPUT',
    'INVALID_OUTPUT',
  ])
    await assert.rejects(connector.invoke(args, ctx), { code, message: code })
  assert.equal(mock.mock.callCount(), 5)
})

test('Gitea excludes pull requests, mismatched issue IDs and cross-repository results', async (t) => {
  const replies = [{ number: 2 }, { pull_request: {} }, { repository: { full_name: 'other/shop' } }]
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      number: 1,
      title: 'Claim',
      state: 'open',
      ...replies.shift(),
    }),
  )
  const issue = giteaIssueTool(gitea)
  await assert.rejects(issue.invoke({ id: '001' }, ctx), { code: 'INVALID_INPUT' })
  for (let i = 0; i < 3; i++)
    await assert.rejects(issue.invoke({ id: '1' }, ctx), { code: 'INVALID_OUTPUT' })
})

test('Feishu binds the document ID and returns only title and revision', async (t) => {
  const id = 'dox' + 'a'.repeat(24)
  const document = { document_id: id, title: 'Handbook', revision_id: 3, cover: 'private' }
  const replies = [
    { code: 0, data: { document } },
    { code: 0, data: { document: { ...document, document_id: 'b'.repeat(27) } } },
    { code: 1, data: { document } },
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift()))
  const doc = feishuDocumentTool({ ...http, authorize: () => true })
  assert.deepEqual(JSON.parse(await doc.invoke({ id }, ctx)), {
    id,
    title: 'Handbook',
    revision: 3,
  })
  const [url, init] = mock.mock.calls[0].arguments
  assert.equal(url, 'https://open.feishu.cn/open-apis/docx/v1/documents/' + id)
  assert.equal(init.headers.authorization, 'Bearer ephemeral')
  for (let i = 0; i < 2; i++)
    await assert.rejects(doc.invoke({ id }, ctx), { code: 'INVALID_OUTPUT' })
})

test('a PostgreSQL lookup filters rows, binds parameters and destroys an uncertain connection', async () => {
  const calls = []
  const released = []
  let broken = false
  const reader = {
    async connect() {
      return {
        async query(sql, values) {
          calls.push([sql, values])
          if (broken && sql === 'ROLLBACK') throw Error('db url')
          return { rows: [{ ...row, tenant_id: 'shop', reader_id: 'kai' }] }
        },
        release(destroy) {
          released.push(destroy)
        },
      }
    },
  }
  const options = { ...policy, reader, schema: 'pilot', view: 'claims', output }
  for (const changes of [
    { view: 'a.b' },
    { schema: 'a b' },
    { output: z.object({ tenant_id: z.string() }) },
  ])
    assert.throws(() => postgresLookupTool({ ...options, ...changes }), { code: 'INVALID_INPUT' })
  const tool = postgresLookupTool(options)
  assert.equal(await tool.invoke(args, ctx), '{"state":"paid"}')
  assert.equal(calls[0][0], 'BEGIN READ ONLY')
  assert.match(
    calls[1][0],
    /FROM "pilot"\."claims".*tenant_id = \$1 AND reader_id = \$2 AND id = \$3 LIMIT 2$/,
  )
  assert.deepEqual(calls[1][1], ['shop', 'kai', 'A41'])
  assert.equal(calls[2][0], 'ROLLBACK')
  broken = true
  await assert.rejects(tool.invoke(args, ctx), { code: 'TOOL_FAILED', message: 'TOOL_FAILED' })
  assert.deepEqual(released, [false, true])
})
