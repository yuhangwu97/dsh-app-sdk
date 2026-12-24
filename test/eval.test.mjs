import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { tool } from '@yuhangwu97/dsh-app-sdk'
import {
  cassetteModel, compareEval, defineEval, expectToolCall, formatEvalReport, runEval, scripted,
} from '@yuhangwu97/dsh-app-sdk/testing'

const cli = new URL('../dist/cli.js', import.meta.url).pathname
const distTesting = pathToFileURL(new URL('../dist/testing.js', import.meta.url).pathname).href
const distIndex = pathToFileURL(new URL('../dist/index.js', import.meta.url).pathname).href

function lookupTool(calls = []) {
  return tool({
    name: 'lookup',
    description: 'Look up an order',
    input: z.object({ id: z.string() }),
    output: z.object({ days: z.int() }),
    authorize: () => true,
    execute: ({ id }) => {
      calls.push(id)
      return { days: 4 }
    },
  })
}

function quoteTool() {
  return tool({
    name: 'quote',
    description: 'Quote a price',
    input: z.object({ id: z.string() }),
    output: z.object({ cents: z.int() }),
    authorize: () => true,
    execute: () => ({ cents: 500 }),
  })
}

const USAGE15 = { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadTokens: null }

/** Host model whose reply is a pure function of the run input (per-case answers). */
function inputModel(reply) {
  return {
    protocol: 'host',
    name: 'eval-fixture',
    step: (request) => {
      const result = typeof reply === 'function' ? reply(request) : reply
      return { ...result, usage: result.usage ?? { ...USAGE15 } }
    },
  }
}

function toolModel(toolName = 'lookup', answer = 'Four days left.', args = { id: 'A41' }) {
  return inputModel((request) =>
    request.results.length === 0 ? { tool: toolName, args } : { text: answer })
}

async function rejectsWith(promise, code) {
  let captured
  await assert.rejects(promise, (error) => {
    captured = error
    return error?.code === code
  })
  return captured
}

function stripTiming(report) {
  return JSON.parse(JSON.stringify(report, (key, value) =>
    key === 'durationMs' ? 0 : value))
}

async function writeEvalModule(dir, name, body) {
  const file = join(dir, name)
  await writeFile(file, `import { defineEval, scripted } from ${JSON.stringify(distTesting)}\n`
    + `import { tool, z } from ${JSON.stringify(distIndex)}\n` + body, { mode: 0o600 })
  return file
}

function runCli(args, cwd) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, USE_DEEPSEEK: '0', DEEPSEEK_API_KEY: '' },
  })
  let output
  try { output = JSON.parse(result.stdout) } catch { output = undefined }
  let error
  try { error = JSON.parse(result.stderr.trim().split('\n').at(-1)) } catch { error = undefined }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, output, error }
}

test('defineEval validates definitions and accepts cases/dataset forms', async () => {
  for (const bad of [
    null,
    'eval',
    {},
    { cases: [] },
    { cases: 'no' },
    { cases: [{ id: 'a', input: '   ' }] },
    { cases: [{ id: 'a', input: 'x' }, { id: 'a', input: 'y' }] },
    { cases: [{ id: 'a', input: 'x', expected: { regex: '[' } }] },
    { cases: [{ id: 'a', input: 'x', expected: { tools: 5 } }] },
    { cases: [{ id: 'a', input: 'x', expected: { use: 'nope' }, judge: 5 }] },
    { cases: [{ id: 'a', input: 'x', skip: 5 }] },
    { cases: [{ id: 'a', input: 'x' }], thresholds: { minPassRate: 1.5 } },
    { cases: [{ id: 'a', input: 'x' }], thresholds: { maxTokens: -1 } },
    { cases: [{ id: 'a', input: 'x' }], rates: { inputPerMillion: -1, outputPerMillion: 2 } },
    { cases: [{ id: 'a', input: 'x' }], judge: 'not-a-function' },
    { cases: [{ id: 'a', input: 'x', expected: { maxLatencyMs: -1 } }] },
  ]) {
    assert.throws(() => defineEval(bad), { code: 'INVALID_INPUT' })
  }
  const def = defineEval({
    name: 'dataset',
    cases: [{ id: 'a', input: 'hello', expected: { contains: 'x' } }],
    thresholds: { minPassRate: 0.5, minScore: 0.2 },
  })
  assert.equal(Object.isFrozen(def), true)
  assert.equal(def.cases.length, 1)
  assert.equal(defineEval(def).name, 'dataset')
  const dataset = defineEval({ dataset: [{ name: 'b', input: 'hi' }] })
  assert.equal(dataset.cases[0].name, 'b')
  // All-skipped evals need no model/run and never execute anything.
  const skipped = await runEval(defineEval({ cases: [{ id: 's', input: 'x', skip: 'manual' }] }))
  assert.equal(skipped.ok, true)
  assert.equal(skipped.summary.skipped, 1)
  assert.equal(skipped.summary.total, 1)
  assert.equal(skipped.cases[0].status, 'skipped')
  assert.equal(skipped.cases[0].reason, 'manual')
  await rejectsWith(runEval(defineEval({ cases: [{ id: 'a', input: 'x' }] })), 'NOT_CONFIGURED')
})

test('runEval evaluates tools, receipts, text, regex and schemas into a bounded deterministic report', async () => {
  const calls = []
  const lookup = lookupTool(calls)
  const quote = quoteTool()
  let toolCalls = 0
  const model = inputModel((request) => {
    toolCalls += 1
    if (request.input === 'tools-ok') {
      if (request.results.length === 0) return { tool: 'lookup', args: { id: 'A41' } }
      if (request.results.length === 1) return { tool: 'quote', args: { id: 'A41' } }
      return { text: 'Four days left.' }
    }
    if (request.input === 'json-schema') return { text: '{"answer":"Four days","days":4}' }
    if (request.input === 'zod-schema') return { text: '```json\n{"ok":true}\n```' }
    if (request.input === 'json-value') return { text: '{"a":[1,2],"b":"x"}' }
    if (request.input === 'text-exact') return { text: 'Order A41 has 4 days left.' }
    return { text: 'Four days left.' }
  })
  const def = defineEval({
    name: 'shape',
    model,
    tools: [lookup, quote],
    cases: [
      {
        id: 'tools-ok',
        input: 'tools-ok',
        expected: {
          tools: ['lookup', 'quote'],
          order: ['lookup', 'quote'],
          once: ['lookup', 'quote'],
          count: { lookup: 1 },
          expectToolCall: 'quote',
          expectReceipt: { tool: 'lookup', result: { days: 4 } },
          contains: 'Four days',
          regex: /days left/,
        },
      },
      { id: 'text-exact', input: 'text-exact', expected: { text: 'Order A41 has 4 days left.', startsWith: 'Order', endsWith: 'left.' } },
      {
        id: 'json-schema',
        input: 'json-schema',
        expected: {
          output: {
            type: 'object',
            properties: { answer: { type: 'string' }, days: { type: 'integer', minimum: 1 } },
            required: ['answer', 'days'],
            additionalProperties: false,
          },
        },
      },
      { id: 'zod-schema', input: 'zod-schema', expected: { schema: z.object({ ok: z.boolean() }) } },
      { id: 'json-value', input: 'json-value', expected: { json: { a: [1, 2], b: 'x' } } },
      { id: 'skipped', input: 'skipped', skip: 'not-in-this-run', expected: { contains: 'never' } },
    ],
  })
  const report = await runEval(def)
  assert.equal(report.version, 1)
  assert.equal(report.name, 'shape')
  assert.equal(report.ok, true)
  assert.equal(report.comparison, undefined)
  assert.deepEqual(report.cases.map((entry) => entry.status), ['passed', 'passed', 'passed', 'passed', 'passed', 'skipped'])
  assert.equal(report.cases[0].id, 'tools-ok')
  assert.equal(report.cases[0].ok, true)
  assert.equal(report.cases[0].score, 1)
  assert.ok(report.cases[0].errors === undefined)
  assert.deepEqual(report.cases[0].actual.tools, ['lookup', 'quote'])
  assert.deepEqual(report.cases[0].actual.receipts, ['lookup', 'quote'])
  assert.equal(report.cases[0].actual.modelCalls, 3)
  assert.equal(report.cases[0].actual.usage.totalTokens, 45)
  assert.equal(report.cases[0].actual.textLength, 'Four days left.'.length)
  assert.equal(report.cases[0].actual.text, undefined, 'actual text is opt-in')
  assert.equal(report.cases[0].input, undefined, 'input is opt-in')
  assert.deepEqual(report.cases[0].expected.tools, ['lookup', 'quote'])
  assert.equal(report.cases[0].expected.output, undefined)
  assert.equal(report.cases[5].actual, undefined)
  assert.equal(report.cases[5].reason, 'not-in-this-run')
  assert.equal(report.summary.total, 6)
  assert.equal(report.summary.passed, 5)
  assert.equal(report.summary.failed, 0)
  assert.equal(report.summary.skipped, 1)
  assert.equal(report.summary.evaluated, 5)
  assert.equal(report.summary.passRate, 1)
  assert.equal(report.summary.score, 1)
  assert.equal(report.summary.tokens, 45 + 15 * 4)
  assert.equal(report.summary.usage.totalTokens, 45 + 15 * 4)
  assert.equal(report.summary.modelCalls, 3 + 4)
  assert.equal(typeof report.summary.durationMs, 'number')
  assert.equal(report.thresholds, undefined)
  assert.deepEqual(calls, ['A41'])
  // Deterministic: a second run yields the same report once wall-clock timings are ignored.
  toolCalls = 0
  const again = await runEval(def)
  assert.deepEqual(stripTiming(again), stripTiming(report))
  const text = formatEvalReport(report, 'json')
  assert.deepEqual(JSON.parse(text), report)
  const md = formatEvalReport(report, 'markdown')
  assert.match(md, /^# Eval: shape/)
  assert.match(md, /tools-ok \| passed/)
  assert.match(md, /skipped/)
  assert.equal(formatEvalReport(report), text)
  assert.equal(formatEvalReport(report, 'md'), md)
})

test('expectation failures are reported per case with content-free errors and never hide run errors', async () => {
  const lookup = lookupTool()
  const model = inputModel((request) => {
    if (request.input === 'tools') {
      if (request.results.length === 0) return { tool: 'lookup', args: { id: 'A41' } }
      return { text: 'Three days left.' }
    }
    if (request.input === 'bad-json') return { text: 'not json at all' }
    if (request.input === 'bad-schema') return { text: '{"answer":"x"}' }
    if (request.input === 'bad-zod') return { text: '{"ok":"yes"}' }
    return { text: 'Three days left.' }
  })
  const report = await runEval(defineEval({
    name: 'failures',
    model,
    tools: [lookup],
    cases: [
      {
        id: 'tools',
        input: 'tools',
        expected: {
          tools: ['other'],
          order: ['other'],
          once: ['lookup', 'other'],
          count: { lookup: 2 },
          not: 'lookup',
          expectToolCall: 'other',
          expectReceipt: { tool: 'other' },
          contains: 'Four',
          regex: /Five/,
          notContains: 'Three',
          exact: 'Four days left.',
        },
      },
      {
        id: 'receipt-result',
        input: 'tools',
        expected: {
          expectReceipt: { tool: 'lookup', result: { days: 5 } },
          receipts: { lookup: { contains: 'nope' } },
          toolResults: { lookup: { schema: z.object({ days: z.string() }) } },
        },
      },
      { id: 'bad-json', input: 'bad-json', expected: { output: { type: 'object' } } },
      { id: 'bad-schema', input: 'bad-schema', expected: { output: { type: 'object', required: ['answer', 'days'] } } },
      { id: 'bad-zod', input: 'bad-zod', expected: { schema: z.object({ ok: z.boolean() }) } },
    ],
  }))
  assert.equal(report.ok, false)
  assert.equal(report.summary.failed, 5)
  const [toolsCase, receiptCase, jsonCase, schemaCase, zodCase] = report.cases
  assert.equal(toolsCase.status, 'failed')
  assert.equal(toolsCase.score, 0)
  for (const fragment of ['tools:', 'order:', 'once:', 'count:', 'forbidden tool call', 'expectToolCall:', 'receipt', 'text: missing required substring', 'text: regex match failed', 'text: contains forbidden substring', 'text: exact match failed'])
    assert.ok(toolsCase.errors.some((entry) => entry.includes(fragment)), fragment + ' in ' + toolsCase.errors.join('; '))
  assert.equal(toolsCase.errors.some((entry) => entry.includes('Three days')), false)
  assert.equal(receiptCase.status, 'failed')
  assert.ok(receiptCase.errors.some((entry) => entry.includes('receipt')))
  assert.ok(receiptCase.errors.some((entry) => entry.includes('result')))
  assert.equal(jsonCase.status, 'failed')
  assert.ok(jsonCase.errors.includes('output: not valid JSON'))
  assert.equal(schemaCase.status, 'failed')
  assert.ok(schemaCase.errors.some((entry) => entry.includes('required property missing')))
  assert.equal(zodCase.status, 'failed')
  assert.ok(zodCase.errors.some((entry) => entry.includes('schema mismatch')))
  assert.equal(JSON.stringify(report).includes('Three days'), false)

  // Model/run errors become failed cases (with fixed codes), and a judge is never called.
  let judgeCalls = 0
  const errored = await runEval(defineEval({
    name: 'run-errors',
    model: scripted({ tool: 'no_such_tool', args: {} }, 'ok'),
    cases: [
      { id: 'unknown-tool', input: 'x', judge: () => { judgeCalls += 1; return true } },
    ],
  }))
  assert.equal(errored.ok, false)
  assert.equal(errored.cases[0].status, 'failed')
  assert.ok(errored.cases[0].errors.some((entry) => entry.includes('UNEXPECTED_TOOL')))
  assert.equal(judgeCalls, 0)

  const denied = await runEval(defineEval({
    name: 'denied',
    model: inputModel((request) =>
      request.results.length === 0 ? { tool: 'lookup', args: { id: 'A41' } } : { text: 'ok' }),
    tools: [tool({
      name: 'lookup',
      description: 'Denied lookup',
      input: z.object({ id: z.string() }),
      output: z.object({ days: z.int() }),
      authorize: () => false,
      execute: () => ({ days: 4 }),
    })],
    cases: [{ id: 'denied', input: 'x' }],
  }))
  assert.equal(denied.ok, false)
  assert.ok(denied.cases[0].errors.some((entry) => entry.includes('DENIED')))
})

test('tool call, order, once, expectToolCall predicate and receipt variants pass and fail as documented', async () => {
  const calls = []
  const models = {
    protocol: 'host',
    name: 'multi-tool',
    step: (request) => {
      if (request.results.length === 0) return { tool: 'lookup', args: { id: 'A41' } }
      if (request.results.length === 1) return { tool: 'quote', args: { id: 'A41' } }
      return { text: 'done' }
    },
  }
  const def = defineEval({
    name: 'tools',
    model: models,
    tools: [lookupTool(calls), quoteTool()],
    cases: [
      {
        id: 'pass',
        input: 'x',
        expected: {
          tools: { exact: ['lookup', 'quote'], includes: ['quote'], order: ['lookup', 'quote'], once: ['lookup', 'quote'], count: { lookup: 1 }, not: ['other'] },
          expectToolCall: [{ tool: 'lookup', args: { id: 'A41' } }, { tool: 'quote' }],
          expectOrder: ['lookup', 'quote'],
          exactlyOnce: 'lookup',
          expectReceipt: { tool: 'quote', output: { cents: 500 } },
          receipts: ['lookup', 'quote'],
        },
      },
      {
        id: 'predicate-pass',
        input: 'x',
        expected: { expectToolCall: expectToolCall('lookup') },
      },
      {
        id: 'predicate-fail',
        input: 'x',
        expected: { expectToolCall: expectToolCall('missing') },
      },
      {
        id: 'order-fail',
        input: 'x',
        expected: { expectOrder: ['quote', 'lookup'], tools: { order: ['quote', 'lookup'] } },
      },
      {
        id: 'args-fail',
        input: 'x',
        expected: { expectToolCall: { tool: 'lookup', args: { id: 'B99' } } },
      },
    ],
  })
  const report = await runEval(def)
  assert.deepEqual(report.cases.map((entry) => entry.status), ['passed', 'passed', 'failed', 'failed', 'failed'])
  assert.ok(report.cases[2].errors.some((entry) => entry.includes('Expected tool call missing')))
  assert.ok(report.cases[3].errors.some((entry) => entry.includes('out of order')))
  assert.ok(report.cases[4].errors.some((entry) => entry.includes('args mismatch')))
  assert.deepEqual(calls, ['A41', 'A41', 'A41', 'A41', 'A41'])

  // Receipt checks fail closed when an injectable run provides no tool result text.
  const injected = await runEval(defineEval({
    name: 'injected-receipt',
    cases: [
      { id: 'no-result', input: 'x', expected: { expectReceipt: { tool: 'refund', contains: 'REF' } } },
      { id: 'no-args', input: 'x', expected: { expectToolCall: { tool: 'refund', args: { id: 'A41' } } } },
    ],
  }), {
    run: async ({ input }) => input === 'x'
      ? { text: 'ok', receipts: ['refund'], executedTools: ['refund'] }
      : { text: 'ok' },
  })
  assert.equal(injected.cases[0].status, 'failed')
  assert.ok(injected.cases[0].errors.some((entry) => entry.includes('result unavailable')))
  assert.ok(injected.cases[1].errors.some((entry) => entry.includes('args unavailable')))
})

test('injectable run controls outputs, usage, cost and latency with per-case budgets', async () => {
  const contexts = []
  const report = await runEval(defineEval({
    name: 'injected',
    principal: { tenant: 'shop', user: 'lin' },
    tools: [lookupTool()],
    cases: [
      {
        id: 'ok',
        input: 'pass',
        expected: {
          expectReceipt: { tool: 'lookup', contains: 'days' },
          use: undefined,
          maxTokens: 15,
          maxLatencyMs: 100,
        },
      },
      {
        id: 'slow',
        input: 'slow',
        expected: { maxLatencyMs: 100, latency: { maxMs: 10 } },
      },
      {
        id: 'too-many-tokens',
        input: 'tokens',
        expected: { usage: { maxTokens: 10, maxModelCalls: 0 } },
      },
      {
        id: 'principal-override',
        input: 'principal',
        principal: { tenant: 'other', user: 'kai' },
        expected: { contains: 'ok' },
      },
      {
        id: 'case-run',
        input: 'case-run',
        expected: { contains: 'override' },
        run: async ({ input }) => ({ text: input + ' override' }),
      },
      { id: 'custom-tokens', input: 'custom-tokens', expected: { usage: { maxTokens: 30 } } },
    ],
  }), {
    run: async (context) => {
      contexts.push(context)
      if (context.input === 'pass') {
        return {
          text: 'lookup days',
          receipts: ['lookup'],
          executedTools: ['lookup'],
          toolCalls: [{ tool: 'lookup', args: { id: 'A41' }, result: '{"days":4}' }],
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadTokens: null },
          modelCalls: 1,
          durationMs: 50,
        }
      }
      if (context.input === 'slow') return { text: 'slow', durationMs: 500 }
      if (context.input === 'tokens') return { text: 'tokens', usage: { inputTokens: 4, outputTokens: 8, totalTokens: 12, cacheReadTokens: null }, modelCalls: 2 }
      if (context.input === 'principal') return { text: 'ok' }
      if (context.input === 'custom-tokens') return { text: 'xyz', tokens: 25 }
      return { text: 'unused' }
    },
  })
  assert.equal(report.cases[0].status, 'passed')
  assert.equal(report.cases[0].actual.toolCalls, undefined, 'args/results are opt-in')
  assert.equal(report.cases[0].actual.usage.totalTokens, 15)
  assert.equal(report.cases[0].durationMs, 50)
  assert.equal(report.cases[1].status, 'failed')
  assert.ok(report.cases[1].errors.some((entry) => entry.includes('latency: limit exceeded')))
  assert.equal(report.cases[2].status, 'failed')
  assert.ok(report.cases[2].errors.some((entry) => entry.includes('maxTokens limit exceeded')))
  assert.ok(report.cases[2].errors.some((entry) => entry.includes('maxModelCalls limit exceeded')))
  assert.equal(report.cases[3].status, 'passed')
  assert.equal(report.cases[4].status, 'passed')
  assert.equal(report.cases[5].status, 'passed')
  assert.equal(report.cases[5].tokens, 25)
  assert.equal(report.cases[5].usage.totalTokens, 25)
  const okContext = contexts.find((context) => context.input === 'pass')
  assert.equal(okContext.id, 'ok')
  assert.equal(okContext.index, 0)
  assert.deepEqual(okContext.principal, { tenant: 'shop', user: 'lin' })
  assert.equal(okContext.expected.maxTokens, 15)
  assert.equal(okContext.tools[0].name, 'lookup')
  assert.ok(okContext.signal instanceof AbortSignal)
  assert.deepEqual(contexts.find((context) => context.input === 'principal').principal, { tenant: 'other', user: 'kai' })
  assert.equal(report.summary.tokens, 15 + 12 + 25)
  assert.equal(report.summary.modelCalls, 3)
  assert.equal(report.summary.usage.cacheReadTokens, null)

  // Cost rates and eval-level budgets (tokens/cost/latency/duration/model calls).
  const priced = await runEval(defineEval({
    name: 'priced',
    model: scripted('answer'),
    rates: { inputPerMillion: 2, outputPerMillion: 4 },
    thresholds: { maxTokens: 15, maxCost: 0.00005, maxLatencyMs: 5000, maxModelCalls: 1, maxDurationMs: 60000 },
    cases: [
      { id: 'cost-ok', input: 'x', expected: { usage: { maxCost: 0.00005, maxInputTokens: 10, maxOutputTokens: 5, maxModelCalls: 1 } } },
      { id: 'cost-fail', input: 'y', expected: { usage: { maxCost: 0.00001 } } },
    ],
  }))
  assert.equal(priced.cases[0].status, 'passed')
  assert.equal(priced.cases[0].cost, 0.00004)
  assert.equal(priced.cases[1].status, 'failed')
  assert.ok(priced.cases[1].errors.some((entry) => entry.includes('maxCost limit exceeded')))
  assert.equal(priced.summary.cost, 0.00008)
  assert.equal(priced.ok, false)
  assert.ok(priced.thresholds.failures.some((entry) => entry.includes('maxTokens')))
  assert.ok(priced.thresholds.failures.some((entry) => entry.includes('maxCost')))
  assert.ok(priced.thresholds.failures.some((entry) => entry.includes('maxModelCalls')))

  // Budget checks fail closed when usage/cost is unavailable.
  const unavailable = await runEval(defineEval({
    name: 'unavailable',
    cases: [
      { id: 'usage', input: 'x', expected: { maxTokens: 5 } },
      { id: 'cost', input: 'y', expected: { maxCost: 0.01 } },
    ],
  }), { run: async () => ({ text: 'ok' }) })
  assert.equal(unavailable.cases[0].status, 'failed')
  assert.ok(unavailable.cases[0].errors.some((entry) => entry.includes('usage unavailable')))
  assert.equal(unavailable.cases[1].status, 'failed')
  assert.ok(unavailable.cases[1].errors.some((entry) => entry.includes('cost unavailable')))

  // Eval-level latency threshold is checked against each evaluated case duration.
  const slowThreshold = await runEval(defineEval({
    name: 'slow-threshold',
    thresholds: { maxLatencyMs: 10 },
    cases: [{ id: 'slow', input: 'x', expected: { contains: 'ok' } }],
  }), { run: async () => ({ text: 'ok', durationMs: 11 }) })
  assert.equal(slowThreshold.ok, false)
  assert.ok(slowThreshold.thresholds.failures.some((entry) => entry.includes('maxLatencyMs: slow')))
})

test('injectable judge supports pass/fail/score/reason, per-case overrides and thresholds', async () => {
  const seen = []
  let judgeModel
  const model = inputModel((request) => ({ text: request.input === 'good' ? 'good answer' : 'bad answer' }))
  const def = defineEval({
    name: 'judged',
    model,
    cases: [
      { id: 'pass', input: 'good', expected: { contains: 'good' } },
      { id: 'fail', input: 'bad', expected: { contains: 'bad' } },
      { id: 'bool', input: 'good', judge: () => true },
      { id: 'score', input: 'good', judge: () => 0.9 },
      { id: 'override', input: 'good', judge: () => ({ score: 0.7 }), expected: { judgePassScore: 0.8 } },
      { id: 'invalid', input: 'good', judge: () => ({ score: 2 }) },
      { id: 'throws', input: 'good', judge: () => { throw new Error('SECRET_JUDGE_THROW') } },
    ],
    judge: async (context) => {
      seen.push(context)
      judgeModel = context.model
      return context.input === 'good'
        ? { pass: true, score: 0.8, reason: 'SECRET_JUDGE_REASON' }
        : { pass: false, score: 0.3, reason: 'SECRET_JUDGE_REASON' }
    },
    thresholds: { minPassRate: 0.5, minScore: 0.3 },
  })
  const report = await runEval(def)
  assert.deepEqual(report.cases.map((entry) => entry.status), ['passed', 'failed', 'passed', 'passed', 'failed', 'failed', 'failed'])
  assert.deepEqual(report.cases[0].judge, { pass: true, score: 0.8 })
  assert.equal(report.cases[0].score, 0.8)
  assert.equal(report.cases[1].judge.pass, false)
  assert.equal(report.cases[1].score, 0.3)
  assert.equal(report.cases[2].judge.score, 1)
  assert.equal(report.cases[3].judge.score, 0.9)
  assert.equal(report.cases[4].judge.pass, false, 'expectation judgePassScore applies')
  assert.equal(report.cases[5].judge, undefined)
  assert.ok(report.cases[5].errors.includes('judge: invalid result'))
  assert.equal(report.cases[6].status, 'failed')
  assert.ok(report.cases[6].errors.some((entry) => entry.includes('judge:')))
  assert.equal(JSON.stringify(report).includes('SECRET_JUDGE_REASON'), false)
  assert.equal(JSON.stringify(report).includes('SECRET_JUDGE_THROW'), false)
  assert.equal(report.cases[1].judge.reason, undefined)
  // Context: primitive text `actual` plus the structured actualResult and the configured model.
  const first = seen[0]
  assert.equal(first.input, 'good')
  assert.equal(first.actual, 'good answer')
  assert.equal(first.actualText, 'good answer')
  assert.deepEqual(first.expected, { contains: 'good' })
  assert.equal(first.actualResult.text, 'good answer')
  assert.equal(first.caseId, 'pass')
  assert.equal(first.id, 'pass')
  assert.equal(first.index, 0)
  assert.equal(typeof first.actualResult.durationMs, 'number')
  assert.equal(judgeModel, model)
  assert.equal(seen.length, 2, 'per-case judge overrides do not call the eval-level judge')
  // Per-case judge override gets its own pass score; thresholds use judge scores.
  assert.equal(report.summary.score, Number(((0.8 + 0.3 + 1 + 0.9 + 0.7 + 0 + 0) / 7).toFixed(6)))
  assert.equal(report.summary.passRate, Number((3 / 7).toFixed(6)))
  assert.equal(report.ok, false)
  assert.ok(report.thresholds.failures.some((entry) => entry.includes('minPassRate')))
  const judged = await runEval(defineEval({
    name: 'threshold-judge',
    model: scripted('answer'),
    cases: [{ id: 'a', input: 'x' }, { id: 'b', input: 'y' }],
    judge: ({ input }) => ({ score: input === 'x' ? 0.8 : 0.6 }),
    thresholds: { minScore: 0.65, minPassRate: 1 },
  }))
  assert.equal(judged.ok, true, 'scores 0.8 and 0.6 average 0.7 >= 0.65')
  assert.equal(judged.summary.score, 0.7)
  const strictScore = await runEval(defineEval({
    name: 'strict-score',
    model: scripted('answer'),
    cases: [{ id: 'a', input: 'x' }],
    judge: () => ({ pass: true, score: 0.6 }),
    thresholds: { minScore: 0.7 },
  }))
  assert.equal(strictScore.ok, false)
  assert.ok(strictScore.thresholds.failures.some((entry) => entry.includes('minScore')))
  // Included judge reasons are redacted.
  const withReason = await runEval(def, { includeJudgeReason: true, redact: ['SECRET_JUDGE_REASON'] })
  assert.equal(withReason.cases[0].judge.reason, '[redacted]')
  assert.equal(JSON.stringify(withReason).includes('SECRET_JUDGE_REASON'), false)
})

test('thresholds relax pass requirements and report failures deterministically', async () => {
  const model = inputModel((request) => ({ text: request.input === 'good' ? 'ok' : 'nope' }))
  const def = (thresholds) => defineEval({
    name: 'thresholds',
    model,
    cases: [
      { id: 'good', input: 'good', expected: { contains: 'ok' } },
      { id: 'bad', input: 'bad', expected: { contains: 'ok' } },
      { id: 'skip', input: 'skip', skip: true },
    ],
    ...(thresholds !== undefined && { thresholds }),
  })
  const strict = await runEval(def())
  assert.equal(strict.ok, false)
  assert.equal(strict.thresholds, undefined)
  assert.equal(strict.summary.failed, 1)
  assert.equal(strict.summary.skipped, 1)
  assert.equal(strict.summary.passRate, 0.5)
  assert.equal(strict.summary.score, 0.5)

  const relaxed = await runEval(def({ minPassRate: 0.5 }))
  assert.equal(relaxed.ok, true)
  assert.equal(relaxed.thresholds.minPassRate, 0.5)
  assert.equal(relaxed.thresholds.minScore, 0)
  assert.deepEqual(relaxed.thresholds.failures, [])

  const tooStrict = await runEval(def({ minPassRate: 0.51, minScore: 0.51 }))
  assert.equal(tooStrict.ok, false)
  assert.ok(tooStrict.thresholds.failures.some((entry) => entry.includes('minPassRate')))
  assert.ok(tooStrict.thresholds.failures.some((entry) => entry.includes('minScore')))
  assert.equal(tooStrict.summary.ok, false)

  const cases = await runEval(def({ minPassRate: 0.5 }))
  assert.equal(cases.cases[1].status, 'failed')
  assert.ok(cases.cases[1].errors.length > 0)

  const md = formatEvalReport(tooStrict, 'markdown')
  assert.match(md, /threshold failures/)
})

test('reports omit inputs, args, outputs and judge reasons by default and redact when included', async () => {
  let judgeCalls = 0
  const def = defineEval({
    name: 'privacy',
    model: inputModel((request) =>
      request.results.length === 0
        ? { tool: 'lookup', args: { id: 'SECRET_ARG_TOKEN' } }
        : { text: 'SECRET_OUTPUT_TOKEN sk-abcdefgh12345678 Bearer abcdefghijklmnop' }),
    tools: [tool({
      name: 'lookup',
      description: 'Lookup',
      input: z.object({ id: z.string() }),
      output: z.object({ value: z.string() }),
      authorize: () => true,
      execute: () => ({ value: 'SECRET_RESULT_TOKEN' }),
    })],
    cases: [
      {
        id: 'secret',
        input: 'SECRET_INPUT_TOKEN',
        expected: { contains: 'TOKEN', expectReceipt: { tool: 'lookup', contains: 'value' } },
      },
      {
        id: 'judged',
        input: 'SECRET_INPUT_TOKEN',
        judge: () => { judgeCalls += 1; return { pass: true, score: 1, reason: 'SECRET_REASON_TOKEN' } },
      },
    ],
  })
  const report = await runEval(def)
  assert.equal(judgeCalls, 1)
  const json = JSON.stringify(report)
  for (const secret of ['SECRET_INPUT_TOKEN', 'SECRET_ARG_TOKEN', 'SECRET_RESULT_TOKEN', 'SECRET_OUTPUT_TOKEN', 'SECRET_REASON_TOKEN', 'sk-abcdefgh12345678'])
    assert.equal(json.includes(secret), false, 'default report must not contain ' + secret)
  assert.equal(report.cases[0].actual.text, undefined)
  assert.equal(report.cases[0].actual.input, undefined)
  assert.equal(report.cases[0].actual.toolCalls, undefined)
  assert.equal(report.cases[0].input, undefined)
  assert.equal(report.cases[1].judge.reason, undefined)
  const md = formatEvalReport(report, 'markdown')
  assert.equal(md.includes('SECRET_'), false)
  assert.equal(md.includes('sk-abcdefgh12345678'), false)

  // Opt-in details are redacted with explicit secrets and default token patterns.
  const detailed = await runEval(def, {
    includeDetails: true,
    redact: ['SECRET_INPUT_TOKEN', 'SECRET_ARG_TOKEN', 'SECRET_RESULT_TOKEN', 'SECRET_OUTPUT_TOKEN', 'SECRET_REASON_TOKEN'],
  })
  const detailedJson = JSON.stringify(detailed)
  for (const secret of ['SECRET_INPUT_TOKEN', 'SECRET_ARG_TOKEN', 'SECRET_RESULT_TOKEN', 'SECRET_OUTPUT_TOKEN', 'SECRET_REASON_TOKEN', 'sk-abcdefgh12345678', 'Bearer abcdefghijklmnop'])
    assert.equal(detailedJson.includes(secret), false, 'opted-in report must redact ' + secret)
  assert.equal(detailed.cases[0].input, '[redacted]')
  assert.equal(detailed.cases[0].actual.text, '[redacted] [redacted] [redacted]')
  assert.equal(detailed.cases[0].actual.toolCalls[0].args.id, '[redacted]')
  assert.equal(detailed.cases[0].actual.toolCalls[0].result, '{"value":"[redacted]"}')
  assert.equal(detailed.cases[0].actual.output, undefined)
  assert.equal(detailed.cases[1].judge.reason, '[redacted]')
  const secretsOption = await runEval(def, { includeActual: true, secrets: [/SECRET_[A-Z_]+/g, 'sk-abcdefgh12345678', 'Bearer abcdefghijklmnop'] })
  assert.equal(JSON.stringify(secretsOption).includes('SECRET_'), false)
  assert.equal(secretsOption.cases[0].input, undefined, 'includeActual does not add input')
  assert.equal(secretsOption.cases[0].actual.text.includes('[redacted]'), true)
  const onlyInput = await runEval(def, { includeInput: true })
  assert.equal(onlyInput.cases[0].input, 'SECRET_INPUT_TOKEN')
  assert.equal(onlyInput.cases[0].actual.text, undefined)
  const onlyArgs = await runEval(def, { includeArgs: true })
  assert.equal(onlyArgs.cases[0].actual.text, undefined)
  assert.equal(onlyArgs.cases[0].actual.toolCalls[0].args.id, 'SECRET_ARG_TOKEN')
  assert.equal(onlyArgs.cases[0].actual.toolCalls[0].result, undefined)
  // Formatting with explicit redaction also scrubs an already-detailed report.
  const mdDetailed = formatEvalReport(detailed, { format: 'markdown', redact: ['SECRET_INPUT_TOKEN'] })
  assert.equal(mdDetailed.includes('SECRET_INPUT_TOKEN'), false)
})

test('formatting produces valid JSON and escaped Markdown for failures and empty details', async () => {
  const report = await runEval(defineEval({
    name: 'md | table',
    description: 'desc | line',
    model: inputModel(() => ({ text: 'x' })),
    cases: [{ id: 'case|one', input: 'x', expected: { contains: 'y' } }],
  }))
  const md = formatEvalReport(report, 'markdown')
  assert.match(md, /^# Eval: md \\\| table/)
  assert.match(md, /case\\\|one \| failed/)
  assert.match(md, /- \*\*ok\*\*: false/)
  const json = formatEvalReport(report, { format: 'json', pretty: true })
  assert.deepEqual(JSON.parse(json), report)
  assert.equal(formatEvalReport(report, { format: 'json', pretty: false }).trim().includes('\n'), false)
  assert.throws(() => formatEvalReport({ cases: 'no' }), { code: 'INVALID_INPUT' })
  assert.throws(() => formatEvalReport(report, 'xml'), { code: 'INVALID_INPUT' })
})

test('baselines save/load atomically with bounds and compareEval reports improvements/regressions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-eval-baseline-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const model = inputModel((request) => ({ text: request.input === 'bad' ? 'nope' : 'ok' }))
  const def = (inputs) => defineEval({
    name: 'regression',
    model,
    cases: inputs.map(([id, input]) => ({ id, input, expected: { contains: 'ok' } })),
  })
  const baselineReport = await runEval(def([['a', 'good'], ['b', 'bad'], ['c', 'good'], ['d', 'good'], ['e', 'good']]))
  assert.equal(baselineReport.ok, false)
  const baselineFile = join(dir, 'baseline.json')
  await runEval.saveBaseline(baselineFile, baselineReport)
  assert.equal((await stat(baselineFile)).mode & 0o777, 0o600)
  assert.deepEqual(await readdir(dir), ['baseline.json'])
  const loaded = await runEval.loadBaseline(baselineFile)
  assert.deepEqual(loaded, baselineReport)
  const viaOption = await runEval(def([['a', 'good'], ['b', 'bad'], ['c', 'good'], ['d', 'good'], ['e', 'good']]), { baseline: baselineFile })
  assert.equal(viaOption.comparison.status, 'unchanged')
  assert.equal(viaOption.comparison.ok, true)
  assert.equal(viaOption.comparison.regressed, 0)

  // Current: b fixed (improved), c fails (regressed), f added, e removed.
  const current = await runEval(def([['a', 'good'], ['b', 'good'], ['c', 'bad'], ['d', 'good'], ['f', 'good']]))
  const comparison = compareEval(baselineReport, current)
  assert.equal(comparison.status, 'regressed')
  assert.equal(comparison.ok, false)
  assert.equal(comparison.hasRegression, true)
  assert.equal(comparison.improved, 1)
  assert.equal(comparison.regressed, 1)
  assert.equal(comparison.unchanged, 2)
  assert.equal(comparison.added, 1)
  assert.equal(comparison.removed, 1)
  assert.deepEqual(comparison.cases.map((entry) => [entry.id, entry.status]), [
    ['a', 'unchanged'], ['b', 'improved'], ['c', 'regressed'], ['d', 'unchanged'], ['f', 'added'], ['e', 'removed'],
  ])
  assert.equal(comparison.cases.find((entry) => entry.id === 'f').baseline, null)
  assert.equal(comparison.cases.find((entry) => entry.id === 'e').current, null)
  assert.equal(comparison.summary.regressed, 1)
  assert.equal(comparison.summary.improved, 1)
  assert.equal(comparison.summary.total, 6)
  assert.equal(comparison.summary.status, 'regressed')
  assert.equal(typeof comparison.summary.passRateDelta, 'number')
  assert.equal(typeof comparison.summary.scoreDelta, 'number')
  assert.equal(typeof comparison.summary.tokensDelta, 'number')
  assert.equal(comparison.summary.current.failed, 1)

  // Improved-only and unchanged comparisons.
  const improved = compareEval(baselineReport, await runEval(def([['a', 'good'], ['b', 'good'], ['c', 'good'], ['d', 'good']])))
  assert.equal(improved.status, 'improved')
  assert.equal(improved.ok, true)
  assert.equal(improved.hasRegression, false)
  // JSON strings are accepted as reports too.
  assert.equal(compareEval(JSON.stringify(baselineReport), JSON.stringify(current)).status, 'regressed')
  // Score deltas drive improved/regressed even when both cases pass.
  const judgeDef = (score) => defineEval({
    name: 'judge-regression',
    model: scripted('answer'),
    cases: [{ id: 'a', input: 'x' }],
    judge: () => ({ pass: true, score }),
  })
  const lower = await runEval(judgeDef(0.4))
  const higher = await runEval(judgeDef(0.8))
  assert.equal(compareEval(lower, higher).cases[0].status, 'improved')
  assert.equal(compareEval(higher, lower).cases[0].status, 'regressed')
  assert.equal(compareEval(higher, higher).cases[0].status, 'unchanged')

  // Bounded, regular, non-symlink baseline files only.
  const oversized = join(dir, 'oversize.json')
  await writeFile(oversized, ' '.repeat(4 * 1024 * 1024 + 1), { mode: 0o600 })
  await rejectsWith(runEval.loadBaseline(oversized), 'INVALID_INPUT')
  const corrupt = join(dir, 'corrupt.json')
  await writeFile(corrupt, '{"cases":', { mode: 0o600 })
  await rejectsWith(runEval.loadBaseline(corrupt), 'INVALID_INPUT')
  const wrongShape = join(dir, 'shape.json')
  await writeFile(wrongShape, JSON.stringify({ cases: [{ id: 'a', status: 'maybe' }] }), { mode: 0o600 })
  await rejectsWith(runEval.loadBaseline(wrongShape), 'INVALID_INPUT')
  const target = join(dir, 'target.json')
  await writeFile(target, JSON.stringify(baselineReport), { mode: 0o600 })
  const link = join(dir, 'link.json')
  await symlink(target, link)
  await rejectsWith(runEval.loadBaseline(link), 'INVALID_INPUT')
  const folder = join(dir, 'folder.json')
  await mkdir(folder)
  await rejectsWith(runEval.loadBaseline(folder), 'INVALID_INPUT')
  await rejectsWith(runEval.saveBaseline(folder, baselineReport), 'INVALID_INPUT')
  await rejectsWith(runEval.saveBaseline(link, baselineReport), 'INVALID_INPUT')
  assert.equal(JSON.parse(await readFile(target, 'utf8')).name, 'regression')
  await rejectsWith(runEval.saveBaseline(join(dir, 'bad.json'), { cases: 'no' }), 'INVALID_INPUT')
  assert.throws(() => compareEval({ cases: 'no' }, baselineReport), { code: 'INVALID_INPUT' })
})

test('CLI eval runs eval modules offline, prints JSON/Markdown, writes output and gates exit code on report.ok', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-eval-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const module = await writeEvalModule(dir, 'pass.eval.mjs', `
console.log('definition noise that must not corrupt CLI JSON')
const lookup = tool({
  name: 'lookup', description: 'Lookup', input: z.object({ id: z.string() }),
  output: z.object({ days: z.int() }), authorize: () => true, execute: () => ({ days: 4 }),
})
const model = {
  protocol: 'host',
  name: 'cli-fixture',
  step: (request) => request.results.length === 0
    ? { tool: 'lookup', args: { id: 'A41' } }
    : { text: request.input === 'good' ? 'Four days left.' : 'no answer' },
}
export default defineEval({
  name: 'cli-eval',
  model,
  tools: [lookup],
  cases: [
    { id: 'ok', input: 'good', expected: { tools: ['lookup'], expectReceipt: { tool: 'lookup', result: { days: 4 } }, contains: 'Four' } },
    { id: 'judged', input: 'good', judge: ({ actual }) => ({ pass: actual.includes('Four'), score: 0.8, reason: 'SECRET_REASON' }) },
    { id: 'skip', input: 'skip', skip: true },
  ],
})
`)
  const jsonRun = runCli(['eval', module, '--json'], dir)
  assert.equal(jsonRun.status, 0, jsonRun.stderr)
  assert.deepEqual(Object.keys(jsonRun.output).includes('noise'), false)
  assert.equal(jsonRun.stdout.startsWith('{'), true)
  assert.equal(jsonRun.output.ok, true)
  assert.equal(jsonRun.output.name, 'cli-eval')
  assert.equal(jsonRun.output.summary.passed, 2)
  assert.equal(jsonRun.output.summary.skipped, 1)
  assert.equal(JSON.stringify(jsonRun.output).includes('SECRET_REASON'), false)
  assert.equal(JSON.stringify(jsonRun.output).includes('Four days'), false)
  assert.equal(JSON.stringify(jsonRun.output).includes('good'), false)

  // Default output is parseable pretty JSON; --markdown prints a Markdown report.
  const defaultRun = runCli(['eval', module], dir)
  assert.equal(defaultRun.status, 0, defaultRun.stderr)
  assert.equal(defaultRun.output.ok, true)
  const markdownRun = runCli(['eval', module, '--markdown'], dir)
  assert.equal(markdownRun.status, 0, markdownRun.stderr)
  assert.match(markdownRun.stdout, /^# Eval: cli-eval/)
  assert.match(markdownRun.stdout, /ok \| passed/)
  assert.equal(markdownRun.stdout.includes('SECRET_REASON'), false)

  // --output and --save-baseline write 0600 JSON files; --baseline compares.
  const outputFile = join(dir, 'report.json')
  const baselineFile = join(dir, 'baseline.json')
  const saved = runCli(['eval', module, '--json', '--output', outputFile, '--save-baseline', baselineFile], dir)
  assert.equal(saved.status, 0, saved.stderr)
  assert.equal((await stat(outputFile)).mode & 0o777, 0o600)
  assert.equal((await stat(baselineFile)).mode & 0o777, 0o600)
  const savedReport = JSON.parse(await readFile(outputFile, 'utf8'))
  assert.equal(savedReport.ok, true)
  const baseline = JSON.parse(await readFile(baselineFile, 'utf8'))
  assert.equal(baseline.ok, true)

  const compared = runCli(['eval', module, '--json', '--baseline', baselineFile], dir)
  assert.equal(compared.status, 0, compared.stderr)
  assert.equal(compared.output.comparison.status, 'unchanged')
  assert.equal(compared.output.comparison.regressed, 0)

  // --save-baseline within a familiar path: explicit file via `--save-baseline=file`.
  const eqBaseline = join(dir, 'eq-baseline.json')
  const eqSaved = runCli(['eval', module, '--json', `--save-baseline=${eqBaseline}`], dir)
  assert.equal(eqSaved.status, 0, eqSaved.stderr)
  assert.equal(JSON.parse(await readFile(eqBaseline, 'utf8')).ok, true)

  // A failing eval exits 1 while still printing the report JSON; --baseline reports the regression.
  const failingModule = await writeEvalModule(dir, 'fail.eval.mjs', `
const model = { protocol: 'host', name: 'cli-fail', step: (request) => ({ text: request.input === 'good' ? 'Four days left.' : 'no answer' }) }
export default defineEval({
  name: 'cli-fail',
  model,
  cases: [
    { id: 'ok', input: 'good', expected: { contains: 'Four' } },
    { id: 'judged', input: 'good', expected: { contains: 'Four' }, judge: ({ actual }) => ({ pass: actual.includes('Four'), score: 0.8 }) },
    { id: 'skip', input: 'skip', skip: true },
    { id: 'broken', input: 'bad', expected: { contains: 'Four' } },
  ],
})
`)
  const failing = runCli(['eval', failingModule, '--json'], dir)
  assert.equal(failing.status, 1)
  assert.equal(failing.output.ok, false)
  assert.equal(failing.output.summary.failed, 1)
  assert.equal(failing.output.cases.find((entry) => entry.id === 'broken').status, 'failed')
  assert.equal(failing.stderr.trim(), '')
  const regressModule = await writeEvalModule(dir, 'regress.eval.mjs', `
const model = { protocol: 'host', name: 'cli-regress', step: (request) => ({ text: request.input === 'good' ? 'Four days left.' : 'no answer' }) }
export default defineEval({
  name: 'cli-eval',
  model,
  cases: [
    { id: 'ok', input: 'bad', expected: { contains: 'Four' } },
    { id: 'judged', input: 'good', judge: ({ actual }) => ({ pass: actual.includes('Four'), score: 0.8 }) },
    { id: 'skip', input: 'skip', skip: true },
  ],
})
`)
  const regressed = runCli(['eval', regressModule, '--json', '--baseline', baselineFile], dir)
  assert.equal(regressed.status, 1)
  assert.equal(regressed.output.comparison.status, 'regressed')
  assert.equal(regressed.output.comparison.regressed, 1)
  assert.equal(regressed.output.comparison.cases.find((entry) => entry.id === 'ok').status, 'regressed')
  const outFile = join(dir, 'failed-report.json')
  const outRun = runCli(['eval', failingModule, '--json', '--output', outFile], dir)
  assert.equal(outRun.status, 1)
  assert.equal(JSON.parse(await readFile(outFile, 'utf8')).ok, false)

  // Include/redact flags reach the report.
  const detailedRun = runCli(['eval', module, '--json', '--include-input', '--include-actual', '--redact', 'good'], dir)
  assert.equal(detailedRun.status, 0, detailedRun.stderr)
  assert.equal(detailedRun.output.cases[0].input, '[redacted]')
  assert.equal(detailedRun.output.cases[0].actual.text, 'Four days left.')
  assert.equal(JSON.stringify(detailedRun.output).includes('SECRET_REASON'), false)
})

test('CLI eval maps errors (NOT_CONFIGURED/INVALID_INPUT), usage and missing files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-eval-cli-errors-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const noModel = join(dir, 'no-model.mjs')
  await writeFile(noModel, `export default { name: 'none', cases: [{ id: 'a', input: 'x' }] }\n`, { mode: 0o600 })
  const notConfigured = runCli(['eval', noModel, '--json'], dir)
  assert.equal(notConfigured.status, 1)
  assert.equal(notConfigured.error.code, 'NOT_CONFIGURED')
  assert.match(notConfigured.error.message, /model or an injectable run/)

  const empty = join(dir, 'empty.mjs')
  await writeFile(empty, `export default { name: 'empty', cases: [] }\n`, { mode: 0o600 })
  const invalid = runCli(['eval', empty, '--json'], dir)
  assert.equal(invalid.status, 1)
  assert.equal(invalid.error.code, 'INVALID_INPUT')

  const broken = join(dir, 'broken.json')
  await writeFile(broken, '{"cases":', { mode: 0o600 })
  const invalidJson = runCli(['eval', broken, '--json'], dir)
  assert.equal(invalidJson.status, 1)
  assert.equal(invalidJson.error.code, 'INVALID_INPUT')

  // A JSON definition loads and runs (a model/run cannot be encoded in JSON, so it is NOT_CONFIGURED).
  const jsonDef = join(dir, 'def.json')
  await writeFile(jsonDef, JSON.stringify({ name: 'json', cases: [{ id: 'a', input: 'x' }] }), { mode: 0o600 })
  const jsonRun = runCli(['eval', jsonDef, '--json'], dir)
  assert.equal(jsonRun.status, 1)
  assert.equal(jsonRun.error.code, 'NOT_CONFIGURED')

  const missing = runCli(['eval', join(dir, 'missing.mjs'), '--json'], dir)
  assert.equal(missing.status, 1)
  assert.equal(missing.error.code, 'INVALID_INPUT')
  const noFile = runCli(['eval', '--json'], dir)
  assert.equal(noFile.status, 1)
  assert.equal(noFile.error.code, 'INVALID_INPUT')
  const badFlag = runCli(['eval', noModel, '--bogus', '--json'], dir)
  assert.equal(badFlag.status, 1)
  assert.equal(badFlag.error.code, 'INVALID_INPUT')
  // A valid JSON eval definition is accepted (with an injectable run supplied by module exports).
  const withRun = await writeEvalModule(dir, 'run.eval.mjs', `
export default {
  name: 'run-only',
  cases: [{ id: 'a', input: 'hello', expected: { contains: 'hi' } }],
  run: async ({ input }) => ({ text: input + ' hi', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, cacheReadTokens: null } }),
}
`)
  const missingBaseline = runCli(['eval', withRun, '--baseline', join(dir, 'nope.json'), '--json'], dir)
  assert.equal(missingBaseline.status, 1)
  assert.equal(missingBaseline.error.code, 'INVALID_INPUT')
  const nestedOutput = join(dir, 'nested', 'report.json')
  const nestedRun = runCli(['eval', withRun, '--json', '--output', nestedOutput], dir)
  assert.equal(nestedRun.status, 0, nestedRun.stderr)
  assert.equal(JSON.parse(await readFile(nestedOutput, 'utf8')).ok, true)
  assert.equal((await stat(nestedOutput)).mode & 0o777, 0o600)
  const dirOutput = runCli(['eval', withRun, '--json', '--output', dir], dir)
  assert.equal(dirOutput.status, 1)
  assert.equal(dirOutput.error.code, 'INVALID_INPUT')

  const help = runCli(['eval', '--help'], dir)
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.output.usage, /dsh-app eval <file>/)
  const topHelp = runCli(['--help'], dir)
  assert.equal(topHelp.status, 0, topHelp.stderr)
  assert.match(topHelp.output.usage, /eval <file>/)

  const runOnly = runCli(['eval', withRun, '--json'], dir)
  assert.equal(runOnly.status, 0, runOnly.stderr)
  assert.equal(runOnly.output.ok, true)
  assert.equal(runOnly.output.summary.tokens, 3)
  assert.equal(runOnly.output.cases[0].status, 'passed')
})

test('docs-style aliases work: expect, thresholds.passRate/score and positional run(input)', async () => {
  const docDef = defineEval({
    name: 'lookup',
    cases: [{ name: 'A41', input: 'A41', expect: { text: 'shipped', tools: ['lookup_order'] } }],
    thresholds: { passRate: 1 },
  })
  const docReport = await runEval(docDef, {
    run: async (input) => ({ text: 'shipped', receipts: ['lookup_order'], input }),
  })
  assert.equal(docReport.ok, true)
  assert.equal(docReport.cases[0].id, 'A41')
  assert.equal(docReport.cases[0].expected.text, 'shipped')
  assert.equal(docReport.summary.passed, 1)
  assert.equal(docReport.thresholds.minPassRate, 1)
  assert.equal(docReport.cases[0].actual.text, undefined)

  // Positional run(input, context) and context-object run(context) both work.
  const positional = await runEval(defineEval({
    name: 'positional',
    cases: [
      { id: 'good', input: 'good', expected: { contains: 'yes' } },
      { id: 'bad', input: 'bad', expected: { contains: 'yes' } },
      { id: 'ctx', input: 'ctx', expected: { contains: 'yes' } },
    ],
    thresholds: { passRate: 0.6, score: 0.6 },
  }), {
    run: async (input) => ({ text: input === 'good' || input === 'ctx' ? 'yes' : 'no' }),
  })
  assert.equal(positional.ok, true)
  assert.equal(positional.summary.passRate, 0.666667)
  const mixed = await runEval(defineEval({
    name: 'mixed-run-forms',
    cases: [{ id: 'a', input: 'a', expected: { contains: 'a' }, run: async function (input) { return { text: input } } }],
    run: async (context) => ({ text: context.input }),
  }), { run: async (context) => ({ text: context.input }) })
  assert.equal(mixed.ok, true)
  // The docs example from docs/eval.md runs as written.
  const docsExample = await runEval(defineEval({
    name: 'lookup',
    cases: [{ name: 'A41', input: 'A41', expect: { text: 'shipped', tools: ['lookup_order'] } }],
    thresholds: { passRate: 1 },
  }), { run: async (input) => ({ text: 'shipped', receipts: ['lookup_order'] }) })
  assert.equal(docsExample.ok, true)
})

test('eval runs cassetteModel/replayModel offline through the same harness', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-eval-cassette-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'orders.cassette.json')
  const recorded = await runEval(defineEval({
    name: 'cassette-record',
    model: cassetteModel(file, { mode: 'record', upstream: toolModel() }),
    tools: [lookupTool()],
    cases: [{ id: 'a', input: 'Check A41', expected: { tools: ['lookup'], contains: 'Four days' } }],
  }))
  assert.equal(recorded.ok, true)
  assert.equal(recorded.cases[0].status, 'passed')
  assert.equal(recorded.summary.tokens, 30)
  const replayed = await runEval(defineEval({
    name: 'cassette-replay',
    model: cassetteModel(file),
    tools: [lookupTool()],
    cases: [{ id: 'a', input: 'different prompt still replays', expected: { tools: ['lookup'], contains: 'Four days' } }],
  }))
  assert.equal(replayed.ok, true)
  assert.equal(replayed.cases[0].status, 'passed')
  assert.equal(replayed.summary.tokens, 30)
})
