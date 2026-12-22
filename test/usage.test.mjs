import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgent, createAgentTeam, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { createTenantUsageMonitor } from '@yuhangwu97/dsh-app-sdk/governance'
import { frames, scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { summarizeUsage } from '../dist/runtime/usage.js'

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

const rates = { inputPerMillion: 2, outputPerMillion: 4 }
const span = {
  traceId: 'private-trace',
  spanId: 'private-span',
  role: 'agent',
  status: 'succeeded',
  modelCalls: 1,
  durationMs: 100,
  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadTokens: 0 },
  operations: [],
}

test('one team run counts every member’s calls once and only the supervisor’s elapsed time', async () => {
  const alerts = []
  const monitor = createTenantUsageMonitor({
    rates,
    specialistRates: { lookup: { inputPerMillion: 4, outputPerMillion: 8 } },
    thresholds: { totalTokens: 10, modelCalls: 3 },
    onAlert: (event) => alerts.push(event),
  })
  const team = createAgentTeam({
    supervisor: {
      model: {
        script: scripted({ tool: 'delegate', args: { specialist: 'lookup', task: 'private' } }, 'ok'),
      },
    },
    specialists: [{
      name: 'lookup',
      description: 'Order status',
      agent: { model: { script: scripted('private result') } },
    }],
    authorize: () => true,
    onTrace: monitor.onTrace,
  })
  const result = await team.run('private order', who)
  const stats = monitor.snapshot()
  assert.equal(stats.runs, 1)
  assert.equal(stats.succeeded, 1)
  assert.equal(stats.totalDurationMs, result.trace.durationMs)
  assert.equal(stats.meanDurationMs, result.trace.durationMs)
  assert.equal(stats.modelCalls, result.modelCalls)
  assert.equal(stats.modelCalls, 3)
  assert.equal(stats.totalTokens, result.usage.totalTokens)
  assert.equal(stats.estimatedCost, 160 / 1_000_000)
  assert.deepEqual(alerts, [
    { metric: 'totalTokens', threshold: 10, value: 15 },
    { metric: 'modelCalls', threshold: 3, value: 3 },
  ])
  assert.doesNotMatch(JSON.stringify([stats, alerts]), /private|shop|reader|lookup|traceId|spanId/)
})

test('monitor separates unreported usage from unpriced usage and tracks failed and cancelled runs', () => {
  const monitor = createTenantUsageMonitor({ rates: { ...rates, cachedInputPerMillion: 1 } })
  monitor.onTrace({ ...span, status: 'failed', durationMs: 50 })
  monitor.onTrace({ ...span, status: 'cancelled', modelCalls: 0, durationMs: 10, usage: null })
  assert.equal(monitor.snapshot().estimatedCost, 40 / 1_000_000)
  monitor.onTrace({ ...span, status: 'failed', modelCalls: 2, durationMs: 200, usage: null })
  monitor.onTrace({ ...span, usage: { ...span.usage, cacheReadTokens: null } })
  assert.deepEqual(monitor.snapshot(), {
    runs: 4, succeeded: 1, failed: 2, cancelled: 1,
    totalDurationMs: 360, meanDurationMs: 90, maxDurationMs: 200,
    modelCalls: 4, inputTokens: 20, outputTokens: 10, totalTokens: 30,
    missingUsageCalls: 2, unpricedCalls: 3, knownCost: 40 / 1_000_000, estimatedCost: null,
  })
})

test('tenant windows are independent, alerts fire once until drain and observer errors are isolated', () => {
  const seen = []
  const config = {
    rates: { ...rates },
    thresholds: { failed: 1, maxDurationMs: 100, knownCost: 40 / 1_000_000 },
    onAlert(alert) {
      assert.ok(Object.isFrozen(alert))
      seen.push(alert.metric)
      if (alert.metric === 'failed') throw Error('failed observer')
      return Promise.reject(Error('async observer'))
    },
  }
  const monitor = createTenantUsageMonitor(config)
  const other = createTenantUsageMonitor({ rates })
  config.rates.inputPerMillion = 0
  config.thresholds.failed = 10
  const failed = { ...span, status: 'failed' }
  monitor.onTrace(failed)
  const first = monitor.snapshot()
  assert.ok(Object.isFrozen(first))
  monitor.onTrace(failed)
  assert.deepEqual(seen.sort(), ['failed', 'knownCost', 'maxDurationMs'])
  assert.equal(first.runs, 1)
  assert.equal(monitor.drain().runs, 2)
  assert.deepEqual(monitor.snapshot(), other.snapshot())
  assert.equal(monitor.snapshot().meanDurationMs, null)
  monitor.onTrace(failed)
  assert.equal(seen.length, 6)
  assert.equal(other.snapshot().modelCalls, 0)
})

test('invalid usage policies and inconsistent counters fail before any metrics change', () => {
  const invalid = { code: 'INVALID_INPUT' }
  for (const config of [
    { rates: { ...rates, outputPerMillion: -1 } },
    { rates, specialistRates: { lookup: {} } },
    { rates, thresholds: { failed: 1 } },
    { rates, thresholds: { failed: 0.5 }, onAlert() {} },
    { rates, thresholds: { secret: 1 }, onAlert() {} },
    { rates, onAlert: 'alert' },
  ]) assert.throws(() => createTenantUsageMonitor(config), invalid)
  const monitor = createTenantUsageMonitor({ rates })
  const initial = monitor.snapshot()
  for (const patch of [
    { durationMs: NaN },
    { status: 'secret' },
    { modelCalls: -1 },
    { usage: { ...span.usage, totalTokens: 99 } },
  ]) assert.throws(() => monitor.onTrace({ ...span, ...patch }), invalid)
  assert.deepEqual(monitor.snapshot(), initial)
})
