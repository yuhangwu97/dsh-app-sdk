import assert from 'node:assert/strict'
import test from 'node:test'
import { createTenantQuota } from '@yuhangwu97/dsh-app-sdk/governance'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from './database.mjs'

test('PostgreSQL quotas share one atomic counter across independent pools and reconnects', async () => {
  await withDatabase(async ({ pool }) => {
    let time = 110
    function open(tenant, connection = pool(tenant, 'workflow')) {
      return createTenantQuota({
        tenant,
        store: postgresCheckpointStore({ tenant, pool: connection }),
        now: () => time,
        limit: 3,
        windowMs: 100,
      })
    }
    const a = { tenant: 'a', user: 'student' }
    const b = { tenant: 'b', user: 'student' }
    const workers = [open('a'), open('a'), open('a')]
    const results = await Promise.allSettled(
      Array.from({ length: 9 }, (_, i) =>
        workers[i % workers.length].consume({ tenant: 'a', user: 'user-' + i }),
      ),
    )
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3)
    for (const result of results) {
      if (result.status === 'rejected') assert.equal(result.reason.code, 'QUOTA_EXCEEDED')
    }
    const reopened = open('a')
    await assert.rejects(reopened.consume(a), { code: 'QUOTA_EXCEEDED' })
    await assert.rejects(reopened.consume(b), { code: 'DENIED' })
    await assert.rejects(open('a', pool('b', 'workflow')).consume(a), { code: 'DENIED' })
    await assert.rejects(open('a', pool('a', 'read')).consume(a), { code: 'DENIED' })
    await open('b').consume(b)

    time = 200
    await reopened.consume(a)
    time = 199
    await assert.rejects(workers[0].consume(a), { code: 'QUOTA_EXCEEDED' })
    const { rows } = await pool('a', 'workflow').query(
      'SELECT tenant,value FROM dsh_app.checkpoints',
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0].tenant, 'a')
    assert.equal(JSON.parse(rows[0].value).used, 1)
    assert.doesNotMatch(rows[0].value, /student|user-/)
  })
})
