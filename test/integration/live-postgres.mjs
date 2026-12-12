// Optional live local evaluation. The MLX and ONNX models are not part of the SDK.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createTenantGateway, postgresKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { withDatabase } from './database.mjs'

const { DSH_TEST_BGE_DIR: dir, DSH_APP_BASE_URL: baseURL, DSH_APP_MODEL: name } = process.env
if (
  !dir ||
  !name ||
  !baseURL ||
  !['127.0.0.1', '[::1]', 'localhost'].includes(new URL(baseURL).hostname)
) {
  throw Error('Set DSH_TEST_BGE_DIR, DSH_APP_MODEL and a loopback DSH_APP_BASE_URL')
}

const corpus = [
  ['tracking', '物流查询请前往订单详情页，点击查看运单。', '包裹寄出后怎么跟踪'],
  ['returns', '商品退款期限为签收之日起七日内。', '购买后几天能退钱'],
  ['lab', '实验教学楼在北区A742教室。', '上课地址'],
  ['invoice', '电子发票下载入口位于财务中心。', '报销凭据哪里领'],
]
const restricted = '上课地址在 C404 教室。'
const other = '实验教学楼在南区B167教室。'
const items = corpus.flatMap(([, text, query]) => [
  { kind: 'passage', text },
  { kind: 'query', text: query },
])
items.push({ kind: 'passage', text: restricted }, { kind: 'passage', text: other })
// One ONNX load for a small fixed corpus. Production embedding functions handle arbitrary texts.
const vectors = JSON.parse(
  execFileSync('python3', [fileURLToPath(new URL('./embed.py', import.meta.url)), dir], {
    input: JSON.stringify(items),
    encoding: 'utf8',
    timeout: 60000,
  }),
)
const embedding = {
  id: 'bge-small-zh-v1.5-quantized-cls-v1',
  dimensions: 512,
  minSimilarity: 0.43,
  async embed(text, kind) {
    const index = items.findIndex((v) => v.text === text && v.kind === kind)
    assert.ok(index >= 0)
    return vectors[index]
  },
}
await withDatabase(async ({ pool }) => {
  const stores = {}
  const sessions = new Map()
  for (const tenant of ['a', 'b']) {
    const write = postgresKnowledge({
      tenant,
      reader: pool(tenant, 'read'),
      writer: pool(tenant, 'ingest'),
      embedding,
    })
    const docs = tenant === 'a' ? corpus : [['lab', other]]
    for (const [id, markdown] of docs) await write.upsert({ tenant, id, revision: '1', markdown })
    await write.upsert({
      tenant,
      id: 'restricted',
      readers: ['teacher'],
      revision: '1',
      markdown: restricted,
    })
    stores[tenant] = postgresKnowledge({ tenant, reader: pool(tenant, 'read'), embedding })
    sessions.set(tenant + '-session', { tenant, user: 'student' })
  }

  const lexical = postgresKnowledge({ tenant: 'a', reader: pool('a', 'read') })
  for (const [id, , query] of corpus) {
    const who = sessions.get('a-session')
    const baseline = await lexical.search(query, who)
    assert.deepEqual(baseline, [])
    const [hit] = await stores.a.search(query, who, 1)
    assert.equal(hit?.id, id + '#p1')
    console.log('PASS semantic retrieval', id)
  }
  const gateway = createTenantGateway({
    authenticate: (session) => sessions.get(session) ?? null,
    tenants: ['a', 'b'].map((tenant) => ({
      tenant,
      knowledge: stores[tenant],
      agent: {
        model: { protocol: 'openai', baseURL, name },
        timeoutMs: 90000,
        maxTokens: 512,
        maxModelCalls: 2,
      },
    })),
  })
  for (const [tenant, room] of [
    ['a', 'A742'],
    ['b', 'B167'],
  ]) {
    const result = await gateway.ask(
      tenant + '-session',
      '上课地址',
      '实验教学楼在哪个教室？请只回答教室编号。',
    )
    assert.ok(result.answer.includes(room))
    assert.ok(
      !result.answer.includes('C404') && !result.answer.includes(tenant === 'a' ? 'B167' : 'A742'),
    )
    assert.deepEqual(result.citations, [{ id: 'lab#p1', revision: '1' }])
    console.log('PASS live tenant answer', tenant, result.citations)
  }
})
