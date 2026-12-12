import test from 'node:test'
import assert from 'node:assert/strict'
import { markdownKnowledge, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { publicationFlow } from '../examples/policy-review.mjs'

const owner = { tenant: 'org', user: 'author' }
const review = { step: 'editor', reviewer: { tenant: 'org', user: 'editor' }, decision: 'approve' }
function setup() {
  const store = memoryCheckpointStore(),
    index = markdownKnowledge()
  const draft = { id: 'policy', markdown: 'published text', readers: ['approved'] }
  const open = () =>
    publicationFlow({
      store,
      index,
      readDraft: () => draft,
      authorize: () => true,
      canReview: (_, r) => r.reviewer.user === 'editor',
    })
  return { draft, open, read: () => index.search('published', { tenant: 'org', user: 'approved' }) }
}
test('changing either document or ACL while review is pending requires fresh approval', async () => {
  for (const change of [
    { markdown: 'edited published text' },
    { readers: ['approved', 'other'] },
  ]) {
    const { open, draft, read } = setup()
    assert.equal((await open().start('publish', draft.id, owner)).status, 'pending')
    Object.assign(draft, change)
    const result = await open().review('publish', owner, review)
    assert.equal(result.status, 'failed')
    assert.equal(result.retryable, false)
    assert.deepEqual(await read(), [])
  }
})
test('rejected documents remain hidden and a repeated approval cannot publish again', async () => {
  const { open, draft, read } = setup()
  await open().start('publish', draft.id, owner)
  await assert.rejects(open().review('publish', owner, { ...review, reviewer: owner }), {
    code: 'DENIED',
  })
  await open().review('publish', owner, { ...review, decision: 'reject' })
  assert.deepEqual(await read(), [])
  await open().start('publish-2', draft.id, owner)
  await open().review('publish-2', owner, review)
  const current = await open().result('publish-2', owner)
  await assert.rejects(open().review('publish-2', owner, review), { code: 'INVALID_INPUT' })
  assert.equal((await read())[0].revision, current.revision)
})
