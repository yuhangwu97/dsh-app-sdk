import assert from 'node:assert/strict'
import { textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { evaluateRetrieval, rerankKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const principal = { tenant: 'shop', user: 'lin' }
const knowledge = textKnowledge([
  { tenant: 'shop', id: 'overview', revision: '1', text: 'Returns overview' },
  { tenant: 'shop', id: 'policy', revision: '1', text: 'Returns within 7 days of delivery' },
  { tenant: 'shop', id: 'staff', revision: '1', text: 'Returns exception', readers: ['support'] },
])
const cases = [
  { principal, query: 'returns', relevant: ['policy'], forbidden: ['staff'] },
  { principal, query: 'exception', relevant: [], forbidden: ['staff'] },
]
// Illustrative local rule. A real reranker must return one finite score per visible passage.
const ranked = rerankKnowledge(knowledge, async (_query, rows) =>
  rows.map((p) => Number(/\d+ days/.test(p.text))),
)
const before = await evaluateRetrieval(knowledge, cases, 1)
const after = await evaluateRetrieval(ranked, cases, 1)
assert.equal(before.hitRate, 0)
assert.equal(after.hitRate, 1)
assert.equal(after.forbiddenHits, 0)
assert.equal(after.emptyAccuracy, 1)
console.table([before, after].map(({ rows, ...metrics }) => metrics))
