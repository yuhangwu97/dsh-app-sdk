import assert from 'node:assert/strict'
import test from 'node:test'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { syncKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'
import { startDemoServer } from '../examples/server.mjs'

const item = { op: 'upsert', id: 'manual', markdown: 'internal note' }
const input = { changes: [item] }
const who = { tenant: 'a', user: 'writer' }
const ingestion = { source: 'docs', readers: ['writer'], authorize: (p) => p.user === 'writer' }
const denied = { code: 'DENIED' }

function create(policy, authenticate = () => who) {
  return createTenantGateway({ authenticate, tenants: [{ tenant: 'a', agent: {}, ...policy }] })
}

test('ingestion is opt-in, preflights authorization and keeps ACLs server-owned', async () => {
  const knowledge = markdownKnowledge()
  const invalid = { code: 'INVALID_INPUT' }
  await assert.rejects(create({ knowledge }).sync('x', input), { code: 'NOT_CONFIGURED' })
  for (const bad of [{}, { ...ingestion, readers: [] }, { ...ingestion, authorize: null }])
    assert.throws(() => create({ knowledge, ingestion: bad }), invalid)
  assert.throws(() => create({ knowledge: { search: async () => [] }, ingestion }), invalid)
  const readers = ['writer']
  const events = []
  const gateway = create({
    knowledge,
    ingestion: { ...ingestion, readers },
    onAudit: (e) => events.push(e),
  })
  readers.push('guest')
  for (const bad of [
    { ...input, source: 'private' },
    { ...input, tenant: 'b' },
    { changes: [] },
    { changes: [{ ...item, readers: ['guest'] }] },
    { changes: Array(101).fill(item) },
  ]) {
    await assert.rejects(gateway.sync('x', bad), invalid)
  }
  const preview = await gateway.sync('x', { ...input, dryRun: true })
  assert.deepEqual(preview.results, [{ id: 'manual', status: 'created' }])
  assert.deepEqual(await gateway.search('x', 'internal'), [])
  const {
    results: [{ revision }],
  } = await gateway.sync('x', input)
  assert.ok(revision)
  assert.equal((await gateway.search('x', 'internal'))[0].revision, revision)
  assert.deepEqual(await knowledge.search('internal', { ...who, user: 'guest' }), [])
  await assert.rejects(gateway.sync('x', { changes: [{ ...item, markdown: 'replace' }] }), invalid)
  const update = await gateway.sync('x', {
    changes: [{ ...item, markdown: 'updated', expectedRevision: revision }],
  })
  assert.equal(update.updated, 1)
  const remove = { op: 'remove', id: item.id, expectedRevision: revision }
  await assert.rejects(gateway.sync('x', { changes: [remove] }), invalid)
  await gateway.sync('x', {
    changes: [{ ...remove, expectedRevision: update.results[0].revision }],
  })
  assert.deepEqual(await gateway.search('x', 'updated'), [])
  assert.equal(events.filter((e) => e.operation === 'sync' && e.status === 'succeeded').length, 4)
  assert.ok(!JSON.stringify(events).includes('manual'))
})

test('same IDs remain tenant-bound, even for writers. Other sources are protected', async () => {
  const knowledge = markdownKnowledge()
  const gateway = createTenantGateway({
    authenticate: (tenant) => ({ tenant, user: 'writer' }),
    tenants: ['a', 'b'].map((tenant) => ({ tenant, agent: {}, knowledge, ingestion })),
  })
  await Promise.all([
    gateway.sync('a', input),
    gateway.sync('b', { changes: [{ ...item, markdown: 'external' }] }),
  ])
  assert.deepEqual(await gateway.search('b', 'internal'), [])
  assert.deepEqual(await gateway.search('a', 'external'), [])
  await syncKnowledge(knowledge, {
    tenant: 'b',
    source: 'private',
    changes: [{ ...item, id: 'private' }],
  })
  await assert.rejects(
    gateway.sync('b', { changes: [{ ...item, id: 'private' }], dryRun: true }),
    denied,
  )
})

test('revalidate writer grant and session before committing. Deny the entire batch on preflight', async () => {
  for (const kind of ['session', 'grant', 'cancel', 'forbidden']) {
    const knowledge = markdownKnowledge()
    const abort = new AbortController()
    let active = true,
      count = 0
    const gateway = create(
      {
        knowledge,
        ingestion: {
          ...ingestion,
          authorize(p, changes) {
            assert.ok(Object.isFrozen(changes) && Object.isFrozen(changes[0]))
            if (kind === 'session') active = false
            if (kind === 'cancel') abort.abort()
            if (kind === 'grant') return ++count === 1
            return kind !== 'forbidden' || !changes.some((item) => item.id === 'forbidden')
          },
        },
      },
      () => (active ? who : null),
    )
    await assert.rejects(
      gateway.sync('x', { changes: [item, { ...item, id: 'forbidden' }] }, abort.signal),
      kind === 'cancel' ? { name: 'AbortError' } : denied,
    )
    assert.deepEqual(await knowledge.search('internal', who), [])
  }
})

test('HTTP demo requires opt-in and a separate editor, rejects extra identity and ACL inputs', async () => {
  for (const editing of [false, true]) {
    await using server = await startDemoServer({ editing })
    const post = (token, body, path = 'sync') =>
      fetch('http://127.0.0.1:' + server.address().port + '/v1/' + path, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    assert.equal((await post('demo-session', input)).status, editing ? 403 : 503)
    assert.equal((await post('demo-editor', input)).status, editing ? 200 : 403)
    if (!editing) continue
    assert.equal(
      (await post('demo-editor', { changes: [{ ...item, readers: ['lin'] }] })).status,
      400,
    )
    assert.deepEqual(await (await post('demo-session', { query: 'internal' }, 'search')).json(), [])
    assert.equal(
      (await (await post('demo-editor', { query: 'internal' }, 'search')).json())[0].text,
      item.markdown,
    )
  }
})

test('standalone search does not return stale documents after reader access is withdrawn', async () => {
  const gateway = create({
    knowledge: {
      async search() {
        return [{ id: 'private', revision: '1', text: 'removed' }]
      },
      async reload() {
        return []
      },
    },
  })
  await assert.rejects(gateway.search('x', 'private'), { code: 'INSUFFICIENT_EVIDENCE' })
})

test('preview and unchanged reports require a current grant before disclosing revisions', async () => {
  const knowledge = markdownKnowledge()
  await create({ knowledge, ingestion }).sync('x', input)
  for (const dryRun of [true, false]) {
    let attempts = 0
    const gateway = create({
      knowledge,
      ingestion: { ...ingestion, authorize: () => ++attempts === 1 },
    })
    await assert.rejects(gateway.sync('x', { ...input, dryRun }), denied)
  }
})

test('conflict receipts stop before the losing write and require a current grant', async () => {
  for (const revoke of [false, true]) {
    const knowledge = markdownKnowledge()
    let allowed = true
    const gateway = create({
      knowledge,
      ingestion: { ...ingestion, authorize: () => allowed },
    })
    const second = { ...item, id: 'second' }
    const { results } = await gateway.sync('x', { changes: [item, second] })
    const upsert = knowledge.upsert.bind(knowledge)
    knowledge.upsert = (doc, expected) => {
      if (doc.id === 'second') {
        upsert({ ...doc, revision: 'concurrent', markdown: 'winner' }, expected)
        allowed = !revoke
      }
      upsert(doc, expected)
    }
    const changes = [
      item,
      { ...item, id: 'first', markdown: 'committed' },
      { ...second, expectedRevision: results[1].revision, markdown: 'loser' },
      { ...item, id: 'last', markdown: 'unattempted' },
    ]
    let error
    await assert.rejects(gateway.sync('x', { changes, reportPartial: true }), (e) => {
      error = e
      return e.code === (revoke ? 'DENIED' : 'REVISION_CONFLICT')
    })
    const [saved] = await knowledge.search('committed', who)
    const receipts = [
      { id: item.id, status: 'unchanged', revision: results[0].revision },
      { id: 'first', status: 'created', revision: saved.revision },
    ]
    assert.deepEqual(error.completed, revoke ? undefined : receipts)
    assert.deepEqual(await knowledge.search('loser unattempted', who), [])
    assert.equal((await knowledge.search('winner', who))[0].revision, 'concurrent')
  }
})
