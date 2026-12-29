// Explicit live evaluation. Only synthetic records are used. No scripted model calls.
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import {
  createAgent,
  markdownKnowledge,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'

import { checkDeepSeekModel } from './deepseek-preflight.mjs'

const args = process.argv.slice(2)
const official = args.includes('--official')
const preflight = args.includes('--preflight')
const invalid = args.some((arg) => !['--official', '--preflight', '--json', '--plugins'].includes(arg)) ||
  (preflight && (!official || args.includes('--plugins')))
const url = official ? undefined : process.env.DSH_APP_BASE_URL
const name = official ? 'deepseek-v4-flash' : process.env.DSH_APP_MODEL
const json = process.argv.includes('--json')
const report = {
  provider: url ? 'compatible' : 'deepseek',
  ...(official && { model: name }),
  checkedAt: new Date().toISOString(),
  checks: [],
}
const missing = !url && !process.env.DEEPSEEK_API_KEY?.trim()
if (invalid) {
  if (json) console.log(JSON.stringify({ ...report, passed: false, code: 'INVALID_INPUT' }))
  else console.error('Usage: node examples/live.mjs [--official] [--preflight | --plugins] [--json]')
  process.exitCode = 1
} else if (preflight) {
  const { ok, ...result } = await checkDeepSeekModel({
    apiKey: process.env.DEEPSEEK_API_KEY,
    name: process.env.DSH_APP_MODEL ?? name,
  })
  if (json) console.log(JSON.stringify({ ...result, mode: 'preflight', passed: ok }))
  else console.log(ok ? 'PASS' : 'FAIL', 'DeepSeek model catalog', result.model, result.code ?? '')
  if (!ok) process.exitCode = 1
} else if (missing || (url && !name?.trim())) {
  if (json) console.log(JSON.stringify({ ...report, passed: false, code: 'NOT_CONFIGURED' }))
  else
    console.error(
      'NOT_CONFIGURED: ' +
        (missing
          ? 'DeepSeek evaluation requires DEEPSEEK_API_KEY'
          : 'Specify DSH_APP_MODEL for the configured endpoint'),
    )
  process.exitCode = 1
} else {
  await evaluate()
}

async function check(scenario, run) {
  const start = performance.now()
  const row = { scenario, passed: false }
  try {
    await run()
    row.passed = true
  } catch (error) {
    const code = error?.code
    row.code = [
      'INVALID_OUTPUT',
      'INVALID_INPUT',
      'MODEL_UNAVAILABLE',
      'MODEL_LIMIT',
      'DENIED',
      'MISSING_RECEIPT',
      'INSUFFICIENT_EVIDENCE',
      'RUNTIME_FAILED',
      'ABORTED',
      'NOT_CONFIGURED',
    ].includes(code)
      ? code
      : 'INVALID_RESPONSE'
    process.exitCode = 1
  }
  row.durationMs = Math.round(performance.now() - start)
  report.checks.push(row)
  if (!json)
    console.log(row.passed ? 'PASS' : 'FAIL', scenario, row.code ?? '', row.durationMs + ' ms')
}

async function evaluate() {
  if (official && !json) console.log('Official DeepSeek evaluation · ' + name)
  const model = url
    ? { protocol: 'openai', baseURL: url, name, apiKey: process.env.DSH_APP_API_KEY }
    : { apiKey: process.env.DEEPSEEK_API_KEY, name: name || 'deepseek-v4-flash' }
  const config = { model, maxTokens: 512, maxModelCalls: 3, timeoutMs: 90_000 }
  const knowledge = markdownKnowledge()
  const id = 'delivery'
  const code = () => String(randomInt(100000, 999999))
  const markers = { first: 'A' + code(), second: 'B' + code() }
  const decoy = 'D' + code()
  const reader = { user: 'alex', tenant: 'first' }
  const sessions = new Map(
    Object.keys(markers).map((tenant) => [Symbol(tenant), { ...reader, tenant }]),
  )
  const denied = new Set()
  const gateway = createTenantGateway({
    authenticate: (session) => sessions.get(session),
    tenants: Object.keys(markers).map((tenant) => ({
      tenant,
      knowledge,
      agent: config,
      authorizeOperation: (who, operation) =>
        operation === 'ask' || (operation === 'search' && !denied.has(who.tenant)),
    })),
  })
  for (const [tenant, marker] of Object.entries(markers)) {
    knowledge.upsert({
      tenant,
      id,
      revision: '1',
      readers: ['alex'],
      markdown:
        '# 实验课程\n实验报告的提交地点是 ' +
        marker +
        ' 教室。\n\n实验报告的答辩地点是 ' +
        decoy +
        ' 教室。',
    })
  }
  // Exercise role removal without a second model request or a session change.
  await check('search-revocation', async () => {
    const [first, second] = sessions.keys()
    const query = '实验报告 提交地点'
    assert.ok((await gateway.search(first, query)).some((p) => p.text.includes(markers.first)))
    denied.add('first')
    await assert.rejects(gateway.search(first, query), { code: 'DENIED' })
    assert.ok((await gateway.search(second, query)).some((p) => p.text.includes(markers.second)))
  })
  for (const [session, { tenant }] of sessions) {
    const marker = markers[tenant]
    await check('knowledge-' + tenant, async () => {
      const result = await gateway.ask(
        session,
        '实验报告 提交地点',
        '实验报告的提交地点是哪个教室？请回答完整的教室编号。',
      )
      assert.ok(result.answer.includes(marker))
      assert.ok(!result.answer.includes(decoy))
      assert.ok(!result.answer.includes(tenant === 'first' ? markers.second : markers.first))
      assert.deepEqual(result.citations, [{ id: 'delivery#p1', revision: '1' }])
    })
  }

  const shipment = 'PK' + code()
  const lookup = tool({
    name: 'lookup_order',
    description: '查订单号对应的快递运单号。Use the order ID to retrieve its tracking number.',
    input: z.object({ id: z.string().describe('订单编号，例如 A17') }),
    output: z.object({ tracking: z.string() }),
    authorize: (who, args) =>
      who.user === reader.user && who.tenant === reader.tenant && args.id === 'A41',
    execute: () => ({ tracking: shipment }),
  })
  const stock = tool({
    name: 'stock',
    description: 'Look up warehouse inventory for a product SKU.',
    input: z.object({ sku: z.string() }),
    output: z.number(),
    authorize: () => false,
    execute: () => 0,
  })
  const assistant = createAgent({
    ...config,
    tools: [stock, lookup],
    requiredTools: ['lookup_order'],
  })
  await check('tool-choice', async () => {
    const result = await assistant.run(
      '请查询订单 A41 的快递运单号。请准确返回完整运单号。',
      reader,
    )
    assert.ok(result.text.includes(shipment))
    assert.deepEqual(result.receipts, ['lookup_order'])
    if (!json)
      console.log(
        'Host tool evidence',
        result.receipts,
        'requests',
        result.modelCalls,
        'usage',
        result.usage,
      )
  })
  // Explicit opt-in: these plugins execute third-party code in the DSH process.
  if (process.argv.includes('--plugins')) {
    await check('community-plugin', async () => {
      const { calculator, clock } = await import('./plugins.mjs')
      const bot = createAgent({ ...config, plugins: [calculator, clock] })
      const result = await bot.run('请使用工具准确计算 157*263 的值。请返回计算器的结果。', reader)
      assert.ok(result.text.replaceAll(',', '').includes(String(157 * 263)))
      assert.ok(result.executedTools.some((name) => calculator.tools.includes(name)))
      if (!json)
        console.log(
          'Plugin evidence',
          result.executedTools,
          'requests',
          result.modelCalls,
          'usage',
          result.usage,
        )
    })
  }
  if (json) console.log(JSON.stringify({ ...report, passed: report.checks.every((c) => c.passed) }))
}
