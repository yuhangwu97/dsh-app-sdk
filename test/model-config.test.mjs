import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createAgent } from '@yuhangwu97/dsh-app-sdk/runtime'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import {
  DEFAULT_OPENAI_CONTEXT_WINDOW,
  DEFAULT_OPENAI_MAX_TOKENS,
  MAX_OPENAI_CONTEXT_WINDOW,
  MAX_OPENAI_MAX_TOKENS,
  modelTarget,
  openAiAdapter,
} from '../dist/runtime/model.js'

const who = { tenant: 'shop', user: 'reader' }

test('OpenAI model target defaults to 32768 contextWindow and 4096 maxTokens for backwards compatibility', () => {
  const target = modelTarget({
    protocol: 'openai',
    baseURL: 'http://127.0.0.1:8080/v1',
    name: 'local-model',
  })
  assert.equal(target.openAI, true)
  assert.equal(target.contextWindow, DEFAULT_OPENAI_CONTEXT_WINDOW)
  assert.equal(target.maxTokens, DEFAULT_OPENAI_MAX_TOKENS)

  const adapter = openAiAdapter('local-model', 'http://127.0.0.1:9999')
  assert.deepEqual(adapter.config.providers['app-gateway'].models, [
    { id: 'local-model', name: 'local-model', contextWindow: 32768, maxTokens: 4096 },
  ])
})

test('OpenAI model target accepts custom contextWindow and maxTokens within bounds', () => {
  const large = modelTarget({
    protocol: 'openai',
    baseURL: 'https://api.example.com/v1',
    name: 'gpt-4.1',
    apiKey: 'test-key',
    contextWindow: 131072,
    maxTokens: 16384,
  })
  assert.equal(large.contextWindow, 131072)
  assert.equal(large.maxTokens, 16384)

  const adapter = openAiAdapter('gpt-4.1', 'http://127.0.0.1:9999', {
    contextWindow: large.contextWindow,
    maxTokens: large.maxTokens,
  })
  assert.deepEqual(adapter.config.providers['app-gateway'].models, [
    { id: 'gpt-4.1', name: 'gpt-4.1', contextWindow: 131072, maxTokens: 16384 },
  ])

  // Small contextWindow without explicit maxTokens clamps default maxTokens safely to contextWindow
  const small = modelTarget({
    protocol: 'openai',
    baseURL: 'http://127.0.0.1:8080/v1',
    name: 'tiny-local',
    contextWindow: 2048,
  })
  assert.equal(small.contextWindow, 2048)
  assert.equal(small.maxTokens, 2048)

  // Only maxTokens specified uses default contextWindow (32768)
  const customMaxOnly = modelTarget({
    protocol: 'openai',
    baseURL: 'http://127.0.0.1:8080/v1',
    name: 'local-8k',
    maxTokens: 8192,
  })
  assert.equal(customMaxOnly.contextWindow, 32768)
  assert.equal(customMaxOnly.maxTokens, 8192)

  // Boundary min and max values
  const minBound = modelTarget({
    protocol: 'openai',
    baseURL: 'http://127.0.0.1:8080/v1',
    name: 'min',
    contextWindow: 1,
    maxTokens: 1,
  })
  assert.equal(minBound.contextWindow, 1)
  assert.equal(minBound.maxTokens, 1)

  const maxBound = modelTarget({
    protocol: 'openai',
    baseURL: 'http://127.0.0.1:8080/v1',
    name: 'max',
    contextWindow: MAX_OPENAI_CONTEXT_WINDOW,
    maxTokens: MAX_OPENAI_MAX_TOKENS,
  })
  assert.equal(maxBound.contextWindow, MAX_OPENAI_CONTEXT_WINDOW)
  assert.equal(maxBound.maxTokens, MAX_OPENAI_MAX_TOKENS)
})

test('invalid contextWindow or maxTokens values fail closed with INVALID_INPUT', () => {
  const base = { protocol: 'openai', baseURL: 'http://127.0.0.1:8080/v1', name: 'local' }
  const badValues = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '4096', null]

  for (const v of badValues) {
    assert.throws(() => modelTarget({ ...base, contextWindow: v }), { code: 'INVALID_INPUT' })
    assert.throws(() => modelTarget({ ...base, maxTokens: v }), { code: 'INVALID_INPUT' })
    assert.throws(() => openAiAdapter('local', 'http://127.0.0.1:9999', { contextWindow: v }), {
      code: 'INVALID_INPUT',
    })
    assert.throws(() => openAiAdapter('local', 'http://127.0.0.1:9999', { maxTokens: v }), {
      code: 'INVALID_INPUT',
    })
  }

  // Above upper bounds
  assert.throws(() => modelTarget({ ...base, contextWindow: MAX_OPENAI_CONTEXT_WINDOW + 1 }), {
    code: 'INVALID_INPUT',
  })
  assert.throws(
    () =>
      modelTarget({
        ...base,
        contextWindow: MAX_OPENAI_CONTEXT_WINDOW,
        maxTokens: MAX_OPENAI_MAX_TOKENS + 1,
      }),
    { code: 'INVALID_INPUT' },
  )

  // maxTokens > contextWindow
  assert.throws(() => modelTarget({ ...base, contextWindow: 4096, maxTokens: 8192 }), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => modelTarget({ ...base, maxTokens: 65536 }), { code: 'INVALID_INPUT' })

  // Non-openai models reject contextWindow / maxTokens
  assert.throws(() => modelTarget({ apiKey: 'fake', contextWindow: 65536 }), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => modelTarget({ apiKey: 'fake', maxTokens: 4096 }), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => modelTarget({ script: scripted('ok'), contextWindow: 65536 }), {
    code: 'INVALID_INPUT',
  })
})

test('configured OpenAI limits propagate into DSH runtime and respect agent-level maxTokens override', async (t) => {
  const seen = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    seen.push({ model: body.model, max_tokens: body.max_tokens })
    const parts = [{ role: 'assistant', content: 'ok' }, {}].map((delta, i) => ({
      id: 'chat-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: body.model,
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

  const largeModelAgent = createAgent({
    model: {
      protocol: 'openai',
      baseURL,
      name: 'custom-128k',
      apiKey: 'fixture',
      contextWindow: 131072,
      maxTokens: 8192,
    },
  })
  const first = await largeModelAgent.run('ping', who)
  assert.equal(first.text, 'ok')
  assert.equal(seen[0].model, 'custom-128k')
  assert.equal(seen[0].max_tokens, 8192)

  // Agent-level maxTokens still overrides per-run output cap
  const cappedAgent = createAgent({
    maxTokens: 512,
    model: {
      protocol: 'openai',
      baseURL,
      name: 'custom-128k',
      apiKey: 'fixture',
      contextWindow: 131072,
      maxTokens: 8192,
    },
  })
  const second = await cappedAgent.run('ping', who)
  assert.equal(second.text, 'ok')
  assert.equal(seen[1].max_tokens, 512)
})
