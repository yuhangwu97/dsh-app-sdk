import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createAuditJournal } from '@yuhangwu97/dsh-app-sdk/governance'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from './database.mjs'

test('tenant audit survives reconnects and concurrent requests and detects database edits', async () => {
  await withDatabase(async ({ pool }) => {
    const secret = randomBytes(32).toString('hex')
    const user = { tenant: 'a', user: 'private-employee' }
    const reviewer = { tenant: 'a', user: 'private-reviewer' }
    const open = (tenant, db = pool(tenant, 'workflow')) =>
      createAuditJournal({
        tenant,
        secret,
        store: postgresCheckpointStore({ tenant, pool: db }),
        authorizeRead: (who) => who.user === reviewer.user,
        authorizeRecord: (who) => who.user === reviewer.user,
      })
    const workers = [open('a'), open('a')].map((audit) =>
      createTenantGateway({
        authenticate: () => user,
        tenants: [
          {
            tenant: 'a',
            agent: {},
            audit,
            maxConcurrent: 4,
            knowledge: {
              search: async () => [{ id: 'private-doc', revision: '1', text: 'private-policy' }],
            },
          },
        ],
      }),
    )
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        workers[i % 2].search('private-session', 'private-query'),
      ),
    )
    const reopened = open('a')
    const rows = await reopened.read(reviewer)
    assert.deepEqual(
      rows.map((r) => r.sequence),
      Array.from({ length: 12 }, (_, i) => i + 1),
    )
    assert.equal(new Set(rows.map((r) => r.requestId)).size, 6)
    const requestId = rows[0].requestId
    await reopened.record(reviewer, {
      kind: 'approval',
      requestId,
      reference: 'private-approval',
      status: 'approved',
    })
    const receipt = await open('a').read(reviewer, requestId)
    assert.deepEqual(
      receipt.map((r) => r.kind),
      ['started', 'completed', 'approval'],
    )
    assert.deepEqual(await open('b').read({ ...reviewer, tenant: 'b' }), [])
    assert.equal(
      (await pool('b', 'workflow').query('SELECT * FROM dsh_app.checkpoints')).rowCount,
      0,
    )
    await assert.rejects(open('a', pool('b', 'workflow')).read(reviewer), {
      code: 'RUNTIME_FAILED',
    })
    await assert.rejects(open('a', pool('a', 'read')).verify(reviewer), { code: 'RUNTIME_FAILED' })
    const db = pool('a', 'workflow')
    const saved = await db.query('SELECT value FROM dsh_app.checkpoints')
    assert.equal(saved.rowCount, 1)
    assert.doesNotMatch(saved.rows[0].value, /private-|secret/)
    await db.query("UPDATE dsh_app.checkpoints SET value = replace(value, 'approved', 'rejected')")
    await assert.rejects(open('a').verify(reviewer), { code: 'RUNTIME_FAILED' })
    await assert.rejects(workers[0].search('private-session', 'private-query'), {
      code: 'RUNTIME_FAILED',
    })
  })
})
