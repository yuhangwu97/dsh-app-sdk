import assert from 'node:assert/strict'
import test from 'node:test'
import { createSyncBatches } from '@yuhangwu97/dsh-app-sdk/knowledge'
import { postgresCheckpointStore, postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from './database.mjs'

test('independent PostgreSQL connections recover a committed write with a missing receipt', async () => {
  await withDatabase(async ({ pool }) => {
    const owner = { tenant: 'a', user: 'editor' }
    const changes = ['one', 'two', 'three'].map(id => ({ id, op: 'upsert', markdown: 'body ' + id }))
    const writes = []
    function open(tenant, interrupt = false) {
      const index = postgresKnowledge({
        tenant, reader: pool(tenant, 'read'), writer: pool(tenant, 'ingest'),
      })
      const store = postgresCheckpointStore({ tenant, pool: pool(tenant, 'workflow') })
      const upsert = index.upsert
      index.upsert = async (doc, ...args) => {
        await upsert(doc, ...args)
        writes.push(doc.id)
        if (interrupt && doc.id === 'two') throw Error('lost response')
      }
      return createSyncBatches({
        tenant, index, store, source: 'course', readers: ['student'],
        authorize: ({ principal }) => principal.user === owner.user,
      })
    }
    await assert.rejects(open('a', true).apply('week', changes, owner), /lost response/)
    await assert.rejects(open('b').status('week', { ...owner, tenant: 'b' }), { code: 'DENIED' })
    const resumed = open('a')
    const stopped = await resumed.status('week', owner)
    assert.equal(stopped.status, 'running')
    assert.deepEqual(stopped.completed.map(item => item.id), ['one'])
    assert.deepEqual(await resumed.apply('week', changes, owner), stopped)
    const checked = await resumed.reconcile('week', changes, owner)
    assert.equal(checked.status, 'ready')
    const done = await open('a').apply('week', changes, owner)
    assert.equal(done.status, 'completed')
    assert.deepEqual(done.completed.map(item => item.status), ['created', 'verified', 'created'])
    assert.deepEqual(await resumed.apply('week', changes, owner), done)
    assert.deepEqual(writes, ['one', 'two', 'three'])
    const kb = postgresKnowledge({ tenant: 'a', reader: pool('a', 'read') })
    const [seen] = await kb.search('two', { tenant: 'a', user: 'student' })
    assert.equal(seen.revision, done.completed[1].revision)
    assert.deepEqual(await kb.search('two', owner), [])
  })
})
