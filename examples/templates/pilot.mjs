import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createOrganizationPolicy } from '@yuhangwu97/dsh-app-sdk/governance'
import { createPilotTool, enterprisePilots, verifyPilot } from '@yuhangwu97/dsh-app-sdk/tooling'

const { pilot, fields } = JSON.parse(
  await readFile(new URL('./fixture.json', import.meta.url), 'utf8'),
)
const card = enterprisePilots.find((item) => item.id === pilot)
assert.ok(card)
if (process.argv[2] === '--test') {
  const report = await verifyPilot(pilot)
  console.log(report)
  assert.equal(report.passed, true)
} else {
  const principal = { tenant: 'demo', user: 'employee' }
  const policy = createOrganizationPolicy({
    tenant: principal.tenant,
    member: () => ({
      ...principal,
      active: true,
      roles: ['reader'],
      groups: [],
      position: 'employee',
      department: 'pilot',
    }),
    grants: [{ role: 'reader', operations: ['run'] }],
    resources: [{ role: 'reader', resource: pilot, scope: 'own', fields: card.fields }],
  })
  const tool = createPilotTool({
    pilot,
    policy,
    authorize: (who, id) => who.user === principal.user && id === 'example',
    // Replace this read with an authorized business lookup before using real data.
    read: () => ({ ...fields, tenant: principal.tenant, owner: principal.user, id: 'example' }),
  })
  console.log(
    await tool.invoke({ id: 'example' }, { principal, signal: AbortSignal.timeout(5000) }),
  )
}
