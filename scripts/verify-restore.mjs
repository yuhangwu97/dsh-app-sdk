// Disposable local PostgreSQL fixture only. Use --independent for a separate cluster.
// Recreate role names with fresh passwords on the destination before restoring grants.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { Pool } from 'pg'
import { createSyncBatches } from '@yuhangwu97/dsh-app-sdk/knowledge'
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { postgresCheckpointStore, postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from '../test/integration/database.mjs'
import { installIndex } from './benchmark-knowledge.mjs'

const independent = process.argv[2] === '--independent'
assert(process.argv.length === (independent ? 3 : 2), 'Only --independent is supported')
function endpoint(prefix) {
  const container = process.env[prefix + '_CONTAINER']
  const password = process.env[prefix + '_PASSWORD']
  const port = Number(process.env[prefix + '_PORT'])
  assert.match(container ?? '', /^[a-f0-9]{64}$/, 'Supply the full disposable container ID')
  assert(password && Number.isInteger(port) && port > 0 && port <= 65535)
  const binding = execFileSync('docker', ['port', container, '5432/tcp'], { encoding: 'utf8' })
  assert.equal(binding.trim(), '127.0.0.1:' + port)
  return { container, port, password }
}
const sourceHost = endpoint('DSH_TEST_POSTGRES')
const destination = independent ? endpoint('DSH_TEST_RESTORE') : sourceHost
if (independent) {
  assert.notEqual(destination.container, sourceHost.container)
  assert.notEqual(destination.port, sourceHost.port)
}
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
    host: '127.0.0.1', port: destination.port, user: 'postgres', database: 'postgres',
    password: destination.password, max: 1,
  })
  const roles = new Map()
  const readers = []
  const restored = (school, role) => {
    const original = configs[school][role]
    const password = independent ? roles.get(original.user) : original.password
    assert(password)
    const connection = new Pool({ ...original, port: destination.port, password, database: target })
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
    // Lose a receipt after the first commit. A restored batch must not replay that write.
    const changes = ['first', 'second'].map(id => ({ op: 'upsert', id, markdown: 'lesson ' + id }))
    const batch = (connect, interrupt) => {
      const index = postgresKnowledge({
        tenant, reader: connect('a', 'read'), writer: connect('a', 'ingest'), keywordIndex: true,
      })
      const upsert = index.upsert
      index.upsert = async (doc, ...args) => {
        assert.equal(doc.id, interrupt ? 'first' : 'second')
        await upsert(doc, ...args)
        if (interrupt) throw Error('lost acknowledgement')
      }
      return createSyncBatches({
        tenant, index, source: 'weekly', readers: [owner.user], authorize: () => true,
        store: postgresCheckpointStore({ tenant, pool: connect('a', 'workflow') }),
      })
    }
    const originalBatch = batch(pool, true)
    await assert.rejects(originalBatch.apply('week', changes, owner), /lost acknowledgement/)
    const start = performance.now()
    const backup = execFileSync('docker', [
      'exec', sourceHost.container, 'pg_dump', '-U', 'postgres', '-Fc', '-d', source,
    ], { timeout: 60000, maxBuffer: 8 * 1024 * 1024 })
    const copied = performance.now()
    if (independent) {
      const cluster = async p => (await p.query('SELECT system_identifier FROM pg_control_system()')).rows[0]
      assert.notDeepEqual(await cluster(db.admin), await cluster(admin))
      for (const school of Object.values(configs)) {
        for (const { user } of Object.values(school)) {
          assert.match(user, /^dsh_test_[a-f0-9]{18}_[ab]_(read|ingest|workflow)$/)
          const password = randomBytes(24).toString('hex')
          await admin.query(`CREATE ROLE ${user} LOGIN PASSWORD '${password}'`)
          roles.set(user, password)
        }
      }
    }
    await admin.query('CREATE DATABASE ' + target)
    created = true
    execFileSync('docker', [
      'exec', '-i', destination.container, 'pg_restore', '-U', 'postgres', '--exit-on-error', '-d', target,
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
    const recovered = batch(restored, false)
    assert.equal((await recovered.status('week', owner)).status, 'running')
    await recovered.reconcile('week', changes, owner)
    const done = await recovered.apply('week', changes, owner)
    assert.equal(done.status, 'completed')
    assert.deepEqual(done.completed.map(item => item.status), ['verified', 'created'])
    const kb = postgresKnowledge({ tenant, reader: restored('a', 'read'), keywordIndex: true })
    assert.equal((await kb.search('second', owner))[0].revision, done.completed[1].revision)
    assert.equal((await originalBatch.status('week', owner)).status, 'running')
    const flow = open(restored('a', 'workflow'))
    assert.equal((await flow.status('one', owner)).status, 'pending')
    const review = { step: 'review', reviewer: { tenant, user: 'teacher' }, decision: 'approve' }
    await flow.review('one', owner, review)
    await assert.rejects(flow.review('one', owner, review), { code: 'INVALID_INPUT' })
    assert.deepEqual(await flow.result('one', owner), { amount: 41 })
    assert.equal(issued, 1)
    assert.equal((await open(pool('a', 'workflow')).status('one', owner)).status, 'pending')
    console.log(JSON.stringify({
      independent, newLogins: roles.size, recoveredBatch: ['verified', 'created'],
      backupBytes: backup.length, dumpMs: Math.round(copied - start),
      restoreMs: Math.round(loaded - copied), tenants: 2, deniedReaders: 2,
      duplicateReviewRejected: true, issued, originalStillPending: true, indexed: true, passed: true,
    }))
  } finally {
    try {
      await Promise.all(readers.map(p => p.end()))
      if (created) await admin.query('DROP DATABASE ' + target)
      for (const role of roles.keys()) await admin.query('DROP ROLE ' + role)
    } finally {
      await admin.end()
    }
  }
})
