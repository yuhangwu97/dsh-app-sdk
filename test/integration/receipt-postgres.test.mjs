import test from 'node:test'
import assert from 'node:assert/strict'
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from './database.mjs'

test('a committed business write survives a lost response and parallel reconciliation', async () => {
  await withDatabase(async ({ admin, pool }) => {
    // A separate autocommit transaction represents the downstream service.
    await admin.query('CREATE TABLE receipts (key text PRIMARY KEY, attempt integer, amount integer)')
    const owner = { tenant: 'a', user: 'editor' }
    const claim = { step: 'issue', attempt: 1 }
    let calls = 0
    function open() {
      return durableWorkflow({
        name: 'invoice',
        version: '1',
        store: postgresCheckpointStore({ tenant: owner.tenant, pool: pool('a', 'workflow') }),
        authorize: ({ owner: who }) => who.user === owner.user,
      }).step(
        'issue',
        async (amount, { idempotencyKey, attempt }) => {
          calls++
          await admin.query('INSERT INTO receipts VALUES ($1, $2, $3)', [idempotencyKey, attempt, amount])
          throw Error('response lost after commit')
        },
        {
          reconcileOnError: true,
          async readReceipt({ idempotencyKey, attempt }) {
            const { rows } = await admin.query(
              'SELECT amount FROM receipts WHERE key=$1 AND attempt=$2',
              [idempotencyKey, attempt],
            )
            return rows.length ? { status: 'completed', output: rows[0].amount } : null
          },
        },
      )
    }
    assert.deepEqual(await open().start('r', 41, owner), { ...claim, status: 'running' })
    assert.equal((await open().resume('r', owner)).status, 'running')
    const results = await Promise.allSettled([open(), open()].map(w => w.reconcile('r', owner, claim)))
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
    assert.equal(results.find(r => r.status === 'rejected').reason.code, 'INVALID_INPUT')
    assert.equal(await open().result('r', owner), 41)
    assert.equal(calls, 1)
    assert.equal((await admin.query('SELECT * FROM receipts')).rowCount, 1)
  })
})
