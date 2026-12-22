// Exercise an approved update and permission withdrawal with two isolated host policies.
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import {
  markdownKnowledge,
  memoryCheckpointStore,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  syncKnowledge,
} from '@yuhangwu97/dsh-app-sdk/knowledge'
import { postgresKnowledge, postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { publicationFlow } from '../../examples/policy-review.mjs'

const { DSH_APP_BASE_URL: baseURL, DSH_APP_MODEL: name } = process.env
if (!name || !baseURL || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname))
  throw Error('Set a loopback DSH_APP_BASE_URL and DSH_APP_MODEL')

async function testReview(pool) {
  const shared = markdownKnowledge(),
    checkpoints = memoryCheckpointStore()
  const codes = { a: 'A' + randomInt(1000, 5000), b: 'B' + randomInt(5000, 9999) }
  const sessions = new Map()
  const policies = []
  for (const tenant of ['a', 'b']) {
    const owner = { tenant, user: 'author' },
      reviewer = { tenant, user: 'editor' }
    const reader = { tenant, user: 'lin' }
    sessions.set(tenant, reader)
    const index = pool
      ? postgresKnowledge({ tenant, reader: pool(tenant, 'read'), writer: pool(tenant, 'ingest') })
      : shared
    const id = 'course'
    const before = 'X0000'
    const initial = {
      op: 'upsert',
      id,
      markdown: '实验报告的提交地点是 ' + before + ' 教室。',
      readers: ['lin'],
    }
    const {
      results: [{ revision }],
    } = await syncKnowledge(index, { tenant, source: 'policy-desk', changes: [initial] })
    const draft = {
      id,
      markdown: '实验报告的提交地点是 ' + codes[tenant] + ' 教室。',
      readers: ['lin'],
      expectedRevision: revision,
    }
    const open = () =>
      publicationFlow({
        index,
        store: pool
          ? postgresCheckpointStore({ tenant, pool: pool(tenant, 'workflow') })
          : checkpoints,
        readDraft: () => draft,
        authorize: ({ owner: p }) => p.tenant === tenant && p.user === owner.user,
        canReview: (_snapshot, { reviewer: p }) => p.tenant === tenant && p.user === reviewer.user,
      })
    const pending = await open().start('revise', id, owner)
    assert.equal(pending.status, 'pending')
    const [visible] = await index.search('提交地点', reader)
    assert.ok(visible.text.includes(before))
    const vote = { step: 'editor', reviewer, decision: 'approve' }
    await assert.rejects(open().review('revise', owner, { ...vote, reviewer: owner }), {
      code: 'DENIED',
    })
    assert.equal((await open().review('revise', owner, vote)).status, 'completed')
    const published = await open().result('revise', owner)
    assert.equal(published.status, 'updated')
    assert.notEqual(published.revision, revision)
    await assert.rejects(open().review('revise', owner, vote), { code: 'INVALID_INPUT' })
    const knowledge = pool ? postgresKnowledge({ tenant, reader: pool(tenant, 'read') }) : shared
    policies.push({ tenant, index, knowledge, published, draft })
  }
  const gateway = createTenantGateway({
    authenticate: (session) => sessions.get(session) ?? null,
    tenants: policies.map(({ tenant, knowledge }) => ({
      tenant,
      knowledge,
      agent: {
        model: { protocol: 'openai', baseURL, name },
        maxTokens: 512,
        maxModelCalls: 2,
        timeoutMs: 90000,
      },
    })),
  })
  for (const { tenant, index, published, draft } of policies) {
    const ask = () =>
      gateway.ask(tenant, '实验报告 提交地点', '实验报告的提交地点是哪个教室？请回答完整编号。')
    const result = await ask()
    assert.deepEqual(result.citations, [{ id: 'course#p1', revision: published.revision }])
    assert.ok(result.answer.includes(codes[tenant]))
    assert.ok(
      !result.answer.includes('X0000') &&
        !result.answer.includes(codes[tenant === 'a' ? 'b' : 'a']),
    )
    const updates = await syncKnowledge(index, {
      tenant,
      source: 'policy-desk',
      changes: [
        { op: 'upsert', ...draft, expectedRevision: published.revision, readers: ['teacher'] },
      ],
    })
    assert.equal(updates.updated, 1)
    await assert.rejects(ask(), { code: 'INSUFFICIENT_EVIDENCE' })
    console.log(
      'PASS',
      pool ? 'postgres' : 'memory',
      tenant,
      'preview, review, new revision, live citation, ACL withdrawal',
    )
  }
}
if (process.argv.includes('--postgres')) {
  const { withDatabase } = await import('./database.mjs')
  await withDatabase(({ pool }) => testReview(pool))
} else await testReview()
