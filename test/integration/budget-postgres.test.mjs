import assert from 'node:assert/strict'
import test from 'node:test'
import { createBudget } from '@yuhangwu97/dsh-app-sdk/governance'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from './database.mjs'

test('independent gateways reserve and settle the same PostgreSQL budget', async () => {
  await withDatabase(async ({ pool }) => {
    const open = (tenant = 'a') =>
      createBudget({
        tenant,
        period: '2026-12',
        ceiling: 10,
        store: postgresCheckpointStore({ tenant, pool: pool(tenant, 'workflow') }),
      })
    const workers = [open(), open()]
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        workers[i % 2].reserve(
          { tenant: 'a', user: 'lin' },
          'job' + i,
          { department: 'service', application: 'returns' },
          [{ model: 'local', reserve: 3 }],
        ),
      ),
    )
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3)
    for (const result of results)
      if (result.status === 'rejected') assert.equal(result.reason.code, 'QUOTA_EXCEEDED')
    const { entries, held } = await open().snapshot()
    assert.equal(held, 9)
    await workers[1].settle(entries[0].requestId, 1)
    assert.equal((await open().snapshot()).remaining, 3)
    assert.equal((await open('b').snapshot()).remaining, 10)
  })
})
