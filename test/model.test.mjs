import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createAgent, z, tool } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { frames, scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { modelTarget } from '../dist/runtime/model.js'

const who = { tenant: 'shop', user: 'reader' }

test('only loopback permits HTTP and keys must be separate from URLs', () => {
  for (const model of [
    { apiKey: 'fake', protocol: 'unknown' },
    { apiKey: 'fake', baseURL: 'https://example.com' },
    { script: scripted('ok'), apiKey: 'fake' },
  ]) {
    assert.throws(() => modelTarget(model), { code: 'INVALID_INPUT' })
  }
  for (const baseURL of [
    'http://example.com/v1',
    'https://user:pass@domain.example',
    'https://domain.example/v1?token=1',
    'file:///tmp',
    'not-a-url',
  ]) {
    assert.throws(() => modelTarget({ baseURL, protocol: 'openai', apiKey: 'test', name: 'demo' }), {
      code: 'INVALID_INPUT',
    })
  }
  assert.throws(
    () => modelTarget({ baseURL: 'https://example.com', protocol: 'openai', name: 'demo' }),
    { code: 'INVALID_INPUT' },
  )
})

test('OpenAI-compatible route pins model, sends the key only to the upstream, and limits output', async (t) => {
  const seen = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { model, max_tokens } = JSON.parse(raw)
    seen.push([req.url, req.headers.authorization, model, max_tokens])
    const parts = [{ role: 'assistant', content: 'ok' }, {}].map((delta, i) => ({
      id: 'chat-1',
      object: 'chat.completion.chunk',
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: i ? 'stop' : null }],
    }))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const part of parts) res.write('data: ' + JSON.stringify(part) + '\n\n')
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  await once(server, 'listening')
  const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1'
  const agent = createAgent({
    maxTokens: 256,
    model: { protocol: 'openai', baseURL, name: 'example', apiKey: 'fixture-token' },
  })
  await agent.ready()
  assert.equal(seen.length, 0)
  const r = await agent.run('ping', who)
  assert.equal(r.text, 'ok')
  assert.equal(r.modelCalls, 1)
  assert.deepEqual(seen, [['/v1/chat/completions', 'Bearer fixture-token', 'example', 256]])
})

test('DeepSeek uses a run token in the DSH child and host-only upstream credentials', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, init.headers['x-api-key'], init.headers['anthropic-version']])
    return new Response(frames('ok', 1), { headers: { 'content-type': 'text/event-stream' } })
  })
  const agent = createAgent({ model: { apiKey: 'fixture-key' } })
  const r = await agent.run('ping', who)
  assert.equal(r.text, 'ok')
  assert.deepEqual(calls, [
    ['https://api.deepseek.com/anthropic/v1/messages', 'fixture-key', '2023-06-01'],
  ])
})

test('model budgets stop turns before a second dispatch', async () => {
  const read = tool({
    name: 'read',
    description: 'demo',
    input: z.object({}),
    output: z.string(),
    authorize: () => true,
    execute: () => 'done',
  })
  const agent = createAgent({
    maxModelCalls: 1,
    tools: [read],
    model: { script: scripted({ tool: 'read', args: {} }, 'too late') },
  })
  await assert.rejects(agent.run('ping', who), { code: 'MODEL_LIMIT' })
})

test('upstream failures do not return credentials or raw error bodies', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('sensitive upstream data', { status: 401 }),
  )
  await assert.rejects(createAgent({ model: { apiKey: 'fixture' } }).run('ping', who), {
    code: 'MODEL_UNAVAILABLE',
    message: 'MODEL_UNAVAILABLE · HTTP 401',
  })
})

test('concurrent gateway sessions bind model credentials to the configured tenant', async (t) => {
  const seen = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { messages } = JSON.parse(init.body)
    const prompt = JSON.stringify(messages)
    const credential = init.headers['x-api-key']
    seen.push([credential, prompt.includes('PROMPT_A'), prompt.includes('PROMPT_B')])
    return new Response(frames('ok', 1), { headers: { 'content-type': 'text/event-stream' } })
  })
  const sessions = new Map([
    ['session1', 'A'],
    ['session2', 'B'],
  ])
  const tenants = ['A', 'B'].map((tenant) => ({
    tenant,
    agent: { model: { apiKey: 'fixture-' + tenant } },
  }))
  const g = createTenantGateway({
    authenticate: (s) => ({ tenant: sessions.get(s), user: 'lin' }),
    tenants,
  })
  tenants[0].agent.model.apiKey = 'changed'
  await Promise.all([g.run('session1', 'PROMPT_A'), g.run('session2', 'PROMPT_B')])
  assert.deepEqual(seen.sort(), [
    ['fixture-A', true, false],
    ['fixture-B', false, true],
  ])
})
