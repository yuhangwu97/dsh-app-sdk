import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createFileCapabilityPolicyStore,
  createMemoryCapabilityPolicyStore,
} from '../dist/capabilities/policy-store.js'
import {
  createPostgresCapabilityPolicyStore,
  postgresCapabilityPolicySchema,
} from '../dist/capabilities/postgres.js'
import { createCapabilityQuotas } from '../dist/capabilities/quota.js'
import {
  CAPABILITY_AUDIT_TYPES,
  createAuditJournalSink,
  createMemoryCapabilityAuditSink,
  createSafeCapabilityAuditSink,
  normalizeCapabilityAuditEvent,
} from '../dist/capabilities/audit.js'

const policy = (tool = 'evaluate_expression') => ({
  version: 1,
  tenants: { shop: { allow: [tool] } },
})
const revision = value => createHash('sha256').update(value).digest('hex')

test('file policy store round-trips, checks CAS and rejects stale, corrupt, oversized and symlink paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cap-policy-'))
  try {
    const file = join(dir, 'dsh.capabilities.json')
    const store = createFileCapabilityPolicyStore(file)
    assert.deepEqual(await store.read(), { policy: { version: 1 }, revision: null })
    const first = await store.write(policy(), null)
    assert.equal(first.policy.version, 1)
    assert.equal(first.revision, revision(await readFile(file, 'utf8')))
    assert.equal((await lstat(file)).mode & 0o777, 0o600)
    assert.deepEqual(await store.read(), first)

    const second = await store.write(policy('lookup_order'), first.revision)
    assert.notEqual(second.revision, first.revision)
    await assert.rejects(store.write(policy(), first.revision), { code: 'REVISION_CONFLICT' })
    await assert.rejects(store.write(policy(), null), { code: 'REVISION_CONFLICT' })
    assert.deepEqual(await store.read(), second)

    await writeFile(file, '{bad json')
    await assert.rejects(store.read(), { code: 'INVALID_INPUT' })
    await assert.rejects(store.write(policy(), second.revision), { code: 'REVISION_CONFLICT' })
    await writeFile(file, JSON.stringify({ version: 1, extra: 'x' }))
    await assert.rejects(store.read(), { code: 'INVALID_INPUT' })
    await writeFile(file, 'x'.repeat(256 * 1024 + 1))
    await assert.rejects(store.read(), { code: 'INVALID_INPUT' })

    const target = join(dir, 'target.json')
    await writeFile(target, JSON.stringify(policy()))
    const link = join(dir, 'link.json')
    await symlink(target, link)
    const linked = createFileCapabilityPolicyStore(link)
    await assert.rejects(linked.read(), { code: 'INVALID_INPUT' })
    await assert.rejects(linked.write(policy(), null), { code: 'INVALID_INPUT' })
    assert.throws(() => linked.write({ version: 2 }, null), { code: 'INVALID_INPUT' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('memory policy store enforces CAS and revision round-trips', async () => {
  const store = createMemoryCapabilityPolicyStore()
  assert.deepEqual(await store.read(), { policy: { version: 1 }, revision: null })
  const first = await store.write(policy(), null)
  assert.equal(first.revision, revision(JSON.stringify(first.policy)))
  await assert.rejects(store.write(policy('lookup_order'), null), { code: 'REVISION_CONFLICT' })
  const second = await store.write(policy('lookup_order'), first.revision)
  assert.deepEqual(await store.read(), second)
  await assert.rejects(store.write(policy(), first.revision), { code: 'REVISION_CONFLICT' })
})

function fakePool({ rows = [], failConnect = false, failQueryCode } = {}) {
  const state = new Map(rows.map(row => [row.id, { ...row }]))
  const calls = []
  const releases = []
  let connects = 0
  const pool = {
    async connect() {
      connects++
      if (failConnect) throw Error('unavailable')
      return {
        async query(sql, values) {
          calls.push([sql, values])
          if (failQueryCode !== undefined) {
            const error = Error('db')
            error.code = failQueryCode
            throw error
          }
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' ||
              sql.startsWith('SELECT set_config')) return { rows: [] }
          if (sql.startsWith('SELECT revision::text')) {
            const row = state.get(values[0])
            return { rows: row ? [{ revision: String(row.revision), policy: row.policy }] : [] }
          }
          if (sql.startsWith('INSERT INTO')) {
            const [id, json] = values
            if (state.has(id)) return { rows: [] }
            state.set(id, { revision: 1, policy: JSON.parse(json) })
            return { rows: [{ revision: '1', policy: JSON.parse(json) }] }
          }
          if (sql.startsWith('UPDATE ')) {
            const [id, expected, json] = values
            const row = state.get(id)
            if (!row || String(row.revision) !== expected) return { rows: [] }
            row.revision++
            row.policy = JSON.parse(json)
            return { rows: [{ revision: String(row.revision), policy: row.policy }] }
          }
          throw Error('unexpected sql ' + sql)
        },
        release(destroy) { releases.push(destroy) },
      }
    },
  }
  return { pool, calls, releases, state, connects: () => connects }
}

test('postgres policy store validates identifiers, SQL/params and CAS conflicts without leaking connections', async () => {
  assert.match(postgresCapabilityPolicySchema, /CREATE TABLE IF NOT EXISTS dsh_app\.capability_policy/)
  assert.match(postgresCapabilityPolicySchema, /revision bigint NOT NULL/)
  const db = fakePool()
  const store = createPostgresCapabilityPolicyStore(db.pool)
  assert.deepEqual(await store.read(), { policy: { version: 1 }, revision: null })
  assert.equal(db.releases.length, 1)

  const first = await store.write(policy(), null)
  assert.equal(first.revision, '1')
  assert.equal(db.releases.length, 2)
  const insert = db.calls.find(([sql]) => sql.startsWith('INSERT INTO'))
  assert.match(insert[0], /INSERT INTO dsh_app\.capability_policy \(id, revision, policy\)/)
  assert.deepEqual(insert[1].slice(0, 1), ['default'])
  assert.equal(insert[1].length, 2)
  assert.match(db.calls.find(([sql]) => sql.startsWith('SELECT revision::text'))[0], /WHERE id = \$1$/)

  await assert.rejects(store.write(policy('lookup_order'), null), { code: 'REVISION_CONFLICT' })
  await assert.rejects(store.write(policy('lookup_order'), '9'), { code: 'REVISION_CONFLICT' })
  const second = await store.write(policy('lookup_order'), '1')
  assert.equal(second.revision, '2')
  const update = db.calls.filter(([sql]) => sql.startsWith('UPDATE ')).at(-1)
  assert.match(update[0], /WHERE id = \$1 AND revision = \$2::bigint/)
  assert.deepEqual(update[1], ['default', '1', JSON.stringify(policy('lookup_order'))])
  assert.deepEqual(await store.read(), second)
  assert.equal(db.releases.length, db.connects())

  const beforeInvalid = db.connects()
  await assert.rejects(store.write({ version: 2 }, '2'), { code: 'INVALID_INPUT' })
  assert.equal(db.connects(), beforeInvalid, 'invalid policy does not open a connection')
  for (const schema of ['dsh-app', 'x;drop', '']) {
    assert.throws(() => createPostgresCapabilityPolicyStore(db.pool, { schema }), { code: 'INVALID_INPUT' })
  }
  assert.throws(() => createPostgresCapabilityPolicyStore(db.pool, { id: 'Bad' }), { code: 'INVALID_INPUT' })
  assert.throws(() => createPostgresCapabilityPolicyStore({}, {}), { code: 'INVALID_INPUT' })
  assert.ok(db.calls.filter(([sql]) => sql.startsWith('SELECT set_config')).length >= 2)
  assert.equal(db.calls.find(([sql]) => sql.startsWith('SELECT set_config'))[1][0], '5000ms')
})

test('postgres policy store fails closed on connection, query and malformed-row failures', async () => {
  const down = fakePool({ failConnect: true })
  await assert.rejects(createPostgresCapabilityPolicyStore(down.pool).read(), { code: 'RUNTIME_FAILED' })
  assert.equal(down.releases.length, 0)

  const broken = fakePool()
  broken.pool.connect = async () => ({
    async query() {
      const error = Error('db')
      error.code = '40001'
      throw error
    },
    release(destroy) { broken.releases.push(destroy) },
  })
  await assert.rejects(createPostgresCapabilityPolicyStore(broken.pool).write(policy(), null), {
    code: 'TENANT_BUSY',
  })
  assert.deepEqual(broken.releases, [true])

  for (const row of [
    { id: 'default', revision: '1', policy: { version: 2 } },
    { id: 'default', revision: 'bad', policy: policy() },
    { id: 'default', revision: '1', policy: { version: 1, extra: true } },
  ]) {
    const bad = fakePool({ rows: [row] })
    await assert.rejects(createPostgresCapabilityPolicyStore(bad.pool).read(), { code: 'RUNTIME_FAILED' })
    assert.equal(bad.releases.length, 1)
  }
})

test('capability quotas enforce per-tenant rate, concurrency, window reset, release and tenant isolation', () => {
  let time = 0
  const quotas = createCapabilityQuotas({ requestsPerMinute: 2, concurrency: 1, now: () => time })
  const releaseA = quotas.acquire('a')
  assert.throws(() => quotas.acquire('a'), { code: 'TENANT_BUSY' })
  const releaseB = quotas.acquire('b')
  assert.throws(() => quotas.acquire('b'), { code: 'TENANT_BUSY' })
  releaseA()
  releaseA()
  releaseB()
  const releaseA2 = quotas.acquire('a')
  assert.throws(() => quotas.acquire('a'), { code: 'TENANT_BUSY' })
  releaseA2()
  time = 60_000
  const releaseA3 = quotas.acquire('a')
  releaseA3()
  const rate = createCapabilityQuotas({ requestsPerMinute: 2, concurrency: 2 })
  rate.acquire('a')()
  rate.acquire('a')()
  assert.throws(() => rate.acquire('a'), { code: 'TENANT_BUSY' })
  assert.throws(() => quotas.acquire('bad\u0001tenant'), { code: 'INVALID_INPUT' })
  assert.throws(() => quotas.acquire('x'.repeat(129)), { code: 'INVALID_INPUT' })
})

test('capability quotas bound tenants and check cancellation and configuration', () => {
  const quotas = createCapabilityQuotas({ requestsPerMinute: 10, concurrency: 2, maxTenants: 2 })
  const releaseA = quotas.acquire('a')
  const releaseB = quotas.acquire('b')
  assert.throws(() => quotas.acquire('c'), { code: 'TENANT_BUSY' })
  releaseA()
  releaseB()
  const releaseC = quotas.acquire('c')
  releaseC()
  const aborted = new AbortController()
  aborted.abort()
  assert.throws(() => quotas.acquire('c', aborted.signal), { code: 'ABORTED' })
  for (const bad of [
    { requestsPerMinute: 0 }, { concurrency: 0 }, { maxTenants: 1.5 }, { now: 'x' },
  ]) assert.throws(() => createCapabilityQuotas(bad), { code: 'INVALID_INPUT' })
})

test('capability audit events are bounded, reject extra data, and sinks adapt structurally', async () => {
  assert.deepEqual(CAPABILITY_AUDIT_TYPES, [
    'capability.invoke', 'capability.deny', 'capability.error', 'capability.quota',
  ])
  const base = {
    type: 'capability.invoke', tenant: 'shop', user: 'lin', app: 'returns',
    tool: 'lookup_order', source: 'native', provider: 'native-web', version: '1.0.0',
    outcome: 'ok', durationMs: 12,
  }
  const normalized = normalizeCapabilityAuditEvent(base)
  assert.match(normalized.at, /^\d{4}-\d{2}-\d{2}T/)
  assert.deepEqual({ ...normalized, at: 'fixed' }, { ...base, at: 'fixed' })
  for (const bad of [
    { ...base, args: { secret: 'x' } }, { ...base, prompt: 'x' }, { ...base, tool: 'bad tool' },
    { ...base, tenant: '' }, { ...base, durationMs: -1 }, { ...base, outcome: 'other' },
    { ...base, code: 'bad' }, { ...base, at: 'not-a-date' }, { ...base, extra: true },
  ]) assert.throws(() => normalizeCapabilityAuditEvent(bad), { code: 'INVALID_INPUT' })

  const memory = createMemoryCapabilityAuditSink(2)
  memory({ ...base, tool: 'a' })
  memory({ ...base, type: 'capability.deny', outcome: 'denied', tool: 'b' })
  memory({ ...base, type: 'capability.quota', outcome: 'limited', tool: 'c' })
  assert.deepEqual(memory.events.map(event => event.tool), ['b', 'c'])
  assert.equal(memory.events.length, 2)

  const appended = []
  const journal = { async append(event) { appended.push(event) } }
  await createAuditJournalSink(journal)(base)
  assert.equal(appended.length, 1)
  assert.equal(appended[0].tool, 'lookup_order')

  const failure = new Error('journal down')
  const seen = []
  const safe = createSafeCapabilityAuditSink(async () => { throw failure }, error => seen.push(error))
  await safe(base)
  await safe({ ...base, args: { private: true } })
  assert.equal(seen.length, 2)
  assert.equal(seen[0], failure)
  assert.equal(seen[1].code, 'INVALID_INPUT')
  assert.throws(() => createSafeCapabilityAuditSink({}), { code: 'INVALID_INPUT' })
  assert.throws(() => createAuditJournalSink({}), { code: 'INVALID_INPUT' })
})
