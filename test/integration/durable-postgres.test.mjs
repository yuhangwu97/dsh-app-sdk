import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { withDatabase } from './database.mjs'

const owner = { tenant: 'a', user: 'lin' }
const review = { step: 'review', reviewer: { tenant: 'a', user: 'manager' }, decision: 'approve' }

test('a new process resumes an approved PostgreSQL workflow and two workers race one retry', async () => {
  await withDatabase(async ({ pool, configs }) => {
    let prepared = 0
    let retried = 0
    function open(connection = pool('a', 'workflow')) {
      return durableWorkflow({
        name: 'support',
        version: '1',
        store: postgresCheckpointStore({ tenant: 'a', pool: connection }),
        authorize: ({ owner }) => owner.user === 'lin',
      })
        .step('prepare', (value) => {
          prepared++
          return { ticket: value.id }
        })
        .approval(
          'review',
          (value, { reviewer }) => value.ticket === 41 && reviewer.user === 'manager',
        )
        .step(
          'issue',
          (value, ctx) => {
            retried++
            return { ticket: value.ticket, key: ctx.idempotencyKey }
          },
          { idempotent: true },
        )
    }
    assert.equal((await open().start('r', { id: 41 }, owner)).status, 'pending')
    // Send only the disposable workflow login through stdin, outside argv and environment.
    const worker = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { readFileSync } from 'node:fs'
      import { Pool } from 'pg'
      import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'
      import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
      const { login, owner, review } = JSON.parse(readFileSync(0, 'utf8'))
      const pool = new Pool(login)
      try {
        const flow = durableWorkflow({
          name: 'support', version: '1',
          store: postgresCheckpointStore({ tenant: 'a', pool }),
          authorize: ({ owner }) => owner.user === 'lin',
        })
          .step('prepare', () => { throw Error('unexpected replay') })
          .approval('review', (value, { reviewer }) => value.ticket === 41 && reviewer.user === 'manager')
          .step('issue', (_, ctx) => {
            console.log(ctx.idempotencyKey)
            throw Error('temporary failure')
          }, { idempotent: true })
        console.log(JSON.stringify(await flow.review('r', owner, review)))
      } finally { await pool.end() }
    `,
      ],
      {
        cwd: new URL('../../', import.meta.url),
        env: { PATH: process.env.PATH },
        input: JSON.stringify({ login: configs.a.workflow, owner, review }),
        encoding: 'utf8',
        timeout: 15_000,
      },
    )
    assert.equal(worker.status, 0, 'workflow worker failed')
    const [key, raw] = worker.stdout.trim().split('\n')
    const failed = { status: 'failed', step: 'issue', attempt: 1, retryable: true }
    assert.deepEqual(JSON.parse(raw), failed)
    assert.deepEqual(await open().resume('r', owner), failed)
    assert.equal(retried, 0)
    const workers = [open(), open()]
    const requests = await Promise.allSettled(
      workers.map((flow) => flow.retry('r', owner, { step: 'issue', attempt: 1 })),
    )
    assert.equal(requests.filter((r) => r.status === 'fulfilled').length, 1)
    assert.equal(requests.find((r) => r.status === 'rejected').reason.code, 'INVALID_INPUT')
    assert.equal(prepared, 1)
    assert.equal(retried, 1)
    assert.deepEqual(await open().result('r', owner), { ticket: 41, key })
    const denied = { code: 'DENIED' }
    await assert.rejects(open().result('r', { ...owner, tenant: 'b' }), denied)
    await assert.rejects(open(pool('b', 'workflow')).result('r', owner), denied)
    await assert.rejects(open(pool('a', 'read')).result('r', owner), denied)
  })
})

test('two PostgreSQL connections reconcile one stranded claim without replay', async () => {
  await withDatabase(async ({ pool }) => {
    const controller = new AbortController()
    const receipts = new Map()
    let writes = 0
    function open() {
      return durableWorkflow({
        name: 'expenses', version: '1',
        store: postgresCheckpointStore({ tenant: 'a', pool: pool('a', 'workflow') }),
        authorize: ({ owner: who }) => who.user === owner.user,
      }).step('charge', (amount, ctx) => {
        writes++
        receipts.set(ctx.idempotencyKey, amount)
        controller.abort()
        return amount
      }, {
        readReceipt: ({ idempotencyKey: key }) => receipts.has(key)
          ? { status: 'completed', output: receipts.get(key) }
          : null,
      })
    }
    await assert.rejects(open().start('r', 42, owner, controller.signal), { name: 'AbortError' })
    const claim = { step: 'charge', attempt: 1 }
    const outcomes = await Promise.allSettled([open(), open()].map(w => w.reconcile('r', owner, claim)))
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'INVALID_INPUT')
    assert.equal(await open().result('r', owner), 42)
    assert.equal(writes, 1)
  })
})
