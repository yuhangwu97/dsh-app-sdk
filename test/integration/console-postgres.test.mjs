import assert from 'node:assert/strict'
import test from 'node:test'
import { createEnterpriseConsole } from '../../dist/tooling/console/console.js'
import { postgresCheckpointStore } from '../../dist/knowledge/adapters/postgres.js'
import { withDatabase } from './database.mjs'

const actor = (user, tenant = 'a') => ({ tenant, user })
const admin = actor('admin')
const employee = actor('employee')
const initial = {
  members: [
    ['admin', 'admin'],
    ['employee', 'member'],
    ['reviewer', 'reviewer'],
    ['audit', 'auditor'],
  ].map(([id, role]) => ({ id, name: id, role, department: 'ops', active: true })),
  apps: [{ id: 'travel', name: 'Travel assistant', budget: 100, enabled: true }],
}
const expense = { id: 'claim', app: 'travel', amount: 350, summary: 'Hotel receipt' }
const conflict = { code: 'REVISION_CONFLICT' }
const denied = { code: 'DENIED' }
function fixture(pool, tenant = 'a', connection = pool(tenant, 'workflow')) {
  return createEnterpriseConsole({
    tenant,
    store: postgresCheckpointStore({ tenant, pool: connection }),
  })
}
test('PostgreSQL console keeps one decision and one budget across independent workers', async () => {
  await withDatabase(async ({ pool }) => {
    const first = fixture(pool),
      second = fixture(pool)
    await first.bootstrap(initial)
    await assert.rejects(second.bootstrap(initial), conflict)
    await first.submit(employee, expense)
    const state = await second.view(admin)
    const cmd = { version: state.version, type: 'review', id: 'claim', decision: 'approve' }
    await assert.rejects(second.apply(actor('audit'), cmd), denied)
    const votes = await Promise.allSettled([
      first.apply(actor('reviewer'), cmd),
      second.apply(admin, cmd),
    ])
    assert.equal(votes.filter((v) => v.status === 'fulfilled').length, 1)
    assert.equal(votes.find((v) => v.status === 'rejected').reason.code, conflict.code)
    const reopened = fixture(pool)
    assert.equal((await reopened.decision(employee, 'travel', 'claim')).status, 'approved')
    const current = await reopened.view(admin)
    assert.equal(current.events.filter((e) => e.action === 'approve').length, 1)
    await assert.rejects(first.apply(admin, { ...cmd, version: current.version }), conflict)

    const holds = await Promise.allSettled([
      first.reserve(employee, 'travel', 'left', 80),
      second.reserve(employee, 'travel', 'right', 80),
    ])
    const winners = holds.map((r, i) => (r.status === 'fulfilled' ? i : -1)).filter((i) => i >= 0)
    assert.equal(winners.length, 1)
    const loser = holds.find((r) => r.status === 'rejected')
    assert.ok(['REVISION_CONFLICT', 'QUOTA_EXCEEDED'].includes(loser.reason.code))
    const winner = ['left', 'right'][winners[0]]
    const reserved = await reopened.view(admin)
    assert.equal(reserved.apps[0].held, 80)
    await assert.rejects(first.reserve(employee, 'travel', 'third', 21), { code: 'QUOTA_EXCEEDED' })
    await assert.rejects(
      first.apply(admin, {
        type: 'app',
        ...initial.apps[0],
        budget: 70,
        version: reserved.version,
      }),
      { code: 'QUOTA_EXCEEDED' },
    )
    const version = await second.settle(winner, 30)
    assert.equal(await reopened.settle(winner, 30), version)
    await assert.rejects(first.settle(winner, 29), conflict)
    const settled = await fixture(pool).view(actor('audit'))
    assert.equal(settled.apps[0].held, 0)
    assert.equal(settled.apps[0].spent, 30)
    assert.equal(settled.events.filter((e) => e.action === 'settle').length, 1)
    await reopened.reserve(employee, 'travel', 'fourth', 70)
    assert.equal((await first.view(admin)).apps[0].held, 70)
  })
})
test('PostgreSQL console separates identical IDs and revokes grants on the next request', async () => {
  await withDatabase(async ({ pool }) => {
    const a = fixture(pool),
      b = fixture(pool, 'b')
    await a.bootstrap(initial)
    await b.bootstrap(initial)
    await a.submit(employee, expense)
    await b.submit(actor('employee', 'b'), { ...expense, amount: 21 })
    await a.reserve(employee, 'travel', 'job', 15)
    await b.reserve(actor('employee', 'b'), 'travel', 'job', 23)
    const read = fixture(pool)
    const grant = read.grant('travel', () => true)
    assert.equal(await grant(employee, 'search'), true)
    assert.equal(await grant(actor('employee', 'b'), 'search'), false)
    await assert.rejects(a.view(actor('admin', 'b')), denied)
    await assert.rejects(a.decision(actor('employee', 'b'), 'travel', 'claim'), denied)
    await assert.rejects(fixture(pool, 'a', pool('b', 'workflow')).view(admin), denied)
    await assert.rejects(fixture(pool, 'a', pool('a', 'read')).view(admin), denied)
    const state = await read.view(admin)
    await a.apply(admin, {
      version: state.version,
      type: 'member',
      ...initial.members[1],
      active: false,
    })
    assert.equal(await grant(employee, 'search'), false)
    await assert.rejects(
      read.apply(admin, {
        version: state.version + 1,
        type: 'review',
        id: 'claim',
        decision: 'approve',
      }),
      denied,
    )
    const untouched = await fixture(pool, 'b').view(actor('admin', 'b'))
    assert.equal(untouched.apps[0].held, 23)
    assert.equal(untouched.approvals[0].amount, 21)
    assert.equal(untouched.members.find((m) => m.id === 'employee').active, true)
  })
})
