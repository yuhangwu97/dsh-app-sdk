// A new OS process has no in-memory state from the approval request.
import assert from 'node:assert/strict'
import { Pool } from 'pg'
import { approvalCheckpoint } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { postgresCheckpointStore, postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { readFileSync } from 'node:fs'
const config = JSON.parse(readFileSync(0, 'utf8'))
const pool = new Pool(config.workflow)
const reader = new Pool(config.read)
try {
  const kb = postgresKnowledge({ tenant: 'a', reader })
  const [passage] = await kb.search('发票', { tenant: 'a', user: 'alice' })
  assert.equal(passage.id, 'billing#p1')
  const gate = approvalCheckpoint({
    name: 'review',
    version: 'v1',
    store: postgresCheckpointStore({ tenant: 'a', pool }),
    authorize: ({ reviewer }) => reviewer.user === 'manager',
    execute: async (state) => {
      console.log('executed')
      return state.order
    },
  })
  const result = await gate.resume(
    'order-42',
    { tenant: 'a', user: 'owner' },
    {
      reviewer: { tenant: 'a', user: 'manager' },
      decision: 'approve',
    },
  )
  console.log(result.status)
} finally {
  await Promise.all([pool.end(), reader.end()])
}
