import assert from 'node:assert/strict'
import test from 'node:test'
import { syncKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from './database.mjs'

const alice = { tenant: 'a', user: 'alice' }
const bob = { tenant: 'a', user: 'bob' }
const item = { op: 'upsert', id: 'manual', markdown: 'first\n\nsecond', readers: ['alice', 'bob'] }
const denied = { code: 'DENIED' }
const invalid = { code: 'INVALID_INPUT' }

function sync(index, changes, options = {}) {
  return syncKnowledge(index, { tenant: 'a', source: 'handbook', changes, ...options })
}

test('PostgreSQL sync validates the writer, skips unchanged vectors and guards replacements', async (t) => {
  await withDatabase(async ({ pool }) => {
    const writer = pool('a', 'ingest')
    const reader = pool('a', 'read')
    const calls = []
    const embedding = {
      id: 'sync-space-v1',
      dimensions: 2,
      minSimilarity: 0.8,
      async embed(text, kind) {
        if (kind === 'query') return [0, 1]
        calls.push(text)
        return [1, 0]
      },
    }
    function open(options = {}) {
      return postgresKnowledge({ tenant: 'a', reader, writer, embedding, ...options })
    }
    const index = open()

    await t.test(
      'misconfigured pools and dry runs cannot send text to the embedding service',
      async () => {
        for (const bad of [undefined, reader, pool('b', 'ingest')]) {
          await assert.rejects(sync(open({ writer: bad }), [item]), denied)
          await assert.rejects(sync(open({ writer: bad }), [item], { dryRun: true }), denied)
        }
        await assert.rejects(sync(index, [item], { tenant: 'b' }), denied)
        assert.equal((await sync(index, [item], { dryRun: true })).created, 1)
        assert.deepEqual(calls, [])
        assert.deepEqual((await writer.query('SELECT revision FROM dsh_app.passages')).rows, [])
      },
    )

    const created = await sync(index, [item])
    const original = created.results[0].revision
    const reopened = open({ writer: pool('a', 'ingest') })
    assert.deepEqual(calls, ['first', 'second'])
    calls.length = 0

    await t.test(
      'repeated contents on a new connection and preflight failures perform no embeddings',
      async () => {
        const repeated = await sync(reopened, [{ ...item, readers: ['bob', 'alice', 'bob'] }])
        assert.deepEqual(repeated.results, [
          { id: 'manual', status: 'unchanged', revision: original },
        ])
        const next = { ...item, id: 'new', markdown: 'private' }
        await assert.rejects(sync(index, [next, { ...item, expectedRevision: 'stale' }]), invalid)
        await assert.rejects(sync(index, [next, { ...item, markdown: 'changed' }]), invalid)
        await assert.rejects(
          sync(index, [next, { ...item, id: 'bad', markdown: '# No body' }]),
          invalid,
        )
        await assert.rejects(
          sync(index, [{ ...item, expectedRevision: original }], { source: 'other' }),
          denied,
        )
        assert.deepEqual(await index.search('private', alice), [])
        assert.deepEqual(calls, [])
      },
    )

    const restricted = { ...item, readers: ['alice'], expectedRevision: original }
    await t.test('ACL-only changes rebuild passages and revoke prior readers', async () => {
      assert.equal((await index.search('first', bob)).length, 1)
      assert.equal((await sync(index, [restricted], { dryRun: true })).updated, 1)
      assert.deepEqual(calls, [])
      const changed = await sync(index, [restricted])
      assert.equal(changed.updated, 1)
      assert.notEqual(changed.results[0].revision, original)
      assert.deepEqual(calls, ['first', 'second'])
      assert.deepEqual(await reopened.search('first', bob), [])
      const unchanged = await sync(reopened, [{ ...item, readers: undefined }])
      assert.equal(unchanged.results[0].revision, changed.results[0].revision)
      assert.equal(unchanged.unchanged, 1)
      assert.deepEqual(calls, ['first', 'second'])
    })

    const secondSpace = open({ embedding: { ...embedding, id: 'sync-space-v2' } })
    const update = {
      ...item,
      readers: undefined,
      expectedRevision: (await index.search('first', alice))[0].revision,
    }
    calls.length = 0
    await t.test(
      'a changed embedding space reindexes unchanged text and preserves the ACL',
      async () => {
        assert.equal((await sync(secondSpace, [update])).updated, 1)
        assert.deepEqual(calls, ['first', 'second'])
        assert.deepEqual(await secondSpace.search('first', bob), [])
        assert.equal((await sync(secondSpace, [{ ...item, readers: undefined }])).unchanged, 1)
        assert.deepEqual(calls, ['first', 'second'])
      },
    )

    await t.test(
      'a writer winning during inference cannot be overwritten by a stale batch',
      async () => {
        const prior = (await secondSpace.search('first', alice))[0].revision
        const change = { ...item, readers: undefined, expectedRevision: prior }
        let winner
        const race = open({
          embedding: {
            ...embedding,
            id: 'sync-space-v2',
            async embed() {
              winner = await sync(secondSpace, [{ ...change, markdown: 'winner' }])
              return [1, 0]
            },
          },
        })
        await assert.rejects(sync(race, [{ ...change, markdown: 'loser' }]), invalid)
        const revision = winner.results[0].revision
        assert.equal((await secondSpace.search('winner', alice))[0].revision, revision)
        assert.deepEqual(await secondSpace.search('loser', alice), [])
        assert.deepEqual(await secondSpace.search('winner', bob), [])
        const remove = { op: 'remove', id: item.id, expectedRevision: revision }
        await assert.rejects(sync(reopened, [{ ...remove, expectedRevision: prior }]), invalid)
        assert.equal((await sync(reopened, [remove])).removed, 1)
        assert.deepEqual(await secondSpace.search('winner', alice), [])
      },
    )
  })
})

test('a PostgreSQL write race returns only the committed prefix with reportPartial', async () => {
  await withDatabase(async ({ pool }) => {
    const open = (embedding) => postgresKnowledge({
      tenant: 'a', reader: pool('a', 'read'), writer: pool('a', 'ingest'), embedding,
    })
    const other = open()
    const initial = await sync(other, [item])
    const expectedRevision = initial.results[0].revision
    const index = open({
      id: 'fixture',
      dimensions: 2,
      minSimilarity: 0.8,
      async embed(text) {
        if (text === 'loser')
          await sync(other, [{ ...item, markdown: 'winner', expectedRevision }])
        return [1, 0]
      },
    })
    const changes = [
      { ...item, id: 'first', markdown: 'committed' },
      { ...item, markdown: 'loser', expectedRevision },
      { ...item, id: 'last', markdown: 'skipped' },
    ]
    let completed
    await assert.rejects(sync(index, changes, { reportPartial: true }), (error) => {
      completed = error.completed
      return error.code === 'REVISION_CONFLICT'
    })
    const [saved] = await other.search('committed', alice)
    assert.deepEqual(completed, [{ id: 'first', status: 'created', revision: saved.revision }])
    assert.equal((await other.search('winner', alice))[0].text, 'winner')
    assert.deepEqual(await other.search('skipped', alice), [])
  })
})
