import assert from 'node:assert/strict'
import test from 'node:test'
import { memoryCheckpointStore } from '../dist/index.js'
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-studio'

const tenant = 'school'
const person = (user) => ({ tenant, user })
const admin = person('owner')
const reviewer = person('reviewer')
const member = person('employee')
const auditor = person('auditor')
const members = [
  [admin, 'admin'],
  [reviewer, 'reviewer'],
  [member, 'member'],
  [auditor, 'auditor'],
].map(([{ user }, role]) => ({ id: user, name: user, department: 'finance', role, active: true }))
const apps = ['travel', 'support'].map((id) => ({ id, name: id, enabled: true, budget: 100 }))
const claim = { id: 'claim', app: 'travel', amount: 75, summary: 'Train fare' }
const review = (version, decision = 'approve') => ({
  type: 'review',
  version,
  id: claim.id,
  decision,
})
const denied = { code: 'DENIED' }
const conflict = { code: 'REVISION_CONFLICT' }
const invalid = { code: 'INVALID_INPUT' }

async function setup(store = memoryCheckpointStore()) {
  const open = () => createEnterpriseConsole({ tenant, store })
  const api = open()
  await api.bootstrap({ members, apps })
  return { api, open }
}

test('console bootstraps once with a tenant-bound store, unique records and an active administrator', async () => {
  const store = memoryCheckpointStore()
  assert.throws(
    () => createEnterpriseConsole({ tenant, store: { ...store, tenant: 'other' } }),
    denied,
  )
  const api = createEnterpriseConsole({ tenant, store })
  await assert.rejects(api.view(admin), { code: 'NOT_CONFIGURED' })
  for (const patch of [
    { members: members.slice(1) },
    { members: [{ ...members[0], active: false }, ...members.slice(1)] },
    { members: [...members, members[1]] },
    { apps: [...apps, apps[0]] },
  ])
    await assert.rejects(api.bootstrap({ members, apps, ...patch }), invalid)
  const outcomes = await Promise.allSettled([
    api.bootstrap({ members, apps }),
    api.bootstrap({ members, apps: [] }),
  ])
  assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(outcomes.find((r) => r.status === 'rejected').reason.code, conflict.code)
  const view = await api.view(admin)
  assert.equal(view.version, 1)
  assert.deepEqual(
    view.events.map((e) => e.action),
    ['bootstrap'],
  )
})

test('grant requires literal host approval and rechecks console membership after async policy', async () => {
  const { api, open } = await setup()
  for (const policy of [
    () => 1,
    () => null,
    async () => ({ allow: true }),
    async () => {
      throw Error('private')
    },
  ])
    assert.equal(await api.grant('travel', policy)(member, 'search'), false)
  assert.equal(await api.grant('missing', () => true)(member, 'search'), false)
  const calls = []
  const grant = api.grant('travel', async (p, operation) => {
    calls.push([p, operation])
    if (operation === 'sync') return false
    await open().apply(admin, { type: 'member', version: 1, ...members[2], role: 'auditor' })
    return true
  })
  assert.equal(await grant(member, 'sync'), false)
  assert.equal(await grant(member, 'search'), false)
  assert.deepEqual(calls, [
    [member, 'sync'],
    [member, 'search'],
  ])
  assert.equal((await api.view(member)).role, 'auditor')
  await assert.rejects(api.reserve(member, 'travel', 'order', 5), denied)
  await assert.rejects(api.submit(member, claim), denied)
})

test('switching an applicant to auditor blocks approval and decision lookup but allows rejection', async () => {
  const { api, open } = await setup()
  const version = await api.submit(member, claim)
  assert.equal((await api.decision(member, claim.app, claim.id)).status, 'pending')
  const changed = await open().apply(admin, {
    type: 'member',
    version,
    ...members[2],
    role: 'auditor',
  })
  await assert.rejects(api.apply(admin, review(changed)), denied)
  await assert.rejects(api.decision(member, claim.app, claim.id), denied)
  await api.apply(reviewer, review(changed, 'reject'))
  const state = await open().view(admin)
  assert.equal(state.approvals[0].status, 'rejected')
  assert.equal(state.approvals[0].reviewer, reviewer.user)
  assert.equal(state.version, changed + 1)
  await assert.rejects(api.decision(member, claim.app, claim.id), denied)
})

test('administrators cannot remove their own access or review their own application', async () => {
  const { api } = await setup()
  await api.submit(admin, claim)
  const before = await api.view(admin)
  for (const patch of [{ active: false }, { role: 'member' }, { role: 'reviewer' }])
    await assert.rejects(
      api.apply(admin, { type: 'member', version: before.version, ...members[0], ...patch }),
      denied,
    )
  for (const vote of ['approve', 'reject'])
    await assert.rejects(api.apply(admin, review(before.version, vote)), denied)
  for (const caller of [member, reviewer, auditor])
    await assert.rejects(
      api.apply(caller, { type: 'member', version: before.version, ...members[1], role: 'admin' }),
      denied,
    )
  assert.deepEqual(await api.view(admin), before)
  await api.apply(reviewer, review(before.version, 'reject'))
  assert.deepEqual(await api.decision(admin, 'travel', 'claim'), {
    ...claim,
    status: 'rejected',
    applicant: admin.user,
    reviewer: reviewer.user,
  })
})

test('submissions bind applicant and application and do not accept forged status or reviewer data', async () => {
  const { api } = await setup()
  for (const patch of [
    { applicant: admin.user },
    { status: 'approved' },
    { reviewer: reviewer.user },
    { amount: -1 },
  ])
    await assert.rejects(api.submit(member, { ...claim, ...patch }), invalid)
  await assert.rejects(api.submit(member, { ...claim, app: 'missing' }), denied)
  const version = await api.submit(member, claim)
  await assert.rejects(api.submit(admin, { ...claim, app: 'support' }), conflict)
  await assert.rejects(api.decision(member, 'support', claim.id), denied)
  await assert.rejects(api.decision(admin, 'travel', claim.id), denied)
  const original = await api.decision(member, 'travel', claim.id)
  original.status = 'approved'
  assert.equal((await api.decision(member, 'travel', claim.id)).status, 'pending')
  const disabled = await api.apply(admin, { type: 'app', version, ...apps[0], enabled: false })
  await assert.rejects(api.decision(member, 'travel', claim.id), denied)
  await assert.rejects(api.apply(reviewer, review(disabled)), denied)
  await assert.rejects(api.reserve(member, 'travel', 'new', 1), denied)
  await assert.rejects(api.submit(member, { ...claim, id: 'new' }), denied)
  assert.equal((await api.view(admin)).version, disabled)
})

test('CAS rejects a stale review when an independent worker revokes the reviewer during its final guard', async () => {
  const { api, open } = await setup()
  const version = await api.submit(member, claim)
  const other = open()
  await assert.rejects(
    api.apply(reviewer, review(version), async () => {
      await other.apply(admin, { type: 'member', version, ...members[1], active: false })
    }),
    conflict,
  )
  const state = await other.view(admin)
  assert.equal(state.version, version + 1)
  assert.equal(state.approvals[0].status, 'pending')
  assert.deepEqual(
    state.events.map((e) => e.action),
    ['member', 'submit', 'bootstrap'],
  )
  await assert.rejects(api.apply(reviewer, review(state.version)), denied)
  await api.apply(admin, review(state.version))
  assert.equal((await other.decision(member, 'travel', claim.id)).reviewer, admin.user)
})

test('settlement releases a zero bill, retains overages after shutdown and isolates app budgets', async () => {
  const { api, open } = await setup()
  const before = await api.view(admin)
  await assert.rejects(api.settle('unknown', 1), { code: 'MISSING_RECEIPT' })
  for (const bad of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(api.reserve(member, 'travel', 'bad', bad), invalid)
  assert.deepEqual(await api.view(admin), before)
  await api.reserve(member, 'travel', 'free', 100)
  await assert.rejects(api.reserve(member, 'support', 'free', 2), conflict)
  await assert.rejects(api.settle('free', -1), invalid)
  await api.settle('free', 0)
  const held = await api.reserve(member, 'travel', 'late', 100)
  await api.apply(admin, { type: 'app', version: held, ...apps[0], enabled: false })
  const billed = await open().settle('late', 125)
  await api.apply(admin, { type: 'app', version: billed, ...apps[0] })
  await assert.rejects(api.reserve(member, 'travel', 'overflow', 1), { code: 'QUOTA_EXCEEDED' })
  await api.reserve(member, 'support', 'separate', 100)
  const result = await api.view(auditor)
  assert.deepEqual(result.apps, [
    { ...apps[0], held: 0, spent: 125 },
    { ...apps[1], held: 100, spent: 0 },
  ])
  await assert.rejects(api.reserve(member, 'travel', 'free', 1), conflict)
  assert.equal(result.events.filter((e) => e.action === 'settle').length, 2)
})

test('concurrent settlements produce one invoice and an overflow cannot release a hold', async () => {
  const { api, open } = await setup()
  await api.reserve(member, 'travel', 'invoice', 50)
  await api.reserve(member, 'travel', 'retained', 50)
  const before = await api.view(admin)
  await assert.rejects(api.settle('invoice', Number.MAX_SAFE_INTEGER), { code: 'RUNTIME_FAILED' })
  assert.deepEqual(await api.view(admin), before)
  const outcomes = await Promise.allSettled([
    api.settle('invoice', 27),
    open().settle('invoice', 30),
  ])
  const winner = outcomes.findIndex((r) => r.status === 'fulfilled')
  assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(outcomes[1 - winner].reason.code, conflict.code)
  const result = await open().view(admin)
  assert.equal(result.version, before.version + 1)
  assert.deepEqual(result.apps[0], { ...apps[0], held: 50, spent: [27, 30][winner] })
  assert.equal(result.events.filter((e) => e.action === 'settle').length, 1)
})

test('malformed or foreign checkpoint data cannot grant access or be overwritten by a business write', async () => {
  const store = memoryCheckpointStore()
  const { api } = await setup(store)
  const before = await api.view(admin)
  for (const transform of [
    () => '{private',
    (raw) => JSON.stringify({ ...JSON.parse(raw), tenant: 'other' }),
  ]) {
    let writes = 0
    const corrupt = createEnterpriseConsole({
      tenant,
      store: {
        read: async (key) => transform(await store.read(key)),
        compareAndSwap: async () => {
          writes++
          return true
        },
      },
    })
    assert.equal(await corrupt.grant('support', () => true)(member, 'ask'), false)
    await assert.rejects(corrupt.submit(member, claim), { code: 'RUNTIME_FAILED' })
    assert.equal(writes, 0)
  }
  assert.deepEqual(await api.view(admin), before)
})
