import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createPostgresCapabilityQuotas,
  postgresCapabilityQuotaSchema,
} from '../dist/capabilities/quota-postgres.js'

function fakePool({ failConnect = false, queryError } = {}) {
  const windows = new Map()
  const active = new Map()
  const calls = []
  const releases = []
  let connects = 0
  const pool = {
    async connect() {
      connects++
      if (failConnect) throw Error('db unavailable')
      return {
        async query(sql, values = []) {
          calls.push([sql, values])
          if (queryError !== undefined) {
            const error = Error('db')
            error.code = typeof queryError === 'function' ? queryError(sql, values) : queryError.code
            throw error
          }
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' ||
              sql.startsWith('SELECT set_config')) return { rows: [] }
          if (sql.startsWith('DELETE FROM') && sql.includes('capability_quota_active WHERE tenant')) {
            const [tenant, at] = values
            for (const [id, row] of active)
              if (row.tenant === tenant && row.expires_at <= at) active.delete(id)
            return { rows: [] }
          }
          if (sql.startsWith('DELETE FROM') && sql.includes('WHERE id = $1')) {
            active.delete(values[0])
            return { rows: [] }
          }
          if (sql.startsWith('SELECT count(*)')) {
            const [tenant, at] = values
            let count = 0
            for (const row of active.values())
              if (row.tenant === tenant && row.expires_at > at) count++
            return { rows: [{ active: count }] }
          }
          if (sql.startsWith('INSERT INTO') && sql.includes('capability_quota_active')) {
            const [id, tenant, expires_at] = values
            active.set(id, { tenant, expires_at })
            return { rows: [] }
          }
          if (sql.startsWith('INSERT INTO') && sql.includes('capability_quota_window')) {
            const [tenant, window, limit] = values
            const rows = windows.get(tenant) ?? new Map()
            windows.set(tenant, rows)
            const current = rows.get(window) ?? 0
            if (current >= limit) return { rows: [] }
            rows.set(window, current + 1)
            return { rows: [{ count: current + 1 }] }
          }
          throw Error('unexpected sql ' + sql)
        },
        release(destroy) { releases.push(destroy) },
      }
    },
  }
  return { pool, calls, releases, windows, active, connects: () => connects }
}

test('shared quota schema defines both tables and validates identifiers and configuration', () => {
  assert.match(postgresCapabilityQuotaSchema, /CREATE TABLE IF NOT EXISTS dsh_app\.capability_quota_window/)
  assert.match(postgresCapabilityQuotaSchema, /PRIMARY KEY \(tenant, window_start\)/)
  assert.match(postgresCapabilityQuotaSchema, /CREATE TABLE IF NOT EXISTS dsh_app\.capability_quota_active/)
  assert.match(postgresCapabilityQuotaSchema, /CREATE INDEX IF NOT EXISTS capability_quota_active_tenant_expires/)
  const db = fakePool()
  for (const schema of ['dsh-app', 'x;drop', '']) {
    assert.throws(() => createPostgresCapabilityQuotas(db.pool, { schema }), { code: 'INVALID_INPUT' })
  }
  for (const options of [
    { requestsPerMinute: 0 }, { concurrency: 0 }, { leaseMs: 999 }, { leaseMs: 600_001 },
    { maxTenants: 1.5 }, { now: 'x' }, { lockTimeoutMs: 0 },
  ]) assert.throws(() => createPostgresCapabilityQuotas(db.pool, options), { code: 'INVALID_INPUT' })
  assert.throws(() => createPostgresCapabilityQuotas({}, {}), { code: 'INVALID_INPUT' })
})

test('shared quota enforces the fixed 60s window per tenant and does not count rejected attempts', async () => {
  let time = 0
  const db = fakePool()
  const quotas = createPostgresCapabilityQuotas(db.pool, {
    requestsPerMinute: 2, concurrency: 10, now: () => time,
  })
  const first = await quotas.acquire('a')
  const second = await quotas.acquire('a')
  await first()
  await second()
  await assert.rejects(quotas.acquire('a'), { code: 'TENANT_BUSY' })
  assert.equal(db.windows.get('a').get(0), 2)
  assert.equal(db.calls.filter(([sql]) => sql === 'ROLLBACK').length, 1)
  time = 60_000
  const third = await quotas.acquire('a')
  await third()
  assert.equal(db.windows.get('a').get(1), 1)
  await assert.rejects(quotas.acquire('a', AbortSignal.abort()), { code: 'ABORTED' })
  assert.equal(db.releases.length, db.connects())
})

test('shared quota leases enforce concurrency, release idempotently and recover from expired leases', async () => {
  let time = 0
  const db = fakePool()
  const quotas = createPostgresCapabilityQuotas(db.pool, {
    requestsPerMinute: 100, concurrency: 1, leaseMs: 1000, now: () => time,
  })
  const first = await quotas.acquire('a')
  assert.equal(db.active.size, 1)
  await assert.rejects(quotas.acquire('a'), { code: 'TENANT_BUSY' })
  await first()
  assert.equal(db.active.size, 0)
  await first()
  assert.equal(db.active.size, 0, 'release is idempotent')
  const second = await quotas.acquire('a')
  await second()
  const third = await quotas.acquire('a')
  time = 1000
  const fourth = await quotas.acquire('a')
  assert.equal(db.active.size, 1, 'expired lease is cleaned on the next acquire')
  await fourth()
  const other = await quotas.acquire('b')
  await other()
  assert.equal(db.releases.length, db.connects())
})

test('shared quota release never throws when the database fails and the lease can expire by TTL', async () => {
  let time = 0
  const db = fakePool()
  const quotas = createPostgresCapabilityQuotas(db.pool, {
    requestsPerMinute: 100, concurrency: 1, leaseMs: 1000, now: () => time,
  })
  const release = await quotas.acquire('a')
  const original = db.pool.connect
  db.pool.connect = async () => { throw Error('release unavailable') }
  await release()
  await release()
  assert.equal(db.active.size, 1, 'lease remains until TTL after failed release')
  db.pool.connect = original
  time = 1000
  const second = await quotas.acquire('a')
  assert.equal(db.active.size, 1, 'expired lease is cleaned by the next acquire')
  await second()
  assert.equal(db.releases.length, db.connects())
})

test('shared quota fails closed on database errors and maps serialization failures to TENANT_BUSY', async () => {
  const down = fakePool({ failConnect: true })
  await assert.rejects(
    createPostgresCapabilityQuotas(down.pool).acquire('a'),
    { code: 'RUNTIME_FAILED' },
  )
  assert.equal(down.releases.length, 0)

  for (const code of ['40001', '40P01', '55P03']) {
    const db = fakePool({ queryError: { code } })
    await assert.rejects(createPostgresCapabilityQuotas(db.pool).acquire('a'), { code: 'TENANT_BUSY' })
    assert.ok(db.releases.length > 0)
    assert.ok(db.releases.every(value => value === true), 'query errors destroy the connection')
  }
  const broken = fakePool({ queryError: { code: '08006' } })
  await assert.rejects(createPostgresCapabilityQuotas(broken.pool).acquire('a'), { code: 'RUNTIME_FAILED' })
  assert.deepEqual(broken.releases, [true])
})

test('shared quota validates tenant and signal before any database work', async () => {
  const db = fakePool()
  const quotas = createPostgresCapabilityQuotas(db.pool)
  await assert.rejects(quotas.acquire('bad\u0001tenant'), { code: 'INVALID_INPUT' })
  await assert.rejects(quotas.acquire('x'.repeat(129)), { code: 'INVALID_INPUT' })
  await assert.rejects(quotas.acquire('a', { aborted: true }), { code: 'INVALID_INPUT' })
  await assert.rejects(quotas.acquire('a', AbortSignal.abort()), { code: 'ABORTED' })
  assert.equal(db.connects(), 0)
  assert.equal(db.releases.length, 0)
})
