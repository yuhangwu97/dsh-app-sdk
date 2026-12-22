// Synthetic read and approval. No company data, model service or payment API.
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import {
  memoryCheckpointStore,
  textKnowledge,
} from '@yuhangwu97/dsh-app-sdk'
import {
  approvalCheckpoint,
} from '@yuhangwu97/dsh-app-sdk/orchestration'
import {
  createAuditJournal,
} from '@yuhangwu97/dsh-app-sdk/governance'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'

const tenant = 'shop'
const owner = { tenant, user: 'employee' }
const reviewer = { tenant, user: 'lead' }
const finance = { tenant, user: 'finance' }
const auditor = { tenant, user: 'audit' }
const store = memoryCheckpointStore()
const journal = createAuditJournal({
  tenant,
  store,
  secret: randomBytes(32).toString('hex'),
  authorizeRead: (p) => p.user === auditor.user,
  authorizeRecord: (p, event) =>
    event.kind === 'approval' ? p.user === reviewer.user : p.user === finance.user,
})
// This example runs exactly one request. In a server, keep the ID in request-local storage.
let requestId
const gateway = createTenantGateway({
  authenticate: (session) => (session === 'local' ? owner : null),
  tenants: [
    {
      tenant,
      audit: journal,
      agent: {},
      knowledge: textKnowledge([
        { tenant, id: 'hotel', text: 'Hotel limit 400 yuan.', revision: '2' },
      ]),
      onAudit: (event) => {
        requestId = event.requestId
      },
    },
  ],
})
const [policy] = await gateway.search('local', 'Hotel')
assert.equal(policy.revision, '2')
const gate = approvalCheckpoint({
  name: 'hotel-review',
  version: 'v1',
  store,
  authorize: ({ reviewer: p, owner: employee }) =>
    p.user === reviewer.user && employee.user === owner.user,
  execute: (_draft, { idempotencyKey }) => ({ receipt: idempotencyKey }),
})
await gate.pause(requestId, { amount: 350 }, owner)
const outcome = await gate.resume(requestId, owner, { reviewer, decision: 'approve' })
assert.equal(outcome.status, 'completed')
await journal.record(reviewer, {
  requestId,
  kind: 'approval',
  reference: requestId,
  status: 'approved',
})
await journal.record(finance, {
  requestId,
  kind: 'receipt',
  status: 'confirmed',
  reference: outcome.output.receipt,
})
const rows = await journal.read(auditor, requestId)
assert.equal(rows[3].reference, journal.fingerprint('reference', outcome.output.receipt))
assert.equal((await journal.verify(auditor)).count, 4)
console.table(
  rows.map(({ sequence, operation, kind, status }) => ({ sequence, operation, kind, status })),
)
