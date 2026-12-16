// Disposable local PostgreSQL fixture only. Restore into a fresh database on the same cluster.
// Reuse the fixture logins so that pg_restore can restore all grants and RLS policies.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { Pool } from 'pg'
import {
  durableWorkflow, postgresCheckpointStore, postgresKnowledge,
} from '@yuhangwu97/dsh-app-sdk'
import { withDatabase } from '../test/integration/database.mjs'
import { installIndex } from './benchmark-knowledge.mjs'

const container = process.env.DSH_TEST_POSTGRES_CONTAINER
assert.match(container ?? '', /^[a-f0-9]{64}$/, 'Supply the full disposable container ID')
const port = execFileSync('docker', ['port', container, '5432/tcp'], { encoding: 'utf8' })
assert.equal(port.trim(), '127.0.0.1:' + process.env.DSH_TEST_POSTGRES_PORT)
const tenant = 'a'
const owner = { tenant, user: 'student' }
const document = { tenant, id: 'manual', revision: '1', readers: [owner.user] }
let issued = 0
function open(pool) {
  return durableWorkflow({
    name: 'issue', version: '1',
    store: postgresCheckpointStore({ tenant, pool }),
    authorize: ({ owner: p }) => p.tenant === tenant && p.user === owner.user,
  }).approval('review', (_, { reviewer }) => reviewer.user === 'teacher')
    .step('issue', amount => { issued++; return { amount } })
}

await withDatabase(async (db) => {
  const { pool, configs } = db
  await installIndex(db)
  const source = configs.a.read.database
  assert.match(source, /^dsh_test_[a-f0-9]{18}$/)
  const target = source + '_restored'
  const admin = new Pool({
    host: '127.0.0.1', port: configs.a.read.port, user: 'postgres', database: 'postgres',
    password: process.env.DSH_TEST_POSTGRES_PASSWORD, max: 1,
  })
  const readers = []
  const restored = (school, role) => {
    const connection = new Pool({ ...configs[school][role], database: target })
    readers.push(connection)
    return connection
  }
  let created = false
  try {
    for (const school of ['a', 'b']) {
      const kb = postgresKnowledge({
        tenant: school, reader: pool(school, 'read'), writer: pool(school, 'ingest'),
      })
      await kb.upsert({ ...document, tenant: school, markdown: 'delivery ' + school })
    }
    assert.equal((await open(pool('a', 'workflow')).start('one', 41, owner)).status, 'pending')
    const start = performance.now()
    const backup = execFileSync('docker', [
      'exec', container, 'pg_dump', '-U', 'postgres', '-Fc', '-d', source,
    ], { timeout: 60000, maxBuffer: 8 * 1024 * 1024 })
    const copied = performance.now()
    await admin.query('CREATE DATABASE ' + target)
    created = true
    execFileSync('docker', [
      'exec', '-i', container, 'pg_restore', '-U', 'postgres', '--exit-on-error', '-d', target,
    ], { timeout: 60000, input: backup })
    const loaded = performance.now()
    for (const school of ['a', 'b']) {
      const kb = postgresKnowledge({ tenant: school, reader: restored(school, 'read'), keywordIndex: true })
      const who = { ...owner, tenant: school }
      assert.deepEqual(await kb.search('delivery', who), [
        { id: 'manual#p1', revision: '1', text: 'delivery ' + school },
      ])
      assert.deepEqual(await kb.search('delivery', { ...who, user: 'guest' }), [])
    }
    const flow = open(restored('a', 'workflow'))
    assert.equal((await flow.status('one', owner)).status, 'pending')
    const review = { step: 'review', reviewer: { tenant, user: 'teacher' }, decision: 'approve' }
    await flow.review('one', owner, review)
    await assert.rejects(flow.review('one', owner, review), { code: 'INVALID_INPUT' })
    assert.deepEqual(await flow.result('one', owner), { amount: 41 })
    assert.equal(issued, 1)
    assert.equal((await open(pool('a', 'workflow')).status('one', owner)).status, 'pending')
    console.log(JSON.stringify({
      backupBytes: backup.length, dumpMs: Math.round(copied - start),
      restoreMs: Math.round(loaded - copied), tenants: 2, deniedReaders: 2,
      duplicateReviewRejected: true, issued, originalStillPending: true, indexed: true, passed: true,
    }))
  } finally {
    try {
      await Promise.all(readers.map(p => p.end()))
      if (created) await admin.query('DROP DATABASE ' + target)
    } finally {
      await admin.end()
    }
  }
})
