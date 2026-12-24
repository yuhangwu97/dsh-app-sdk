import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { AppError, createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import {
  createA2AServer,
  createMcpServer,
} from '@yuhangwu97/dsh-app-sdk/gateway'

const auth = (req) => {
  const header = req.headers.authorization
  if (header === 'Bearer shop-lin') return { tenant: 'shop', user: 'lin' }
  if (header === 'Bearer shop-manager') return { tenant: 'shop', user: 'manager' }
  if (header === 'Bearer other-lin') return { tenant: 'other', user: 'lin' }
  return null
}

function header(token) {
  return token ? { authorization: 'Bearer ' + token } : {}
}

async function a2a(rpcUrl, body, token) {
  return fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...header(token) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function rpc(method, params, id = 1) {
  return { jsonrpc: '2.0', id, method, params }
}

function sseFrames(text) {
  return text.trim().split('\n\n').filter(Boolean).map((frame) => {
    const lines = frame.split('\n')
    const event = lines.find((line) => line.startsWith('event: '))?.slice(7)
    const data = JSON.parse(lines.find((line) => line.startsWith('data: '))?.slice(6))
    return { event, data }
  })
}

async function startA2A(t, options = {}) {
  const server = createA2AServer({
    name: 'refund-agent',
    description: 'Handles order refunds',
    version: '1.0.0',
    tenant: 'shop',
    authenticate: auth,
    run: async (input) => ({ text: 'Refunded: ' + input }),
    ...options,
  })
  const live = await server.listen(0, '127.0.0.1')
  t.after(async () => { await live.close() })
  return { server, live }
}

async function startMcp(t, options = {}) {
  const server = createMcpServer({
    name: 'dsh-app-test',
    version: '1.0.0',
    tenant: 'shop',
    authenticate: auth,
    tools: [],
    ...options,
  })
  const live = await server.listen(0, '127.0.0.1')
  t.after(async () => { await live.close() })
  return { server, live }
}

async function mcp(live, body, token = 'shop-lin') {
  return fetch(live.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...header(token) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

// ---------------------------------------------------------------------------
// A2A protocol
// ---------------------------------------------------------------------------

test('A2A serves a valid Agent Card, enforces routes/methods and maps auth/tenant/JSON-RPC errors', async (t) => {
  const { server, live } = await startA2A(t, {
    skills: [{ id: 'refund', name: 'Refund order', description: 'Refund an order', tags: ['orders'], examples: ['Refund A1'], inputModes: ['text/plain'], outputModes: ['text/plain'] }],
    provider: { organization: 'Example', url: 'https://example.test' },
    documentationUrl: 'https://example.test/docs',
  })
  const cardUrl = live.url.slice(0, live.url.lastIndexOf('/')) + '/.well-known/agent-card.json'
  assert.equal(server.card.url, live.url)
  const cardResponse = await fetch(cardUrl)
  assert.equal(cardResponse.status, 200)
  const card = await cardResponse.json()
  assert.equal(card.name, 'refund-agent')
  assert.equal(card.description, 'Handles order refunds')
  assert.equal(card.url, live.url)
  assert.equal(card.version, '1.0.0')
  assert.deepEqual(card.capabilities, { streaming: true, pushNotifications: true })
  assert.deepEqual(card.defaultInputModes, ['text/plain'])
  assert.deepEqual(card.defaultOutputModes, ['text/plain'])
  assert.equal(card.skills[0].id, 'refund')
  assert.deepEqual(card.skills[0].tags, ['orders'])
  assert.deepEqual(card.securitySchemes, { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } })
  assert.deepEqual(card.security, [{ bearer: [] }])
  assert.deepEqual(card.provider, { organization: 'Example', url: 'https://example.test' })
  assert.equal(card.documentationUrl, 'https://example.test/docs')

  // Route/method/CORS-free structural behavior.
  assert.equal((await fetch(live.url)).status, 405)
  assert.equal((await fetch(live.url, { method: 'GET' })).status, 405)
  assert.equal((await fetch(live.url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status, 415)
  assert.equal((await fetch(live.url.slice(0, live.url.lastIndexOf('/')) + '/nope')).status, 404)
  assert.equal((await fetch(cardUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 405)

  // Auth: missing/invalid → 401 JSON-RPC error with fixed code; wrong tenant → 403 DENIED.
  const noAuth = await a2a(live.url, rpc('tasks/get', { id: 'x' }))
  assert.equal(noAuth.status, 401)
  assert.equal((await noAuth.json()).error.data.code, 'UNAUTHORIZED')
  const wrong = await a2a(live.url, rpc('tasks/get', { id: 'x' }), 'wrong-token')
  assert.equal(wrong.status, 401)
  const otherTenant = await a2a(live.url, rpc('tasks/get', { id: 'x' }), 'other-lin')
  assert.equal(otherTenant.status, 403)
  assert.equal((await otherTenant.json()).error.data.code, 'DENIED')

  // Parse/envelope/method/params errors.
  const parse = await a2a(live.url, '{not json', 'shop-lin')
  assert.equal(parse.status, 400)
  assert.equal((await parse.json()).error.code, -32700)
  const invalid = await a2a(live.url, { jsonrpc: '1.0', id: 1, method: 'tasks/get', params: {} }, 'shop-lin')
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).error.code, -32600)
  const badEnvelope = await a2a(live.url, { jsonrpc: '2.0', id: {}, method: 'tasks/get' }, 'shop-lin')
  assert.equal(badEnvelope.status, 400)
  assert.equal((await badEnvelope.json()).error.code, -32600)
  const unknownMethod = await a2a(live.url, rpc('tasks/resubscribe', { id: 'x' }), 'shop-lin')
  assert.equal(unknownMethod.status, 200)
  assert.equal((await unknownMethod.json()).error.code, -32601)
  const invalidParams = await a2a(live.url, rpc('message/send', { message: { role: 'user', parts: [] } }), 'shop-lin')
  assert.equal(invalidParams.status, 200)
  const invalidParamsBody = await invalidParams.json()
  assert.equal(invalidParamsBody.error.code, -32602)
  assert.equal(invalidParamsBody.error.data.code, 'INVALID_INPUT')
  const missing = await a2a(live.url, rpc('tasks/get', { id: 'missing-task' }), 'shop-lin')
  assert.equal(missing.status, 200)
  assert.equal((await missing.json()).error.data.code, 'NOT_FOUND')
  // Body limit.
  const small = await startA2A(t, { maxBodyBytes: 1024 })
  const big = await a2a(small.live.url, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { role: 'user', parts: [{ kind: 'text', text: 'x'.repeat(4096) }] } } }), 'shop-lin')
  assert.equal(big.status, 413)
  assert.equal((await big.json()).error.data.code, 'BODY_TOO_LARGE')
})

test('A2A message/send creates a completed task, supports contextId/taskId hints, tasks/get historyLength and tenant boundaries', async (t) => {
  const calls = []
  const { live } = await startA2A(t, {
    run: async (input, context) => {
      calls.push({ input, principal: context.principal, taskId: context.taskId, contextId: context.contextId })
      return {
        text: 'Refunded ' + input,
        artifacts: [{ artifactId: 'receipt-1', name: 'receipt', parts: [{ kind: 'text', text: 'receipt:' + input }] }],
      }
    },
  })
  const send = await a2a(live.url, rpc('message/send', {
    message: { role: 'user', parts: [{ kind: 'text', text: 'A1' }], contextId: 'ctx-1' },
  }), 'shop-lin')
  assert.equal(send.status, 200)
  const task = (await send.json()).result
  assert.equal(task.kind, 'task')
  assert.equal(typeof task.id, 'string')
  assert.equal(task.contextId, 'ctx-1')
  assert.equal(task.status.state, 'completed')
  assert.equal(task.artifacts.length, 1)
  assert.equal(task.artifacts[0].artifactId, 'receipt-1')
  assert.equal(task.history.length, 2)
  assert.equal(task.history[0].role, 'user')
  assert.equal(task.history[1].role, 'agent')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].input, 'A1')
  assert.deepEqual(calls[0].principal, { tenant: 'shop', user: 'lin' })
  assert.equal(calls[0].taskId, task.id)

  const get = await a2a(live.url, rpc('tasks/get', { id: task.id }), 'shop-lin')
  assert.equal(get.status, 200)
  assert.equal((await get.json()).result.id, task.id)
  const short = await a2a(live.url, rpc('tasks/get', { id: task.id, historyLength: 0 }), 'shop-lin')
  assert.deepEqual((await short.json()).result.history, [])
  const otherTenant = await a2a(live.url, rpc('tasks/get', { id: task.id }), 'other-lin')
  assert.equal(otherTenant.status, 403)
  assert.equal((await otherTenant.json()).error.data.code, 'DENIED')
  const otherSameTenant = await a2a(live.url, rpc('tasks/get', { id: task.id }), 'shop-manager')
  assert.equal(otherSameTenant.status, 200)
  const deniedTask = (await otherSameTenant.json()).error
  assert.equal(deniedTask.data.code, 'DENIED')

  // taskId hint: same owner gets the existing context; unknown/task of another tenant fails.
  const follow = await a2a(live.url, rpc('message/send', {
    message: { role: 'user', parts: [{ kind: 'text', text: 'A2' }], taskId: task.id },
  }), 'shop-lin')
  assert.equal(follow.status, 200)
  assert.equal((await follow.json()).result.contextId, 'ctx-1')
  const missingTask = await a2a(live.url, rpc('message/send', {
    message: { role: 'user', parts: [{ kind: 'text', text: 'A3' }], taskId: 'missing-task' },
  }), 'shop-lin')
  assert.equal(missingTask.status, 200)
  assert.equal((await missingTask.json()).error.data.code, 'NOT_FOUND')
  const foreignTask = await a2a(live.url, rpc('message/send', {
    message: { role: 'user', parts: [{ kind: 'text', text: 'A4' }], taskId: task.id },
  }), 'other-lin')
  assert.equal(foreignTask.status, 403)
  // Invalid parts/role/contextId fail closed.
  const badPart = await a2a(live.url, rpc('message/send', { message: { role: 'agent', parts: [{ kind: 'text', text: 'x' }] } }), 'shop-lin')
  assert.equal((await badPart.json()).error.code, -32602)
  const badPartKind = await a2a(live.url, rpc('message/send', { message: { role: 'user', parts: [{ kind: 'image', data: 'x' }] } }), 'shop-lin')
  assert.equal((await badPartKind.json()).error.code, -32602)
})

test('A2A message/stream sends SSE status/artifact events, forwards run emit events and completes', async (t) => {
  const { live } = await startA2A(t, {
    run: async (input, context) => {
      await context.emit({ kind: 'artifact-update', taskId: context.taskId, contextId: context.contextId, artifact: { artifactId: 'partial', parts: [{ kind: 'text', text: 'partial:' + input }] }, append: true })
      return { text: 'final:' + input, artifacts: [{ artifactId: 'final-artifact', name: 'result', parts: [{ kind: 'text', text: 'artifact:' + input }] }] }
    },
  })
  const response = await a2a(live.url, rpc('message/stream', {
    message: { role: 'user', parts: [{ kind: 'text', text: 'S1' }], contextId: 'ctx-stream' },
  }, 7), 'shop-lin')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^text\/event-stream/)
  const frames = sseFrames(await response.text())
  assert.equal(frames[0].event, 'status-update')
  assert.equal(frames[0].data.result.state ?? frames[0].data.result.status.state, 'submitted')
  assert.equal(frames[0].data.result.final, false)
  assert.equal(frames[1].event, 'status-update')
  assert.equal(frames[1].data.result.status.state, 'working')
  const partial = frames.find((frame) => frame.event === 'artifact-update' && frame.data.result.artifact.artifactId === 'partial')
  assert.ok(partial)
  assert.equal(partial.data.result.append, true)
  // Run taskId/contextId overridden by the server; no raw args/secrets in events.
  assert.equal(partial.data.result.taskId, frames[0].data.result.taskId)
  assert.equal(partial.data.result.contextId, 'ctx-stream')
  const finalArtifact = frames.find((frame) => frame.event === 'artifact-update' && frame.data.result.artifact.artifactId === 'final-artifact')
  assert.ok(finalArtifact)
  assert.equal(finalArtifact.data.result.lastChunk, true)
  const finalStatus = frames.at(-1)
  assert.equal(finalStatus.event, 'status-update')
  assert.equal(finalStatus.data.result.status.state, 'completed')
  assert.equal(finalStatus.data.result.final, true)
  assert.equal(JSON.stringify(frames).includes('"args"'), false)

  const taskId = finalStatus.data.result.taskId
  const get = await a2a(live.url, rpc('tasks/get', { id: taskId }), 'shop-lin')
  assert.equal((await get.json()).result.status.state, 'completed')
})

test('A2A tasks/cancel aborts a running task, is idempotent, rejects final tasks; failed runs return failed tasks without details', async (t) => {
  let started
  const startedPromise = new Promise((resolvePromise) => { started = resolvePromise })
  const { live } = await startA2A(t, {
    run: async (input, context) => {
      if (input === 'wait') {
        started(context.taskId)
        await new Promise((_, reject) => { context.signal.addEventListener('abort', () => reject(new AppError('ABORTED')), { once: true }) })
      }
      if (input === 'fail') throw new AppError('TOOL_FAILED', 'secret internal detail')
      return 'ok'
    },
  })
  const sendPromise = a2a(live.url, rpc('message/send', { message: { role: 'user', parts: [{ kind: 'text', text: 'wait' }] } }), 'shop-lin')
  const taskId = await startedPromise
  const cancel = await a2a(live.url, rpc('tasks/cancel', { id: taskId }), 'shop-lin')
  assert.equal(cancel.status, 200)
  const canceled = (await cancel.json()).result
  assert.equal(canceled.status.state, 'canceled')
  const canceledAgain = await a2a(live.url, rpc('tasks/cancel', { id: taskId }), 'shop-lin')
  assert.equal((await canceledAgain.json()).result.status.state, 'canceled')
  const sent = await sendPromise
  assert.equal((await sent.json()).result.status.state, 'canceled')
  const get = await a2a(live.url, rpc('tasks/get', { id: taskId }), 'shop-lin')
  assert.equal((await get.json()).result.status.state, 'canceled')
  // Other tenant cannot cancel/get.
  const otherTenant = await a2a(live.url, rpc('tasks/cancel', { id: taskId }), 'other-lin')
  assert.equal(otherTenant.status, 403)

  const failedResponse = await a2a(live.url, rpc('message/send', { message: { role: 'user', parts: [{ kind: 'text', text: 'fail' }] } }), 'shop-lin')
  const failedTask = (await failedResponse.json()).result
  assert.equal(failedTask.status.state, 'failed')
  assert.equal(failedTask.status.message, 'TOOL_FAILED')
  assert.equal(JSON.stringify(failedTask).includes('secret internal detail'), false)
  // Canceling a completed/failed task is invalid.
  const completed = await a2a(live.url, rpc('message/send', { message: { role: 'user', parts: [{ kind: 'text', text: 'ok' }] } }), 'shop-lin')
  const completedTask = (await completed.json()).result
  const cancelFinal = await a2a(live.url, rpc('tasks/cancel', { id: completedTask.id }), 'shop-lin')
  assert.equal(cancelFinal.status, 200)
  assert.equal((await cancelFinal.json()).error.data.code, 'INVALID_INPUT')

  // Timeout turns a slow run into a failed task with fixed ABORTED.
  const timed = await startA2A(t, {
    timeoutMs: 100,
    run: async (_input, context) => new Promise((_, reject) => { context.signal.addEventListener('abort', () => reject(new AppError('ABORTED')), { once: true }) }),
  })
  const timeoutResponse = await a2a(timed.live.url, rpc('message/send', { message: { role: 'user', parts: [{ kind: 'text', text: 'slow' }] } }), 'shop-lin')
  const timeoutTask = (await timeoutResponse.json()).result
  assert.equal(timeoutTask.status.state, 'failed')
  assert.equal(timeoutTask.status.message, 'ABORTED')
})

test('A2A push-notification config is structural, token is not returned/errored, and final delivery is best-effort via injectable fetch', async (t) => {
  const pushes = []
  const pushFetch = async (url, init) => {
    pushes.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) })
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  let started
  const startedPromise = new Promise((resolvePromise) => { started = resolvePromise })
  const release = { value: null }
  const { live } = await startA2A(t, {
    pushFetch,
    run: async (input, context) => {
      if (input === 'hold') {
        started(context.taskId)
        await new Promise((resolvePromise) => { release.value = resolvePromise })
      }
      return 'done:' + input
    },
  })
  const sendPromise = a2a(live.url, rpc('message/send', { message: { role: 'user', parts: [{ kind: 'text', text: 'hold' }] } }), 'shop-lin')
  const taskId = await startedPromise
  const set = await a2a(live.url, rpc('tasks/pushNotificationConfig/set', {
    taskId,
    pushNotificationConfig: { url: 'https://push.example.test/hook', token: 'push-secret-token', authentication: { schemes: ['bearer'] } },
  }), 'shop-lin')
  assert.equal(set.status, 200)
  const setResult = (await set.json()).result
  assert.equal(setResult.taskId, taskId)
  assert.equal(setResult.pushNotificationConfig.url, 'https://push.example.test/hook')
  assert.equal(JSON.stringify(setResult).includes('push-secret-token'), false)
  const getConfig = await a2a(live.url, rpc('tasks/pushNotificationConfig/get', { taskId }), 'shop-lin')
  const getConfigBody = await getConfig.json()
  assert.equal(getConfigBody.result.pushNotificationConfig.url, 'https://push.example.test/hook')
  assert.equal(JSON.stringify(getConfigBody).includes('push-secret-token'), false)

  release.value()
  const sent = await sendPromise
  assert.equal((await sent.json()).result.status.state, 'completed')
  assert.equal(pushes.length, 1)
  assert.equal(pushes[0].url, 'https://push.example.test/hook')
  assert.equal(pushes[0].headers.get('authorization'), 'Bearer push-secret-token')
  assert.equal(pushes[0].body.method, 'tasks/pushNotification')
  assert.equal(pushes[0].body.params.taskId, taskId)
  assert.equal(pushes[0].body.params.status.state, 'completed')
  // Push config set on a completed task is invalid; bad push URLs fail closed.
  const finalSet = await a2a(live.url, rpc('tasks/pushNotificationConfig/set', {
    taskId, pushNotificationConfig: { url: 'https://push.example.test/hook' },
  }), 'shop-lin')
  assert.equal((await finalSet.json()).error.data.code, 'INVALID_INPUT')
  const badUrl = await a2a(live.url, rpc('tasks/pushNotificationConfig/set', {
    taskId, pushNotificationConfig: { url: 'http://user:pass@push.example.test/hook' },
  }), 'shop-lin')
  assert.equal((await badUrl.json()).error.data.code, 'INVALID_INPUT')
  // message/send configuration.pushNotificationConfig also delivers on completion.
  const configSend = await a2a(live.url, rpc('message/send', {
    message: { role: 'user', parts: [{ kind: 'text', text: 'cfg' }] },
    configuration: { pushNotificationConfig: { url: 'https://push.example.test/hook2' } },
  }), 'shop-lin')
  assert.equal((await configSend.json()).result.status.state, 'completed')
  assert.ok(pushes.some((push) => push.url === 'https://push.example.test/hook2'))
})

test('A2A authorize gate and real createAgent/HostModel agent option run offline', async (t) => {
  const denied = await startA2A(t, {
    authorize: (principal, method) => method !== 'message/send',
    run: async () => 'never',
  })
  const deniedResponse = await a2a(denied.live.url, rpc('message/send', { message: { role: 'user', parts: [{ kind: 'text', text: 'x' }] } }), 'shop-lin')
  assert.equal(deniedResponse.status, 403)
  assert.equal((await deniedResponse.json()).error.data.code, 'DENIED')

  const agent = createAgent({
    model: { protocol: 'host', name: 'fake-host', step: async (request) => ({ text: 'host-agent:' + request.input }) },
    publicText: true,
  })
  const withAgent = await startA2A(t, { run: undefined, agent })
  const send = await a2a(withAgent.live.url, rpc('message/send', { message: { role: 'user', parts: [{ kind: 'text', text: 'hello' }] } }), 'shop-lin')
  const task = (await send.json()).result
  assert.equal(task.status.state, 'completed')
  assert.match(task.history[1].parts[0].text, /host-agent:/)
  assert.equal(JSON.stringify(task).includes('"secret"'), false)
})

// ---------------------------------------------------------------------------
// MCP server mode
// ---------------------------------------------------------------------------

function createTools(options = {}) {
  const executed = []
  const lookup = tool({
    name: 'lookup_order',
    description: 'Look up an order',
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string(), state: z.string() }),
    authorize: (principal) => principal.tenant === 'shop' && principal.user === 'lin',
    execute: async (input) => ({ id: input.id, state: 'shipped:' + input.id }),
  })
  const directWrite = tool({
    name: 'note_order',
    description: 'Write a note without review (approval predicate false)',
    input: z.object({ id: z.string(), note: z.string() }),
    output: z.object({ noted: z.boolean() }),
    authorize: (principal) => principal.tenant === 'shop' && principal.user === 'lin',
    approval: {
      required: () => false,
      idempotencyKey: (input) => input.id,
      summary: 'Note order',
      reviewer: () => true,
      reconcile: () => null,
    },
    execute: async (input) => {
      executed.push({ tool: 'note_order', id: input.id })
      return { noted: true }
    },
  })
  const gatedWrite = tool({
    name: 'refund_order',
    description: 'Refund an order that requires review',
    input: z.object({ id: z.string() }),
    output: z.object({ refunded: z.boolean() }),
    authorize: (principal) => principal.tenant === 'shop' && principal.user === 'lin',
    approval: {
      required: true,
      idempotencyKey: (input) => input.id,
      summary: 'Refund order',
      reviewer: () => true,
      reconcile: () => null,
    },
    execute: async (input) => {
      executed.push({ tool: 'refund_order', id: input.id })
      return { refunded: true }
    },
  })
  const failing = tool({
    name: 'failing_tool',
    description: 'Always fails with a private detail',
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    authorize: () => true,
    execute: async () => { throw new AppError('TOOL_FAILED', 'secret failure detail') },
  })
  const large = tool({
    name: 'large_output',
    description: 'Returns a large output',
    input: z.object({ size: z.number().int() }),
    output: z.string(),
    authorize: () => true,
    execute: async (input) => 'x'.repeat(input.size),
  })
  return { tools: [lookup, directWrite, gatedWrite, failing, large], executed, ...options }
}

test('MCP HTTP server: initialize/notifications/tools/list/tools/call and protocol errors', async (t) => {
  const { tools, executed } = createTools()
  const { live } = await startMcp(t, {
    tools,
    agents: [{ name: 'refund_agent', description: 'Run the refund agent', run: async (input, { principal }) => 'agent:' + principal.user + ':' + input }],
  })
  const init = await mcp(live, rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }), 'shop-lin')
  assert.equal(init.status, 200)
  const initResult = (await init.json()).result
  assert.equal(initResult.protocolVersion, '2025-06-18')
  assert.deepEqual(initResult.capabilities, { tools: { listChanged: false } })
  assert.equal(initResult.serverInfo.name, 'dsh-app-test')
  assert.equal(initResult.serverInfo.version, '1.0.0')
  // Unsupported protocol version negotiates to latest supported.
  const latest = await mcp(live, rpc('initialize', { protocolVersion: '1999-01-01' }), 'shop-lin')
  assert.equal((await latest.json()).result.protocolVersion, '2025-11-25')
  // Notifications get 202 with an empty body.
  const notified = await mcp(live, { jsonrpc: '2.0', method: 'notifications/initialized' }, 'shop-lin')
  assert.equal(notified.status, 202)
  assert.equal(await notified.text(), '')
  const ping = await mcp(live, rpc('ping', {}), 'shop-lin')
  assert.deepEqual((await ping.json()).result, {})

  const list = await mcp(live, rpc('tools/list', {}), 'shop-lin')
  assert.equal(list.status, 200)
  const listed = (await list.json()).result.tools
  assert.deepEqual(listed.map((entry) => entry.name), ['lookup_order', 'note_order', 'refund_order', 'failing_tool', 'large_output', 'refund_agent'])
  const lookup = listed.find((entry) => entry.name === 'lookup_order')
  assert.equal(lookup.inputSchema.type, 'object')
  assert.equal(lookup.inputSchema.additionalProperties, false)
  assert.deepEqual(lookup.inputSchema.required, ['id'])
  assert.equal(lookup.inputSchema.properties.id.type, 'string')
  const agentTool = listed.find((entry) => entry.name === 'refund_agent')
  assert.deepEqual(agentTool.inputSchema.required, ['input'])
  assert.equal(agentTool.inputSchema.properties.input.type, 'string')

  const call = await mcp(live, rpc('tools/call', { name: 'lookup_order', arguments: { id: 'A1' } }), 'shop-lin')
  assert.equal(call.status, 200)
  const called = (await call.json()).result
  assert.equal(called.isError, undefined)
  assert.deepEqual(JSON.parse(called.content[0].text), { id: 'A1', state: 'shipped:A1' })

  // Unknown tool → JSON-RPC error; unknown method → -32601; invalid params → -32602; malformed JSON → -32700.
  const unknownTool = await mcp(live, rpc('tools/call', { name: 'missing_tool', arguments: {} }), 'shop-lin')
  assert.equal(unknownTool.status, 200)
  const unknownToolBody = await unknownTool.json()
  assert.equal(unknownToolBody.error.code, -32602)
  assert.equal(unknownToolBody.error.data.code, 'NOT_FOUND')
  const unknownMethod = await mcp(live, rpc('resources/list', {}), 'shop-lin')
  assert.equal((await unknownMethod.json()).error.code, -32601)
  const missingName = await mcp(live, rpc('tools/call', { arguments: {} }), 'shop-lin')
  assert.equal((await missingName.json()).error.code, -32602)
  const badJson = await mcp(live, '{bad', 'shop-lin')
  assert.equal(badJson.status, 400)
  assert.equal((await badJson.json()).error.code, -32700)
  const badEnvelope = await mcp(live, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: [] }, 'shop-lin')
  assert.equal((await badEnvelope.json()).error.code, -32602)
  assert.equal(executed.length, 0)
})

test('MCP server auth/tenant/authorize gates fail closed; approval-gated writes never bypass execute', async (t) => {
  const { tools, executed } = createTools()
  const { live } = await startMcp(t, {
    tools,
    agents: [{ name: 'refund_agent', description: 'Run the refund agent', run: async (input, { principal }) => 'agent:' + principal.user + ':' + input }],
  })
  const noAuth = await mcp(live, rpc('tools/list', {}), '')
  assert.equal(noAuth.status, 401)
  assert.equal((await noAuth.json()).error.data.code, 'UNAUTHORIZED')
  const otherTenant = await mcp(live, rpc('tools/list', {}), 'other-lin')
  assert.equal(otherTenant.status, 403)
  assert.equal((await otherTenant.json()).error.data.code, 'DENIED')

  // Tool's own authorize: manager is not permitted by lookup_order's authorize.
  const managerCall = await mcp(live, rpc('tools/call', { name: 'lookup_order', arguments: { id: 'A1' } }), 'shop-manager')
  const managerResult = (await managerCall.json()).result
  assert.equal(managerResult.isError, true)
  assert.equal(managerResult.content[0].text, 'DENIED')

  // Approval-gated write without an approval callback: no execute, MCP tool error.
  const gated = await mcp(live, rpc('tools/call', { name: 'refund_order', arguments: { id: 'R1' } }), 'shop-lin')
  const gatedResult = (await gated.json()).result
  assert.equal(gatedResult.isError, true)
  assert.equal(gatedResult.content[0].text, 'NOT_CONFIGURED')
  assert.equal(executed.length, 0)

  // Approval callback true still cannot bypass a required approval; no execute.
  const approving = await startMcp(t, { tools, approve: () => true })
  const stillGated = await mcp(approving.live, rpc('tools/call', { name: 'refund_order', arguments: { id: 'R2' } }), 'shop-lin')
  const stillGatedResult = (await stillGated.json()).result
  assert.equal(stillGatedResult.isError, true)
  assert.equal(stillGatedResult.content[0].text, 'NOT_CONFIGURED')
  assert.equal(executed.length, 0)

  // Approval callback false denies with DENIED; no execute.
  const rejecting = await startMcp(t, { tools, approve: () => false })
  const denied = await mcp(rejecting.live, rpc('tools/call', { name: 'refund_order', arguments: { id: 'R3' } }), 'shop-lin')
  const deniedResult = (await denied.json()).result
  assert.equal(deniedResult.isError, true)
  assert.equal(deniedResult.content[0].text, 'DENIED')
  assert.equal(executed.length, 0)

  // Predicate-false direct write executes through the SDK's own direct path.
  const direct = await mcp(live, rpc('tools/call', { name: 'note_order', arguments: { id: 'N1', note: 'hello' } }), 'shop-lin')
  const directResult = (await direct.json()).result
  assert.equal(directResult.isError, undefined)
  assert.deepEqual(JSON.parse(directResult.content[0].text), { noted: true })
  assert.deepEqual(executed, [{ tool: 'note_order', id: 'N1' }])

  // Host authorize gate false denies with DENIED before tool invoke.
  const hostGate = await startMcp(t, { tools, authorize: (_principal, name) => name !== 'lookup_order' })
  const hostDenied = await mcp(hostGate.live, rpc('tools/call', { name: 'lookup_order', arguments: { id: 'A1' } }), 'shop-lin')
  const hostDeniedResult = (await hostDenied.json()).result
  assert.equal(hostDeniedResult.isError, true)
  assert.equal(hostDeniedResult.content[0].text, 'DENIED')

  // Agent tool: authorize, input validation, run, bounds.
  const agentCall = await mcp(live, rpc('tools/call', { name: 'refund_agent', arguments: { input: 'hi' } }), 'shop-lin')
  const agentResult = (await agentCall.json()).result
  assert.equal(agentResult.isError, undefined)
  assert.equal(agentResult.content[0].text, 'agent:lin:hi')
  const badAgent = await mcp(live, rpc('tools/call', { name: 'refund_agent', arguments: { input: '' } }), 'shop-lin')
  const badAgentBody = await badAgent.json()
  assert.equal(badAgentBody.result.isError, true)
  assert.equal(badAgentBody.result.content[0].text, 'INVALID_INPUT')

  // Secret failure detail and oversized output are not leaked/returned.
  const fail = await mcp(live, rpc('tools/call', { name: 'failing_tool', arguments: {} }), 'shop-lin')
  const failResult = (await fail.json()).result
  assert.equal(failResult.isError, true)
  assert.equal(failResult.content[0].text, 'TOOL_FAILED')
  assert.equal(JSON.stringify(failResult).includes('secret failure detail'), false)
  const limited = await startMcp(t, { tools, maxOutputBytes: 1024 })
  const big = await mcp(limited.live, rpc('tools/call', { name: 'large_output', arguments: { size: 4096 } }), 'shop-lin')
  const bigResult = (await big.json()).result
  assert.equal(bigResult.isError, true)
  assert.equal(bigResult.content[0].text, 'INVALID_OUTPUT')
  const small = await mcp(limited.live, rpc('tools/call', { name: 'large_output', arguments: { size: 512 } }), 'shop-lin')
  const smallText = (await small.json()).result.content[0].text
  assert.equal(JSON.parse(smallText).length, 512)
  // Body/args errors fail closed.
  const badContentType = await fetch(live.url, { method: 'POST', headers: { ...header('shop-lin'), 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(badContentType.status, 415)
  const tooBig = await mcp(live, rpc('tools/call', { name: 'lookup_order', arguments: { id: 'x'.repeat(40_000) } }), 'shop-lin')
  const tooBigBody = await tooBig.json()
  assert.equal(tooBigBody.result.isError, true)
  assert.equal(tooBigBody.result.content[0].text, 'INVALID_INPUT')
  const unknownArgs = await mcp(live, rpc('tools/call', { name: 'lookup_order', arguments: { id: 'A1', extra: true } }), 'shop-lin')
  const unknownArgsBody = await unknownArgs.json()
  assert.equal(unknownArgsBody.result.isError, true)
  assert.equal(unknownArgsBody.result.content[0].text, 'INVALID_INPUT')
})

test('MCP server stdio transport handles initialize/tools/list/tools/call and notifications offline', async () => {
  const echo = tool({
    name: 'echo',
    description: 'Echo text',
    input: z.object({ text: z.string() }),
    output: z.string(),
    authorize: () => true,
    execute: async (input) => 'echo:' + input.text,
  })
  const server = createMcpServer({ name: 'stdio-server', version: '1.0.0', tools: [echo], agents: [{ name: 'agent', run: (input) => 'agent:' + input }] })
  const input = new PassThrough()
  const output = new PassThrough()
  let buffer = ''
  output.on('data', (chunk) => { buffer += chunk.toString('utf8') })
  const done = server.serveStdio(input, output)
  input.write(JSON.stringify(rpc('initialize', { protocolVersion: '2025-06-18' }, 1)) + '\n')
  input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  input.write(JSON.stringify(rpc('tools/list', {}, 2)) + '\n')
  input.write(JSON.stringify(rpc('tools/call', { name: 'echo', arguments: { text: 'hi' } }, 3)) + '\n')
  input.write(JSON.stringify(rpc('tools/call', { name: 'agent', arguments: { input: 'hi' } }, 4)) + '\n')
  input.write('{bad\n')
  input.end()
  await done
  const lines = buffer.trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(lines[0].result.protocolVersion, '2025-06-18')
  assert.equal(lines[0].result.serverInfo.name, 'stdio-server')
  assert.equal(lines[1].result.tools.length, 2)
  assert.equal(JSON.parse(lines[2].result.content[0].text), 'echo:hi')
  assert.equal(lines[3].result.content[0].text, 'agent:hi')
  assert.equal(lines[4].error.code, -32700)
  // stdio has no auth: a tool whose authorize permits only shop/lin denies the local principal.
  const localCall = createMcpServer({ tools: [createTools().tools[0]] })
  const localInput = new PassThrough()
  const localOutput = new PassThrough()
  let out = ''
  localOutput.on('data', (chunk) => { out += chunk.toString('utf8') })
  const localDone = localCall.serveStdio(localInput, localOutput)
  localInput.write(JSON.stringify(rpc('tools/call', { name: 'lookup_order', arguments: { id: 'A1' } }, 1)) + '\n')
  localInput.end()
  await localDone
  const localResult = JSON.parse(out.trim()).result
  assert.equal(localResult.isError, true)
  assert.equal(localResult.content[0].text, 'DENIED')
})

test('MCP server configuration validation fails closed and createServer exposes descriptors', () => {
  const { tools } = createTools()
  assert.throws(() => createMcpServer({ tools: [] }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createMcpServer({ tools: [tools[0], tools[0]] }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createMcpServer({ tools: [{ ...tools[0], name: 'bad name' }] }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createMcpServer({ tools, unknown: true }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createMcpServer({ tools, maxArgsBytes: 10 }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createMcpServer({ tools, agents: [{ name: tools[0].name, run: () => '' }] }), (e) => e.code === 'INVALID_INPUT')
  const server = createMcpServer({ tools, agents: [{ name: 'agent', description: 'Agent', run: () => 'ok' }] })
  assert.equal(server.name, 'dsh-app-sdk')
  assert.equal(server.tools.length, 6)
  assert.equal(server.tools.find((item) => item.name === 'lookup_order').inputSchema.type, 'object')
  assert.equal(server.tools.find((item) => item.name === 'agent').description, 'Agent')
})
