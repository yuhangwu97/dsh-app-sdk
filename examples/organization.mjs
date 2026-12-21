// An employee authorizes the travel assistant to inspect their own claim.
import assert from 'node:assert/strict'
import { createOrganizationPolicy, organizationLookup } from '@yuhangwu97/dsh-app-sdk/governance'

const who = { tenant: 'school', user: 'lee' }
const employee = {
  ...who,
  active: true,
  department: 'travel',
  position: 'teacher',
  roles: ['reader'],
  groups: ['staff'],
  delegations: [
    {
      agent: 'travel-assistant',
      expiresAt: Date.now() + 60000,
      operations: ['search'],
      resources: ['claim'],
    },
  ],
}
const authority = { issuer: 'https://login.example.org', clientId: 'portal' }
const policy = createOrganizationPolicy({
  tenant: who.tenant,
  agent: 'travel-assistant',
  lookup: organizationLookup(who.tenant, [
    {
      ...authority,
      resolveUser: (subject) => (subject === 'subject-id' ? who.user : null),
    },
  ]),
  member: (p) => (p.user === employee.user ? employee : null),
  grants: [
    {
      role: 'reader',
      department: 'travel',
      position: 'teacher',
      group: 'staff',
      operations: ['search'],
    },
  ],
  resources: [{ role: 'reader', resource: 'claim', scope: 'own', fields: ['amount'] }],
})

// Synthetic verified subject. Production gets this from the token introspection adapter.
const principal = await policy.resolvePrincipal({ ...authority, subject: 'subject-id' })
assert.deepEqual(principal, who)
assert.equal(await policy.authorizeOperation(who, 'search'), true)
assert.equal(await policy.authorizeOperation(who, 'sync'), false)
const claim = { tenant: who.tenant, owner: who.user, amount: 350, account: 'private' }
const visible = await policy.project(who, 'claim', claim)
assert.deepEqual(visible, { amount: 350 })
assert.equal(await policy.project(who, 'claim', { ...claim, owner: 'other' }), null)
employee.department = 'arts'
assert.equal(await policy.authorizeOperation(who, 'search'), false)
employee.active = false
assert.equal(await policy.project(who, 'claim', claim), null)
console.log({ visible, transferDenied: true, departedReaderDenied: true })
