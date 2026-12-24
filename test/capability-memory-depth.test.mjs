import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createCapabilityRuntime,
  createCompressedMemory,
  createMemoryCapabilityMemoryStore,
  createMemoryDepthStore,
  createPostgresCapabilityMemoryStore,
  createSemanticMemoryStore,
  nativeMemoryProvider,
  postgresCapabilityMemoryStoreSchema,
} from '../dist/capabilities/index.js'
import { createApp } from '../dist/index.js'
import { memoryCheckpointStore } from '../dist/orchestration/index.js'
import { scripted } from '../dist/testing.js'

const scope = { tenant: 'shop', user: 'lin' }
const other = { tenant: 'shop', user: 'zoe' }
const otherTenant = { tenant: 'other', user: 'lin' }

function fakePool() {
  const scopes = new Map()
  const rows = new Map()
  const calls = []
  const releases = []
  let connects = 0
  let failConnect = false
  let queryError = null
  const key = (tenant, user, id) => `${tenant}\u0000${user}\u0000${id}`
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
          if (sql.startsWith('SELECT count(*)')) {
            const [tenant, user] = values
            let count = 0
            for (const row of rows.values()) if (row.tenant === tenant && row.user === user) count++
            return { rows: [{ count }] }
          }
          if (sql.includes('capability_memory_scopes')) {
            const [tenant, user] = values
            const k = key(tenant, user, '')
            const current = scopes.get(k) ?? 0
            scopes.set(k, current + 1)
            return { rows: [{ revision: String(current + 1) }] }
          }
          if (sql.startsWith('DELETE FROM')) {
            const [tenant, user, id] = values
            const k = key(tenant, user, id)
            if (!rows.has(k)) return { rows: [] }
            rows.delete(k)
            return { rows: [{ id }] }
          }
          if (sql.startsWith('INSERT INTO')) {
            const [tenant, user, id, revision, text, tags, namespace, source, created, updated] = values
            rows.set(key(tenant, user, id), {
              tenant, user, id, revision: String(revision), text, tags: JSON.parse(tags),
              namespace, source, created_at: String(created), updated_at: String(updated),
            })
            return { rows: [] }
          }
          if (sql.startsWith('SELECT tenant, user, id')) {
            const [tenant, user, id] = values
            if (sql.includes('AND id = $3')) {
              const row = rows.get(key(tenant, user, id))
              return { rows: row ? [rowOut(row)] : [] }
            }
            const namespace = sql.includes('AND namespace = $3') ? values[2] : undefined
            const limit = Number(values[sql.includes('AND namespace = $3') ? 3 : 2])
            const list = [...rows.values()].filter(row => row.tenant === tenant && row.user === user && (namespace === undefined || row.namespace === namespace))
              .sort((a, b) => b.updated_at - a.updated_at || b.revision - a.revision || (a.id < b.id ? -1 : 1))
            return { rows: list.slice(0, limit).map(rowOut) }
          }
          throw new Error('unexpected sql ' + sql)
        },
        release(destroy) { releases.push(destroy) },
      }
    },
  }
  return { pool, rows, calls, releases, connects: () => connects, setFailConnect: v => { failConnect = v }, setQueryError: v => { queryError = v } }
}

async function rejectsWith(promise, code, message) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code)
    if (message) assert.match(error.message, message)
    return true
  })
}

test('Postgres memory store: schema, monotonic revisions, tenant/user isolation, list and forget semantics', async () => {
  assert.match(postgresCapabilityMemoryStoreSchema, /CREATE TABLE IF NOT EXISTS dsh_app\.capability_memory/)
  assert.match(postgresCapabilityMemoryStoreSchema, /PRIMARY KEY \(tenant, user, id\)/)
  assert.match(postgresCapabilityMemoryStoreSchema, /capability_memory_scopes/)
  assert.match(postgresCapabilityMemoryStoreSchema, /embedding jsonb/)
  const db = fakePool()
  assert.throws(() => createPostgresCapabilityMemoryStore(), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createPostgresCapabilityMemoryStore(db.pool, { schema: 'bad-schema' }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createPostgresCapabilityMemoryStore(db.pool, { table: 'BadTable' }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createPostgresCapabilityMemoryStore(db.pool, { lockTimeoutMs: 0 }), error => error.code === 'INVALID_INPUT')
  const store = createPostgresCapabilityMemoryStore(db.pool, { lockTimeoutMs: 2000 })
  const one = await store.remember(scope, { text: 'cat food', tags: ['pet'], namespace: 'animals', source: 'note' })
  const two = await store.remember(scope, { text: 'dog toy', tags: ['pet'] })
  assert.equal(one.revision, 1); assert.equal(two.revision, 2)
  assert.equal(one.text, 'cat food'); assert.deepEqual(one.tags, ['pet']); assert.equal(one.namespace, 'animals')
  assert.deepEqual(await store.get(scope, one.id), one)
  assert.equal(await store.get(other, one.id), null)
  assert.equal(await store.get(otherTenant, one.id), null)
  assert.deepEqual((await store.search(scope, { query: 'cat' })).map(record => record.id), [one.id])
  assert.deepEqual((await store.search(scope, { tags: ['pet'], namespace: 'animals' })).map(record => record.id), [one.id])
  assert.deepEqual((await store.list(scope)).map(record => record.id).sort(), [one.id, two.id].sort())
  assert.deepEqual(await store.list(other), [])
  await rejectsWith(store.forget(other, one.id), 'DENIED')
  assert.deepEqual(await store.forget(scope, one.id), { id: one.id, forgotten: true })
  await rejectsWith(store.forget(scope, one.id), 'DENIED')
  const three = await store.remember(scope, { text: 'bird seed' })
  assert.equal(three.revision, 4, 'forget advances the per-scope revision counter')
  assert.equal(db.releases.length, db.connects(), 'every operation releases its connection')
  assert.ok(db.calls.some(([sql, values]) => sql.startsWith('SELECT set_config') && values[0] === '2000ms'))
  assert.ok(db.calls.some(([sql, values]) => sql.startsWith('SELECT count(*)') && values[0] === 'shop' && values[1] === 'lin'))
  assert.ok(db.calls.some(([sql, values]) => sql.includes('WHERE tenant = $1 AND user = $2 AND id = $3') && values[0] === 'shop' && values[1] === 'lin'))
})

test('Postgres memory store: maxRecords, error mapping, corrupt rows and connection cleanup', async () => {
  const db = fakePool()
  const store = createPostgresCapabilityMemoryStore(db.pool, { maxRecords: 1 })
  await store.remember(scope, { text: 'first' })
  await rejectsWith(store.remember(scope, { text: 'second' }), 'TENANT_BUSY')
  assert.equal((await store.list(scope)).length, 1)
  db.setFailConnect(true)
  await rejectsWith(store.get(scope, 'id'), 'RUNTIME_FAILED', /Capability memory store unavailable/)
  db.setFailConnect(false)
  for (const code of ['40001', '40P01', '55P03']) {
    db.setQueryError(code)
    await rejectsWith(store.get(scope, 'id'), 'TENANT_BUSY')
    db.setQueryError(null)
  }
  db.setQueryError('08006')
  await rejectsWith(store.remember(scope, { text: 'third' }), 'RUNTIME_FAILED')
  db.setQueryError(null)
  assert.equal(db.releases.length, db.connects(), 'no connection leaks on failure paths')
  assert.ok(db.releases.some(value => value === true), 'query failures destroy the connection')

  const db2 = fakePool()
  db2.rows.set('shop\u0000lin\u0000bad', { tenant: 'shop', user: 'lin', id: 'bad', revision: 'not-a-number', text: 'x', tags: [], namespace: null, source: null, created_at: '1', updated_at: '1' })
  const store2 = createPostgresCapabilityMemoryStore(db2.pool)
  await rejectsWith(store2.get(scope, 'bad'), 'INVALID_OUTPUT')
  await rejectsWith(store2.remember(scope, { text: '' }), 'INVALID_INPUT')
  await rejectsWith(store2.remember(scope, { text: 'x'.repeat(16 * 1024 + 1) }), 'INVALID_INPUT')
})

test('semantic/hybrid recall ranks by cosine and lexical weights, supports rerank and exposes score/kind without vectors', async () => {
  const base = createMemoryCapabilityMemoryStore()
  const records = [
    await base.remember(scope, { text: 'cat food', tags: ['pet'] }),
    await base.remember(scope, { text: 'dog toy', tags: ['pet'] }),
    await base.remember(scope, { text: 'bird seed', tags: ['pet'] }),
  ]
  let embedCalls = 0
  const embed = text => {
    embedCalls++
    const lower = text.toLowerCase()
    return [lower.includes('cat') ? 1 : 0, lower.includes('dog') ? 1 : 0, lower.includes('bird') ? 1 : 0]
  }
  const semantic = createSemanticMemoryStore(base, { embed, dimensions: 3 })
  const hybrid = await semantic.search(scope, { query: 'cat' })
  assert.equal(hybrid[0].id, records[0].id)
  assert.equal(hybrid[0].kind, 'hybrid')
  assert.ok(hybrid[0].score > hybrid[1].score)
  assert.equal(JSON.stringify(hybrid).includes('embedding'), false)
  assert.equal(embedCalls, 4, 'one query embedding + three candidate embeddings')

  const pure = createSemanticMemoryStore(base, { embed, hybrid: false })
  const semanticOnly = await pure.search(scope, { query: 'dog' })
  assert.equal(semanticOnly[0].id, records[1].id)
  assert.equal(semanticOnly[0].kind, 'semantic')
  assert.equal(embedCalls, 8)

  const reranked = createSemanticMemoryStore(base, {
    embed, hybrid: true,
    rerank: (_query, candidates) => candidates.map((candidate) => candidate.record.id === records[2].id ? 9 : 1),
  })
  const rerankResult = await reranked.search(scope, { query: 'cat' })
  assert.equal(rerankResult[0].id, records[2].id)
  assert.equal(rerankResult[0].kind, 'rerank')
  assert.equal(rerankResult[0].score, 9)

  const before = embedCalls
  const lexicalFallback = await semantic.search(scope, {})
  assert.equal(embedCalls, before, 'empty query uses lexical fallback without embeddings')
  assert.equal(lexicalFallback[0].kind, 'lexical')
  assert.deepEqual(lexicalFallback.map(record => record.id).sort(), records.map(record => record.id).sort())

  const provider = nativeMemoryProvider({ store: semantic })
  const output = JSON.parse(await provider.invoke('memory_search', { query: 'cat' }, { principal: scope, signal: new AbortController().signal }))
  assert.equal(output.records[0].kind, 'hybrid')
  assert.equal(typeof output.records[0].score, 'number')
  assert.equal(JSON.stringify(output).includes('embedding'), false)
})

test('semantic wrapper fails closed on embedding/rerank failures and validates options and dimensions', async () => {
  const base = createMemoryCapabilityMemoryStore()
  await base.remember(scope, { text: 'cat food' })
  await rejectsWith(createSemanticMemoryStore(base, { embed: () => { throw new Error('embed down') } }).search(scope, { query: 'cat' }), 'RUNTIME_FAILED', /embedding failed/)
  await rejectsWith(createSemanticMemoryStore(base, { embed: () => [1, 'bad'] }).search(scope, { query: 'cat' }), 'INVALID_OUTPUT', /embedding/)
  await rejectsWith(createSemanticMemoryStore(base, { embed: () => [1, 2], dimensions: 3 }).search(scope, { query: 'cat' }), 'INVALID_OUTPUT', /embedding/)
  await rejectsWith(createSemanticMemoryStore(base, { embed: () => [1], rerank: () => { throw new Error('rerank down') } }).search(scope, { query: 'cat' }), 'RUNTIME_FAILED', /rerank failed/)
  await rejectsWith(createSemanticMemoryStore(base, { embed: () => [1], rerank: () => [1, 2] }).search(scope, { query: 'cat' }), 'INVALID_OUTPUT', /rerank/)
  assert.throws(() => createSemanticMemoryStore(base, { embed: () => [1], weights: { lexical: -1 } }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createSemanticMemoryStore(base, { embed: () => [1], dimensions: 0 }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createSemanticMemoryStore(base, {}), error => error.code === 'INVALID_INPUT')
})

test('memory depth retention: TTL hides expired records, prune/expire removes them and maxRecords trims oldest', async () => {
  let clock = 1000
  const base = createMemoryCapabilityMemoryStore({ now: () => clock })
  const depth = createMemoryDepthStore(base, { ttlMs: 1000, now: () => clock })
  const old = await depth.remember(scope, { text: 'old memory' })
  clock = 1500
  const fresh = await depth.remember(scope, { text: 'fresh memory' })
  clock = 2500
  assert.equal(await depth.get(scope, old.id), null)
  assert.deepEqual((await depth.search(scope, {})).map(record => record.id), [fresh.id])
  assert.deepEqual((await depth.list(scope)).map(record => record.id), [fresh.id])
  const pruned = await depth.prune(scope)
  assert.deepEqual(pruned, { removed: 1, expired: 1, overLimit: 0 })
  assert.equal(await base.get(scope, old.id), null)
  clock = 3000
  const second = await depth.remember(scope, { text: 'third' })
  assert.deepEqual((await depth.expire(scope)).removed, 1)
  assert.equal(await base.get(scope, fresh.id), null)

  const cappedBase = createMemoryCapabilityMemoryStore({ now: () => clock })
  const capped = createMemoryDepthStore(cappedBase, { maxRecords: 2, now: () => clock })
  const a = await capped.remember(scope, { text: 'a' })
  clock = 3100
  const b = await capped.remember(scope, { text: 'b' })
  clock = 3200
  const c = await capped.remember(scope, { text: 'c' })
  assert.deepEqual((await capped.list(scope)).map(record => record.id).sort(), [b.id, c.id].sort())
  assert.equal(await cappedBase.get(scope, a.id), null)
  assert.equal((await capped.prune(scope)).removed, 0)
  assert.throws(() => createMemoryDepthStore(base, { ttlMs: 1000, maxAgeMs: 2000 }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createMemoryDepthStore(base, { ttlMs: 0 }), error => error.code === 'INVALID_INPUT')
})

test('memory depth ACL/compression: authorize gates read/write/forget, compress rewrites writes and failures fail closed', async () => {
  const base = createMemoryCapabilityMemoryStore()
  const calls = []
  const depth = createMemoryDepthStore(base, {
    now: () => 5000,
    authorize: (principal, record, action) => {
      calls.push([principal.user, record?.id ?? null, action])
      if (action === 'write') return principal.user === 'lin'
      return record?.tags.includes('shared') === true
    },
    compress: (write) => ({ ...write, text: write.text.slice(0, 8), tags: [...(write.tags ?? []), 'compressed'] }),
  })
  const shared = await depth.remember(scope, { text: 'a long shared memory', tags: ['shared'] })
  const privateRecord = await depth.remember(scope, { text: 'a private memory', tags: ['private'] })
  assert.equal(shared.text, 'a long s')
  assert.deepEqual(shared.tags, ['shared', 'compressed'])
  assert.deepEqual(await depth.get(scope, shared.id), shared)
  await rejectsWith(depth.get(scope, privateRecord.id), 'DENIED')
  assert.deepEqual((await depth.search(scope, {})).map(record => record.id), [shared.id])
  await rejectsWith(depth.forget(scope, privateRecord.id), 'DENIED')
  await rejectsWith(createMemoryDepthStore(base, { authorize: () => { throw new Error('acl down') } }).remember(scope, { text: 'x' }), 'DENIED')
  assert.ok(calls.some(([user, , action]) => user === 'lin' && action === 'write'))
  await rejectsWith(createMemoryDepthStore(base, { compress: () => { throw new Error('compressor down') } }).remember(scope, { text: 'x' }), 'RUNTIME_FAILED', /compression failed/)
  await rejectsWith(createMemoryDepthStore(base, { compress: () => ({ text: '' }) }).remember(scope, { text: 'x' }), 'INVALID_INPUT', /compression failed/)
  const alias = createCompressedMemory(base, { compress: write => ({ ...write, text: write.text + '!' }) })
  assert.equal((await alias.remember(scope, { text: 'hello' })).text, 'hello!')
  assert.throws(() => createCompressedMemory(base, {}), error => error.code === 'INVALID_INPUT')
})

test('DSH write-tool plugin adoption: dsh-plugin source write tools need policy approval and flow through createApp without direct execution', async () => {
  let providerCalls = 0
  const provider = {
    id: 'dsh-plugins',
    source: 'dsh-plugin',
    version: '0.3.0-rc.4',
    async describe() {
      return {
        tools: [{ name: 'write_order', description: 'write an order', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false }, readOnly: false, requiresApproval: true }],
        blocked: [],
        health: { state: 'ready' },
      }
    },
    async invoke(name, args) {
      providerCalls++
      return 'done:' + name + ':' + args.id
    },
  }
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [provider],
    policy: { version: 1, approval: ['write_order'], tenants: { shop: { allow: ['write_order'] } } },
    approval: { reviewer: (who, _tool, _args, review) => who.user === 'manager' && review.owner.user === 'lin' },
  })
  try {
    const args = { id: 'A1' }
    await rejectsWith(runtime.call('write_order', args, { tenant: 'shop', user: 'lin' }), 'NOT_CONFIGURED')
    assert.equal(providerCalls, 0, 'a write-classified DSH plugin tool has no direct execution path')
    const tool = runtime.tools.find(entry => entry.name === 'write_order')
    await rejectsWith(tool.invoke(args, { principal: scope, signal: new AbortController().signal }), 'NOT_CONFIGURED')
    assert.equal(providerCalls, 0)
    const sessions = new Map([['customer', { tenant: 'shop', user: 'lin' }], ['manager', { tenant: 'shop', user: 'manager' }]])
    const app = await createApp({
      tenant: 'shop',
      authenticate: session => sessions.get(session) ?? null,
      model: { script: scripted({ tool: 'write_order', args }) },
      tools: [...runtime.tools],
      approvals: { name: 'capabilities', version: '1', store: memoryCheckpointStore() },
    })
    const pending = await app.run('customer', 'write the order')
    assert.equal(pending.status, 'pending_approval')
    assert.equal(providerCalls, 0)
    await rejectsWith(app.resume('customer', pending.runId, { decision: 'approve' }), 'DENIED')
    assert.equal(providerCalls, 0)
    const approved = await app.resume('manager', pending.runId, { decision: 'approve' })
    assert.equal(approved.status, 'completed')
    assert.equal(providerCalls, 1)
  } finally {
    await runtime.close()
  }
})

test('Postgres search filters namespace/tags, applies limit and keeps scope isolation', async () => {
  const db = fakePool()
  const store = createPostgresCapabilityMemoryStore(db.pool)
  const a = await store.remember(scope, { text: 'cat food', tags: ['pet'], namespace: 'animals' })
  const b = await store.remember(scope, { text: 'cat toy', tags: ['toy'], namespace: 'animals' })
  await store.remember(scope, { text: 'cat hat', tags: ['pet'], namespace: 'clothes' })
  await store.remember(other, { text: 'cat food', tags: ['pet'], namespace: 'animals' })
  const one = await store.search(scope, { query: 'cat', limit: 1 })
  assert.equal(one.length, 1)
  const animals = await store.search(scope, { query: 'cat', namespace: 'animals', tags: ['pet'] })
  assert.deepEqual(animals.map(record => record.id), [a.id])
  assert.deepEqual((await store.search(scope, { namespace: 'animals' })).map(record => record.id).sort(), [a.id, b.id].sort())
  assert.equal((await store.list(scope)).length, 3)
  assert.equal((await store.list(other)).length, 1)
})

test('semantic wrapper works against a store without list() by reranking its lexical results', async () => {
  const base = createMemoryCapabilityMemoryStore()
  const a = await base.remember(scope, { text: 'cat food' })
  await base.remember(scope, { text: 'dog toy' })
  const lexicalOnly = {
    remember: (s, i) => base.remember(s, i),
    get: (s, i) => base.get(s, i),
    search: (s, q) => base.search(s, q),
    forget: (s, i) => base.forget(s, i),
  }
  const semantic = createSemanticMemoryStore(lexicalOnly, {
    embed: text => [text.toLowerCase().includes('cat') ? 1 : 0],
    hybrid: false,
  })
  const result = await semantic.search(scope, { query: 'dog' })
  assert.equal(result.length, 1, 'without list() semantic search reranks lexical candidates only')
  assert.equal(result[0].kind, 'semantic')
  assert.equal(result[0].text, 'dog toy')
  assert.equal(await semantic.get(scope, a.id).then(record => record.text), 'cat food')
})

test('memory depth prune() covers tracked scopes without an explicit scope and validates options', async () => {
  let clock = 1000
  const base = createMemoryCapabilityMemoryStore({ now: () => clock })
  const depth = createMemoryDepthStore(base, { ttlMs: 500, now: () => clock })
  const first = await depth.remember(scope, { text: 'first' })
  const second = await depth.remember(other, { text: 'second' })
  clock = 2000
  const result = await depth.prune()
  assert.deepEqual(result, { removed: 2, expired: 2, overLimit: 0 })
  assert.equal(await base.get(scope, first.id), null)
  assert.equal(await base.get(other, second.id), null)
  assert.deepEqual(await depth.prune(scope), { removed: 0, expired: 0, overLimit: 0 })
  assert.throws(() => createMemoryDepthStore(base, { maxRecords: 0 }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createMemoryDepthStore(base, { authorize: true }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createMemoryDepthStore(base, { compress: 'x' }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => createMemoryDepthStore({}, {}), error => error.code === 'INVALID_INPUT')
})
