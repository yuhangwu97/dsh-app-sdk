import test from 'node:test'
import assert from 'node:assert/strict'
import {
  markdownKnowledge,
  memoryCheckpointStore,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createSyncBatches,
  syncKnowledge,
} from '@yuhangwu97/dsh-app-sdk/knowledge'

const owner = { tenant: 'a', user: 'author' }
const changes = ['one', 'two', 'three'].map((id) => ({ op: 'upsert', id, markdown: 'draft ' + id }))
const denied = { code: 'DENIED' }
const invalid = { code: 'INVALID_INPUT' }
function fixture() {
  return {
    tenant: 'a', source: 'wiki', readers: ['reader'],
    index: markdownKnowledge(), store: memoryCheckpointStore(), authorize: () => true,
  }
}

test('a concurrent edit preserves the processed prefix and never overwrites the other author', async () => {
  const config = fixture()
  const { index, source, tenant, readers } = config
  const write = index.upsert
  const written = []
  index.upsert = async (doc, expected) => {
    written.push(doc.id)
    write(doc, expected)
    if (doc.id === 'one') {
      await syncKnowledge(index, {
        tenant, source, changes: [{ ...changes[1], markdown: 'parallel edit', readers }],
      })
    }
  }
  const batch = createSyncBatches(config)
  const partial = await batch.apply('import', changes, owner)
  assert.equal(partial.status, 'conflict')
  assert.deepEqual(partial.completed.map((p) => p.id), ['one'])
  assert.deepEqual(await createSyncBatches(config).status('import', owner), partial)
  assert.deepEqual(await batch.apply('import', changes, owner), partial)
  assert.deepEqual(await batch.reconcile('import', changes, owner), partial)
  assert.deepEqual(written, ['one', 'two'])
  assert.equal((await index.search('parallel', { tenant, user: 'reader' }))[0].text, 'parallel edit')
})

test('lost acknowledgement blocks replay until verified, then resumes only remaining documents', async () => {
  const config = fixture()
  const write = config.index.upsert
  const written = []
  config.index.upsert = (doc, expected) => {
    written.push(doc.id)
    write(doc, expected)
    if (doc.id === 'two') throw Error('lost acknowledgement')
  }
  const batch = createSyncBatches(config)
  await assert.rejects(batch.apply('import', changes, owner), /lost acknowledgement/)
  const stopped = await batch.status('import', owner)
  assert.equal(stopped.status, 'running')
  assert.equal(stopped.completed.length, 1)
  assert.deepEqual(await batch.apply('import', changes, owner), stopped)
  assert.deepEqual(written, ['one', 'two'])
  const verified = await batch.reconcile('import', changes, owner)
  assert.equal(verified.status, 'ready')
  assert.equal(verified.completed[1].status, 'verified')
  assert.ok(verified.completed[1].revision)
  assert.deepEqual(written, ['one', 'two'])
  const done = await batch.apply('import', changes, owner)
  assert.equal(done.status, 'completed')
  assert.deepEqual(await batch.apply('import', changes, owner), done)
  assert.deepEqual(written, ['one', 'two', 'three'])
})

test('missing delete acknowledgement is verified by absence, with no second delete', async () => {
  const config = fixture()
  const batch = createSyncBatches(config)
  const first = await batch.apply('write', changes, owner)
  const deletion = [{ id: 'one', op: 'remove', expectedRevision: first.completed[0].revision }]
  const remove = config.index.remove
  let deletes = 0
  config.index.remove = (...args) => {
    deletes++
    remove(...args)
    throw Error('interrupted')
  }
  await assert.rejects(batch.apply('delete', deletion, owner), /interrupted/)
  const confirmed = await batch.reconcile('delete', deletion, owner)
  assert.deepEqual(confirmed.completed, [{ id: 'one', status: 'verified' }])
  assert.equal(confirmed.status, 'completed')
  assert.equal(deletes, 1)
})

test('a batch is bound to scope and input, stores no source content, and rechecks grants', async () => {
  const config = fixture()
  const saved = []
  const base = config.store
  let allowed = true
  config.authorize = () => allowed
  config.store = {
    async read(key) {
      const row = await base.read(key)
      if (row && !allowed) assert.fail('read after denial')
      return row
    },
    async compareAndSwap(key, prev, raw) {
      saved.push(raw)
      if (JSON.parse(raw).status === 'completed') allowed = false
      return base.compareAndSwap(key, prev, raw)
    },
  }
  const batch = createSyncBatches(config)
  await assert.rejects(batch.apply('import', changes, owner), denied)
  await assert.rejects(batch.status('import', owner), denied)
  allowed = true
  assert.equal((await batch.status('import', owner)).status, 'completed')
  for (const raw of saved) assert.doesNotMatch(raw, /draft|author|reader|markdown/)
  await assert.rejects(batch.status('import', { ...owner, user: 'other' }), denied)
  await assert.rejects(batch.status('import', { ...owner, tenant: 'b' }), denied)
  await assert.rejects(createSyncBatches({ ...config, source: 'other' }).status('import', owner), denied)
  await assert.rejects(createSyncBatches({ ...config, readers: ['other'] }).status('import', owner), denied)
  await assert.rejects(batch.apply('import', changes.toReversed(), owner), invalid)
})

test('preflight validates the entire batch and CAS admits one concurrent writer', async () => {
  const config = fixture()
  const batch = createSyncBatches(config)
  await assert.rejects(batch.apply('bad', [...changes, changes[0]], owner), invalid)
  await assert.rejects(batch.status('bad', owner), denied)
  const write = config.index.upsert
  const calls = []
  config.index.upsert = (...args) => {
    calls.push(args[0].id)
    return write(...args)
  }
  const results = await Promise.allSettled([
    batch.apply('import', changes, owner),
    createSyncBatches(config).apply('import', changes, owner),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'INVALID_INPUT')
  assert.deepEqual(calls, ['one', 'two', 'three'])
})

test('revocation after a write leaves the claim uncertain and corrupt checkpoints fail closed', async () => {
  const config = fixture()
  const write = config.index.upsert
  let allowed = true
  config.authorize = () => allowed
  config.index.upsert = (...args) => {
    write(...args)
    allowed = false
  }
  const batch = createSyncBatches(config)
  await assert.rejects(batch.apply('r', changes, owner), denied)
  allowed = true
  const current = await batch.status('r', owner)
  assert.deepEqual(current, { status: 'running', total: 3, completed: [] })
  const corrupt = createSyncBatches({
    ...config,
    store: { ...config.store, read: async () => '{"private":' },
  })
  await assert.rejects(corrupt.apply('r', changes, owner), { code: 'RUNTIME_FAILED' })
  assert.deepEqual(await batch.apply('r', changes, owner), current)
})
