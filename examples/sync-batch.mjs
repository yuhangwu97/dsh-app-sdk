// Offline demonstration. A durable service should use a tenant-bound PostgreSQL checkpoint store.
import assert from 'node:assert/strict'
import {
  markdownKnowledge,
  memoryCheckpointStore,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createSyncBatches,
} from '@yuhangwu97/dsh-app-sdk/knowledge'

const author = { tenant: 'school', user: 'editor' }
const index = markdownKnowledge()
const changes = [
  { op: 'upsert', id: 'intro', markdown: 'Welcome to the course.' },
  { op: 'upsert', id: 'lab', markdown: 'Lab reports are due Friday.' },
  { op: 'upsert', id: 'exam', markdown: 'Bring your student card.' },
]
const batchId = 'term-1'
const store = memoryCheckpointStore()
const options = {
  tenant: author.tenant,
  source: 'course',
  readers: ['student'],
  index,
  store,
  authorize: ({ principal, batchId: id }) =>
    principal.tenant === author.tenant && principal.user === author.user && id === batchId,
}

// Simulate the second write succeeding while its checkpoint update fails.
const interrupted = createSyncBatches({
  ...options,
  store: {
    ...store,
    async compareAndSwap(key, expected, next) {
      const row = JSON.parse(next)
      if (row.status === 'ready' && row.completed.length === 2) throw Error('connection lost')
      return store.compareAndSwap(key, expected, next)
    },
  },
})
await assert.rejects(interrupted.apply(batchId, changes, author), /connection lost/)

// The original writer has stopped. Reopen with the same trusted inputs and durable state.
const batches = createSyncBatches(options)
const before = await batches.status(batchId, author)
assert.equal(before.status, 'running')
assert.equal(before.completed.length, 1)
const checked = await batches.reconcile(batchId, changes, author)
assert.equal(checked.status, 'ready')
assert.equal(checked.completed[1].status, 'verified')
const result = await batches.apply(batchId, changes, author)
assert.equal(result.status, 'completed')
assert.deepEqual(await batches.apply(batchId, changes, author), result)
console.log(JSON.stringify({ status: result.status, documents: result.completed.map((x) => x.status) }))
