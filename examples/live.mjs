// Explicit live evaluation. Only synthetic records are used. No scripted model calls.
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import {
  createAgent,
  markdownKnowledge,
  createTenantGateway,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'

const official = process.argv.includes('--official')
if (official && !process.env.DEEPSEEK_API_KEY?.trim()) {
  console.error('NOT_CONFIGURED: official evaluation requires DEEPSEEK_API_KEY')
  process.exit(1)
}
const url = official ? undefined : process.env.DSH_APP_BASE_URL
const name = official ? 'deepseek-v4-flash' : process.env.DSH_APP_MODEL
if (official) console.log('Official DeepSeek evaluation · ' + name)
if (!url && !process.env.DEEPSEEK_API_KEY)
  throw Error('Configure a live endpoint or DEEPSEEK_API_KEY')
if (url && !name) throw Error('Specify DSH_APP_MODEL for the configured endpoint')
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
const gateway = createTenantGateway({
  authenticate: (session) => sessions.get(session),
  tenants: Object.keys(markers).map((tenant) => ({ tenant, knowledge, agent: config })),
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
let failed = false
for (const [session, { tenant }] of sessions) {
  const marker = markers[tenant]
  try {
    const result = await gateway.ask(
      session,
      '实验报告 提交地点',
      '实验报告的提交地点是哪个教室？请回答完整的教室编号。',
    )
    assert.ok(result.answer.includes(marker))
    assert.ok(!result.answer.includes(decoy))
    assert.ok(!result.answer.includes(tenant === 'first' ? markers.second : markers.first))
    assert.deepEqual(result.citations, [{ id: 'delivery#p1', revision: '1' }])
    console.log('PASS knowledge', tenant, result.citations)
  } catch (error) {
    failed = true
    console.error('FAIL knowledge', tenant, error.code ?? 'INVALID_RESPONSE')
  }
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
try {
  const result = await assistant.run('请查询订单 A41 的快递运单号。请准确返回完整运单号。', reader)
  assert.ok(result.text.includes(shipment))
  assert.deepEqual(result.receipts, ['lookup_order'])
  console.log(
    'PASS tool choice',
    result.receipts,
    'requests',
    result.modelCalls,
    'usage',
    result.usage,
  )
} catch (error) {
  failed = true
  console.error('FAIL tool choice', error.code ?? 'INVALID_RESPONSE')
}
// Explicit opt-in: these plugins execute third-party code in the DSH process.
if (process.argv.includes('--plugins')) {
  const { calculator, clock } = await import('./plugins.mjs')
  const bot = createAgent({ ...config, plugins: [calculator, clock] })
  try {
    const result = await bot.run('请使用工具准确计算 157*263 的值。请返回计算器的结果。', reader)
    assert.ok(result.text.replaceAll(',', '').includes(String(157 * 263)))
    assert.ok(result.executedTools.some((name) => calculator.tools.includes(name)))
    console.log(
      'PASS live plugin',
      result.executedTools,
      'requests',
      result.modelCalls,
      'usage',
      result.usage,
    )
  } catch (error) {
    failed = true
    console.error('FAIL live plugin', error.code ?? 'INVALID_RESPONSE')
  }
}
if (failed) process.exitCode = 1
