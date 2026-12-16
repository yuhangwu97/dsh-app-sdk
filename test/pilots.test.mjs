import test from 'node:test'
import assert from 'node:assert/strict'
import { createOrganizationPolicy } from '../dist/governance/organization.js'
import { createPilotTool, enterprisePilots, pilotFixture, verifyPilot } from '../dist/tooling/pilots.js'

const who = { tenant: 'shop', user: 'lee' }
const context = { principal: who, signal: new AbortController().signal }
const args = { id: 'A41' }
const row = {
  ...args,
  tenant: who.tenant,
  owner: who.user,
  amount: 350,
  limit: 400,
  deadline: 7,
  days: 7,
  note: 'private',
}
const names = [
  'office',
  'hr',
  'finance',
  'education',
  'engineering',
  'sales',
  'support',
  'manufacturing',
  'government',
]

function fixture(fields = ['amount', 'limit', 'deadline', 'days']) {
  const policy = createOrganizationPolicy({
    tenant: who.tenant,
    member: () => ({
      ...who,
      active: true,
      department: 'a',
      position: 'staff',
      roles: ['reader'],
      groups: [],
    }),
    grants: [{ role: 'reader', operations: ['run'] }],
    resources: [{ role: 'reader', resource: 'finance', scope: 'own', fields }],
  })
  return { pilot: 'finance', policy, authorize: (_, id) => id === args.id, read: () => row }
}

test('all nine synthetic pilots execute positive, negative and two access cases each', async () => {
  assert.deepEqual(
    enterprisePilots.map((p) => p.id),
    names,
  )
  const results = await Promise.all(names.map(verifyPilot))
  assert.equal(
    results.reduce((n, r) => n + r.checks, 0),
    41,
  )
  for (const { passed, checks, decisions } of results) {
    assert.equal(passed, true)
    assert.equal(checks, decisions.length + 2)
    assert.ok(new Set(decisions).size >= 2)
  }
  await assert.rejects(verifyPilot('unknown'), { code: 'INVALID_INPUT' })
})

test('only the host provides claim facts and the answer contains no raw source fields', async () => {
  const tool = createPilotTool(fixture())
  assert.deepEqual(JSON.parse(await tool.invoke(args, context)), {
    decision: 'eligible_amount',
    value: 350,
  })
  await assert.rejects(tool.invoke({ ...args, limit: 450 }, context), { code: 'INVALID_INPUT' })
  await assert.rejects(tool.invoke({ id: 'other' }, context), { code: 'DENIED' })
  const masked = createPilotTool(fixture(['amount']))
  await assert.rejects(masked.invoke(args, context), { code: 'DENIED' })
})

test('row mismatches and impossible expense data withhold results', async () => {
  for (const change of [{ owner: 'other' }, { id: 'wrong' }, { tenant: 'other' }, { amount: -1 }]) {
    const tool = createPilotTool({ ...fixture(), read: async () => ({ ...row, ...change }) })
    await assert.rejects(tool.invoke(args, context), {
      code: change.amount === -1 ? 'INVALID_OUTPUT' : 'DENIED',
    })
  }
})

test('an edited scaffold fixture cannot change the bundled examples', () => {
  const expense = pilotFixture('finance')
  expense.amount = 500
  assert.equal(pilotFixture('finance').amount, 350)
  assert.throws(() => pilotFixture('unknown'), { code: 'INVALID_INPUT' })
})
