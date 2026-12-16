import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { postgresLookupTool } from '../../dist/connectors/index.js'
import { withDatabase } from './database.mjs'

test('PostgreSQL lookup binds both tenant and reader and refuses ambiguous view rows', async () => {
  await withDatabase(async ({ admin, pool, configs }) => {
    await admin.query(`
      CREATE VIEW dsh_app.claims (tenant_id, reader_id, id, state, internal) AS
        VALUES ('a', 'kai', 'A41', 'pending', 'secret'),
               ('a', 'mei', 'A41', 'approved', 'secret'),
               ('b', 'kai', 'A41', 'paid', 'secret'),
               ('a', 'kai', 'DUP', 'one', 'secret'),
               ('a', 'kai', 'DUP', 'two', 'secret')`)
    await admin.query('GRANT SELECT ON dsh_app.claims TO ' + configs.a.read.user)
    const reader = pool('a', 'read')
    const tool = postgresLookupTool({
      tenant: 'a',
      name: 'claim',
      description: 'Read the claim state',
      authorize: () => true,
      schema: 'dsh_app',
      view: 'claims',
      output: z.object({ state: z.string() }),
      reader,
    })
    const invoke = (user, id, tenant = 'a') =>
      tool.invoke(
        { id },
        {
          principal: { tenant, user },
          signal: new AbortController().signal,
        },
      )
    await assert.rejects(invoke('kai', 'DUP'), { code: 'DENIED' })
    await assert.rejects(invoke('kai', 'A41', 'b'), { code: 'DENIED' })
    await assert.rejects(invoke('other', 'A41'), { code: 'DENIED' })
    assert.equal(await invoke('kai', 'A41'), '{"state":"pending"}')
    assert.equal(await invoke('mei', 'A41'), '{"state":"approved"}')
  })
})
