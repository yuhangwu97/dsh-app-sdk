import test from 'node:test'
import assert from 'node:assert/strict'
import { askKnowledge, markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'

const alice = { tenant: 'A', user: 'alice' }
const bob = { tenant: 'A', user: 'bob' }
const other = { tenant: 'B', user: 'alice' }
const policy = { tenant: 'A', id: 'policy', revision: 'r1', markdown: '退货期限为七天。' }
const invalid = { code: 'INVALID_INPUT' }

test('Markdown keeps heading paths and fenced blocks, with paragraph-level references', async () => {
  const kb = markdownKnowledge()
  const markdown = [
    '# Handbook',
    '## Returns',
    'First line',
    'Next line',
    '',
    'Second paragraph.',
    '~~~js',
    '# Code sample',
    '',
    'const x = 5',
    '~~~',
    '## Delivery',
    'Dispatch on Tuesday.',
  ].join('\r\n')
  kb.upsert({ ...policy, markdown })
  const returns = await kb.search('returns', alice)
  assert.deepEqual(
    returns.map((p) => p.id),
    ['policy#p1', 'policy#p2', 'policy#p3'],
  )
  assert.equal(returns[0].text, 'Handbook / Returns\nFirst line\nNext line')
  assert.match(returns[2].text, /# Code sample\n\nconst x = 5/)
  const [delivery] = await kb.search('dispatch', alice)
  assert.deepEqual(delivery, {
    id: 'policy#p4',
    revision: 'r1',
    text: 'Handbook / Delivery\nDispatch on Tuesday.',
  })
})

test('unspaced Chinese, mixed CJK and Latin, and normalized keywords rank by distinct matches', async () => {
  const kb = markdownKnowledge()
  kb.upsert({ ...policy, markdown: '# 服务\n退货请找客服。\n\nVIP退货期限为七天。' })
  const [best] = await kb.search('ＶＩＰ退货期限是多少？', alice, 1)
  assert.equal(best.id, 'policy#p2')
  assert.equal((await kb.search('七', alice)).length, 1)
  assert.deepEqual(await kb.search('果汁', alice), [])
  for (const limit of [0, 51, 1.3]) await assert.rejects(kb.search('退货', alice, limit), invalid)
  await assert.rejects(kb.search('   ', alice), invalid)
  await assert.rejects(kb.search('退货', { tenant: '', user: 'alice' }), { code: 'DENIED' })
})

test('access filtering precedes ranking and same document IDs are isolated across tenants', async () => {
  const kb = markdownKnowledge()
  const readers = ['alice']
  kb.upsert({ ...policy, readers })
  readers.push('bob')
  kb.upsert({ ...policy, id: 'public', markdown: '退货联系门店。' })
  kb.upsert({ ...policy, tenant: 'B', markdown: '退货期限为三天。' })
  assert.equal((await kb.search('退货期限', bob, 1))[0].id, 'public#p1')
  assert.equal((await kb.search('退货期限', alice, 1))[0].text, policy.markdown)
  kb.upsert({ ...policy, revision: 'r2', markdown: '退货期限为十四天。' }, 'r1')
  assert.deepEqual(await kb.search('十四', bob), [])
  assert.deepEqual(await kb.search('七天', alice), [])
  assert.deepEqual(await kb.search('十四', alice), [
    { id: 'policy#p1', revision: 'r2', text: '退货期限为十四天。' },
  ])
  assert.equal(kb.remove('A', 'policy', 'r2'), true)
  assert.equal(kb.remove('A', 'policy', 'r2'), false)
  assert.deepEqual(await kb.search('十四', alice), [])
  assert.equal((await kb.search('期限', other))[0].text, '退货期限为三天。')
})

test('bad updates and stale revisions leave the original index intact', async () => {
  const kb = markdownKnowledge()
  kb.upsert(policy)
  const next = { ...policy, revision: 'r2' }
  assert.throws(() => kb.upsert(next), invalid)
  assert.throws(() => kb.upsert(next, 'r0'), invalid)
  assert.throws(() => kb.upsert(policy, 'r1'), invalid)
  assert.throws(() => kb.upsert({ ...next, markdown: '# Title only' }, 'r1'), invalid)
  assert.throws(() => kb.upsert({ ...next, readers: null }, 'r1'), invalid)
  assert.throws(() => kb.remove('A', 'policy', 'r0'), invalid)
  const [hit] = await kb.search('期限', alice)
  hit.text = 'external mutation'
  assert.equal((await kb.search('期限', alice))[0].text, policy.markdown)
})

test('citation recheck fails if document access changes during model work', async () => {
  const kb = markdownKnowledge()
  kb.upsert(policy)
  const options = {
    knowledge: kb,
    query: '退货期限',
    question: '多久？',
    agent: {
      async run() {
        kb.upsert({ ...policy, revision: 'r2', readers: [] }, 'r1')
        return { text: JSON.stringify({ answer: '七天', citations: [1] }) }
      },
    },
  }
  await assert.rejects(askKnowledge(options, alice), { code: 'INSUFFICIENT_EVIDENCE' })
  assert.deepEqual(await kb.search('期限', alice), [])
})
