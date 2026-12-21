import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { createTenantGateway, oauthIntrospection } from '@yuhangwu97/dsh-app-sdk/gateway'
import { createOrganizationPolicy, organizationLookup } from '../dist/governance/organization.js'

const who = { tenant: 'school', user: 'lee' }
const employee = {
  ...who,
  active: true,
  department: 'travel',
  position: 'teacher',
  roles: ['reader'],
  groups: ['staff'],
}
const grant = {
  role: 'reader',
  operations: ['search'],
  group: 'staff',
  department: 'travel',
  position: 'teacher',
}
const expense = {
  tenant: 'school',
  department: 'travel',
  owner: 'lee',
  amount: 350,
  account: 'hidden',
}
const resource = { role: 'reader', resource: 'expense', scope: 'own', fields: ['amount'] }
function policy(options = {}) {
  return createOrganizationPolicy({
    tenant: who.tenant,
    member: () => employee,
    grants: [grant],
    resources: [resource],
    ...options,
  })
}
const subject = { issuer: 'https://login.example.org', clientId: 'portal', subject: 'pairwise-id' }

test('all grant conditions must match the current employee in the configured tenant', async () => {
  let member = employee,
    calls = 0
  const p = policy({
    member: async (principal) => {
      assert.deepEqual(principal, who)
      assert(Object.isFrozen(principal))
      calls++
      return member
    },
  })
  assert.equal(await p.authorizeOperation({ ...who, tenant: 'another' }, 'search'), false)
  assert.equal(await p.authorizeOperation({ ...who, roles: ['admin'] }, 'search'), false)
  assert.equal(calls, 0)
  assert.equal(await p.authorizeOperation(who, 'search'), true)
  assert.equal(await p.authorizeOperation(who, 'sync'), false)
  for (const patch of [
    { active: false },
    { active: 1 },
    { user: 'other' },
    { tenant: 'other' },
    { department: 'tax' },
    { position: 'student' },
    { groups: ['alumni'] },
    { roles: ['admin'] },
    { groups: 'staff' },
  ]) {
    member = { ...employee, ...patch }
    assert.equal(await p.authorizeOperation(who, 'search'), false)
  }
  member = null
  assert.equal(await p.authorizeOperation(who, 'search'), false)
  assert.equal(await p.project(who, 'expense', expense), null)
})

test('only matching row scopes contribute scalar fields and tenant is mandatory', async () => {
  const p = policy({
    resources: [
      { ...resource, fields: ['amount', 'privateNote', 'nested'] },
      { ...resource, scope: 'department', fields: ['owner'] },
      { ...resource, scope: 'tenant', group: 'executives', fields: ['account'] },
      { ...resource, scope: 'tenant', fields: ['state'] },
    ],
  })
  let invoked = false
  const row = {
    ...expense,
    state: 'paid',
    nested: { account: 'hidden' },
    get privateNote() {
      invoked = true
      return 'hidden'
    },
  }
  const result = await p.project(who, 'expense', row)
  assert.deepEqual(result, { amount: 350, owner: 'lee', state: 'paid' })
  assert(Object.isFrozen(result))
  assert.equal(invoked, false)
  assert.deepEqual(await p.project(who, 'expense', { ...expense, owner: 'kim' }), { owner: 'kim' })
  assert.deepEqual(
    await p.project(who, 'expense', {
      ...expense,
      owner: 'kim',
      department: 'arts',
      state: 'paid',
    }),
    { state: 'paid' },
  )
  for (const denied of [
    null,
    {},
    Object.create(expense),
    { ...expense, tenant: 'other' },
    { ...expense, owner: 'kim', department: 'arts' },
  ]) {
    assert.equal(await p.project(who, 'expense', denied), null)
  }
  assert.equal(await p.project(who, 'other', expense), null)
})

test('agent consent expires and can only narrow the user grants', async () => {
  const consent = {
    agent: 'audit',
    expiresAt: Date.now() + 60000,
    operations: ['search', 'sync'],
    resources: ['expense'],
  }
  let delegations = [consent]
  const p = policy({ agent: 'audit', member: () => ({ ...employee, delegations }) })
  assert.equal(await p.authorizeOperation(who, 'search'), true)
  assert.equal(await p.authorizeOperation(who, 'sync'), false)
  assert.deepEqual(await p.project(who, 'expense', expense), { amount: 350 })
  assert.equal(await p.project(who, 'expense', { ...expense, owner: 'kim' }), null)
  for (const value of [
    [{ ...consent, agent: 'other' }],
    [{ ...consent, expiresAt: Date.now() }],
    [{ ...consent, operations: [], resources: [] }],
    [],
    undefined,
  ]) {
    delegations = value
    assert.equal(await p.authorizeOperation(who, 'search'), false)
    assert.equal(await p.project(who, 'expense', expense), null)
  }
})

test('invalid policy fails on registration and rules are snapshotted', async () => {
  for (const option of [
    { tenant: ' school' },
    { member: false },
    { unknown: true },
    { grants: [{ ...grant, groupp: 'x' }] },
    { grants: [{ role: 'reader', operations: ['publish'] }] },
    { timeoutMs: 0 },
    { resources: [{ ...resource, scope: 'global' }] },
    { resources: [{ ...resource, fields: ['__proto__'] }] },
  ])
    assert.throws(() => policy(option), { code: 'INVALID_INPUT' })
  const grants = [{ role: 'reader', operations: ['search'] }]
  const resources = [structuredClone(resource)]
  const p = policy({ grants, resources })
  grants[0].operations.push('sync')
  resources[0].fields.push('account')
  assert.equal(await p.authorizeOperation(who, 'sync'), false)
  assert.deepEqual(await p.project(who, 'expense', expense), { amount: 350 })
})

test('timeouts, lookup failures and cancellation deny access without directory details', async () => {
  const denied = policy({
    member: () => {
      throw Error('sensitive')
    },
    lookup: () => who,
  })
  assert.equal(await denied.resolvePrincipal(subject), null)
  assert.equal(await denied.authorizeOperation(who, 'search'), false)
  assert.equal(await denied.project(who, 'expense', expense), null)
  let received
  const slow = policy({
    timeoutMs: 10,
    member: (_who, signal) => {
      received = signal
      return new Promise((resolve) => setTimeout(() => resolve(employee), 50))
    },
  })
  assert.equal(await slow.authorizeOperation(who, 'search', AbortSignal.abort()), false)
  assert.equal(received, undefined)
  assert.equal(await slow.authorizeOperation(who, 'search'), false)
  assert(received.aborted)
})

test('issuer and application route a verified subject with no fallback or ambiguous registration', async () => {
  const one = {
    issuer: subject.issuer,
    clientId: subject.clientId,
    resolveUser: (sub) => (sub === subject.subject ? who.user : null),
  }
  const two = { ...one, issuer: 'https://other.example.org', resolveUser: () => 'other' }
  assert.throws(() => organizationLookup('school', [one, one]), { code: 'INVALID_INPUT' })
  const p = policy({ lookup: organizationLookup('school', [one, two]) })
  assert.deepEqual(await p.resolvePrincipal(subject), who)
  for (const change of [{ issuer: two.issuer }, { clientId: 'other' }, { subject: 'other' }]) {
    assert.equal(await p.resolvePrincipal({ ...subject, ...change }), null)
  }
  assert.equal(await policy().resolvePrincipal(subject), null)
  assert.equal(
    await policy({ lookup: () => ({ ...who, tenant: 'other' }) }).resolvePrincipal(subject),
    null,
  )
})

test('introspection and gateway recheck employee changes before returning the result', async (t) => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        active: true,
        token_type: 'Bearer',
        exp: 4102444800,
        scope: 'read',
        iss: subject.issuer,
        aud: 'handbook',
        sub: subject.subject,
        client_id: subject.clientId,
      }),
    )
  })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let record = employee,
    after = employee
  const p = policy({
    lookup: organizationLookup('school', [
      {
        issuer: subject.issuer,
        clientId: subject.clientId,
        resolveUser: (sub) => (sub === subject.subject ? who.user : null),
      },
    ]),
    member: () => record,
  })
  const passage = { id: 'p1', revision: '1', text: 'expense policy' }
  const gateway = createTenantGateway({
    authenticateForOperation: oauthIntrospection({
      endpoint: 'http://127.0.0.1:' + server.address().port + '/check',
      issuer: subject.issuer,
      audience: 'handbook',
      clientId: 'gateway',
      clientSecret: 'local',
      scopes: { search: ['read'] },
      resolvePrincipal: p.resolvePrincipal,
    }),
    tenants: [
      {
        tenant: who.tenant,
        agent: {},
        authorizeOperation: p.authorizeOperation,
        knowledge: {
          async search() {
            record = after
            return [passage]
          },
        },
      },
    ],
  })
  assert.deepEqual(await gateway.search('test', 'query'), [passage])
  for (const change of [{ department: 'other' }, { roles: [] }, { active: false }]) {
    record = employee
    after = { ...employee, ...change }
    await assert.rejects(gateway.search('test', 'query'), { code: 'DENIED' })
  }
})
