import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgent, createApp } from '@yuhangwu97/dsh-app-sdk'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { AppError } from '../dist/contracts/errors.js'
import {
  CAPABILITY_MEMORY_FILE_MAX_BYTES,
  CAPABILITY_MEMORY_SEARCH_OUTPUT_BYTES,
  CAPABILITY_MEMORY_TOOL_NAMES,
  createCapabilityMemoryStore,
  createCapabilityRuntime,
  createFileCapabilityMemoryStore,
  createMemoryCapabilityAuditSink,
  createMemoryCapabilityMemoryStore,
  enableCapabilityTool,
  isCapabilityAllowed,
  isCapabilityExposed,
  nativeMemoryProvider,
  parseCapabilityPolicy,
  memoryMatchScore,
} from '../dist/capabilities/index.js'

const owner = { tenant: 'shop', user: 'lin' }
const peer = { tenant: 'shop', user: 'kai' }
const foreign = { tenant: 'other', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const cli = new URL('../dist/cli.js', import.meta.url).pathname
const signal = () => new AbortController().signal

function clock(start = 1_700_000_000_000) {
  let value = start
  return () => (value += 1_000)
}

function allowPolicy(allow = [], extra = {}) {
  return {
    version: 1,
    ...(allow.length > 0 ? { tenants: { shop: { allow: [...allow] } } } : {}),
    ...extra,
  }
}

async function rejectsWith(promise, expected) {
  let captured
  await assert.rejects(promise, (error) => {
    captured = error
    return typeof expected === 'function' ? expected(error) === true : error?.code === expected
  })
  return captured
}

async function memoryRuntime(options = {}) {
  const store = options.store ?? createMemoryCapabilityMemoryStore({ now: clock() })
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [nativeMemoryProvider({ store, ...(options.capabilityId ? { capabilityId: options.capabilityId } : {}) })],
    ...(options.policy !== undefined ? { policy: options.policy } : {}),
    ...(options.approval !== undefined ? { approval: options.approval } : {}),
    ...(options.authorize !== undefined ? { authorize: options.authorize } : {}),
    ...(options.audit !== undefined ? { audit: options.audit } : {}),
  })
  return { runtime, store }
}

function sessionsFor() {
  return new Map([
    ['customer-session', owner],
    ['manager-session', manager],
  ])
}

async function appFor({ store, runtime, tool, args, approvals = true }) {
  const sessions = sessionsFor()
  return createApp({
    tenant: 'shop',
    authenticate: (session) => sessions.get(session) ?? null,
    model: { script: scripted({ tool, args }) },
    tools: [...runtime.tools],
    ...(approvals ? { approvals: { name: 'memory', version: '1', store: memoryCheckpointStore() } } : {}),
  })
}

test('in-memory memory store: CRUD, tenant/user isolation, monotonic revisions and caps', async () => {
  const now = clock()
  const store = createMemoryCapabilityMemoryStore({ now })
  const first = await store.remember(owner, {
    text: 'Apple pie recipe',
    tags: ['food', 'apple', 'food'],
    namespace: 'recipes',
    source: 'model',
  })
  assert.equal(typeof first.id, 'string')
  assert.equal(first.revision, 1)
  assert.deepEqual(first.tags, ['food', 'apple'])
  assert.equal(first.namespace, 'recipes')
  assert.equal(first.source, 'model')
  assert.equal(first.createdAt, '2023-11-14T22:13:21.000Z')
  assert.equal(first.updatedAt, first.createdAt)
  const second = await store.remember(owner, { text: 'Banana bread', tags: ['food'] })
  const third = await store.remember(owner, { text: 'Apple tart', tags: ['food', 'apple'] })
  assert.equal(second.revision, 2)
  assert.equal(third.revision, 3)

  // Tenant/user ACL: other users/tenants cannot read or search the scope.
  assert.deepEqual(await store.get(owner, first.id), first)
  assert.equal(await store.get(peer, first.id), null)
  assert.equal(await store.get(foreign, first.id), null)
  assert.deepEqual(await store.search(peer, {}), [])
  assert.deepEqual(await store.search(foreign, {}), [])

  // Lexical + recency ranking: equal match scores put newer records first; a full-query
  // match outranks a token-only match.
  const apple = await store.search(owner, { query: 'apple' })
  assert.deepEqual(apple.map((record) => record.text), ['Apple tart', 'Apple pie recipe'])
  const pie = await store.search(owner, { query: 'apple pie' })
  assert.deepEqual(pie.map((record) => record.text), ['Apple pie recipe', 'Apple tart'])
  assert.equal(memoryMatchScore(apple[0], 'apple') > 0, true)
  assert.equal(memoryMatchScore(apple[0], 'zzz'), 0)
  assert.equal(memoryMatchScore(second, ''), 0)

  // Filters and limit; no query returns recency order.
  assert.deepEqual((await store.search(owner, { limit: 10 })).map((record) => record.text), [
    'Apple tart', 'Banana bread', 'Apple pie recipe',
  ])
  assert.deepEqual((await store.search(owner, { tags: ['apple'], limit: 10 })).map((record) => record.text), [
    'Apple tart', 'Apple pie recipe',
  ])
  assert.deepEqual(await store.search(owner, { tags: ['apple', 'missing'] }), [])
  assert.deepEqual((await store.search(owner, { namespace: 'recipes' })).map((record) => record.text), ['Apple pie recipe'])
  assert.equal((await store.search(owner, { limit: 1 })).length, 1)

  // Forget deletes, is scoped, is not idempotent (missing/foreign ids are DENIED), and still
  // advances the monotonic revision counter.
  await rejectsWith(store.forget(peer, first.id), 'DENIED')
  assert.deepEqual(await store.get(owner, first.id), first)
  assert.deepEqual(await store.forget(owner, first.id), { id: first.id, forgotten: true })
  assert.equal(await store.get(owner, first.id), null)
  await rejectsWith(store.forget(owner, first.id), 'DENIED')
  const fourth = await store.remember(owner, { text: 'Cherry cake' })
  assert.equal(fourth.revision, 5)
  assert.ok(fourth.revision > third.revision)

  // Validation is strict and uses fixed messages (never echoes content).
  for (const bad of [
    { text: '' },
    { text: '   ' },
    { text: 'x'.repeat(4001) },
    { text: 5 },
    { text: 'ok', tags: Array.from({ length: 9 }, (_, index) => 't' + index) },
    { text: 'ok', tags: [''] },
    { text: 'ok', tags: ['x'.repeat(65)] },
    { text: 'ok', tags: ['a\nb'] },
    { text: 'ok', namespace: 'n'.repeat(65) },
    { text: 'ok', source: 's'.repeat(257) },
  ]) {
    const error = await rejectsWith(store.remember(owner, bad), 'INVALID_INPUT')
    assert.equal(error.message.includes('x'.repeat(100)), false)
  }
  await rejectsWith(store.remember({ tenant: 'shop', user: '' }, { text: 'ok' }), 'INVALID_INPUT')
  await rejectsWith(store.remember({ tenant: 'shop' }, { text: 'ok' }), 'INVALID_INPUT')
  await rejectsWith(store.get(owner, ''), 'INVALID_INPUT')
  await rejectsWith(store.get(owner, 'i'.repeat(65)), 'INVALID_INPUT')
  await rejectsWith(store.search(owner, { query: 'q'.repeat(513) }), 'INVALID_INPUT')
  await rejectsWith(store.search(owner, { limit: 0 }), 'INVALID_INPUT')
  await rejectsWith(store.search(owner, { limit: 11 }), 'INVALID_INPUT')

  // Caps: records per scope and retained scopes fail closed with TENANT_BUSY.
  const tiny = createMemoryCapabilityMemoryStore({ maxRecords: 2, now: clock() })
  await tiny.remember(owner, { text: 'one' })
  await tiny.remember(owner, { text: 'two' })
  await rejectsWith(tiny.remember(owner, { text: 'three' }), 'TENANT_BUSY')
  await tiny.forget(owner, (await tiny.search(owner, { limit: 1 }))[0].id)
  await tiny.remember(owner, { text: 'replacement' })
  const oneScope = createMemoryCapabilityMemoryStore({ maxScopes: 1, now: clock() })
  await oneScope.remember(owner, { text: 'one' })
  await rejectsWith(oneScope.remember(peer, { text: 'other user' }), 'TENANT_BUSY')
  assert.equal(await oneScope.get(peer, 'missing'), null)

  for (const bad of [
    { maxRecords: 0 },
    { maxRecords: 1.5 },
    { maxRecords: 10_001 },
    { maxScopes: 0 },
    { now: 'clock' },
  ]) {
    assert.throws(() => createMemoryCapabilityMemoryStore(bad), { code: 'INVALID_INPUT' })
  }
})

test('file memory store: bounded 0600 atomic persistence, concurrency, corrupt/symlink/oversize rejection', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-memory-store-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'memory.json')
  const now = clock()
  const store = createFileCapabilityMemoryStore(file, { now })
  // A missing file is the empty store; reads do not create it.
  assert.equal(await store.get(owner, 'missing'), null)
  assert.deepEqual(await store.search(owner, {}), [])
  await rejectsWith(store.forget(owner, 'missing'), 'DENIED')
  await assert.rejects(stat(file))

  const first = await store.remember(owner, { text: 'File persisted memory', tags: ['disk'], namespace: 'notes', source: 'test' })
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(await readdir(dir), ['memory.json'])
  const raw = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(raw.version, 1)
  assert.equal(Object.keys(raw.scopes).length, 1)
  assert.match(Object.keys(raw.scopes)[0], /^[0-9a-f]{64}$/)

  // A second store instance reads the same file and continues the revision counter.
  const reopened = createFileCapabilityMemoryStore(file, { now })
  assert.deepEqual(await reopened.get(owner, first.id), first)
  const second = await reopened.remember(owner, { text: 'Second record' })
  assert.equal(second.revision, 2)
  assert.equal(await reopened.get(peer, first.id), null)

  // Concurrent writes in one process are serialized: all records survive with unique revisions.
  const concurrent = await Promise.all([
    reopened.remember(owner, { text: 'A' }),
    reopened.remember(owner, { text: 'B' }),
    reopened.remember(owner, { text: 'C' }),
  ])
  assert.equal(new Set(concurrent.map((record) => record.id)).size, 3)
  assert.equal(new Set(concurrent.map((record) => record.revision)).size, 3)
  assert.equal((await reopened.search(owner, { limit: 10 })).length, 5)
  assert.deepEqual(await readdir(dir), ['memory.json'])
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 1)

  // Forget persists deletion and advances the counter.
  await reopened.forget(owner, first.id)
  assert.equal(await createFileCapabilityMemoryStore(file).get(owner, first.id), null)

  // Caps match the in-memory store; a full store does not rewrite the file.
  const limitFile = join(dir, 'limit.json')
  const limited = createFileCapabilityMemoryStore(limitFile, { maxRecords: 1, now: clock() })
  await limited.remember(peer, { text: 'one' })
  const before = await readFile(limitFile, 'utf8')
  await rejectsWith(limited.remember(peer, { text: 'two' }), 'TENANT_BUSY')
  assert.equal(await readFile(limitFile, 'utf8'), before)
  assert.equal(await limited.get(peer, 'missing'), null)
  assert.equal((await limited.search(peer, { limit: 10 })).length, 1)

  // Corrupt, oversized, symlinked and non-regular stores fail closed with fixed errors.
  const hash = createHash('sha256').update(JSON.stringify(['shop', 'lin'])).digest('hex')
  const record = (extra = {}) => ({
    id: 'abc', revision: 1, text: 'x', tags: [],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra,
  })
  const corrupt = [
    '{not json',
    'null',
    JSON.stringify({ version: 2, scopes: {} }),
    JSON.stringify({ version: 1, scopes: {}, extra: true }),
    JSON.stringify({ version: 1, scopes: { nothash: { revision: 0, records: [] } } }),
    JSON.stringify({ version: 1, scopes: { [hash]: { revision: 0, records: [record()] } } }),
    JSON.stringify({ version: 1, scopes: { [hash]: { revision: 1, records: [record({ revision: 0 })] } } }),
    JSON.stringify({ version: 1, scopes: { [hash]: { revision: 1, records: [record({ text: '' })] } } }),
    JSON.stringify({ version: 1, scopes: { [hash]: { revision: 1, records: [record({ tags: [''] })] } } }),
    JSON.stringify({ version: 1, scopes: { [hash]: { revision: 1, records: [record({ id: '../escape' })] } } }),
    JSON.stringify({ version: 1, scopes: { [hash]: { revision: 1, records: [record(), record()] } } }),
    JSON.stringify({ version: 1, scopes: { [hash]: { revision: 1, records: [record({ extra: 1 })] } } }),
    JSON.stringify({ version: 1, scopes: { [hash]: { revision: 1, records: [record({ createdAt: 'yesterday' })] } } }),
  ]
  for (const body of corrupt) {
    const target = join(dir, 'corrupt.json')
    await writeFile(target, body, { mode: 0o600 })
    const broken = createFileCapabilityMemoryStore(target)
    await rejectsWith(broken.get(owner, 'abc'), 'INVALID_INPUT')
    await rejectsWith(broken.remember(owner, { text: 'x' }), 'INVALID_INPUT')
    assert.equal(await readFile(target, 'utf8'), body)
  }
  const oversized = join(dir, 'oversized.json')
  await writeFile(oversized, Buffer.alloc(CAPABILITY_MEMORY_FILE_MAX_BYTES + 1, 0x20))
  await rejectsWith(createFileCapabilityMemoryStore(oversized).get(owner, 'abc'), 'INVALID_INPUT')

  const target = join(dir, 'valid-target.json')
  await writeFile(target, JSON.stringify({ version: 1, scopes: {} }), { mode: 0o600 })
  const link = join(dir, 'link.json')
  await symlink(target, link)
  const symlinked = createFileCapabilityMemoryStore(link)
  await rejectsWith(symlinked.get(owner, 'abc'), 'INVALID_INPUT')
  await rejectsWith(symlinked.remember(owner, { text: 'x' }), 'INVALID_INPUT')
  assert.equal(await readFile(target, 'utf8'), JSON.stringify({ version: 1, scopes: {} }))

  const folder = join(dir, 'folder.json')
  await mkdir(folder)
  await rejectsWith(createFileCapabilityMemoryStore(folder).get(owner, 'abc'), 'INVALID_INPUT')
  assert.throws(() => createFileCapabilityMemoryStore('  '), { code: 'INVALID_INPUT' })

  // Factory helper: string/file option -> file store, otherwise in-memory.
  const viaFactory = createCapabilityMemoryStore(join(dir, 'factory.json'))
  const factoryRecord = await viaFactory.remember(owner, { text: 'factory' })
  assert.equal(await createCapabilityMemoryStore({ file: join(dir, 'factory.json') }).get(owner, factoryRecord.id).then((entry) => entry?.text), 'factory')
  const viaMemory = createCapabilityMemoryStore()
  const memoryRecord = await viaMemory.remember(owner, { text: 'memory' })
  assert.equal((await viaMemory.get(owner, memoryRecord.id))?.text, 'memory')
  assert.throws(() => createCapabilityMemoryStore(5), { code: 'INVALID_INPUT' })
  assert.deepEqual(
    await readdir(dir),
    ['corrupt.json', 'factory.json', 'folder.json', 'limit.json', 'link.json', 'memory.json', 'oversized.json', 'valid-target.json'],
  )
})

test('runtime: memory pack tool list/blocked/intrinsic approval and policy overrides', async () => {
  const store = createMemoryCapabilityMemoryStore({ now: clock() })
  const writes = ['memory_remember', 'memory_forget']

  // Without an approval reviewer, intrinsic write tools are blocked fail-closed; read-only
  // memory tools stay default-enabled native read tools.
  const blocked = await memoryRuntime({ store, policy: allowPolicy([...writes, 'memory_search', 'memory_recall']) })
  try {
    const list = await blocked.runtime.list()
    assert.equal(list.length, 1)
    const memory = list[0]
    assert.equal(memory.id, 'memory')
    assert.equal(memory.source, 'native')
    assert.equal(memory.health.state, 'ready')
    assert.deepEqual(memory.tools.map((tool) => tool.name).sort(), ['memory_recall', 'memory_search'])
    assert.ok(memory.tools.every((tool) => tool.readOnly === true))
    assert.deepEqual(memory.blocked.map((entry) => [entry.name, entry.reason]).sort(), [
      ['memory_forget', 'approval reviewer not configured'],
      ['memory_remember', 'approval reviewer not configured'],
    ])
    assert.deepEqual(blocked.runtime.tools.map((tool) => tool.name).sort(), ['memory_recall', 'memory_search'])
    assert.equal(blocked.runtime.tools.some((tool) => tool.requiresApproval === true), false)
    // Blocked write tools are not callable: DENIED, store untouched.
    await rejectsWith(blocked.runtime.call('memory_remember', { text: 'x' }, { tenant: 'shop', user: 'lin' }), 'DENIED')
    await rejectsWith(blocked.runtime.call('memory_forget', { id: 'x' }, { tenant: 'shop', user: 'lin' }), 'DENIED')
    assert.deepEqual(await store.search(owner, {}), [])
    // Reads work without an allowlist entry (native read-only default).
    const search = JSON.parse(await blocked.runtime.call('memory_search', { query: 'x' }, { tenant: 'shop', user: 'lin' }))
    assert.deepEqual(search, { records: [], truncated: false })
    await rejectsWith(blocked.runtime.call('memory_recall', { id: 'missing' }, { tenant: 'shop', user: 'lin' }), 'DENIED')
  } finally {
    await blocked.runtime.close()
  }

  // With a reviewer, writes are exposed only when allowlisted and are tool() write specs.
  const noAllow = await memoryRuntime({ store, policy: { version: 1 }, approval: { reviewer: () => true } })
  try {
    assert.deepEqual(noAllow.runtime.tools.map((tool) => tool.name).sort(), ['memory_recall', 'memory_search'])
    await rejectsWith(noAllow.runtime.call('memory_remember', { text: 'x' }, { tenant: 'shop', user: 'lin' }), 'DENIED')
    assert.deepEqual(await store.search(owner, {}), [])
  } finally {
    await noAllow.runtime.close()
  }

  const ready = await memoryRuntime({ store, policy: allowPolicy(writes), approval: { reviewer: () => true } })
  try {
    const names = ready.runtime.tools.map((tool) => tool.name).sort()
    assert.deepEqual(names, ['memory_forget', 'memory_recall', 'memory_remember', 'memory_search'])
    const remember = ready.runtime.tools.find((tool) => tool.name === 'memory_remember')
    const forget = ready.runtime.tools.find((tool) => tool.name === 'memory_forget')
    assert.equal(remember.requiresApproval, true)
    assert.equal(forget.requiresApproval, true)
    assert.equal(remember.parameters.text.required, true)
    assert.equal(remember.parameters.tags.type, 'array')
    assert.equal(ready.runtime.tools.find((tool) => tool.name === 'memory_search').requiresApproval, undefined)
    // `call` and a direct invoke without an approval scope fail closed with NOT_CONFIGURED.
    const callError = await rejectsWith(
      ready.runtime.call('memory_remember', { text: 'x' }, { tenant: 'shop', user: 'lin' }),
      'NOT_CONFIGURED',
    )
    assert.match(callError.message, /approval/)
    await rejectsWith(
      remember.invoke({ text: 'x' }, { principal: owner, signal: signal() }),
      'NOT_CONFIGURED',
    )
    await rejectsWith(
      forget.invoke({ id: 'x' }, { principal: owner, signal: signal() }),
      'NOT_CONFIGURED',
    )
    assert.deepEqual(await store.search(owner, {}), [])
    // toolsFor includes the allowlisted write tools for the allowed tenant only.
    assert.deepEqual(ready.runtime.toolsFor({ tenant: 'shop' }).map((tool) => tool.name).sort(), names)
    assert.deepEqual(ready.runtime.toolsFor({ tenant: 'other' }).map((tool) => tool.name).sort(), ['memory_recall', 'memory_search'])
    const deniedTenant = await rejectsWith(
      ready.runtime.call('memory_remember', { text: 'x' }, { tenant: 'other', user: 'lin' }),
      'DENIED',
    )
    assert.equal(deniedTenant.code, 'DENIED')
  } finally {
    await ready.runtime.close()
  }

  // Policy approval listing a native read-only memory tool blocks it fail-closed; listing a
  // write tool does not change its intrinsic approval.
  const override = await memoryRuntime({
    store,
    policy: { version: 1, approval: ['memory_search', 'memory_remember'], tenants: { shop: { allow: ['memory_remember', 'memory_forget'] } } },
    approval: { reviewer: () => true },
  })
  try {
    const list = await override.runtime.list()
    assert.ok(list[0].blocked.some((entry) =>
      entry.name === 'memory_search' && entry.reason === 'approval cannot apply to a read-only native tool'))
    assert.equal(override.runtime.tools.some((tool) => tool.name === 'memory_search'), false)
    assert.equal(override.runtime.tools.find((tool) => tool.name === 'memory_remember').requiresApproval, true)
    await rejectsWith(override.runtime.call('memory_search', {}, { tenant: 'shop', user: 'lin' }), 'DENIED')
    await rejectsWith(override.runtime.call('memory_remember', { text: 'x' }, { tenant: 'shop', user: 'lin' }), 'NOT_CONFIGURED')
  } finally {
    await override.runtime.close()
  }

  // Tenant deny disables default-enabled native memory reads; allow/deny helpers agree.
  const deniedRead = await memoryRuntime({ store, policy: { version: 1, tenants: { shop: { deny: ['memory_search'] } } } })
  try {
    await rejectsWith(deniedRead.runtime.call('memory_search', {}, { tenant: 'shop', user: 'lin' }), 'DENIED')
    assert.equal(deniedRead.runtime.toolsFor({ tenant: 'shop' }).some((tool) => tool.name === 'memory_search'), false)
    assert.equal(deniedRead.runtime.toolsFor({ tenant: 'other' }).some((tool) => tool.name === 'memory_search'), true)
  } finally {
    await deniedRead.runtime.close()
  }

  // Policy helpers classify memory tools as expected; parseCapabilityPolicy keeps approval.
  const parsed = parseCapabilityPolicy({ version: 1, approval: ['memory_remember'] })
  assert.deepEqual(parsed.approval, ['memory_remember'])
  assert.equal(isCapabilityExposed(parsed, { name: 'memory_search', source: 'native', readOnly: true }), true)
  assert.equal(isCapabilityAllowed(parsed, { name: 'memory_search', source: 'native', readOnly: true }, owner), true)
  assert.equal(isCapabilityAllowed(parsed, { name: 'memory_remember', source: 'native', readOnly: false }, owner), false)
  const enabled = enableCapabilityTool(parsed, 'memory_remember', 'shop')
  assert.equal(isCapabilityAllowed(enabled, { name: 'memory_remember', source: 'native', readOnly: false }, owner), true)
})

test('memory search/recall: ACL, filters, deterministic ranking and argument validation', async () => {
  const store = createMemoryCapabilityMemoryStore({ now: clock() })
  const first = await store.remember(owner, { text: 'Apple pie recipe', tags: ['food', 'apple'], namespace: 'recipes', source: 'model' })
  await store.remember(owner, { text: 'Banana bread', tags: ['food'], namespace: 'recipes' })
  const third = await store.remember(owner, { text: 'Apple tart', tags: ['food', 'apple'], namespace: 'recipes' })
  const otherRecord = await store.remember(peer, { text: 'Peer apple secret', tags: ['food'] })
  await store.remember(foreign, { text: 'Foreign apple secret', tags: ['food'] })
  const { runtime } = await memoryRuntime({ store, policy: { version: 1 }, approval: { reviewer: () => true } })
  try {
    const read = async (tool, args, who = owner) =>
      JSON.parse(await runtime.call(tool, args, { tenant: who.tenant, user: who.user }))

    // Search is scoped to the caller; other users'/tenants' records never appear.
    const search = await read('memory_search', { query: 'apple' })
    assert.equal(search.truncated, false)
    assert.deepEqual(search.records.map((record) => record.text), ['Apple tart', 'Apple pie recipe'])
    assert.deepEqual(search.records[0], {
      id: third.id,
      revision: 3,
      text: 'Apple tart',
      tags: ['food', 'apple'],
      namespace: 'recipes',
      createdAt: third.createdAt,
      updatedAt: third.updatedAt,
      score: 10,
    })
    assert.equal(search.records.some((record) => record.text.includes('secret')), false)
    const peerSearch = await read('memory_search', { query: 'apple' }, peer)
    assert.deepEqual(peerSearch.records.map((record) => record.text), ['Peer apple secret'])
    const foreignSearch = await read('memory_search', { query: 'apple' }, foreign)
    assert.deepEqual(foreignSearch.records.map((record) => record.text), ['Foreign apple secret'])

    // Filters: all tags must match; namespace is exact; no query lists recent first.
    assert.deepEqual((await read('memory_search', { tags: ['apple'], limit: 10 })).records.map((record) => record.text), [
      'Apple tart', 'Apple pie recipe',
    ])
    assert.deepEqual((await read('memory_search', { tags: ['apple', 'missing'] })).records, [])
    assert.deepEqual((await read('memory_search', { namespace: 'recipes', limit: 10 })).records.map((record) => record.text), [
      'Apple tart', 'Banana bread', 'Apple pie recipe',
    ])
    assert.deepEqual((await read('memory_search', { limit: 10 })).records.map((record) => record.text), [
      'Apple tart', 'Banana bread', 'Apple pie recipe',
    ])
    assert.equal((await read('memory_search', {})).records.length, 3)
    assert.equal((await read('memory_search', { limit: 1 })).records.length, 1)

    // Recall returns exactly the stored fields (no score) for the owning scope only.
    const recalled = await read('memory_recall', { id: first.id })
    assert.deepEqual(recalled, {
      id: first.id,
      revision: 1,
      text: 'Apple pie recipe',
      tags: ['food', 'apple'],
      namespace: 'recipes',
      source: 'model',
      createdAt: first.createdAt,
      updatedAt: first.updatedAt,
    })
    await rejectsWith(runtime.call('memory_recall', { id: first.id }, { tenant: 'shop', user: 'kai' }), 'DENIED')
    await rejectsWith(runtime.call('memory_recall', { id: first.id }, { tenant: 'other', user: 'lin' }), 'DENIED')
    await rejectsWith(runtime.call('memory_recall', { id: otherRecord.id }, { tenant: 'shop', user: 'lin' }), 'DENIED')
    await rejectsWith(runtime.call('memory_recall', { id: 'missing-record' }, { tenant: 'shop', user: 'lin' }), 'DENIED')

    // Strict argument validation.
    for (const [tool, args] of [
      ['memory_search', { query: 'q'.repeat(513) }],
      ['memory_search', { limit: 0 }],
      ['memory_search', { limit: 11 }],
      ['memory_search', { limit: 1.5 }],
      ['memory_search', { tags: Array.from({ length: 9 }, (_, index) => 't' + index) }],
      ['memory_search', { namespace: 'n'.repeat(65) }],
      ['memory_search', { extra: true }],
      ['memory_recall', {}],
      ['memory_recall', { id: '' }],
      ['memory_recall', { id: 'i'.repeat(65) }],
      ['memory_recall', { id: 'x', extra: true }],
    ]) {
      await rejectsWith(runtime.call(tool, args, { tenant: 'shop', user: 'lin' }), 'INVALID_INPUT')
    }
    // Non-string in `id` is rejected by the runtime parameter map as well.
    await rejectsWith(runtime.call('memory_recall', { id: 5 }, { tenant: 'shop', user: 'lin' }), 'INVALID_INPUT')
  } finally {
    await runtime.close()
  }
})

test('memory read output stays valid JSON within the 63 KiB runtime bound', async () => {
  const store = createMemoryCapabilityMemoryStore({ now: clock() })
  for (let index = 0; index < 10; index++) {
    await store.remember(owner, { text: String(index) + ':' + '记'.repeat(3990), tags: ['big'], namespace: 'bulk' })
  }
  const { runtime } = await memoryRuntime({ store, policy: { version: 1 } })
  try {
    const output = await runtime.call('memory_search', { limit: 10 }, { tenant: 'shop', user: 'lin' })
    assert.ok(Buffer.byteLength(output, 'utf8') <= 63_000)
    assert.ok(Buffer.byteLength(output, 'utf8') <= CAPABILITY_MEMORY_SEARCH_OUTPUT_BYTES + 4_000)
    const parsed = JSON.parse(output)
    assert.equal(parsed.truncated, true)
    assert.equal(Array.isArray(parsed.records), true)
    assert.ok(parsed.records.length >= 1 && parsed.records.length <= 10)
    for (const record of parsed.records) {
      assert.equal(typeof record.id, 'string')
      assert.equal(record.text.length <= 4_000, true)
      assert.equal(typeof record.score, 'number')
    }
    assert.ok(parsed.records.some((record) => record.text.includes('[truncated]')))

    // Escaping-heavy text is also bounded without breaking the JSON document.
    const quotes = createMemoryCapabilityMemoryStore({ now: clock() })
    for (let index = 0; index < 10; index++) {
      await quotes.remember(owner, { text: '"'.repeat(3_990) + String(index) })
    }
    const runtime2 = (await memoryRuntime({ store: quotes, policy: { version: 1 } })).runtime
    try {
      const quoted = await runtime2.call('memory_search', { limit: 10 }, { tenant: 'shop', user: 'lin' })
      assert.ok(Buffer.byteLength(quoted, 'utf8') <= 63_000)
      const parsedQuoted = JSON.parse(quoted)
      assert.equal(parsedQuoted.truncated, true)
      assert.ok(parsedQuoted.records.every((record) => record.text.length <= 4_000))
    } finally {
      await runtime2.close()
    }

    // Recall of a maximum-size record also stays well within bounds.
    const big = await quotes.remember(owner, { text: '记'.repeat(4000) })
    const recalled = await runtime2.call('memory_recall', { id: big.id }, { tenant: 'shop', user: 'lin' })
    assert.equal(JSON.parse(recalled).text.length, 4000)
  } finally {
    await runtime.close()
  }
})

test('createApp approval flow: remember suspends/approves once/rejects; forget deletes only on approval', async () => {
  const store = createMemoryCapabilityMemoryStore({ now: clock() })
  const { runtime } = await memoryRuntime({
    store,
    policy: allowPolicy(['memory_remember', 'memory_forget']),
    approval: {
      reviewer: (who, tool, args, review) => who.user === 'manager' && review.owner.user === 'lin' && tool.startsWith('memory_'),
      summary: (tool, args) => tool + ' ' + (typeof args.text === 'string' ? args.text.slice(0, 12) : args.id),
    },
  })
  try {
    const rememberArgs = {
      text: 'Remember: returns are accepted within seven days.',
      tags: ['policy'],
      namespace: 'returns',
      source: 'conversation',
    }
    const app = await appFor({ store, runtime, tool: 'memory_remember', args: rememberArgs })
    try {
      const pending = await app.run('customer-session', 'remember the returns policy')
      assert.equal(pending.status, 'pending_approval')
      assert.equal(pending.approval.tool, 'memory_remember')
      assert.equal(pending.approval.message, 'memory_remember Remember: re')
      assert.match(pending.runId, /^[0-9a-f-]{36}$/)
      // No record exists before approval.
      assert.deepEqual(await store.search(owner, {}), [])

      // The owner cannot approve their own write; the store stays unchanged.
      await rejectsWith(app.resume('customer-session', pending.runId, { decision: 'approve' }), 'DENIED')
      assert.deepEqual(await store.search(owner, {}), [])
      // The manager approves: the store write happens exactly once.
      const approved = await app.resume('manager-session', pending.runId, { decision: 'approve' })
      assert.equal(approved.status, 'completed')
      const stored = await store.search(owner, { query: 'returns', limit: 10 })
      assert.equal(stored.length, 1)
      assert.equal(stored[0].text, rememberArgs.text)
      assert.deepEqual(stored[0].tags, ['policy'])
      assert.equal(stored[0].namespace, 'returns')
      assert.equal(stored[0].source, 'conversation')
      // Repeating approve on a completed run does not execute again.
      const again = await app.resume('manager-session', pending.runId, { decision: 'approve' })
      assert.equal(again.status, 'completed')
      assert.equal((await store.search(owner, { limit: 10 })).length, 1)
    } finally {
      await app.close()
    }

    // Reject never writes.
    const rejecting = await appFor({ store, runtime, tool: 'memory_remember', args: { text: 'Rejected memory' } })
    try {
      const pending = await rejecting.run('customer-session', 'remember this too')
      assert.equal(pending.status, 'pending_approval')
      // The earlier approved record remains; the rejected write is not stored.
      assert.equal((await store.search(owner, { limit: 10 })).length, 1)
      assert.equal((await store.search(owner, { query: 'Rejected' })).length, 0)
      const rejected = await rejecting.resume('manager-session', pending.runId, { decision: 'reject' })
      assert.equal(rejected.status, 'rejected')
      assert.equal((await store.search(owner, { query: 'Rejected' })).length, 0)
      assert.equal((await store.search(owner, { limit: 10 })).length, 1)
    } finally {
      await rejecting.close()
    }

    // Forget: approval deletes exactly one record; reject leaves it untouched.
    const target = (await store.search(owner, { limit: 10 }))[0]
    const forgetApp = await appFor({ store, runtime, tool: 'memory_forget', args: { id: target.id } })
    try {
      const pending = await forgetApp.run('customer-session', 'forget it')
      assert.equal(pending.status, 'pending_approval')
      assert.equal(pending.approval.tool, 'memory_forget')
      await rejectsWith(forgetApp.resume('customer-session', pending.runId, { decision: 'approve' }), 'DENIED')
      assert.equal((await store.get(owner, target.id))?.id, target.id)
      const approved = await forgetApp.resume('manager-session', pending.runId, { decision: 'approve' })
      assert.equal(approved.status, 'completed')
      assert.equal(await store.get(owner, target.id), null)
      assert.deepEqual(await store.search(owner, { limit: 10 }), [])
    } finally {
      await forgetApp.close()
    }

    const kept = await store.remember(owner, { text: 'Keep me' })
    const rejectForget = await appFor({ store, runtime, tool: 'memory_forget', args: { id: kept.id } })
    try {
      const pending = await rejectForget.run('customer-session', 'keep it')
      const rejected = await rejectForget.resume('manager-session', pending.runId, { decision: 'reject' })
      assert.equal(rejected.status, 'rejected')
      assert.equal((await store.get(owner, kept.id))?.text, 'Keep me')
    } finally {
      await rejectForget.close()
    }
  } finally {
    await runtime.close()
  }
})

test('memory writes denied by policy/authorize before the store; missing reviewer blocks; lost reply stays running', async () => {
  // Spy store to prove zero store calls on denial and exactly-once on approval.
  const calls = { remember: 0, get: 0, search: 0, forget: 0 }
  const memory = createMemoryCapabilityMemoryStore({ now: clock() })
  const spy = {
    async remember(scope, input) { calls.remember += 1; return memory.remember(scope, input) },
    async get(scope, id) { calls.get += 1; return memory.get(scope, id) },
    async search(scope, query) { calls.search += 1; return memory.search(scope, query) },
    async forget(scope, id) { calls.forget += 1; return memory.forget(scope, id) },
  }
  let hostAllow = true
  const denied = await memoryRuntime({
    store: spy,
    policy: allowPolicy(['memory_remember', 'memory_forget']),
    approval: { reviewer: () => true },
    authorize: () => hostAllow,
  })
  try {
    const remember = denied.runtime.tools.find((tool) => tool.name === 'memory_remember')
    hostAllow = false
    await rejectsWith(remember.invoke({ text: 'Denied write' }, { principal: owner, signal: signal() }), 'DENIED')
    await rejectsWith(denied.runtime.call('memory_remember', { text: 'Denied write' }, { tenant: 'shop', user: 'lin' }), 'DENIED')
    await rejectsWith(denied.runtime.call('memory_search', { query: 'x' }, { tenant: 'shop', user: 'lin' }), 'DENIED')
    assert.equal(calls.remember, 0)
    assert.equal(calls.search, 0)
    assert.deepEqual(await memory.search(owner, {}), [])
    // A tenant outside the allowlist is also denied before the store.
    hostAllow = true
    await rejectsWith(denied.runtime.call('memory_remember', { text: 'Other tenant' }, { tenant: 'other', user: 'lin' }), 'DENIED')
    assert.equal(calls.remember, 0)
  } finally {
    await denied.runtime.close()
  }

  // Missing reviewer: writes stay blocked and unreachable.
  const missingReviewer = await memoryRuntime({ store: spy, policy: allowPolicy(['memory_remember', 'memory_forget']) })
  try {
    const memoryDescriptor = (await missingReviewer.runtime.list())[0]
    assert.ok(memoryDescriptor.blocked.some((entry) => entry.name === 'memory_remember'))
    await rejectsWith(missingReviewer.runtime.call('memory_remember', { text: 'x' }, { tenant: 'shop', user: 'lin' }), 'DENIED')
    assert.equal(calls.remember, 0)
  } finally {
    await missingReviewer.runtime.close()
  }

  // Lost reply: the store commits then reports an error; approval stays running and a
  // reconcile decision does not re-run the write (default reconcile is null).
  let lostCalls = 0
  const lostStore = {
    async remember(scope, input) {
      lostCalls += 1
      await memory.remember(scope, input)
      throw new Error('response lost after commit')
    },
    async get(scope, id) { return memory.get(scope, id) },
    async search(scope, query) { return memory.search(scope, query) },
    async forget(scope, id) { return memory.forget(scope, id) },
  }
  const lost = await memoryRuntime({
    store: lostStore,
    policy: allowPolicy(['memory_remember']),
    approval: { reviewer: () => true },
  })
  try {
    const app = await appFor({ store: lostStore, runtime: lost.runtime, tool: 'memory_remember', args: { text: 'Lost reply memory' } })
    try {
      const pending = await app.run('customer-session', 'remember with lost reply')
      const running = await app.resume('manager-session', pending.runId, { decision: 'approve' })
      assert.equal(running.status, 'running')
      assert.equal(lostCalls, 1)
      assert.equal((await memory.search(owner, { query: 'Lost' })).length, 1)
      // Default reconcile (null receipt) leaves the run running and never writes again.
      const still = await app.resume('manager-session', pending.runId, { decision: 'reconcile' })
      assert.equal(still.status, 'running')
      assert.equal(lostCalls, 1)
      assert.equal((await memory.search(owner, { query: 'Lost' })).length, 1)
    } finally {
      await app.close()
    }
  } finally {
    await lost.runtime.close()
  }

  // A host-supplied reconcile receipt resolves the lost reply without another write.
  const reconciled = await memoryRuntime({
    store: lostStore,
    policy: allowPolicy(['memory_remember']),
    approval: {
      reviewer: () => true,
      reconcile: (context) => context.tool === 'memory_remember'
        ? { status: 'completed', output: JSON.stringify({ id: 'recovered', forgotten: false }) }
        : null,
    },
  })
  try {
    const app = await appFor({ store: lostStore, runtime: reconciled.runtime, tool: 'memory_remember', args: { text: 'Reconcile memory' } })
    try {
      const pending = await app.run('customer-session', 'remember reconciled')
      const running = await app.resume('manager-session', pending.runId, { decision: 'approve' })
      assert.equal(running.status, 'running')
      const before = lostCalls
      const settled = await app.resume('manager-session', pending.runId, { decision: 'reconcile' })
      assert.equal(settled.status, 'completed')
      assert.equal(lostCalls, before)
    } finally {
      await app.close()
    }
  } finally {
    await reconciled.runtime.close()
  }
})

test('audit events never contain memory text, tags, queries or ids; errors do not echo content', async () => {
  const audit = createMemoryCapabilityAuditSink()
  const store = createMemoryCapabilityMemoryStore({ now: clock() })
  const { runtime } = await memoryRuntime({
    store,
    policy: allowPolicy(['memory_remember', 'memory_forget']),
    approval: { reviewer: () => true },
    audit,
  })
  const SECRET_TEXT = 'SECRET_MEMORY_TEXT_9f3a'
  const SECRET_TAG = 'SECRET_TAG_7c1b'
  const SECRET_QUERY = 'SECRET_QUERY_5d2e'
  try {
    // Remember through the real approval flow so the provider invocation is audited.
    const app = await appFor({
      store,
      runtime,
      tool: 'memory_remember',
      args: { text: SECRET_TEXT, tags: [SECRET_TAG], namespace: 'private-ns', source: 'private-source' },
    })
    try {
      const pending = await app.run('customer-session', 'remember')
      assert.equal((await app.resume('manager-session', pending.runId, { decision: 'approve' })).status, 'completed')
    } finally {
      await app.close()
    }
    const record = (await store.search(owner, { query: SECRET_TEXT }))[0]
    assert.equal(record.text, SECRET_TEXT)

    await runtime.call('memory_search', { query: SECRET_QUERY }, { tenant: 'shop', user: 'lin' })
    await runtime.call('memory_recall', { id: record.id }, { tenant: 'shop', user: 'lin' })
    await rejectsWith(runtime.call('memory_recall', { id: 'missing-id' }, { tenant: 'shop', user: 'lin' }), 'DENIED')
    await rejectsWith(runtime.call('memory_search', { query: 'q'.repeat(513) }, { tenant: 'shop', user: 'lin' }), 'INVALID_INPUT')

    const events = audit.events
    assert.ok(events.length >= 4)
    for (const event of events) {
      assert.deepEqual(Object.keys(event).sort().filter((key) => !['type', 'tenant', 'user', 'app', 'tool', 'source', 'provider', 'version', 'outcome', 'code', 'durationMs', 'at'].includes(key)), [])
      assert.equal('args' in event, false)
    }
    const serialized = JSON.stringify(events)
    for (const secret of [SECRET_TEXT, SECRET_TAG, SECRET_QUERY, 'private-ns', 'private-source', 'missing-id']) {
      assert.equal(serialized.includes(secret), false, 'audit must not contain ' + secret)
    }
    assert.ok(events.some((event) => event.type === 'capability.invoke' && event.tool === 'memory_remember' && event.outcome === 'ok'))
    assert.ok(events.some((event) => event.type === 'capability.invoke' && event.tool === 'memory_search' && event.outcome === 'ok'))
    assert.ok(events.some((event) => event.tool === 'memory_recall' && event.outcome === 'error' && event.code === 'DENIED'))
    assert.ok(events.some((event) => event.tool === 'memory_search' && event.outcome === 'error' && event.code === 'INVALID_INPUT'))

    // Provider validation errors never echo memory content either.
    const long = 'x'.repeat(5_000)
    const provider = nativeMemoryProvider({ store })
    let message = ''
    await assert.rejects(
      provider.invoke('memory_remember', { text: long }, { principal: owner, signal: signal() }),
      (error) => { message = error.message; return error.code === 'INVALID_INPUT' },
    )
    assert.equal(message.includes(long), false)
    assert.match(message, /Invalid capability memory input/)
  } finally {
    await runtime.close()
  }
})

test('no silent capture: conversation text and model output are never stored without an explicit approved memory_remember', async () => {
  const store = createMemoryCapabilityMemoryStore({ now: clock() })
  const { runtime } = await memoryRuntime({ store, policy: allowPolicy(['memory_remember', 'memory_forget']), approval: { reviewer: () => true } })
  try {
    const agent = createAgent({
      model: { script: scripted('Noted. I will remember that your favorite color is blue.') },
      tools: [...runtime.tools],
    })
    const result = await agent.run('Please remember that my favorite color is blue and my code is 1234.', owner)
    assert.match(result.text, /blue/)
    // Neither the prompt, the reply, nor the tool list capture anything.
    assert.deepEqual(await store.search(owner, { limit: 10 }), [])
    assert.equal(await store.search(owner, { query: 'blue' }).then((records) => records.length), 0)
    const search = JSON.parse(await runtime.call('memory_search', { query: 'blue' }, { tenant: 'shop', user: 'lin' }))
    assert.deepEqual(search, { records: [], truncated: false })

    // A model that calls memory_remember without an approval scope does not write either.
    const directAgent = createAgent({
      model: { script: scripted({ tool: 'memory_remember', args: { text: 'unapproved capture' } }) },
      tools: [...runtime.tools],
    })
    await assert.rejects(directAgent.run('remember this', owner), (error) => error.code === 'NOT_CONFIGURED')
    assert.deepEqual(await store.search(owner, { limit: 10 }), [])
  } finally {
    await runtime.close()
  }
})

test('provider interface: custom store scoping, capabilityId, fixed error mapping, defaults and validation', async () => {
  const calls = []
  let held = null
  const custom = {
    async remember(scope, input) {
      calls.push({ op: 'remember', scope, input })
      held = {
        id: 'record-1', revision: 1, text: input.text, tags: [...(input.tags ?? [])],
        ...(input.namespace ? { namespace: input.namespace } : {}),
        ...(input.source ? { source: input.source } : {}),
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }
      return held
    },
    async get(scope, id) { calls.push({ op: 'get', scope, id }); return held && held.id === id ? held : null },
    async search(scope, query) { calls.push({ op: 'search', scope, query }); return held ? [held] : [] },
    async forget(scope, id) {
      calls.push({ op: 'forget', scope, id })
      if (!held || held.id !== id) throw new AppError('DENIED', 'missing')
      held = null
      return { id, forgotten: true }
    },
  }
  const provider = nativeMemoryProvider({ store: custom, capabilityId: 'team-memory' })
  assert.equal(provider.id, 'team-memory')
  assert.equal(provider.source, 'native')
  const ctx = { principal: owner, signal: signal() }
  const remembered = JSON.parse(await provider.invoke('memory_remember', { text: 'Custom seam', tags: ['a'], namespace: 'ns', source: 'src' }, ctx))
  assert.deepEqual(remembered, { id: 'record-1', revision: 1, createdAt: '2026-01-01T00:00:00.000Z' })
  assert.deepEqual(calls[0], {
    op: 'remember',
    scope: { tenant: 'shop', user: 'lin' },
    input: { text: 'Custom seam', tags: ['a'], namespace: 'ns', source: 'src' },
  })
  const searched = JSON.parse(await provider.invoke('memory_search', { query: 'custom' }, ctx))
  assert.equal(searched.records.length, 1)
  assert.equal(searched.records[0].score > 0, true)
  assert.equal(calls[1].op, 'search')
  assert.deepEqual(calls[1].scope, { tenant: 'shop', user: 'lin' })
  const recalled = JSON.parse(await provider.invoke('memory_recall', { id: 'record-1' }, ctx))
  assert.equal(recalled.text, 'Custom seam')
  assert.equal('score' in recalled, false)
  assert.deepEqual(JSON.parse(await provider.invoke('memory_forget', { id: 'record-1' }, ctx)), { id: 'record-1', forgotten: true })
  assert.equal(calls.map((call) => call.op).join(','), 'remember,search,get,forget')

  // Store errors: AppError codes propagate, unexpected errors become TOOL_FAILED; fixed messages.
  const failing = nativeMemoryProvider({
    store: {
      async remember() { throw new AppError('TENANT_BUSY', 'store full') },
      async get() { throw new Error('boom secret text') },
      async search() { throw new Error('boom secret text') },
      async forget() { throw new AppError('DENIED', 'nope') },
    },
  })
  await rejectsWith(failing.invoke('memory_remember', { text: 'x' }, ctx), 'TENANT_BUSY')
  const boom = await rejectsWith(failing.invoke('memory_search', {}, ctx), 'TOOL_FAILED')
  assert.equal(boom.message.includes('secret text'), false)
  await rejectsWith(failing.invoke('memory_recall', { id: 'x' }, ctx), 'TOOL_FAILED')
  await rejectsWith(failing.invoke('memory_forget', { id: 'x' }, ctx), 'DENIED')
  await rejectsWith(failing.invoke('memory_missing', {}, ctx), 'DENIED')

  // Default store is an ephemeral in-memory store; invalid options fail closed.
  const defaultProvider = nativeMemoryProvider()
  assert.equal(defaultProvider.id, 'memory')
  const described = await defaultProvider.describe()
  assert.deepEqual(described.tools.map((tool) => tool.name).sort(), [...CAPABILITY_MEMORY_TOOL_NAMES].sort())
  assert.deepEqual(await defaultProvider.describe().then((value) => value.tools.filter((tool) => tool.readOnly).map((tool) => tool.name).sort()), ['memory_recall', 'memory_search'])
  await rejectsWith(defaultProvider.invoke('memory_recall', { id: 'x' }, ctx), 'DENIED')
  for (const bad of [null, 'memory', [], { store: {} }, { store: { remember() {}, get() {}, search() {} } }, { capabilityId: 'bad id' }, { capabilityId: 5 }]) {
    assert.throws(() => nativeMemoryProvider(bad), { code: 'INVALID_INPUT' })
  }
})

test('provider and CLI: memory tools are discoverable; credentials-free read smoke; writes blocked in CLI', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-memory-cli-'))
  try {
    const run = (args, cwd = dir) => {
      const result = spawnSync(process.execPath, [cli, 'capabilities', ...args], { cwd, encoding: 'utf8', timeout: 60_000 })
      let output
      try { output = JSON.parse(result.stdout) } catch { output = undefined }
      let error
      try { error = JSON.parse(result.stderr.trim().split('\n').at(-1)) } catch { error = undefined }
      return { status: result.status, stdout: result.stdout, stderr: result.stderr, output, error }
    }
    const list = run(['list', '--json'])
    assert.equal(list.status, 0, list.stderr)
    const memory = list.output.capabilities.find((capability) => capability.id === 'memory')
    assert.ok(memory, 'CLI must list the native memory pack')
    assert.equal(memory.source, 'native')
    assert.equal(memory.health.state, 'ready')
    assert.deepEqual(memory.tools.map((tool) => tool.name).sort(), ['memory_recall', 'memory_search'])
    assert.ok(memory.tools.every((tool) => tool.readOnly === true && tool.exposed && tool.allowed))
    assert.ok(memory.blocked.some((entry) => entry.name === 'memory_remember' && entry.reason === 'approval reviewer not configured'))
    assert.ok(memory.blocked.some((entry) => entry.name === 'memory_forget' && entry.reason === 'approval reviewer not configured'))

    const tools = run(['tools', '--tenant', 'shop', '--json'])
    assert.equal(tools.status, 0, tools.stderr)
    const names = tools.output.tools.map((tool) => tool.name)
    assert.ok(names.includes('memory_search') && names.includes('memory_recall'))
    assert.equal(names.includes('memory_remember'), false)
    assert.equal(names.includes('memory_forget'), false)

    // Default-enabled native memory reads work from the CLI with an empty in-memory store.
    const search = run(['call', 'memory_search', '{"query":"anything"}', '--tenant', 'shop', '--json'])
    assert.equal(search.status, 0, search.stderr)
    assert.equal(search.output.tool, 'memory_search')
    assert.deepEqual(JSON.parse(search.output.text), { records: [], truncated: false })
    const recall = run(['call', 'memory_recall', '{"id":"missing"}', '--tenant', 'shop'])
    assert.equal(recall.status, 1)
    assert.equal(recall.error.code, 'DENIED')
    // Write tools are blocked in the CLI (no approval reviewer configured) -> DENIED.
    const remember = run(['call', 'memory_remember', '{"text":"x"}', '--tenant', 'shop', '--json'])
    assert.equal(remember.status, 1)
    assert.equal(remember.error.code, 'DENIED')
    const forget = run(['call', 'memory_forget', '{"id":"x"}', '--tenant', 'shop', '--json'])
    assert.equal(forget.status, 1)
    assert.equal(forget.error.code, 'DENIED')

    // A policy can disable default-enabled memory reads for a tenant.
    const policy = join(dir, 'dsh.capabilities.json')
    await writeFile(policy, JSON.stringify({ version: 1, tenants: { shop: { deny: ['memory_search'] } } }), { mode: 0o600 })
    const denied = run(['call', 'memory_search', '{}', '--tenant', 'shop', '--config', policy, '--json'])
    assert.equal(denied.status, 1)
    assert.equal(denied.error.code, 'DENIED')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
