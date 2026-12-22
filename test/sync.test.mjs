import test from 'node:test'
import assert from 'node:assert/strict'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { syncKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const alice = { tenant: 'a', user: 'alice' }
const bob = { tenant: 'a', user: 'bob' }
const other = { tenant: 'b', user: 'alice' }
const doc = { op: 'upsert', id: 'policy', markdown: '# 服务\n退货期限为七天。' }
const invalid = { code: 'INVALID_INPUT' }
const denied = { code: 'DENIED' }

function sync(index, changes, options = {}) {
  return syncKnowledge(index, { tenant: 'a', source: 'wiki', changes, ...options })
}

test('preview and apply report changes in order, without pruning omitted documents', async () => {
  const index = markdownKnowledge()
  const second = { ...doc, id: 'shipping', markdown: '快递周四送达。' }
  const changes = [doc, second]
  assert.deepEqual(await sync(index, changes, { dryRun: true }), {
    dryRun: true,
    created: 2,
    updated: 0,
    removed: 0,
    unchanged: 0,
    results: [
      { id: 'policy', status: 'created' },
      { id: 'shipping', status: 'created' },
    ],
  })
  assert.deepEqual(await index.search('退货', alice), [])
  const first = await sync(index, changes)
  assert.equal(first.created, 2)
  const expectedRevision = first.results[0].revision
  const next = { ...doc, markdown: '换货需提供购物凭证。', expectedRevision }
  const plan = await sync(index, [next], { dryRun: true })
  assert.deepEqual(plan.results, [{ id: 'policy', status: 'updated' }])
  assert.equal((await index.search('退货', alice))[0].revision, expectedRevision)
  const updated = await sync(index, [next])
  assert.equal(updated.updated, 1)
  assert.deepEqual(await index.search('退货', alice), [])
  assert.equal((await index.search('快递', alice))[0].revision, first.results[1].revision)
  const removal = { op: 'remove', id: next.id, expectedRevision: updated.results[0].revision }
  assert.equal((await sync(index, [removal], { dryRun: true })).removed, 1)
  assert.equal((await index.search('凭证', alice)).length, 1)
  assert.deepEqual((await sync(index, [removal])).results, [{ id: 'policy', status: 'removed' }])
  await sync(index, [])
  assert.deepEqual(await index.search('凭证', alice), [])
  assert.equal((await index.search('快递', alice)).length, 1)
})

test('normalizes line endings and reader sets, tracks ACL changes and preserves omitted ACLs', async () => {
  const index = markdownKnowledge()
  const initial = { ...doc, readers: ['bob', 'alice'] }
  const {
    results: [{ revision }],
  } = await sync(index, [initial])
  const repeated = await sync(index, [
    { ...doc, readers: ['alice', 'bob', 'alice'], markdown: doc.markdown.replace('\n', '\r\n') },
  ])
  assert.deepEqual(repeated.results, [{ id: doc.id, status: 'unchanged', revision }])
  const restricted = await sync(index, [{ ...doc, expectedRevision: revision, readers: ['alice'] }])
  assert.equal(restricted.updated, 1)
  assert.notEqual(restricted.results[0].revision, revision)
  assert.deepEqual(await index.search('退货', bob), [])
  const changed = await sync(index, [
    { ...doc, markdown: '退款时限三日。', expectedRevision: restricted.results[0].revision },
  ])
  assert.equal((await index.search('退款', alice)).length, 1)
  assert.deepEqual(await index.search('退款', bob), [])
  await sync(index, [{ ...doc, readers: [], expectedRevision: changed.results[0].revision }])
  assert.deepEqual(await index.search('退货', alice), [])
  assert.equal((await sync(index, [doc])).unchanged, 1)
})

test('batch preflight catches malformed bodies, ID reuse, stale and missing preconditions before any writes', async () => {
  const index = markdownKnowledge()
  const {
    results: [{ revision }],
  } = await sync(index, [doc])
  const first = { ...doc, id: 'new', markdown: '隔离标记' }
  for (const change of [
    { ...doc, id: 'bad', markdown: '# Heading only' },
    { ...doc, id: 'bad', reader: ['alice'] },
    { ...doc, id: 'bad', tenant: 'b' },
    { ...doc, id: 'bad', markdown: '\0' },
    { ...doc, id: 'new' },
    { ...doc, expectedRevision: 'stale' },
    { ...doc, markdown: 'other' },
    { ...doc, readers: [] },
    { op: 'remove', id: doc.id },
    { op: 'remove', id: 'missing', expectedRevision: revision },
    { op: 'remove', id: doc.id, expectedRevision: 'stale' },
  ]) {
    await assert.rejects(sync(index, [first, change]), invalid)
    assert.deepEqual(await index.search('隔离', alice), [])
  }
  await assert.rejects(
    sync(index, [{ ...doc, expectedRevision: 'stale' }], { dryRun: true }),
    invalid,
  )
  assert.equal((await index.search('退货', alice))[0].revision, revision)
})

test('manual imports and other sources cannot be replaced or removed even with a known revision', async () => {
  const index = markdownKnowledge()
  const {
    results: [{ revision }],
  } = await sync(index, [doc])
  for (const change of [
    { ...doc, expectedRevision: revision },
    { op: 'remove', id: doc.id, expectedRevision: revision },
  ])
    await assert.rejects(sync(index, [change], { source: 'other' }), denied)
  index.upsert({ tenant: 'a', id: 'manual', revision: 'r1', markdown: 'private' })
  await assert.rejects(sync(index, [{ ...doc, id: 'manual', expectedRevision: 'r1' }]), denied)
  await assert.rejects(
    sync(index, [{ op: 'remove', id: 'manual', expectedRevision: 'r1' }]),
    denied,
  )
  await sync(index, [{ ...doc, markdown: '另一个租户的内容' }], { tenant: 'b' })
  assert.deepEqual(await index.search('退货', other), [])
  assert.deepEqual(await index.search('租户', alice), [])
  assert.equal((await index.search('退货', alice))[0].revision, revision)
  await assert.rejects(sync({ ...index }, [doc]), { code: 'NOT_CONFIGURED' })
})

test('a delete followed by identical re-import cannot revive stale writes', async () => {
  const index = markdownKnowledge()
  const {
    results: [{ revision }],
  } = await sync(index, [doc])
  const remove = { op: 'remove', id: doc.id, expectedRevision: revision }
  await sync(index, [remove])
  const replacement = await sync(index, [doc])
  assert.notEqual(replacement.results[0].revision, revision)
  await assert.rejects(sync(index, [remove]), invalid)
  await assert.rejects(sync(index, [{ ...doc, expectedRevision: revision }]), invalid)
})

test('concurrent replacements have one winner and mutable input is snapshotted before I/O', async () => {
  const index = markdownKnowledge()
  const entry = { ...doc, readers: ['alice'] }
  const pending = sync(index, [entry])
  entry.readers.push('bob')
  entry.markdown = 'mutated'
  const {
    results: [{ revision }],
  } = await pending
  assert.deepEqual(await index.search('退货', bob), [])
  assert.equal((await index.search('退货', alice)).length, 1)
  const results = await Promise.allSettled(
    ['first', 'second'].map((markdown) =>
      sync(index, [{ ...doc, markdown, expectedRevision: revision }]),
    ),
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'INVALID_INPUT')
  assert.equal((await index.search('first second', alice)).length, 1)
  assert.deepEqual(await index.search('first second', bob), [])
})
