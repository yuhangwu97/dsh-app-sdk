import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import {
  createAgentTeam,
  memoryCheckpointStore,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createAuditJournal,
} from '@yuhangwu97/dsh-app-sdk/governance'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const who = { tenant: 'private-tenant', user: 'private-employee' }
const auditor = { ...who, user: 'private-auditor' }
const other = { ...auditor, tenant: 'other' }
const source = { id: 'private-doc', revision: 'private-revision', text: 'private-policy' }
const denied = { code: 'DENIED' }
const unavailable = {
  code: 'RUNTIME_FAILED',
  message: 'RUNTIME_FAILED · Audit journal unavailable',
}
const journal = (options) =>
  createAuditJournal({
    tenant: who.tenant,
    secret: 'test-only:'.repeat(4),
    store: memoryCheckpointStore(),
    authorizeRead: (p) => p.user === auditor.user,
    ...options,
  })
function gateway(audit, options = {}, authenticate = () => who) {
  return createTenantGateway({
    authenticate,
    tenants: [
      {
        tenant: who.tenant,
        knowledge: { search: async () => [source] },
        agent: {},
        audit,
        ...options,
      },
    ],
  })
}
const search = (g) => g.search('private-session', 'private-query')

test('a mapped request has one ID across citations, model usage, approval and receipt', async () => {
  let stored, event
  const base = memoryCheckpointStore()
  const options = {
    store: {
      ...base,
      async compareAndSwap(key, old, next) {
        stored = next
        return base.compareAndSwap(key, old, next)
      },
    },
    rates: { inputPerMillion: 1, outputPerMillion: 2 },
    authorizeRecord: (p, rec) => p.user === auditor.user && Object.isFrozen(rec),
  }
  const audit = journal(options)
  const g = gateway(audit, {
    agent: {
      model: { script: scripted(JSON.stringify({ answer: 'private-answer', citations: [1] })) },
      onTrace: (t) => {
        t.operations[0].status = 'cancelled'
        t.usage.inputTokens = -1
        throw Error('private-observer')
      },
    },
    onAudit: (e) => {
      event = e
    },
  })
  assert.equal(
    (await g.ask('private-session', 'private-query', 'private-question')).answer,
    'private-answer',
  )
  const { requestId } = event
  const approval = { kind: 'approval', status: 'approved', requestId, reference: 'private-review' }
  await assert.rejects(audit.record(who, approval), denied)
  await assert.rejects(audit.record(other, approval), denied)
  await assert.rejects(audit.record(auditor, { ...approval, requestId: randomUUID() }), denied)
  await assert.rejects(audit.record(auditor, { ...approval, status: 'confirmed' }), {
    code: 'INVALID_INPUT',
  })
  await assert.rejects(audit.record(auditor, { ...approval, body: 'private-payload' }), {
    code: 'INVALID_INPUT',
  })
  await audit.record(auditor, approval)
  await audit.record(auditor, {
    kind: 'receipt',
    status: 'confirmed',
    requestId,
    reference: 'private-ref',
  })
  const reopened = journal(options)
  const rows = await reopened.read(auditor, requestId)
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['started', 'completed', 'approval', 'receipt'],
  )
  assert.deepEqual(
    rows.map((r) => r.sequence),
    [1, 2, 3, 4],
  )
  assert.equal(rows[0].actor, audit.fingerprint('actor', who.user))
  assert.equal(rows[2].actor, audit.fingerprint('actor', auditor.user))
  assert.equal(rows[3].reference, audit.fingerprint('reference', 'private-ref'))
  assert.deepEqual(rows[1].citations, [
    {
      id: audit.fingerprint('document', source.id),
      revision: audit.fingerprint('revision', source.revision),
    },
  ])
  const [span] = rows[1].traces
  assert.equal(span.model, audit.fingerprint('model', 'script'))
  assert.equal(span.operations[0].status, 'succeeded')
  assert.equal(span.usage.inputTokens, 10)
  assert.equal(span.estimatedCost, 0.00002)
  assert.equal(rows[1].operation, 'ask')
  assert.equal(rows[1].status, 'succeeded')
  assert.equal((await audit.verify(auditor)).count, 4)
  assert.doesNotMatch(stored, /private-|test-only/)
  assert.deepEqual(await audit.read(auditor, randomUUID()), [])
  await assert.rejects(journal({ store: base }).record(auditor, approval), denied)
})

test('team and tool spans stay associated with their gateway request without raw tool names', async () => {
  const audit = journal()
  const spans = []
  const team = createAgentTeam({
    supervisor: {
      model: {
        script: scripted(
          { tool: 'delegate', args: { specialist: 'private_orders', task: 'private-task' } },
          'private-answer',
        ),
      },
    },
    specialists: [
      {
        name: 'private_orders',
        description: 'order status',
        agent: {
          model: { script: scripted({ tool: 'private_lookup', args: {} }, 'private-result') },
          tools: [
            tool({
              name: 'private_lookup',
              description: 'order status',
              input: z.object({}),
              output: z.string(),
              authorize: () => true,
              execute: () => 'private-data',
            }),
          ],
        },
      },
    ],
    authorize: () => true,
    requiredSpecialists: ['private_orders'],
    onTrace: (t) => spans.push(t),
  })
  const g = gateway(audit, { team })
  const result = await g.team('private-session', 'private-request')
  const [, row] = await audit.read(auditor)
  assert.equal(row.traces.length, 2)
  assert.deepEqual(
    row.traces.map((t) => t.spanId),
    spans.map((t) => t.spanId),
  )
  assert.ok(row.traces.every((t) => t.traceId === result.trace.traceId))
  const member = row.traces.find((t) => t.role === 'specialist')
  assert.equal(member.specialist, audit.fingerprint('specialist', 'private_orders'))
  assert.equal(
    member.operations.find((o) => o.kind === 'tool').tool,
    audit.fingerprint('tool', 'private_lookup'),
  )
  assert.doesNotMatch(JSON.stringify(row), /private/)
})

test('different tenants cannot read or copy journals, even with the same configured key', async () => {
  const store = memoryCheckpointStore()
  let raw
  const audit = journal({
    store: {
      ...store,
      compareAndSwap: (k, prev, next) => {
        raw = next
        return store.compareAndSwap(k, prev, next)
      },
    },
  })
  await search(gateway(audit))
  await assert.rejects(audit.read(other), denied)
  await assert.rejects(audit.verify(who), denied)
  await assert.rejects(audit.prune(auditor), denied)
  assert.throws(() => journal({ store: { ...store, tenant: other.tenant } }), denied)
  const second = journal({ tenant: other.tenant, store })
  assert.deepEqual(await second.read(other), [])
  assert.notEqual(second.fingerprint('actor', 'someone'), audit.fingerprint('actor', 'someone'))
  assert.throws(() => gateway(second), { code: 'INVALID_INPUT' })
  assert.throws(() => journal({ rates: {} }), { code: 'INVALID_INPUT' })
  assert.throws(() => journal({ secret: 'short' }), { code: 'INVALID_INPUT' })
  await assert.rejects(
    journal({ tenant: other.tenant, store: { ...store, read: async () => raw } }).read(other),
    unavailable,
  )
  await assert.rejects(
    journal({ store, secret: 'other-test-key-'.repeat(3) }).verify(auditor),
    unavailable,
  )
  await assert.rejects(journal({ store, maxEntries: 10 }).verify(auditor), unavailable)
  let granted = true
  const restricted = journal({
    authorizeRead: () => granted,
    store: {
      ...store,
      read: async () => {
        granted = false
        return raw
      },
    },
  })
  await assert.rejects(restricted.read(auditor), denied)
  const changed = raw.replace('succeeded', 'cancelled')
  const damaged = journal({ store: { ...store, read: async () => changed } })
  await assert.rejects(damaged.verify(auditor), unavailable)
  await assert.rejects(search(gateway(damaged)), unavailable)
})

test('concurrent workers share a bounded per-tenant sequence and persist mapped denials', async () => {
  const store = memoryCheckpointStore()
  const audits = [journal({ store }), journal({ store })]
  const gateways = audits.map((a) => gateway(a, { maxConcurrent: 10 }))
  await Promise.all(Array.from({ length: 8 }, (_, i) => search(gateways[i % 2])))
  const rows = await audits[0].read(auditor)
  assert.deepEqual(
    rows.map((r) => r.sequence),
    Array.from({ length: 16 }, (_, i) => i + 1),
  )
  assert.equal(new Set(rows.map((r) => r.requestId)).size, 8)
  for (const { requestId } of rows) {
    const pair = await audits[1].read(auditor, requestId)
    assert.deepEqual(
      pair.map((r) => r.kind),
      ['started', 'completed'],
    )
  }
  await assert.rejects(search(gateway(audits[1], { authorizeOperation: () => false })), denied)
  await assert.rejects(search(gateway(audits[1], {}, () => null)), denied)
  assert.deepEqual(
    (await audits[0].read(auditor)).slice(16).map((r) => r.status),
    ['started', 'denied'],
  )
})

test('expiry hides records and authorized pruning persists the removal without resetting sequence', async () => {
  let time = 0
  const audit = journal({
    now: () => time,
    maxEntries: 3,
    retentionMs: 20,
    authorizePrune: () => true,
  })
  const g = gateway(audit)
  await search(g)
  time = 10
  await search(g)
  assert.deepEqual(
    (await audit.read(auditor)).map((r) => r.sequence),
    [2, 3, 4],
  )
  time = 20
  assert.deepEqual(
    (await audit.read(auditor)).map((r) => r.sequence),
    [3, 4],
  )
  assert.equal(await audit.prune(auditor), 1)
  time = 30
  assert.equal(await audit.prune(auditor), 2)
  assert.equal((await audit.verify(auditor)).sequence, 6)
  assert.equal(await audit.prune(auditor), 0)
  time = 25
  await assert.rejects(search(g), unavailable)
})

test('required writes fail closed and never retry uncertain commits', async () => {
  let writes = 0,
    actions = 0
  const store = memoryCheckpointStore()
  const audit = journal({
    store: {
      ...store,
      async compareAndSwap(...args) {
        ++writes
        if (writes === 1) throw Error('private-unavailable')
        const result = await store.compareAndSwap(...args)
        if (writes === 3) throw Error('private-ack-lost')
        return result
      },
    },
  })
  const events = []
  const g = gateway(audit, {
    knowledge: {
      search: async () => {
        actions++
        return [source]
      },
    },
    onAudit: (e) => events.push(e.status),
  })
  await assert.rejects(search(g), unavailable)
  assert.equal(actions, 0)
  await assert.rejects(search(g), unavailable)
  assert.equal(writes, 3)
  assert.deepEqual(events, ['failed', 'failed'])
  assert.deepEqual(
    (await audit.read(auditor)).map((r) => r.status),
    ['started', 'succeeded'],
  )
})

test('revocation while committing an audit entry withholds a result and records why', async () => {
  const store = memoryCheckpointStore()
  let writes = 0,
    allowed = true,
    event
  const audit = journal({
    store: {
      ...store,
      async compareAndSwap(...args) {
        const result = await store.compareAndSwap(...args)
        if (++writes === 2) allowed = false
        return result
      },
    },
  })
  const g = gateway(
    audit,
    {
      onAudit: (e) => {
        event = e
      },
    },
    () => (allowed ? who : null),
  )
  await assert.rejects(search(g), denied)
  assert.equal(event.status, 'denied')
  const last = (await audit.read(auditor, event.requestId)).at(-1)
  assert.equal(last.kind, 'withheld')
  assert.equal(last.status, 'denied')
})

test('a separately saved checkpoint rejects a lost or rolled-back snapshot', async () => {
  let saved = null
  const audit = journal({
    store: {
      read: () => saved,
      compareAndSwap: (_key, _old, next) => {
        saved = next
        return true
      },
    },
  })
  await search(gateway(audit))
  const snapshot = saved
  const before = await audit.verify(auditor)
  await search(gateway(audit))
  const after = await audit.verify(auditor, before)
  assert.equal(after.sequence, before.sequence + 2)
  saved = snapshot
  await assert.rejects(audit.verify(auditor, after), unavailable)
  await assert.rejects(audit.verify(auditor, { ...before, head: '0'.repeat(64) }), unavailable)
  saved = null
  await assert.rejects(audit.verify(auditor, before), unavailable)
})
