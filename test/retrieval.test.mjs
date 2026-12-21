import test from 'node:test'
import assert from 'node:assert/strict'
import {
  textKnowledge,
  markdownKnowledge,
} from '@yuhangwu97/dsh-app-sdk'
import {
  evaluateRetrieval,
  rerankKnowledge,
} from '@yuhangwu97/dsh-app-sdk/knowledge'
const principal = { tenant: 'store', user: 'PRIVATE_USER' }
const example = { principal, query: 'PRIVATE_QUERY', relevant: ['a'] }
const records = ['x', 'a', 'b'].map((id) => ({
  id,
  revision: '1',
  text: 'PRIVATE_QUERY PRIVATE_PASSAGE',
  tenant: 'store',
}))
const index = textKnowledge(records)

test('macro recall, hit rate, reciprocal rank, forbidden hits and negative accuracy have separate denominators', async () => {
  const report = await evaluateRetrieval(
    index,
    [
      { ...example, relevant: ['a', 'b'], forbidden: ['x'] },
      { ...example, relevant: ['b'] },
      { ...example, relevant: [], query: 'missing' },
      { ...example, relevant: [] },
    ],
    2,
  )
  assert.equal(report.hitRate, 0.5)
  assert.equal(report.recallAtK, 0.25)
  assert.equal(report.mrrAtK, 0.25)
  assert.equal(report.emptyAccuracy, 0.5)
  assert.equal(report.forbiddenHits, 1)
  assert.deepEqual(
    report.rows.map((r) => r.firstRank),
    [2, null, null, null],
  )
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|store/)
  assert.equal((await evaluateRetrieval(index, [example])).emptyAccuracy, null)
  const empty = await evaluateRetrieval(index, [{ ...example, relevant: [] }])
  assert.equal(empty.recallAtK, null)
  assert.equal(empty.hitRate, null)
  assert.equal(empty.mrrAtK, null)
})
test('preflight validates all labels before querying and cancellation discards partial reports', async () => {
  let calls = 0
  const stop = new AbortController()
  const mock = {
    async search() {
      calls++
      stop.abort()
      return []
    },
  }
  for (const bad of [
    { relevant: ['a', 'a'] },
    { forbidden: ['a'] },
    { query: '' },
    { principal: { tenant: '', user: 'a' } },
  ]) {
    await assert.rejects(evaluateRetrieval(mock, [example, { ...example, ...bad }]), {
      code: 'INVALID_INPUT',
    })
  }
  await assert.rejects(evaluateRetrieval(mock, [example], 51), { code: 'INVALID_INPUT' })
  assert.equal(calls, 0)
  await assert.rejects(evaluateRetrieval(mock, [example, example], 1, stop.signal), {
    name: 'AbortError',
  })
  assert.equal(calls, 1)
  for (const rows of [[records[0], records[0]], records, [{}]]) {
    await assert.rejects(evaluateRetrieval({ search: async () => rows }, [example], 2), {
      code: 'INVALID_OUTPUT',
    })
  }
})
test('reranking protects the input, sorts stably, and checks the visible text again', async () => {
  const ranked = rerankKnowledge(index, async (_, rows) => {
    rows[1].text = 'mutated'
    return [0, 2, 2]
  })
  const hits = await ranked.search(example.query, principal, 1)
  assert.equal(hits[0].id, 'a')
  assert.equal(hits[0].text, records[1].text)
  assert.equal((await evaluateRetrieval(ranked, [example], 1)).hitRate, 1)
  let round = 0
  const changed = {
    async search() {
      return [{ ...records[0], text: ++round === 1 ? 'old' : 'new' }]
    },
  }
  assert.deepEqual(await rerankKnowledge(changed, async () => [1]).search('x', principal), [])
})
test('permission loss during reranking suppresses a passage and hidden candidates never reach scoring', async () => {
  const kb = markdownKnowledge()
  const doc = { tenant: 'store', id: 'a', markdown: 'policy', revision: '1' }
  kb.upsert(doc)
  kb.upsert({ ...doc, id: 'restricted', readers: [] })
  kb.upsert({ ...doc, tenant: 'other', id: 'other' })
  const ranked = rerankKnowledge(kb, async (_, rows) => {
    assert.deepEqual(
      rows.map((p) => p.id),
      ['a#p1'],
    )
    kb.upsert({ ...doc, revision: '2', readers: [] }, '1')
    return [1]
  })
  assert.deepEqual(await ranked.search('policy', principal), [])
})
test('a direct reload is respected and invalid scores fail closed', async () => {
  let reads = 0
  const kb = {
    async search() {
      reads++
      return records
    },
    async reload(ids, p) {
      assert.deepEqual(p, principal)
      assert.deepEqual(ids, ['x', 'a', 'b'])
      return [records[0]]
    },
  }
  const ranked = rerankKnowledge(kb, async () => [0, 1, 2])
  assert.deepEqual(
    (await ranked.search('q', principal)).map((r) => r.id),
    ['x'],
  )
  assert.equal(reads, 1)
  for (const scores of [[1, 2], [0, NaN, 1], new Array(3)]) {
    await assert.rejects(
      rerankKnowledge(index, async () => scores).search(example.query, principal),
      { code: 'INVALID_OUTPUT' },
    )
  }
  assert.throws(() => rerankKnowledge(index, async () => [], 0), { code: 'INVALID_INPUT' })
})
