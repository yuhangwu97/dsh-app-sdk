import assert from 'node:assert/strict'
import test from 'node:test'
import { askKnowledge, markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createKnowledgeGovernance } from '../dist/governance/governance.js'

const who = { tenant: 'school', user: 'lee' }
const employee = {
  ...who,
  department: 'finance',
  position: 'teacher',
  active: true,
  roles: ['reader'],
  groups: ['staff'],
}
const old = { policy: 'hotel', revision: '1', passages: ['old#p1'], from: 10, until: 20 }
const current = { policy: 'hotel', revision: '2', passages: ['current#p1'], from: 20, until: 30 }
function scenario(options = {}) {
  const source = markdownKnowledge()
  for (const [id, revision] of [
    ['old', '1'],
    ['current', '2'],
    ['unlisted', '1'],
  ]) {
    source.upsert({ tenant: who.tenant, id, revision, markdown: 'stay ' + id, readers: [who.user] })
  }
  return createKnowledgeGovernance({
    tenant: who.tenant,
    source,
    now: () => 20,
    versions: () => [old, current],
    ...options,
  })
}

test('catalog selects exact passage revisions at inclusive start and exclusive expiry', async () => {
  let clock = 9
  const { knowledge } = scenario({ now: () => clock })
  for (const [at, ids] of [
    [9, []],
    [10, ['old#p1']],
    [19, ['old#p1']],
    [20, ['current#p1']],
    [30, []],
  ]) {
    clock = at
    assert.deepEqual(
      (await knowledge.search('stay', who)).map((p) => p.id),
      ids,
    )
    assert.deepEqual(
      (await knowledge.reload(['old#p1', 'current#p1'], who)).map((p) => p.id),
      ids,
    )
  }
  const stale = scenario({ versions: () => [{ ...current, revision: '3' }] })
  assert.deepEqual(await stale.knowledge.search('stay', who), [])
  const historical = scenario({ effectiveAt: 15 })
  assert.equal((await historical.knowledge.search('stay', who))[0].revision, '1')
  const revoked = scenario({ effectiveAt: 15, versions: () => [{ ...old, withdrawn: true }] })
  assert.deepEqual(await revoked.knowledge.search('stay', who), [])
  await assert.rejects(scenario({ effectiveAt: 100 }).knowledge.search('stay', who), {
    code: 'INVALID_INPUT',
  })
})

test('competing revisions outside top k block disclosure before a model call', async () => {
  const both = [old, { ...current, from: 15 }]
  const g = scenario({ versions: () => both, now: () => 18 })
  let calls = 0
  await assert.rejects(
    askKnowledge(
      {
        knowledge: g.knowledge,
        query: 'old',
        question: 'limit?',
        agent: {
          async run() {
            calls++
            return { text: '' }
          },
        },
      },
      who,
    ),
    { code: 'INSUFFICIENT_EVIDENCE' },
  )
  assert.equal(calls, 0)
  assert.equal(g.summary().conflicts, 1)
  const distinct = scenario({
    versions: () => [old, { ...current, from: 15, role: 'admin' }],
    member: () => employee,
    now: () => 18,
  })
  assert.equal((await distinct.knowledge.search('stay', who))[0].id, 'old#p1')
})

test('directory restrictions supplement source ACLs on search and reload', async () => {
  const versions = () => [
    { ...current, role: 'reader', department: 'finance', position: 'teacher', group: 'staff' },
  ]
  const p = scenario({ versions, member: (principal) => ({ ...employee, ...principal }) })
  assert.equal((await p.knowledge.search('stay', who)).length, 1)
  const other = { ...who, user: 'other' }
  assert.deepEqual(await p.knowledge.search('stay', other), [])
  assert.deepEqual(await p.knowledge.reload(['current#p1'], other), [])
  await assert.rejects(p.knowledge.search('stay', { ...who, tenant: 'other' }), { code: 'DENIED' })
  for (const patch of [
    { roles: [] },
    { groups: [] },
    { position: 'other' },
    { department: 'arts' },
  ]) {
    const member = () => ({ ...employee, ...patch })
    assert.deepEqual(await scenario({ versions, member }).knowledge.search('stay', who), [])
  }
  assert.deepEqual(await scenario({ versions }).knowledge.search('stay', who), [])
  for (const member of [
    () => null,
    () => ({ ...employee, active: false }),
    () => ({ ...employee, user: 'other' }),
    () => {
      throw Error('private')
    },
  ]) {
    await assert.rejects(scenario({ member }).knowledge.search('stay', who), {
      code: 'DENIED',
      message: 'DENIED',
    })
  }
})

test('askKnowledge rechecks withdrawals and directory changes even without source reload', async () => {
  for (const withReload of [true, false]) {
    const original = scenario().knowledge
    const source = withReload ? original : { search: original.search }
    let withdrawn = false,
      roles = ['reader']
    const g = scenario({
      source,
      member: () => ({ ...employee, roles }),
      versions: () => [{ ...current, withdrawn, role: 'reader' }],
    })
    const ask = (change) =>
      askKnowledge(
        {
          query: 'stay',
          question: 'limit?',
          knowledge: g.knowledge,
          agent: {
            async run() {
              return { text: JSON.stringify({ answer: '350', citations: [1] }) }
            },
          },
          validateAnswer() {
            change()
            return true
          },
        },
        who,
      )
    assert.deepEqual((await ask(() => {})).citations, [{ id: 'current#p1', revision: '2' }])
    await assert.rejects(
      ask(() => {
        roles = []
      }),
      { code: 'INSUFFICIENT_EVIDENCE' },
    )
    roles = ['reader']
    await assert.rejects(
      ask(() => {
        withdrawn = true
      }),
      { code: 'INSUFFICIENT_EVIDENCE' },
    )
  }
})

test('expiry window and aggregate feedback omit queries, passages and employee details', async () => {
  const g = scenario({
    versions: () => [
      old,
      current,
      { ...current, policy: 'withdrawn', passages: ['withdrawn#p1'], withdrawn: true },
    ],
  })
  assert.equal(g.summary().coverage, null)
  assert.equal(g.summary().usefulRate, null)
  assert.deepEqual(await g.expiring(9), [])
  assert.deepEqual(await g.expiring(10), [{ policy: 'hotel', revision: '2', until: 30 }])
  await g.knowledge.search('stay', who)
  await g.knowledge.search('private query', who)
  await g.knowledge.reload(['current#p1'], who)
  for (const kind of ['useful', 'incorrect', 'outdated', 'missing']) g.feedback(kind)
  assert.throws(() => g.feedback('unexpected'), { code: 'INVALID_INPUT' })
  assert.deepEqual(g.summary(), {
    searches: 2,
    gaps: 1,
    conflicts: 0,
    coverage: 0.5,
    usefulRate: 0.25,
    feedback: { useful: 1, incorrect: 1, outdated: 1, missing: 1 },
  })
})

test('malformed catalogs and out-of-scope reloads cannot supply evidence', async () => {
  for (const versions of [
    () => [{ ...current, until: 0 }],
    () => [{ ...current, roel: 'reader' }],
    () => {
      throw Error('private')
    },
  ]) {
    await assert.rejects(scenario({ versions }).knowledge.search('stay', who), { code: 'DENIED' })
  }
  const duplicate = scenario({ versions: () => [current, current] })
  await assert.rejects(duplicate.knowledge.search('stay', who), { code: 'INVALID_INPUT' })
  const source = {
    search: async () => [],
    reload: async () => [{ id: 'current#p1', revision: '2', text: 'stay' }],
  }
  await assert.rejects(scenario({ source }).knowledge.reload(['old#p1'], who), {
    code: 'INVALID_OUTPUT',
  })
})
