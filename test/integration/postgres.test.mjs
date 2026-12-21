import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { withDatabase } from './database.mjs'
import { approvalCheckpoint } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { postgresCheckpointStore, postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const alice = { tenant: 'a', user: 'alice' }
const bob = { tenant: 'a', user: 'bob' }
const other = { tenant: 'b', user: 'alice' }
const doc = {
  tenant: 'a',
  id: 'manual',
  revision: '1',
  readers: ['alice'],
  markdown: '# 实验课程\n提交地点 A41。',
}

test('PostgreSQL adapter with pgvector and restricted application logins', async (t) => {
  await withDatabase(async ({ pool, configs, admin }) => {
    const reader = pool('a', 'read')
    const writer = pool('a', 'ingest')
    const options = { tenant: 'a', reader, writer }
    const kb = postgresKnowledge(options)
    const kb2 = postgresKnowledge({
      tenant: 'b',
      reader: pool('b', 'read'),
      writer: pool('b', 'ingest'),
    })
    await kb.upsert(doc)
    await kb2.upsert({ ...doc, tenant: 'b', markdown: '提交地点 B99。' })

    await t.test(
      'separate pools see persisted records and the same local IDs stay disjoint',
      async () => {
        const reopened = postgresKnowledge({ tenant: 'a', reader: pool('a', 'read') })
        const [a, b] = await Promise.all([
          reopened.search('提交地点', alice),
          kb2.search('提交地点', other),
        ])
        assert.deepEqual(a, [{ id: 'manual#p1', revision: '1', text: '实验课程\n提交地点 A41。' }])
        assert.deepEqual(b, [{ id: 'manual#p1', revision: '1', text: '提交地点 B99。' }])
        await assert.rejects(reopened.search('地点', other), { code: 'DENIED' })
        await assert.rejects(reopened.upsert(doc), { code: 'DENIED' })
        await assert.rejects(kb.remove('b', 'manual', '1'), { code: 'DENIED' })
      },
    )

    await t.test(
      'a reused connection loses its reader and raw SQL stays inside the login tenant',
      async () => {
        for (const who of [alice, bob, alice, bob]) {
          const rows = await kb.search('地点', who)
          assert.equal(rows.length, who.user === 'alice' ? 1 : 0)
          assert.deepEqual((await reader.query('SELECT body FROM dsh_app.passages')).rows, [])
        }
        const c = await reader.connect()
        try {
          await c.query('BEGIN')
          await c.query("SELECT set_config('dsh_app.reader','alice',true)")
          const result = await c.query('SELECT tenant,body FROM dsh_app.passages')
          assert.deepEqual(result.rows, [{ tenant: 'a', body: '实验课程\n提交地点 A41。' }])
        } finally {
          await c.query('ROLLBACK')
          c.release()
        }
        await assert.rejects(reader.query('DELETE FROM dsh_app.passages WHERE false'), { code: '42501' })
        assert.deepEqual(
          (await writer.query("SELECT body FROM dsh_app.passages WHERE tenant='b'")).rows,
          [],
        )
        await assert.rejects(
          writer.query(
            "INSERT INTO dsh_app.passages (tenant,document,ordinal,revision,body,terms) VALUES ('b','x',1,'1','test','{}')",
          ),
          { code: '42501' },
        )
      },
    )

    await t.test(
      'misconfigured cross-tenant, elevated and wrong-purpose pools are refused',
      async () => {
        for (const invalid of [admin, writer, pool('b', 'read')]) {
          await assert.rejects(
            postgresKnowledge({ ...options, reader: invalid }).search('地点', alice),
            { code: 'DENIED' },
          )
        }
        await assert.rejects(postgresKnowledge({ ...options, writer: reader }).upsert(doc), {
          code: 'DENIED',
        })
      },
    )

    await t.test(
      'wrong pools and stale writes never send private text to an embedding service',
      async () => {
        let calls = 0
        const embedding = {
          id: 'v1',
          dimensions: 2,
          minSimilarity: 0.8,
          async embed() {
            calls++
            return [1, 0]
          },
        }
        const wrong = postgresKnowledge({
          tenant: 'a',
          embedding,
          reader: pool('b', 'read'),
          writer: pool('b', 'ingest'),
        })
        await assert.rejects(wrong.upsert(doc), { code: 'DENIED' })
        await assert.rejects(wrong.search('private', alice), { code: 'DENIED' })
        await assert.rejects(
          postgresKnowledge({ ...options, embedding }).upsert({ ...doc, revision: '2' }, 'stale'),
          { code: 'INVALID_INPUT' },
        )
        assert.equal(calls, 0)
      },
    )

    await t.test('overlapping updates preserve ACL and exactly one revision wins', async () => {
      const second = postgresKnowledge({ ...options, writer: pool('a', 'ingest') })
      const results = await Promise.allSettled(
        [kb, second].map((store, i) =>
          store.upsert(
            { ...doc, readers: undefined, revision: String(i + 2), markdown: '地点 ' + i },
            '1',
          ),
        ),
      )
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
      assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'INVALID_INPUT')
      const [row] = await kb.search('地点', alice)
      assert.ok(['2', '3'].includes(row.revision))
      assert.deepEqual(await kb.search('地点', bob), [])
      await assert.rejects(kb.remove('a', 'manual', '1'), { code: 'INVALID_INPUT' })
      assert.equal(await kb.remove('a', 'manual', row.revision), true)
      assert.equal(await kb.remove('a', 'manual', row.revision), false)
      assert.equal((await kb2.search('地点', other)).length, 1)
    })

    await t.test('failure in a later passage rolls back the complete replacement', async () => {
      await kb.upsert(doc)
      await assert.rejects(
        kb.upsert({ ...doc, revision: '2', markdown: 'New\n\ninvalid\u0000body' }, '1'),
      )
      assert.equal((await kb.search('地点', alice))[0].revision, '1')
    })

    await t.test('hybrid ranking, ACL before reranking and embedding space separation', async () => {
      const embedding = {
        id: 'sample-v1',
        dimensions: 2,
        minSimilarity: 0.8,
        async embed(text) {
          if (text.includes('收据') || text.includes('发票')) return [1, 0]
          return [0, 1]
        },
      }
      const store = postgresKnowledge({ ...options, embedding })
      await store.upsert({ ...doc, id: 'billing', markdown: '办理发票的窗口在大厅。' })
      await store.upsert({ ...doc, id: 'private', readers: ['bob'], markdown: '收据保密。' })
      await store.upsert({ ...doc, id: 'counter', markdown: '大厅有服务台。' })
      const q = '收据'
      assert.deepEqual(
        (await store.search(q, alice)).map((r) => r.id),
        ['billing#p1'],
      )
      assert.deepEqual(await kb.search(q, alice), [])
      const otherSpace = postgresKnowledge({ ...options, embedding: { ...embedding, id: 'v2' } })
      assert.deepEqual(await otherSpace.search(q, alice), [])
      const rerank = postgresKnowledge({
        ...options,
        embedding,
        async rerank(_, candidates) {
          assert.equal(candidates.length, 2)
          assert.ok(candidates.every((r) => !r.text.includes('保密')))
          return candidates.map((r) => (r.id === 'counter#p1' ? 1 : 0))
        },
      })
      assert.equal((await rerank.search('收据 大厅', alice, 1))[0].id, 'counter#p1')
      await assert.rejects(
        postgresKnowledge({ ...options, embedding, rerank: async () => [NaN] }).search(q, alice),
        { code: 'INVALID_OUTPUT' },
      )
      await assert.rejects(
        postgresKnowledge({ ...options, embedding: { ...embedding, embed: async () => [0, 0] } }).search(
          q,
          alice,
        ),
        { code: 'INVALID_OUTPUT' },
      )
    })

    await t.test('revocation during an external rerank removes the passage', async () => {
      const store = postgresKnowledge({
        ...options,
        async rerank(_, rows) {
          await kb.upsert({ ...doc, readers: [], revision: '2' }, '1')
          return rows.map(() => 1)
        },
      })
      assert.deepEqual(await store.search('提交地点', alice), [])
    })

    await t.test('tenant gateway uses persisted sources and rechecks citations', async () => {
      let embeds = 0
      const source = postgresKnowledge({
        tenant: 'b',
        reader: pool('b', 'read'),
        embedding: {
          id: 'v1',
          dimensions: 2,
          minSimilarity: 0.8,
          async embed() {
            embeds++
            return [1, 0]
          },
        },
      })
      const gateway = createTenantGateway({
        authenticate: (s) => (s === 'session' ? other : null),
        tenants: [
          {
            tenant: 'b',
            knowledge: source,
            agent: { model: { script: scripted(JSON.stringify({ answer: 'B99', citations: [1] })) } },
          },
        ],
      })
      const result = await gateway.ask('session', '提交地点', '实验报告在哪里提交？')
      assert.equal(embeds, 1)
      assert.deepEqual(result, { answer: 'B99', citations: [{ id: 'manual#p1', revision: '1' }] })
    })

    await t.test(
      'approval persists across processes and only one process claims execution',
      async () => {
        const store = postgresCheckpointStore({ tenant: 'a', pool: pool('a', 'workflow') })
        const gate = approvalCheckpoint({
          name: 'review',
          version: 'v1',
          store,
          authorize: () => false,
          execute: () => null,
        })
        const owner = { tenant: 'a', user: 'owner' }
        await assert.rejects(gate.pause('other', { order: 1 }, other), { code: 'DENIED' })
        await gate.pause('order-42', { order: 42 }, owner)
        async function resume() {
          const p = spawn(process.execPath, [fileURLToPath(new URL('./resume.mjs', import.meta.url))], {
            stdio: ['pipe', 'pipe', 'inherit'],
            timeout: 15000,
          })
          let out = ''
          p.stdout.on('data', (chunk) => {
            out += chunk
          })
          p.stdin.end(JSON.stringify({ workflow: configs.a.workflow, read: configs.a.read }))
          const [code] = await once(p, 'close')
          assert.equal(code, 0)
          return out
        }
        const outputs = await Promise.all([resume(), resume()])
        assert.equal(outputs.join('').match(/executed/g)?.length, 1)
        assert.deepEqual(await gate.status('order-42', owner), { status: 'completed', output: 42 })
        assert.equal(await resume(), 'completed\n')
        assert.deepEqual(
          (await pool('b', 'workflow').query('SELECT value FROM dsh_app.checkpoints')).rows,
          [],
        )
      },
    )
  })
})
