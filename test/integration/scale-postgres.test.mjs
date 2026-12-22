import test from 'node:test'
import assert from 'node:assert/strict'
import { postgresKnowledge, postgresKeywordIndex } from '@yuhangwu97/dsh-app-sdk/postgres'
import { installIndex } from '../../scripts/benchmark-knowledge.mjs'
import { withDatabase } from './database.mjs'

test('keyword index backfills visible rows and follows commits, rollback, ACLs and deletes', async () => {
  await withDatabase(async (db) => {
    const { pool, admin } = db
    const reader = pool('a', 'read')
    const writer = pool('a', 'ingest')
    const opts = { tenant: 'a', reader, writer }
    const alice = { tenant: 'a', user: 'alice' }
    const bob = { tenant: 'a', user: 'bob' }
    const scan = postgresKnowledge(opts)
    const index = postgresKnowledge({ ...opts, keywordIndex: true })
    const other = postgresKnowledge({
      tenant: 'b',
      reader: pool('b', 'read'),
      writer: pool('b', 'ingest'),
    })
    const doc = { tenant: 'a', id: 'manual', revision: 'a1', markdown: '补办证件\n\n证件补办窗口' }
    await scan.upsert(doc)
    await scan.upsert({ ...doc, id: 'private', readers: ['bob'], markdown: '补办证件 restricted' })
    await other.upsert({ ...doc, tenant: 'b', revision: 'b1', markdown: '补办证件 other' })
    const before = await scan.search('证件补办', alice)
    assert.deepEqual(before.map((row) => row.id), ['manual#p2', 'manual#p1'])
    await installIndex(db)
    assert.deepEqual(await index.search('证件补办', alice), before)
    assert.deepEqual(await index.search('restricted other', alice), [])
    assert.equal((await index.search('restricted', bob))[0].id, 'private#p1')
    await assert.rejects(index.search('补办', { tenant: 'b', user: 'alice' }), { code: 'DENIED' })
    // Direct reads of the auxiliary data must obey the same scope as the original passages.
    assert.equal((await reader.query('SELECT * FROM dsh_app.passage_terms')).rowCount, 0)
    const conn = await reader.connect()
    try {
      await conn.query('BEGIN READ ONLY')
      await conn.query("SELECT set_config('dsh_app.reader','alice',true)")
      assert.deepEqual(
        (await conn.query('SELECT DISTINCT tenant,document FROM dsh_app.passage_terms')).rows,
        [{ tenant: 'a', document: 'manual' }],
      )
    } finally {
      await conn.query('ROLLBACK')
      conn.release()
    }
    // A repeat migration is refused. Rolling it back leaves the original index usable.
    const c = await admin.connect()
    try {
      await c.query('BEGIN')
      await assert.rejects(c.query(postgresKeywordIndex), { code: '42P07' })
    } finally {
      await c.query('ROLLBACK')
      c.release()
    }
    const updated = { ...doc, revision: 'a2', readers: ['bob'], markdown: 'replacement' }
    await assert.rejects(
      index.upsert(updated, 'a1', async () => {
        throw Error('cancelled')
      }),
      /cancelled/,
    )
    assert.deepEqual(await index.search('证件补办', alice), before)
    await index.upsert(updated, 'a1')
    assert.deepEqual(await index.search('replacement', alice), [])
    assert.equal((await index.search('replacement', bob))[0].revision, 'a2')
    assert.deepEqual(await index.search('证件', alice), [])
    // Simulate a hash collision. The exact token check must reject a false match.
    await admin.query(`INSERT INTO dsh_app.passage_terms (tenant, document, ordinal, term_hash)
      VALUES ('a', 'manual', 1, md5('unrelated')::uuid)`)
    assert.deepEqual(await index.search('unrelated', bob), [])
    assert.equal(await index.remove('a', 'manual', 'a2'), true)
    const remaining = await writer.query("SELECT * FROM dsh_app.passage_terms WHERE document='manual'")
    assert.equal(remaining.rowCount, 0)
    const long = 'x'.repeat(9000)
    await scan.upsert({ ...doc, revision: 'a3', markdown: long })
    assert.equal((await index.search(long, alice))[0].revision, 'a3')
  })
})

test('keyword acceleration does not truncate semantic-only hits or change fusion order', async () => {
  await withDatabase(async (db) => {
    await installIndex(db)
    const opts = {
      tenant: 'a',
      reader: db.pool('a', 'read'),
      writer: db.pool('a', 'ingest'),
      embedding: {
        id: 'test-v1',
        dimensions: 2,
        minSimilarity: 0.9,
        async embed(text) {
          return text.includes('literal') ? [0, 1] : [1, 0]
        },
      },
    }
    const plain = postgresKnowledge(opts)
    const indexed = postgresKnowledge({ ...opts, keywordIndex: true })
    for (const [id, markdown, readers] of [
      ['semantic', '不同用词'],
      ['lexical', '退款 literal'],
      ['both', '退款'],
      ['restricted', '退款', ['teacher']],
    ]) {
      await plain.upsert({ tenant: 'a', id, markdown, revision: '1', readers })
    }
    const principal = { tenant: 'a', user: 'student' }
    const results = await indexed.search('退款', principal)
    assert.deepEqual(results, await plain.search('退款', principal))
    assert.equal(results[0].id, 'both#p1')
    assert.deepEqual(results.map((r) => r.id).sort(), ['both#p1', 'lexical#p1', 'semantic#p1'])
  })
})

test('common terms fall back to full ranking and do not cut off the best passage', async () => {
  await withDatabase(async (db) => {
    await installIndex(db)
    const opts = { tenant: 'a', reader: db.pool('a', 'read'), writer: db.pool('a', 'ingest') }
    const scan = postgresKnowledge(opts)
    const index = postgresKnowledge({ ...opts, keywordIndex: true })
    await opts.writer.query(`
      INSERT INTO dsh_app.passages (tenant,document,ordinal,revision,body,terms)
      SELECT 'a','d',n,'1','common',ARRAY['common'] FROM generate_series(1,150) n
    `)
    await scan.upsert({ tenant: 'a', id: 'z', revision: '1', markdown: 'common exact' })
    const who = { tenant: 'a', user: 'student' }
    const rows = await index.search('common exact', who)
    assert.deepEqual(rows, await scan.search('common exact', who))
    assert.deepEqual(rows.map((p) => p.id), ['z#p1', 'd#p1', 'd#p2', 'd#p3', 'd#p4'])
  })
})
