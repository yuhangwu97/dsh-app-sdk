import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createOpenAICompatibleHandler } from '../dist/gateway/index.js'
import { scripted } from '../dist/testing.js'

async function start(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function post(server, path, body, headers = {}) {
  const response = await fetch(server.url + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-key', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* SSE or invalid JSON */ }
  return { status: response.status, headers: response.headers, text, json }
}

function sseData(text) {
  return text.split('\n\n').filter(Boolean).map((block) => {
    const lines = block.split('\n')
    const event = lines.find((line) => line.startsWith('event: '))
    const data = lines.filter((line) => line.startsWith('data: ')).map((line) => line.slice(6)).join('\n')
    return { event: event?.slice(7), data }
  }).filter((item) => item.data !== '')
}

async function withServer(options, fn) {
  const handler = createOpenAICompatibleHandler(options)
  const server = await start(handler)
  try {
    await fn(server, handler)
  } finally {
    handler.close()
    await server.close()
  }
}

test('chat completions non-stream returns OpenAI shape, content, finish_reason and usage', async () => {
  await withServer({ model: scripted('Hello from the host model'), apiKey: 'test-key', name: 'test-model' }, async (server) => {
    const response = await post(server, '/v1/chat/completions', { model: 'test-model', messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /application\/json/)
    assert.match(response.json.id, /^chatcmpl-/)
    assert.equal(response.json.object, 'chat.completion')
    assert.equal(response.json.model, 'test-model')
    assert.equal(typeof response.json.created, 'number')
    assert.equal(response.json.choices[0].message.role, 'assistant')
    assert.equal(response.json.choices[0].message.content, 'Hello from the host model')
    assert.equal(response.json.choices[0].finish_reason, 'stop')
    assert.deepEqual(response.json.usage, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
  })
})

test('chat completions stream emits SSE chunks, usage and [DONE]', async () => {
  await withServer({ model: scripted('Streamed answer'), apiKey: 'test-key', name: 'test-model', keepaliveMs: 0 }, async (server) => {
    const response = await post(server, '/v1/chat/completions', { model: 'test-model', messages: [{ role: 'user', content: 'hi' }], stream: true })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    const entries = sseData(response.text)
    assert.equal(entries.at(-1).data, '[DONE]')
    const chunks = entries.slice(0, -1).map((entry) => JSON.parse(entry.data))
    assert.ok(chunks.every((chunk) => chunk.object === 'chat.completion.chunk' && chunk.id === chunks[0].id))
    assert.equal(chunks[0].choices[0].delta.role, 'assistant')
    assert.equal(chunks.find((chunk) => chunk.choices[0]?.delta?.content).choices[0].delta.content, 'Streamed answer')
    assert.equal(chunks.find((chunk) => chunk.choices[0]?.finish_reason)?.choices[0].finish_reason, 'stop')
    const usage = chunks.find((chunk) => chunk.usage)
    assert.deepEqual(usage.usage, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
  })
})

test('chat completions executes registered function tools server-side and loops to a final answer', async () => {
  let called = 0
  let context = null
  await withServer({
    model: scripted({ tool: 'lookup_order', args: { id: 'A1' } }, 'Order A1 shipped'),
    apiKey: 'test-key',
    name: 'test-model',
    tools: {
      lookup_order: async (args, ctx) => {
        called++
        context = ctx
        return { id: args.id, status: 'shipped', tenant: ctx.principal.tenant }
      },
    },
  }, async (server) => {
    const response = await post(server, '/v1/chat/completions', {
      model: 'test-model',
      messages: [{ role: 'user', content: 'Where is A1?' }],
      tools: [{ type: 'function', function: { name: 'lookup_order', description: 'Lookup', parameters: { type: 'object' } } }],
    })
    assert.equal(response.status, 200)
    assert.equal(called, 1)
    assert.equal(context.principal.tenant, 'default')
    assert.equal(context.model, 'test-model')
    assert.equal(response.json.choices[0].message.content, 'Order A1 shipped')
    assert.equal(response.json.choices[0].finish_reason, 'stop')
    assert.deepEqual(response.json.usage, { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 })
  })
})

test('chat completions returns tool_calls when no handler is registered and accepts tool messages on the next request', async () => {
  await withServer({
    model: scripted({ tool: 'lookup_order', args: { id: 'A2' } }, 'Final from tool'),
    apiKey: 'test-key',
    name: 'test-model',
  }, async (server) => {
    const first = await post(server, '/v1/chat/completions', {
      model: 'test-model', messages: [{ role: 'user', content: 'Where is A2?' }],
      tools: [{ type: 'function', function: { name: 'lookup_order', parameters: { type: 'object' } } }],
    })
    assert.equal(first.status, 200)
    assert.equal(first.json.choices[0].finish_reason, 'tool_calls')
    assert.equal(first.json.choices[0].message.content, null)
    const call = first.json.choices[0].message.tool_calls[0]
    assert.equal(call.type, 'function')
    assert.equal(call.function.name, 'lookup_order')
    assert.deepEqual(JSON.parse(call.function.arguments), { id: 'A2' })
    const second = await post(server, '/v1/chat/completions', {
      model: 'test-model',
      tools: [{ type: 'function', function: { name: 'lookup_order', parameters: { type: 'object' } } }],
      messages: [
        { role: 'user', content: 'Where is A2?' },
        { role: 'assistant', content: null, tool_calls: [call] },
        { role: 'tool', tool_call_id: call.id, name: 'lookup_order', content: '{"id":"A2","status":"shipped"}' },
      ],
    })
    assert.equal(second.status, 200)
    assert.equal(second.json.choices[0].message.content, 'Final from tool')
    assert.equal(second.json.choices[0].finish_reason, 'stop')
  })
})

test('auth requires Bearer/apiKey or authenticate; bad tokens are 401 and tenant mismatch is 403', async () => {
  await withServer({ model: scripted('ok'), apiKey: 'test-key', name: 'm' }, async (server) => {
    const missing = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x' }] }, { authorization: '' })
    assert.equal(missing.status, 401)
    assert.equal(missing.json.error.type, 'authentication_error')
    assert.equal(missing.json.error.code, 'invalid_api_key')
    const wrong = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x' }] }, { authorization: 'Bearer wrong' })
    assert.equal(wrong.status, 401)
  })
  await withServer({
    model: scripted('ok'), name: 'm', tenant: 'shop',
    authenticate: (req) => req.headers.authorization === 'Bearer allow'
      ? { tenant: 'shop', user: 'lin' }
      : req.headers.authorization === 'Bearer other' ? { tenant: 'other', user: 'lin' } : null,
  }, async (server) => {
    const denied = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x' }] }, { authorization: 'Bearer nope' })
    assert.equal(denied.status, 401)
    const cross = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x' }] }, { authorization: 'Bearer other' })
    assert.equal(cross.status, 403)
    assert.equal(cross.json.error.type, 'permission_error')
    const ok = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x' }] }, { authorization: 'Bearer allow' })
    assert.equal(ok.status, 200)
  })
  assert.throws(() => createOpenAICompatibleHandler({ model: scripted('ok') }), (error) => error.code === 'NOT_CONFIGURED')
})

test('request validation, unknown model, body limit, method and path errors use OpenAI error shape', async () => {
  await withServer({ model: scripted('ok'), apiKey: 'test-key', name: 'm', maxBodyBytes: 512 }, async (server) => {
    const unknownModel = await post(server, '/v1/chat/completions', { model: 'unknown', messages: [{ role: 'user', content: 'x' }] })
    assert.equal(unknownModel.status, 404)
    assert.equal(unknownModel.json.error.code, 'model_not_found')
    const unknownField = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x' }], bogus: true })
    assert.equal(unknownField.status, 400)
    assert.equal(unknownField.json.error.code, 'invalid_request')
    const badJson = await post(server, '/v1/chat/completions', '{bad')
    assert.equal(badJson.status, 400)
    assert.equal(badJson.json.error.code, 'invalid_json')
    const tooLarge = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x'.repeat(600) }] })
    assert.equal(tooLarge.status, 413)
    assert.equal(tooLarge.json.error.code, 'body_too_large')
    const badContent = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: [{ type: 'image_url', image_url: 'https://example.com/x.png' }] }] })
    assert.equal(badContent.status, 400)
    assert.equal(badContent.json.error.code, 'unsupported_content')
    const badTool = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'web_search' }] })
    assert.equal(badTool.status, 400)
    assert.equal(badTool.json.error.code, 'unsupported_tool')
    const get = await fetch(server.url + '/v1/chat/completions', { method: 'GET' })
    assert.equal(get.status, 405)
    const missing = await post(server, '/v1/nope', {})
    assert.equal(missing.status, 404)
  })
})

test('authenticated tenant and custom run/agent paths are supported without leaking cross-tenant data', async () => {
  let seen = null
  await withServer({
    name: 'm', tenant: 'shop',
    authenticate: () => ({ tenant: 'shop', user: 'lin' }),
    run: (input) => {
      seen = input
      return { text: `tenant=${input.principal.tenant}`, usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7, cacheReadTokens: null } }
    },
  }, async (server) => {
    const response = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x' }] })
    assert.equal(response.status, 200)
    assert.equal(response.json.choices[0].message.content, 'tenant=shop')
    assert.equal(seen.principal.tenant, 'shop')
    assert.deepEqual(response.json.usage, { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 })
  })
  await withServer({
    name: 'm',
    authenticate: () => ({ tenant: 'shop', user: 'lin' }),
    agent: { run: async (input, { who }) => ({ text: `${who.tenant}:${input}`, usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, cacheReadTokens: null } }) },
  }, async (server) => {
    const response = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'hello' }] })
    assert.equal(response.status, 200)
    assert.match(response.json.choices[0].message.content, /shop:/)
    const withTool = await post(server, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'hello' }], tools: [{ type: 'function', function: { name: 'x' } }] })
    assert.equal(withTool.status, 400)
    assert.equal(withTool.json.error.code, 'unsupported_tool')
  })
})

test('responses non-stream returns output_text, message output and usage', async () => {
  await withServer({ model: scripted('Response text'), apiKey: 'test-key', name: 'test-model' }, async (server) => {
    const response = await post(server, '/v1/responses', { model: 'test-model', input: 'hello' })
    assert.equal(response.status, 200)
    assert.match(response.json.id, /^resp_/)
    assert.equal(response.json.object, 'response')
    assert.equal(response.json.status, 'completed')
    assert.equal(response.json.output_text, 'Response text')
    assert.equal(response.json.output[0].type, 'message')
    assert.equal(response.json.output[0].content[0].type, 'output_text')
    assert.equal(response.json.output[0].content[0].text, 'Response text')
    assert.deepEqual(response.json.usage, { input_tokens: 10, output_tokens: 5, total_tokens: 15 })
    const messages = await post(server, '/v1/responses', { model: 'test-model', messages: [{ role: 'user', content: 'hello' }], instructions: 'be brief' })
    assert.equal(messages.status, 200)
    assert.equal(messages.json.output_text, 'Response text')
  })
})

test('responses streams created/delta/done/completed events and function_call items', async () => {
  await withServer({ model: scripted('Responses stream'), apiKey: 'test-key', name: 'test-model', keepaliveMs: 0 }, async (server) => {
    const response = await post(server, '/v1/responses', { model: 'test-model', input: 'hello', stream: true })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    const entries = sseData(response.text)
    const names = entries.map((entry) => entry.event)
    assert.ok(names.includes('response.created'))
    assert.ok(names.includes('response.output_text.delta'))
    assert.ok(names.includes('response.output_text.done'))
    assert.ok(names.includes('response.completed'))
    const delta = entries.find((entry) => entry.event === 'response.output_text.delta')
    assert.equal(JSON.parse(delta.data).delta, 'Responses stream')
    const completed = entries.find((entry) => entry.event === 'response.completed')
    assert.equal(JSON.parse(completed.data).response.output_text, 'Responses stream')
  })
  await withServer({ model: scripted({ tool: 'lookup_order', args: { id: 'R1' } }, 'after tool'), apiKey: 'test-key', name: 'test-model', keepaliveMs: 0 }, async (server) => {
    const response = await post(server, '/v1/responses', {
      model: 'test-model', input: 'call a tool',
      tools: [{ type: 'function', name: 'lookup_order', parameters: { type: 'object' } }],
    })
    assert.equal(response.status, 200)
    assert.equal(response.json.output_text, '')
    assert.equal(response.json.output[0].type, 'function_call')
    assert.equal(response.json.output[0].name, 'lookup_order')
    assert.deepEqual(JSON.parse(response.json.output[0].arguments), { id: 'R1' })
  })
})

test('handler close is callable and routes remain usable after another server', async () => {
  const handler = createOpenAICompatibleHandler({ model: scripted('ok'), apiKey: 'test-key', name: 'm' })
  const server = await start(handler)
  assert.equal(typeof handler.close, 'function')
  handler.close()
  await server.close()
  const second = createOpenAICompatibleHandler({ model: scripted('still ok'), apiKey: 'test-key', name: 'm' })
  const server2 = await start(second)
  try {
    const response = await post(server2, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'x' }] })
    assert.equal(response.status, 200)
    assert.equal(response.json.choices[0].message.content, 'still ok')
  } finally {
    second.close()
    await server2.close()
  }
})
