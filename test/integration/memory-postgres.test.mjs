import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemory } from '@yuhangwu97/dsh-app-sdk'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from './database.mjs'

test('PostgreSQL memory persists across connections, respects tenant bindings and revokes stale writers', async () => {
  await withDatabase(async ({ pool }) => {
    function open(tenant, connection = pool(tenant, 'workflow')) {
      return createMemory({ store: postgresCheckpointStore({ tenant, pool: connection }) })
    }
    const alice = { tenant: 'a', user: 'alice' }
    const other = { tenant: 'b', user: 'alice' }
    const a = open('a')
    const b = open('b')
    const initial = await a.read(alice, 'chat')
    const saved = await a.append(alice, 'chat', initial.version, { user: '实验报告' })
    const current = await a.setPreference(alice, 'chat', saved.version, 'language', '中文')
    const reopened = open('a')
    assert.deepEqual(await reopened.read(alice, 'chat'), current)
    const fresh = await reopened.read(alice, 'another')
    assert.deepEqual(fresh.turns, [])
    assert.deepEqual(fresh.preferences, { language: '中文' })
    assert.deepEqual((await a.read({ tenant: 'a', user: 'bob' }, 'chat')).preferences, {})

    const denied = { code: 'DENIED' }
    await assert.rejects(a.read(other, 'chat'), denied)
    await assert.rejects(b.clear(alice, 'chat', current.version, 'all'), denied)
    await assert.rejects(open('a', pool('b', 'workflow')).read(alice, 'chat'), denied)
    await assert.rejects(open('a', pool('a', 'read')).read(alice, 'chat'), denied)
    const separate = await b.read(other, 'chat')
    assert.deepEqual(separate.preferences, {})
    assert.deepEqual(separate.turns, [])
    const otherState = await b.append(other, 'chat', separate.version, { user: '数学课' })

    // Both writers must finish reading the same row before either attempts its UPDATE.
    const ready = Promise.withResolvers()
    let waiting = 0
    async function barrier() {
      if (++waiting === 2) ready.resolve()
      await ready.promise
    }
    const timeout = setTimeout(() => ready.resolve(), 5000)
    const writes = await Promise.allSettled(
      [a, reopened].map((memory, i) =>
        memory.append(alice, 'chat', current.version, { user: 'reply ' + i }, barrier),
      ),
    ).finally(() => clearTimeout(timeout))
    assert.equal(waiting, 2)
    const winner = writes.find((w) => w.status === 'fulfilled')
    assert.equal(writes.find((w) => w.status === 'rejected')?.reason.code, 'MEMORY_CONFLICT')
    assert.ok(winner)
    assert.deepEqual(await a.read(alice, 'chat'), winner.value)

    const cleared = await reopened.clear(alice, 'chat', winner.value.version, 'all')
    const latest = await open('a').read(alice, 'chat')
    assert.deepEqual(latest, cleared)
    assert.deepEqual(latest.turns, [])
    assert.deepEqual(latest.preferences, {})
    assert.notEqual(latest.version, initial.version)
    await assert.rejects(a.assertCurrent(alice, 'chat', winner.value.version), denied)
    for (const version of [initial.version, winner.value.version]) {
      await assert.rejects(a.append(alice, 'chat', version, { user: 'late reply' }), {
        code: 'MEMORY_CONFLICT',
      })
    }
    assert.deepEqual(await b.read(other, 'chat'), otherState)
    const { rows } = await pool('a', 'workflow').query(
      'SELECT tenant,value FROM dsh_app.checkpoints',
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0].tenant, 'a')
    assert.doesNotMatch(rows[0].value, /实验报告|数学课|中文|reply/)
  })
})
