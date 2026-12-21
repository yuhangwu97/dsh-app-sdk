import assert from 'node:assert/strict'
import test from 'node:test'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from './database.mjs'

test('revocation during embedding rolls back writes. Concurrent writers cannot both replace a revision', async () => {
  await withDatabase(async ({ pool }) => {
    let granted = true
    const knowledge = postgresKnowledge({
      tenant: 'a',
      reader: pool('a', 'read'),
      writer: pool('a', 'ingest'),
      embedding: {
        id: 'fixture',
        dimensions: 2,
        minSimilarity: 0.8,
        async embed(text) {
          if (text === 'revoked') granted = false
          return [1, 0]
        },
      },
    })
    const gateway = createTenantGateway({
      authenticate: () => ({ tenant: 'a', user: 'alice' }),
      tenants: [
        {
          tenant: 'a',
          agent: {},
          knowledge,
          ingestion: {
            source: 'approved',
            readers: ['alice'],
            authorize: () => granted,
          },
        },
      ],
    })
    const write = (markdown, expectedRevision) =>
      gateway.sync('editor', {
        changes: [{ id: 'policy', op: 'upsert', markdown, expectedRevision }],
      })
    const {
      results: [{ revision }],
    } = await write('current')
    await assert.rejects(write('revoked', revision), { code: 'DENIED' })
    assert.equal((await gateway.search('editor', 'current'))[0].revision, revision)
    granted = true
    const results = await Promise.allSettled([write('one', revision), write('two', revision)])
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'INVALID_INPUT')
  })
})
