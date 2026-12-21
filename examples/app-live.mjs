// One real provider turn with synthetic data. No scripted model, retries or writes.
import { randomInt, randomUUID } from 'node:crypto'
import { AppError, createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'

const flags = process.argv.slice(2)
const official = flags.includes('--official')
const compatible = flags.includes('--compatible')
const budget = { maxModelCalls: 2, maxTokens: 512, timeoutMs: 90_000 }
const report = {
  scenario: 'composed-order',
  checkedAt: new Date().toISOString(),
  provider: official === compatible ? null : official ? 'deepseek' : 'compatible',
  budget,
  started: false,
  passed: false,
  modelCalls: null,
  usage: null,
}

/** @returns {import('@yuhangwu97/dsh-app-sdk/app').Model} */
function selectedModel() {
  if (official === compatible || flags.length !== 2 || !flags.includes('--allow-paid'))
    throw new AppError('INVALID_INPUT')
  if (official) {
    const apiKey = process.env.DEEPSEEK_API_KEY?.trim()
    if (!apiKey) throw new AppError('NOT_CONFIGURED')
    return { apiKey, name: 'deepseek-v4-flash' }
  }
  const baseURL = process.env.DSH_APP_BASE_URL?.trim()
  const name = process.env.DSH_APP_MODEL?.trim()
  const apiKey = process.env.DSH_APP_API_KEY?.trim()
  if (!baseURL || !name) throw new AppError('NOT_CONFIGURED')
  if (!URL.canParse(baseURL)) throw new AppError('INVALID_INPUT')
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(new URL(baseURL).hostname)
  if (!local && !apiKey) throw new AppError('NOT_CONFIGURED')
  return { protocol: 'openai', baseURL, name, apiKey }
}

async function run() {
  const model = selectedModel()
  const session = randomUUID()
  const tracking = 'PK' + randomInt(100000, 1000000)
  const returnDays = randomInt(7, 31)
  const lookup = tool({
    name: 'lookup_order',
    description: '查询本人订单的快递运单号 tracking，参数 id 为订单号。',
    input: z.object({ id: z.string() }),
    output: z.object({ tracking: z.string() }),
    authorize: (who, args) => who.tenant === 'shop' && who.user === 'lin' && args.id === 'A41',
    execute: () => ({ tracking }),
  })
  const app = await createApp({
    model, ...budget,
    tenant: 'shop',
    authenticate: token => token === session ? { tenant: 'shop', user: 'lin' } : null,
    knowledge: [{
      id: 'returns', revision: '7', readers: ['lin'],
      markdown: '退货政策：签收后 ' + returnDays + ' 天内可申请退货。',
    }],
    tools: [lookup],
    requiredTools: ['lookup_order'],
  })
  report.started = true
  const result = await app.generate(
    session,
    '请先调用一次 lookup_order 查询订单 A41 的运单号 tracking。' +
      '从退货政策提取整数天数，引用政策段落的 number（数字）。' +
      '最终只输出下列结构，用查得的运单号和实际天数替换示例值：' +
      '{"answer":{"tracking":"示例运单","returnDays":0},"citations":[1]}。不要使用 Markdown。',
    { query: '退货政策', output: z.strictObject({ tracking: z.string(), returnDays: z.int() }) },
  )
  report.modelCalls = result.modelCalls
  report.usage = result.usage
  report.evidence = {
    tracking: result.data.tracking === tracking,
    returnDays: result.data.returnDays === returnDays,
    receipt: result.receipts.length === 1 && result.receipts[0] === lookup.name,
    citation: result.citations.length === 1 && result.citations[0].id === 'returns#p1' &&
      result.citations[0].revision === '7',
  }
  report.passed = Object.values(report.evidence).every(Boolean)
  if (!report.passed) report.code = 'CONTENT_MISMATCH'
}

const start = performance.now()
try {
  await run()
} catch (error) {
  // Never print exceptions, endpoints, provider model aliases, responses or tool arguments.
  report.code = error instanceof AppError ? error.code : 'RUNTIME_FAILED'
}
console.log(JSON.stringify({ ...report, durationMs: Math.round(performance.now() - start) }))
if (!report.passed) process.exitCode = 1
