import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { frames, scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { summarizeUsage } from '../dist/usage.js'

const who = { tenant: 'shop', user: 'reader' }
const message = (usage) => ({ type: 'assistant/message', data: { usage } })
const stream = (body) => new Response(body, { headers: { 'content-type': 'text/event-stream' } })

test('only completed assistant messages contribute and cache reads are a subset of input', () => {
  const usage = summarizeUsage(
    [
      message({ inputTokens: 0, cacheReadTokens: 10, outputTokens: 3, reasoningTokens: 2 }),
      { type: 'tool/result', data: { message: 'private tool output' } },
      message({ inputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 2, outputTokens: 1 }),
    ],
    2,
  )
  assert.deepEqual(usage, { inputTokens: 15, outputTokens: 4, totalTokens: 19, cacheReadTokens: 10 })
  const step = { inputTokens: 3, outputTokens: 1 }
  const explicit = message({ ...step, cacheReadTokens: 0 })
  assert.equal(summarizeUsage([explicit], 1).cacheReadTokens, 0)
  assert.equal(summarizeUsage([explicit, message(step)], 2).cacheReadTokens, null)
})

test('never reports a partial run, invalid counts or synthetic zero usage', () => {
  const valid = message({ inputTokens: 10, outputTokens: 5 })
  assert.equal(summarizeUsage([], 0), null)
  assert.equal(summarizeUsage([valid], 2), null)
  assert.equal(summarizeUsage([valid, valid], 1), null)
  assert.equal(summarizeUsage([valid, message(undefined)], 2), null)
  assert.equal(summarizeUsage([{ ...valid, data: { ...valid.data, interrupted: true } }], 1), null)
  for (const patch of [
    { inputTokens: 0, outputTokens: 0 },
    { outputTokens: 0 },
    { outputTokens: undefined },
    { totalTokens: 20 },
    { cacheReadTokens: -1 },
    { cacheWriteTokens: 0.5 },
    { inputTokens: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.equal(summarizeUsage([valid, message({ ...valid.data.usage, ...patch })], 2), null)
  }
})

test('DeepSeek Messages reports cache reads and writes exactly once', async (t) => {
  const body = frames('ok', 1).replace(
    '"input_tokens":10',
    '"input_tokens":10,"cache_read_input_tokens":7,"cache_creation_input_tokens":3',
  )
  t.mock.method(globalThis, 'fetch', async () => stream(body))
  const agent = createAgent({ model: { apiKey: 'fixture' } })
  const { usage } = await agent.run('ping', who)
  assert.deepEqual(usage, { inputTokens: 20, outputTokens: 5, totalTokens: 25, cacheReadTokens: 7 })
})

test('a tool round trip aggregates both calls and excludes the readiness probe', async () => {
  const read = tool({
    name: 'lookup',
    description: 'Read',
    input: z.object({}),
    output: z.string(),
    authorize: () => true,
    execute: () => 'private',
  })
  const agent = createAgent({
    tools: [read],
    model: { script: scripted({ tool: 'lookup', args: {} }, 'ok') },
  })
  const result = await agent.run('ping', who)
  assert.equal(result.modelCalls, 2)
  assert.deepEqual(result.usage, {
    inputTokens: 20,
    outputTokens: 10,
    totalTokens: 30,
    cacheReadTokens: null,
  })
})

test('OpenAI stream with or without a final usage chunk preserves the answer', async (t) => {
  const agent = createAgent({
    model: { protocol: 'openai', baseURL: 'http://127.0.0.1:8888/v1', name: 'example' },
  })
  let withUsage = false
  t.mock.method(globalThis, 'fetch', async () => {
    const meta = { id: 'chat-1', object: 'chat.completion.chunk', created: 1, model: 'example' }
    const chunks = [{ role: 'assistant', content: 'ok' }, {}].map((delta, i) => ({
      ...meta,
      choices: [{ index: 0, delta, finish_reason: i ? 'stop' : null }],
    }))
    if (withUsage) {
      chunks.push({
        ...meta,
        choices: [],
        usage: {
          prompt_tokens: 24,
          completion_tokens: 8,
          total_tokens: 32,
          prompt_tokens_details: { cached_tokens: 10 },
        },
      })
    }
    const body = chunks.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n').join('')
    return stream(body + 'data: [DONE]\n\n')
  })
  const missing = await agent.run('ping', who)
  assert.equal(missing.text, 'ok')
  assert.equal(missing.usage, null)
  withUsage = true
  const reported = await agent.run('ping', who)
  assert.equal(reported.text, 'ok')
  assert.deepEqual(reported.usage, {
    inputTokens: 24,
    outputTokens: 8,
    totalTokens: 32,
    cacheReadTokens: 10,
  })
})
