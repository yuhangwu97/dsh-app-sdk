import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  AppError,
  createAgent,
  markdownKnowledge,
  memoryCheckpointStore,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  durableWorkflow,
} from '@yuhangwu97/dsh-app-sdk/orchestration'
import {
  syncKnowledge,
} from '@yuhangwu97/dsh-app-sdk/knowledge'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { calculator } from './plugins.mjs'

const key = z.string().regex(/\S/)
const draftSchema = z.strictObject({
  id: key,
  markdown: key,
  readers: z.array(key).min(1),
  expectedRevision: key.optional(),
})

// Keep the source in the host content system. Save only a reference and a
// digest at the approval gate. Changes to text, readers or version require a new review.
export function publicationFlow({ index, store, readDraft, authorize, canReview }) {
  async function proposal(id, owner) {
    const data = draftSchema.parse(await readDraft(id, owner))
    if (data.id !== id) throw new AppError('DENIED')
    const digest = createHash('sha256').update(JSON.stringify(data)).digest('hex')
    return {
      digest,
      request: {
        tenant: owner.tenant,
        source: 'policy-desk',
        changes: [{ op: 'upsert', ...data }],
      },
    }
  }
  return durableWorkflow({ name: 'policy-review', version: '1', store, authorize })
    .step(
      'preview',
      async (id, { principal, checkAccess }) => {
        const { digest, request } = await proposal(key.parse(id), principal)
        await checkAccess()
        const report = await syncKnowledge(index, { ...request, dryRun: true })
        return { id, digest, operation: report.results[0].status }
      },
      { idempotent: true },
    )
    .approval(
      'editor',
      (snapshot, review) =>
        review.reviewer.user !== review.owner.user &&
        review.reviewer.tenant === review.owner.tenant &&
        canReview(snapshot, review),
    )
    .step('publish', async ({ id, digest }, { principal, checkAccess }) => {
      const current = await proposal(id, principal)
      if (current.digest !== digest) throw new AppError('DENIED')
      await checkAccess()
      const { results } = await syncKnowledge(index, current.request)
      return results[0]
    })
}

if (import.meta.main) {
  const index = markdownKnowledge(),
    store = memoryCheckpointStore()
  const owner = { tenant: 'shop', user: 'writer' }
  const reviewer = { tenant: 'shop', user: 'editor' }
  const draft = {
    id: 'returns',
    markdown: 'Returns are accepted for 7 days after delivery.',
    readers: ['customer'],
  }
  const open = () =>
    publicationFlow({
      index,
      store,
      readDraft: () => draft,
      authorize: ({ owner: p }) => p.tenant === owner.tenant && p.user === owner.user,
      canReview: (_snapshot, { reviewer: p }) => p.user === reviewer.user,
    })
  const run = 'return-policy'
  const pending = await open().start(run, draft.id, owner)
  assert.equal(pending.status, 'pending')
  const customer = { tenant: 'shop', user: 'customer' }
  assert.deepEqual(await index.search('returns', customer), [])
  const published = await open().review(run, owner, {
    step: 'editor',
    reviewer,
    decision: 'approve',
  })
  assert.equal(published.status, 'completed')
  const { revision } = await open().result(run, owner)
  const gateway = createTenantGateway({
    authenticate: (s) => (s === 'customer-session' ? customer : null),
    tenants: [
      {
        tenant: 'shop',
        knowledge: index,
        agent: {
          model: {
            script: (req) => {
              if (!JSON.stringify(req.messages).includes(draft.markdown))
                throw Error('Missing policy')
              return JSON.stringify({ answer: '7 days', citations: [1] })
            },
          },
        },
      },
    ],
  })
  const answer = await gateway.ask('customer-session', 'returns', 'What is the return window?')
  assert.deepEqual(answer.citations, [{ id: 'returns#p1', revision }])
  // Only the reviewed fact and a synthetic elapsed time enter the calculation.
  const days = Number(/^(\d+) days$/.exec(answer.answer)?.[1])
  assert.equal(days, 7)
  const agent = createAgent({
    plugins: [calculator],
    model: {
      script: scripted(
        { tool: 'evaluate_expression', args: { expression: days + '-3' } },
        '4 days remaining',
      ),
    },
  })
  const result = await agent.run('Calculate the remaining return window.', customer)
  assert.deepEqual(result.executedTools, ['evaluate_expression'])
  console.log({
    before: pending.status,
    after: published.status,
    source: answer.citations[0].id,
    tools: result.executedTools,
  })
}
