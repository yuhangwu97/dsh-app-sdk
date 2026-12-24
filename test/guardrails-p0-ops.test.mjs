import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  GuardrailError,
  argsFingerprint,
  createAuditExporter,
  createElasticBulkAdapter,
  createMemoryReceiptStore,
  createPostgresReceiptStore,
  createReconcileWorker,
  createSplunkHecAdapter,
  createTeamsWebhookAdapter,
  createWriteGuardrail,
  postgresReceiptStoreSchema,
  sanitizeAuditEvent,
} from '../guardrails/dist/index.js'

const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const iso = ms => new Date(ms).toISOString()
const receiptKey = (tenant, tool, businessKey) =>
  createHash('sha256').update(JSON.stringify([tenant, tool, businessKey])).digest('hex')

function rejectsWith(promise, code, message) {
  return assert.rejects(promise, error => {
    assert.ok(error instanceof GuardrailError, 'expected GuardrailError, got ' + String(error))
    assert.equal(error.code, code)
    if (message) assert.match(error.message, message)
    return true
  })
}

function makeKernel(overrides = {}) {
  let executions = 0
  let reconcileResult = null
  const tool = {
    name: 'orders.refund',
    authorize: () => true,
    approval: { idempotencyKey: args => 'order:' + args.orderId },
    async execute(args) {
      executions++
      return 'done:' + args.orderId
    },
    async reconcile() { return reconcileResult },
  }
  const guardrail = createWriteGuardrail({ tools: [tool], ...overrides })
  return { guardrail, tool, executions: () => executions, setReconcile: value => { reconcileResult = value } }
}

async function seedReceipt(store, key, tenant = 'shop', status = 'pending') {
  const now = new Date().toISOString()
  return store.compareAndSwap(key, null, {
    key, tool: 'orders.refund', tenant, user: 'lin', status, output: null,
    createdAt: now, updatedAt: now, revision: 0,
  })
}

test('kernel binds argsHash: same key + different args fails INVALID_INPUT before execute; same args replay stays idempotent', async () => {
  const store = createMemoryReceiptStore()
  const { guardrail, executions } = makeKernel({ receiptStore: store })
  const argsA = { orderId: 'A42', amount: 30, secret: 's3cret-value', nested: { b: 2, a: 1 } }
  const argsB = { orderId: 'A42', amount: 30, secret: 's3cret-value', nested: { b: 2, a: 99 } }
  const argsReordered = { nested: { a: 1, b: 2 }, secret: 's3cret-value', amount: 30, orderId: 'A42' }
  const pending = await guardrail.call(owner, 'orders.refund', argsA)
  assert.equal(pending.status, 'pending_approval')
  await rejectsWith(
    guardrail.call(owner, 'orders.refund', argsB),
    'INVALID_INPUT', /Idempotency key reuse with different arguments/,
  )
  assert.equal(guardrail.approvals()[0].status, 'pending', 'mismatched args must not overwrite the pending approval')
  const approved = await guardrail.decide(manager, pending.requestId, 'approve')
  assert.equal(approved.status, 'completed')
  assert.equal(executions(), 1)
  assert.match(approved.receipt.argsHash, /^[a-f0-9]{64}$/)
  assert.equal(approved.receipt.argsHash, argsFingerprint(argsA))
  assert.equal(approved.receipt.argsHash, argsFingerprint(argsReordered))
  assert.notEqual(approved.receipt.argsHash, argsFingerprint(argsB))
  assert.equal(JSON.stringify(approved.receipt).includes('s3cret-value'), false, 'raw args are not stored in a receipt')
  assert.equal(approved.receipt.requestId, pending.requestId)

  const replay = await guardrail.call(owner, 'orders.refund', argsReordered)
  assert.equal(replay.status, 'completed')
  assert.equal(replay.idempotent, true)
  assert.equal(replay.receipt.revision, approved.receipt.revision)
  assert.equal(executions(), 1)
  await rejectsWith(guardrail.call(owner, 'orders.refund', argsB), 'INVALID_INPUT', /different arguments/)
  assert.equal(executions(), 1, 'a mismatched replay never executes')
  const stored = await store.read(approved.receipt.key)
  assert.equal(stored.argsHash, approved.receipt.argsHash, 'a mismatched replay never overwrites the receipt')
  assert.ok(guardrail.auditEvents().some(event => event.type === 'deny' && event.code === 'INVALID_INPUT'))
})

test('kernel argsHash compatibility: legacy receipts without a hash still replay; argsFingerprint is canonical and bounded', async () => {
  const store = createMemoryReceiptStore()
  const { guardrail, executions } = makeKernel({ receiptStore: store })
  const now = new Date().toISOString()
  const key = receiptKey('shop', 'orders.refund', 'order:A9')
  const legacy = await store.compareAndSwap(key, null, {
    key, tool: 'orders.refund', tenant: 'shop', user: 'lin', status: 'completed', output: 'legacy-ok',
    createdAt: now, updatedAt: now, revision: 0,
  })
  assert.equal(legacy.argsHash, undefined)
  const replay = await guardrail.call(owner, 'orders.refund', { orderId: 'A9', note: 'different' })
  assert.equal(replay.status, 'completed')
  assert.equal(replay.idempotent, true)
  assert.equal(replay.output, 'legacy-ok')
  assert.equal(executions(), 0)

  assert.equal(argsFingerprint({ a: 1, b: { c: 2, d: [3, 4] } }), argsFingerprint({ b: { d: [3, 4], c: 2 }, a: 1 }))
  assert.notEqual(argsFingerprint({ a: 1, b: [1, 2] }), argsFingerprint({ a: 1, b: [2, 1] }))
  assert.equal(argsFingerprint({ a: 1 }).length, 64)
  assert.equal(argsFingerprint({ orderId: 'A1', token: 'secret' }), argsFingerprint({ orderId: 'A1' }), 'secret-like fields are not business identity')
  assert.throws(() => argsFingerprint('not-an-object'), error => error.code === 'INVALID_INPUT')
  assert.throws(() => argsFingerprint({ a: 'x'.repeat(9 * 1024) }), error => error.code === 'INVALID_INPUT')
})

function fakePostgres() {
  const rows = new Map()
  const calls = []
  const releases = []
  let connects = 0
  let failConnect = false
  let queryError = null
  const rowOut = row => ({ ...row })
  const pool = {
    async connect() {
      if (failConnect) throw new Error('db unavailable')
      connects++
      return {
        async query(sql, values = []) {
          calls.push([sql, values])
          if (queryError) {
            const error = new Error('db')
            error.code = typeof queryError === 'function' ? queryError(sql, values) : queryError
            throw error
          }
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith('SELECT set_config')) return { rows: [] }
          if (sql.startsWith('SELECT ') && sql.includes('WHERE key = $1')) {
            const row = rows.get(values[0])
            return { rows: row ? [rowOut(row)] : [] }
          }
          if (sql.startsWith('INSERT INTO')) {
            const [key, tenant, tool, user, status, output, argsHash, requestId, created, updated] = values
            if (rows.has(key)) return { rows: [] }
            const row = {
              key, tenant, tool, user, status, output: output === null ? null : JSON.parse(output),
              args_hash: argsHash, request_id: requestId, revision: '1', created_at: String(created), updated_at: String(updated),
            }
            rows.set(key, row)
            return { rows: [rowOut(row)] }
          }
          if (sql.startsWith('UPDATE ')) {
            const [key, expected, tenant, tool, user, status, output, argsHash, requestId, updated] = values
            const row = rows.get(key)
            if (!row || Number(row.revision) !== Number(expected)) return { rows: [] }
            row.tenant = tenant; row.tool = tool; row.user = user; row.status = status
            row.output = output === null ? null : JSON.parse(output)
            row.args_hash = argsHash; row.request_id = requestId
            row.revision = String(Number(row.revision) + 1); row.updated_at = String(updated)
            return { rows: [rowOut(row)] }
          }
          if (sql.startsWith('SELECT ') && sql.includes('WHERE tenant = $1')) {
            let list = [...rows.values()].filter(row => row.tenant === values[0])
            let index = 1
            if (sql.includes('AND status =')) { index++; list = list.filter(row => row.status === values[index - 1]) }
            if (sql.includes('AND key >')) { index++; list = list.filter(row => row.key > values[index - 1]) }
            list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
            return { rows: list.slice(0, Number(values[index])).map(rowOut) }
          }
          throw new Error('unexpected sql ' + sql)
        },
        release(destroy) { releases.push(destroy) },
      }
    },
  }
  return { pool, rows, calls, releases, connects: () => connects, setFailConnect: value => { failConnect = value }, setQueryError: value => { queryError = value } }
}

test('postgres receipt store: schema, CAS revisions, tenant-scoped listing and bounded safe fields', async () => {
  assert.match(postgresReceiptStoreSchema, /CREATE TABLE IF NOT EXISTS dsh_app\.guardrail_receipts/)
  assert.match(postgresReceiptStoreSchema, /revision bigint NOT NULL/)
  assert.match(postgresReceiptStoreSchema, /args_hash text/)
  assert.match(postgresReceiptStoreSchema, /guardrail_receipts_pending/)
  const db = fakePostgres()
  assert.throws(() => createPostgresReceiptStore(), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createPostgresReceiptStore(db.pool, { schema: 'bad-schema' }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createPostgresReceiptStore(db.pool, { table: 'bad table' }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createPostgresReceiptStore(db.pool, { lockTimeoutMs: 0 }), error => error.code === 'INVALID_INPUT')
  const store = createPostgresReceiptStore(db.pool, { lockTimeoutMs: 2000 })
  assert.equal(await store.read('missing'), null)

  const key = 'a'.repeat(64)
  const hash = argsFingerprint({ orderId: 'A1', secret: 's3cret-value' })
  const now = new Date('2026-12-24T10:00:00.000Z').toISOString()
  const created = await store.compareAndSwap(key, null, {
    key, tool: 'orders.refund', tenant: 'shop', user: 'lin', status: 'pending', output: null,
    argsHash: hash, requestId: 'req-1', createdAt: now, updatedAt: now, revision: 0,
  })
  assert.equal(created.revision, 1)
  assert.equal(created.argsHash, hash)
  assert.equal(created.requestId, 'req-1')
  assert.equal(created.status, 'pending')
  assert.equal(await store.compareAndSwap(key, null, { ...created, status: 'completed' }), false)
  const completed = await store.compareAndSwap(key, created, { ...created, status: 'completed', output: 'ok', updatedAt: new Date('2026-12-24T10:00:01.000Z').toISOString() })
  assert.equal(completed.revision, 2)
  assert.equal(completed.output, 'ok')
  assert.equal(await store.compareAndSwap(key, created, { ...created, status: 'failed', output: null }), false)
  assert.deepEqual(await store.read(key), completed)

  const other = await store.compareAndSwap('b'.repeat(64), null, {
    key: 'b'.repeat(64), tool: 'orders.refund', tenant: 'other', user: 'lin', status: 'pending', output: null, createdAt: now, updatedAt: now, revision: 0,
  })
  assert.equal(other.tenant, 'other')
  assert.deepEqual((await store.list({ tenant: 'shop' })).map(row => row.key), [key])
  assert.deepEqual((await store.list({ tenant: 'other' })).map(row => row.key), ['b'.repeat(64)])
  assert.deepEqual((await store.listPending({ tenant: 'other' })).map(row => row.key), ['b'.repeat(64)])
  assert.deepEqual(await store.listPending({ tenant: 'shop' }), [])
  await assert.rejects(store.list({}), error => error.code === 'INVALID_INPUT')
  assert.equal(db.releases.length, db.connects(), 'every operation releases its connection')

  const sql = db.calls.map(([text]) => text)
  assert.ok(sql.some(text => text.startsWith('INSERT INTO')))
  assert.ok(sql.some(text => text.startsWith('UPDATE ')))
  assert.ok(sql.some(text => text.startsWith('SELECT set_config')))
  assert.ok(db.calls.some(([, values]) => values.includes(hash)))
  assert.equal(JSON.stringify(db.calls).includes('s3cret-value'), false, 'raw arguments never reach the database')
  assert.equal(JSON.stringify(db.calls).includes('A1'), false, 'raw arguments never reach the database')
  assert.ok(db.calls.some(([text, values]) => text.startsWith('SELECT set_config') && values[0] === '2000ms'))
})

test('postgres receipt store validates bounds/rows and maps errors without leaking connections', async () => {
  const db = fakePostgres()
  const store = createPostgresReceiptStore(db.pool)
  const key = 'c'.repeat(64)
  const now = new Date().toISOString()
  const base = { key, tool: 'orders.refund', tenant: 'shop', user: 'lin', status: 'pending', output: null, createdAt: now, updatedAt: now, revision: 0 }
  await assert.rejects(store.compareAndSwap(key, null, { ...base, argsHash: 'not-a-hash' }), error => error.code === 'INVALID_INPUT')
  await assert.rejects(store.compareAndSwap(key, null, { ...base, requestId: 'bad\u0001id' }), error => error.code === 'INVALID_INPUT')
  await assert.rejects(store.compareAndSwap(key, null, { ...base, key: 'd'.repeat(64) }), error => error.code === 'INVALID_INPUT')
  await assert.rejects(store.compareAndSwap(key, null, { ...base, output: 'x'.repeat(16 * 1024 + 1) }), error => error.code === 'INVALID_OUTPUT')
  await assert.rejects(store.compareAndSwap(key, { ...base, revision: 0 }, base), error => error.code === 'INVALID_INPUT')
  await assert.rejects(store.compareAndSwap('bad\u0001', null, base), error => error.code === 'INVALID_INPUT')

  db.rows.set('bad-row', { key: 'bad-row', tenant: 'shop', tool: 'orders.refund', user: 'lin', status: 'pending', output: null, args_hash: 'not-a-hash', request_id: null, revision: '1', created_at: '1', updated_at: '1' })
  await assert.rejects(store.read('bad-row'), error => error.code === 'INVALID_OUTPUT')
  db.rows.delete('bad-row')

  db.setFailConnect(true)
  await rejectsWith(store.read(key), 'RUNTIME_FAILED', /Receipt store unavailable/)
  db.setFailConnect(false)
  for (const code of ['40001', '40P01', '55P03']) {
    db.setQueryError(code)
    await rejectsWith(store.read(key), 'TENANT_BUSY')
    db.setQueryError(null)
  }
  db.setQueryError('08006')
  await rejectsWith(store.read(key), 'RUNTIME_FAILED')
  db.setQueryError(null)
  assert.ok(db.releases.length > 0)
  assert.equal(db.releases.length, db.connects(), 'no connection leaks on failure paths')
  assert.ok(db.releases.some(value => value === true), 'query failures destroy the connection')
})

test('reconcile worker: pending -> completed/failed via host read-only callback, null stays pending with attempts/backoff, conflict retry', async () => {
  const store = createMemoryReceiptStore()
  const now = 1_000_000
  const keys = { done: 'k-done', fail: 'k-fail', wait: 'k-wait' }
  for (const key of Object.values(keys)) await seedReceipt(store, key)
  let clock = now
  const calls = []
  const worker = createReconcileWorker({
    receiptStore: store,
    tenant: 'shop',
    now: () => clock,
    maxAttempts: 2,
    retryMs: 1000,
    pending: () => [
      { key: keys.done, tool: 'orders.refund', tenant: 'shop', args: { orderId: 'D' } },
      { key: keys.fail, tool: 'orders.refund', tenant: 'shop', args: { orderId: 'F' } },
      { key: keys.wait, tool: 'orders.refund', tenant: 'shop', args: { orderId: 'W' } },
      { key: 'k-other', tool: 'orders.refund', tenant: 'other' },
    ],
    reconcile: async (tool, args, key) => {
      calls.push({ tool, args, key })
      if (key === keys.done) return { status: 'completed', output: { receipt: 'R-D' } }
      if (key === keys.fail) return { status: 'failed' }
      return null
    },
  })
  const first = await worker.runOnce()
  assert.deepEqual(first.map(result => [result.key, result.status]).sort(), [[keys.done, 'completed'], [keys.fail, 'failed'], [keys.wait, 'pending']])
  assert.equal(calls.some(call => call.key === 'k-other'), false, 'tenant filter isolates other tenants')
  assert.deepEqual(calls.find(call => call.key === keys.done).args, { orderId: 'D' })
  const done = await store.read(keys.done)
  assert.equal(done.status, 'completed'); assert.equal(done.revision, 2); assert.deepEqual(done.output, { receipt: 'R-D' })
  const failed = await store.read(keys.fail)
  assert.equal(failed.status, 'failed'); assert.equal(failed.revision, 2); assert.equal(failed.output, null)
  const waiting = await store.read(keys.wait)
  assert.equal(waiting.status, 'pending'); assert.equal(waiting.revision, 1)
  const pending = worker.pending()
  assert.equal(pending.length, 1); assert.equal(pending[0].key, keys.wait); assert.equal(pending[0].attempts, 1)
  assert.equal(pending[0].nextAttemptAt, iso(now + 1000))

  const backoff = await worker.runOnce()
  assert.equal(backoff.some(result => result.key === keys.wait), false, 'backoff skips until the next attempt is due')
  assert.equal(calls.filter(call => call.key === keys.wait).length, 1)
  clock = now + 1000
  const second = await worker.runOnce()
  assert.equal(second.find(result => result.key === keys.wait).attempts, 2)
  assert.equal(second.find(result => result.key === keys.wait).exhausted, true)
  clock = now + 10_000
  const third = await worker.runOnce()
  const exhausted = third.find(result => result.key === keys.wait)
  assert.equal(exhausted.exhausted, true)
  assert.equal(calls.filter(call => call.key === keys.wait).length, 2, 'maxAttempts stops further reconcile calls')
  assert.equal(worker.pending()[0].exhausted, true)
  assert.equal(worker.pending()[0].attempts, 2)

  // CAS conflict retry: the first CAS loses, the worker re-reads and retries the read-only reconcile update.
  const conflictStore = createMemoryReceiptStore()
  await seedReceipt(conflictStore, 'k-conflict')
  let casCalls = 0
  const racingStore = {
    read: key => conflictStore.read(key),
    async compareAndSwap(key, expected, next) {
      casCalls++
      if (casCalls === 1) return false
      return conflictStore.compareAndSwap(key, expected, next)
    },
  }
  const racing = createReconcileWorker({
    receiptStore: racingStore, tenant: 'shop', now: () => now,
    pending: () => [{ key: 'k-conflict', tool: 'orders.refund', tenant: 'shop', args: {} }],
    reconcile: async () => ({ status: 'completed', output: 'raced' }),
  })
  const raced = await racing.runOnce()
  assert.equal(raced[0].status, 'completed')
  assert.equal(raced[0].receipt.revision, 2)
  assert.equal(casCalls, 2)
})

test('reconcile worker guardrail mode reconciles unknown requests without execute; validation, onResult and close behave', async () => {
  let reconcileResult = null
  let executions = 0
  const tool = {
    name: 'orders.refund', authorize: () => true,
    approval: { idempotencyKey: args => 'order:' + args.orderId },
    async execute() { executions++; throw new Error('lost reply') },
    async reconcile() { return reconcileResult },
  }
  const guardrail = createWriteGuardrail({ tools: [tool] })
  const pending = await guardrail.call(owner, 'orders.refund', { orderId: 'G1' })
  const decided = await guardrail.decide(manager, pending.requestId, 'approve')
  assert.equal(decided.status, 'unknown')
  let clock = 1000
  const observed = []
  const worker = createReconcileWorker({
    guardrail, now: () => clock, retryMs: 500,
    onResult: result => { observed.push(result); throw new Error('observer down') },
  })
  const first = await worker.runOnce()
  assert.equal(first.length, 1); assert.equal(first[0].status, 'pending'); assert.equal(first[0].attempts, 1)
  assert.equal(observed.length, 1)
  assert.equal(executions, 1, 'the worker never re-executes')
  reconcileResult = { status: 'completed', output: 'reconciled' }
  clock = 1500
  const second = await worker.runOnce()
  assert.equal(second[0].status, 'completed')
  assert.equal(second[0].receipt.output, 'reconciled')
  assert.equal(second[0].receipt.revision, 2)
  assert.equal(executions, 1)
  worker.close()
  assert.deepEqual(await worker.runOnce(), [])
  assert.deepEqual(worker.pending(), [])

  assert.throws(() => createReconcileWorker({}), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createReconcileWorker({ receiptStore: createMemoryReceiptStore() }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createReconcileWorker({ receiptStore: createMemoryReceiptStore(), maxBatch: 0 }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createReconcileWorker({ guardrail, maxAttempts: 0 }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createReconcileWorker({ guardrail, retryMs: -1 }), error => error.code === 'INVALID_INPUT')
})

test('audit exporter sanitizes/redacts/retains and exports JSON/CSV without args, output or secrets', async () => {
  let clock = 10_000
  const exporter = createAuditExporter({ tenant: 'shop', retentionMs: 1000, now: () => clock, redactKeys: ['user'], maxEvents: 2 })
  const event = {
    type: 'invoke', at: iso(9500), tenant: 'shop', user: 'lin', tool: 'orders.refund', requestId: 'req-1', key: 'k'.repeat(64),
    decision: 'requested', status: 'pending', code: 'INVALID_INPUT', readOnly: false, replayed: true,
    args: { secret: 'S3CRET-ARGS' }, output: 'OUTPUT-VALUE', summary: 'PRIVATE-SUMMARY', extra: 'unknown',
  }
  const clean = exporter.append(event)
  assert.equal(clean.args, undefined); assert.equal(clean.output, undefined); assert.equal(clean.summary, undefined); assert.equal(clean.extra, undefined)
  assert.equal(clean.user, '[REDACTED]')
  assert.equal(JSON.stringify(exporter.events()).includes('S3CRET-ARGS'), false)
  assert.equal(JSON.stringify(exporter.events()).includes('OUTPUT-VALUE'), false)
  exporter.append({ ...event, at: iso(9800), tool: 'orders.refund', type: 'deny', user: 'lin' })
  exporter.append({ ...event, at: iso(9900), tool: 'orders.cancel', type: 'execute', user: 'lin' })
  assert.equal(exporter.events().length, 2, 'maxEvents drops the oldest event')
  assert.deepEqual(exporter.events().map(item => item.at), [iso(9800), iso(9900)])
  assert.equal(exporter.events({ tool: 'orders.cancel' }).length, 1)
  assert.equal(exporter.events({ action: 'deny' }).length, 1)
  assert.equal(exporter.events({ since: iso(9850) }).length, 1)
  assert.equal(exporter.events({ until: iso(9850) }).length, 1)
  assert.equal(exporter.events({ tenant: 'other' }).length, 0)

  const json = JSON.parse(exporter.exportJson())
  assert.equal(json.length, 2); assert.equal(JSON.stringify(json).includes('S3CRET-ARGS'), false)
  const csv = exporter.exportCsv()
  assert.match(csv, /^type,at,tenant,user,tool,requestId,key,decision,status,code,readOnly,replayed\n/)
  assert.equal(csv.includes('S3CRET-ARGS'), false); assert.equal(csv.includes('OUTPUT-VALUE'), false)
  assert.match(csv, /\[REDACTED\]/)

  const formula = createAuditExporter({ retentionMs: 60_000, now: () => 10_000 })
  formula.append({ type: 'invoke', at: iso(9000), tenant: 'shop', tool: '=SUM(1,1)', user: 'a,b"c' })
  const csvFormula = formula.exportCsv()
  assert.ok(csvFormula.includes(`"'=SUM(1,1)"`) || csvFormula.includes(`'=SUM(1,1)`), 'formula cells are neutralized')
  assert.ok(csvFormula.includes('"a,b""c"'), 'CSV cells are quoted/escaped')

  clock = 11_500
  assert.equal(exporter.prune(), 2)
  assert.deepEqual(exporter.events(), [])
  await rejectsWith(Promise.resolve().then(() => exporter.append({ type: 'invoke', at: iso(9000), tenant: 'other' })), 'DENIED')
  const stripped = exporter.append({ type: 'invoke', at: iso(9000), tenant: 'shop', args: { secret: 'never-exported' } })
  assert.equal(stripped.args, undefined)
  assert.equal(JSON.stringify(exporter.events()).includes('never-exported'), false)
  assert.throws(() => createAuditExporter({ retentionMs: 0 }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createAuditExporter({ maxEvents: 0 }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createAuditExporter({ redactKeys: ['bad\u0001key'] }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createAuditExporter({ tenant: 'other' }).append({ type: 'invoke', at: iso(9000), tenant: 'shop' }), error => error.code === 'DENIED')
  assert.deepEqual(sanitizeAuditEvent({ type: 'invoke', at: iso(9000), tenant: 'shop', args: { secret: 'x' } }), { type: 'invoke', at: iso(9000), tenant: 'shop' })
})

function fakeFetch({ status = 200, ok = true, json, throws = false } = {}) {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    if (throws) throw new Error('network down ' + url)
    return { ok, status, json: async () => json }
  }
  return { fetch, calls }
}

const auditEvent = {
  type: 'invoke', at: '2026-12-24T10:00:00.000Z', tenant: 'shop', user: 'lin', tool: 'orders.refund',
  requestId: 'req-1', key: 'k'.repeat(64), decision: 'requested', status: 'pending', code: 'INVALID_INPUT',
  readOnly: false, replayed: true, args: { secret: 'S3CRET-ARGS' }, output: 'OUTPUT-VALUE',
}

test('SIEM adapters build structural Splunk HEC, Elastic bulk and Teams payloads with injectable fetch and fixed errors', async () => {
  const splunkFetch = fakeFetch()
  const splunk = createSplunkHecAdapter({
    url: 'https://splunk.example.com:8088/', token: 'tok-SECRET', fetch: splunkFetch.fetch,
    source: 'dsh', sourcetype: 'guardrail', index: 'audit', redactKeys: ['user'],
  })
  assert.deepEqual(await splunk.send([]), { adapter: 'splunk', delivered: 0, status: 200 })
  assert.equal(splunkFetch.calls.length, 0)
  const splunkResult = await splunk.send([auditEvent])
  assert.deepEqual(splunkResult, { adapter: 'splunk', delivered: 1, status: 200 })
  const splunkCall = splunkFetch.calls[0]
  assert.equal(splunkCall.url, 'https://splunk.example.com:8088/services/collector/event')
  assert.equal(splunkCall.init.method, 'POST')
  assert.equal(splunkCall.init.headers.authorization, 'Splunk tok-SECRET')
  assert.equal(splunkCall.init.headers['content-type'], 'application/json')
  const splunkLine = JSON.parse(splunkCall.init.body.trim())
  assert.equal(splunkLine.time, Math.floor(Date.parse(auditEvent.at) / 1000))
  assert.equal(splunkLine.event.user, '[REDACTED]')
  assert.equal(JSON.stringify(splunkLine).includes('S3CRET-ARGS'), false)
  assert.equal(JSON.stringify(splunkLine).includes('OUTPUT-VALUE'), false)

  const elasticFetch = fakeFetch({ json: { errors: false } })
  const elastic = createElasticBulkAdapter({ url: 'https://es.example.com/', apiKey: 'api-SECRET', fetch: elasticFetch.fetch, index: 'guardrail-audit' })
  assert.deepEqual(await elastic.send([auditEvent]), { adapter: 'elastic', delivered: 1, status: 200 })
  const elasticCall = elasticFetch.calls[0]
  assert.equal(elasticCall.url, 'https://es.example.com/_bulk')
  assert.equal(elasticCall.init.headers.authorization, 'ApiKey api-SECRET')
  assert.equal(elasticCall.init.headers['content-type'], 'application/x-ndjson')
  const elasticLines = elasticCall.init.body.trim().split('\n')
  assert.deepEqual(JSON.parse(elasticLines[0]), { index: { _index: 'guardrail-audit' } })
  assert.equal(JSON.parse(elasticLines[1]).args, undefined)
  assert.equal(JSON.stringify(elasticLines).includes('S3CRET-ARGS'), false)

  const teamsFetch = fakeFetch()
  const teams = createTeamsWebhookAdapter({ url: 'https://teams.example.com/webhook', fetch: teamsFetch.fetch, title: 'Guardrail alert' })
  assert.deepEqual(await teams.send([auditEvent]), { adapter: 'teams', delivered: 1, status: 200 })
  const teamsPayload = JSON.parse(teamsFetch.calls[0].init.body)
  assert.equal(teamsPayload['@type'], 'MessageCard')
  assert.match(teamsPayload.summary, /Guardrail alert/)
  assert.ok(teamsPayload.sections[0].text.includes('type=invoke'))
  assert.equal(JSON.stringify(teamsPayload).includes('S3CRET-ARGS'), false)
  assert.equal(JSON.stringify(teamsPayload).includes('OUTPUT-VALUE'), false)

  for (const [adapter, expected] of [
    [createSplunkHecAdapter({ url: 'https://splunk.example.com', token: 'tok-SECRET', fetch: fakeFetch({ throws: true }).fetch }), 'Splunk HEC delivery failed'],
    [createElasticBulkAdapter({ url: 'https://es.example.com', apiKey: 'api-SECRET', fetch: fakeFetch({ throws: true }).fetch }), 'Elastic bulk delivery failed'],
    [createTeamsWebhookAdapter({ url: 'https://teams.example.com/webhook', fetch: fakeFetch({ throws: true }).fetch }), 'Teams webhook delivery failed'],
  ]) {
    await assert.rejects(adapter.send([auditEvent]), error => {
      assert.ok(error instanceof GuardrailError)
      assert.equal(error.code, 'RUNTIME_FAILED')
      assert.equal(error.message.includes(expected), true)
      assert.equal(/tok-SECRET|api-SECRET|S3CRET|OUTPUT-VALUE/.test(error.message), false)
      return true
    })
  }
  const notOk = fakeFetch({ ok: false, status: 500, json: { errors: true } })
  await rejectsWith(createSplunkHecAdapter({ url: 'https://splunk.example.com', fetch: notOk.fetch }).send([auditEvent]), 'RUNTIME_FAILED')
  await rejectsWith(createElasticBulkAdapter({ url: 'https://es.example.com', fetch: fakeFetch({ json: { errors: true } }).fetch }).send([auditEvent]), 'RUNTIME_FAILED')
  await rejectsWith(createTeamsWebhookAdapter({ url: 'https://teams.example.com/webhook', fetch: notOk.fetch }).send([auditEvent]), 'RUNTIME_FAILED')
  await rejectsWith(createTeamsWebhookAdapter({ url: 'https://teams.example.com/webhook', fetch: fakeFetch().fetch }).send(Array.from({ length: 51 }, () => auditEvent)), 'INVALID_INPUT')

  for (const make of [
    () => createSplunkHecAdapter({ url: 'ftp://splunk.example.com' }),
    () => createSplunkHecAdapter({ url: 'https://user:pass@splunk.example.com' }),
    () => createSplunkHecAdapter({ url: 'https://splunk.example.com', token: 'bad\u0001token' }),
    () => createElasticBulkAdapter({ url: 'https://es.example.com', index: 'Bad Index' }),
    () => createTeamsWebhookAdapter({ url: 'https://teams.example.com/webhook', timeoutMs: 0 }),
  ]) assert.throws(make, error => error.code === 'INVALID_INPUT')
})
