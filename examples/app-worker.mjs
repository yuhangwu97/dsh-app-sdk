// Synthetic data only. Use a dedicated workflow database with --postgres.
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { createAppTasks, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const { values } = parseArgs({ options: {
  postgres: { type: 'boolean' }, observe: { type: 'boolean' }, slow: { type: 'boolean' }, 'lost-reply': { type: 'boolean' },
  task: { type: 'string', default: 'ticket-41' },
} })
const tenant = 'shop'
const taskId = values.task
if (values.observe && !values.postgres) throw Error('--observe requires --postgres')
const session = 'offline-worker'
if (values.postgres && (!process.env.PGDATABASE || !process.env.PGUSER || !process.env.PGHOST))
  throw Error('Set PGHOST, PGDATABASE and PGUSER for a dedicated workflow database')
const pool = values.postgres ? new (await import('pg')).Pool({
  max: 4, connectionTimeoutMillis: 3000, statement_timeout: 5000,
}) : null
const store = pool ? postgresCheckpointStore({ tenant, pool }) : memoryCheckpointStore()
const tasks = createAppTasks({
  tenant, authenticate: key => key === session ? { tenant, user: 'lin' } : null,
  model: { script: () => JSON.stringify({ answer: '七天内可申请退货。', citations: [1] }) },
  knowledge: {
    async search(_, who) {
      if (who.tenant !== tenant || who.user !== 'lin') return []
      if (values.slow) await wait(10_000)
      return [{ id: 'returns#p1', revision: '7', text: '七天内可申请退货。' }]
    },
  },
}, {
  store, name: 'returns-worker', version: '1',
  scheduler: {
    pollMs: 250, leaseMs: 3000, concurrency: 2, replay: 'read-only', maxAttempts: 3,
    session: ref => ref.owner.user === 'lin' ? session : '',
    async deliver({ deliveryId, attempt }, result, signal) {
      signal.throwIfAborted()
      if (result.status !== 'completed') throw Error('Unexpected approval')
      // A real sink commits the result and receipt together under deliveryId.
      const inserted = await store.compareAndSwap('demo.receipt.' + deliveryId, null, 'completed')
      console.log({ attempt, inserted, text: result.text })
      if (values['lost-reply']) throw Error('Lost acknowledgement')
    },
    async reconcile({ deliveryId }) {
      const delivered = await store.read('demo.receipt.' + deliveryId) === 'completed'
      console.log({ reconciled: delivered })
      return delivered ? { status: 'completed' } : null
    },
    onError: code => console.log({ code }),
  },
})
try {
  let current = values.observe
    ? await tasks.status(session, taskId)
    : await tasks.start(session, taskId, { input: '退货期限？' })
  console.log(current)
  const until = Date.now() + 60_000
  while (Date.now() < until && ['queued', 'running'].includes(current.status)) {
    await wait(200)
    const next = await tasks.status(session, taskId)
    if (JSON.stringify(current) !== JSON.stringify(next)) console.log(next)
    current = next
  }
} finally {
  await tasks.close()
  await pool?.end()
}
