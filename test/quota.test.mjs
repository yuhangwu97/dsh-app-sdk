import assert from 'node:assert/strict'
import test from 'node:test'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createTenantQuota } from '@yuhangwu97/dsh-app-sdk/governance'

const alice = { tenant: 'school', user: 'alice' }
const bob = { tenant: 'school', user: 'bob' }
const other = { tenant: 'other', user: 'alice' }
const exceeded = { code: 'QUOTA_EXCEEDED' }
const denied = { code: 'DENIED' }
const failed = { code: 'RUNTIME_FAILED' }
const settings = { tenant: 'school', limit: 2, windowMs: 100, now: () => 125 }

test('fixed windows share allowance across users without reopening older windows', async () => {
  let time = 199
  const store = memoryCheckpointStore()
  const quota = createTenantQuota({ ...settings, store, now: () => time })
  await quota.consume(alice)
  time = 101
  await quota.consume(bob)
  await assert.rejects(quota.consume(alice), exceeded)
  await createTenantQuota({ ...settings, tenant: 'other', store }).consume(other)
  time = 200
  await quota.consume(alice)
  time = 199
  await assert.rejects(quota.consume(bob), exceeded)
  time = 210
  await quota.consume(bob)
  await assert.rejects(quota.consume(alice), exceeded)
})

test('contending workers cannot overspend and retries terminate on persistent CAS failure', async () => {
  const store = memoryCheckpointStore()
  const workers = [0, 1].map(() => createTenantQuota({ ...settings, store, limit: 5 }))
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, (_, i) => workers[i % 2].consume(alice)),
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 5)
  for (const result of results) {
    if (result.status === 'rejected') assert.equal(result.reason.code, 'QUOTA_EXCEEDED')
  }
  let attempts = 0
  const blocked = createTenantQuota({
    ...settings,
    store: {
      async read() {
        return null
      },
      async compareAndSwap() {
        attempts++
        return false
      },
    },
  })
  await assert.rejects(blocked.consume(alice), { code: 'TENANT_BUSY' })
  assert.equal(attempts, 32)
})

test('policy changes cannot fork a counter or grant fresh requests in overlapping windows', async () => {
  let now = 180
  const options = { ...settings, store: memoryCheckpointStore(), now: () => now }
  const first = createTenantQuota(options)
  await first.consume(alice)
  const differentLimit = createTenantQuota({ ...options, limit: 10 })
  const shorter = createTenantQuota({ ...options, windowMs: 10 })
  const longer = createTenantQuota({ ...options, windowMs: 300 })
  for (const policy of [differentLimit, shorter, longer]) {
    await assert.rejects(policy.consume(alice), failed)
  }
  await first.consume(alice)
  await assert.rejects(first.consume(alice), exceeded)
  now = 200
  await assert.rejects(longer.consume(alice), failed)
  await differentLimit.consume(alice)
  await assert.rejects(first.consume(alice), failed)
  now = 300
  await longer.consume(alice)
})

test('invalid policy, identity, stored data and clock fail before any counter write', async () => {
  let raw = null
  let writes = 0
  let reads = 0
  const store = {
    async read() {
      reads++
      return raw
    },
    async compareAndSwap() {
      writes++
      return true
    },
  }
  for (const options of [
    { tenant: ' ' },
    { limit: 0 },
    { limit: 1.2 },
    { windowMs: 0 },
    { windowMs: Infinity },
    { now: 'clock' },
    { store: {} },
  ]) {
    assert.throws(() => createTenantQuota({ ...settings, store, ...options }), {
      code: 'INVALID_INPUT',
    })
  }
  assert.throws(
    () => createTenantQuota({ ...settings, store: { ...store, tenant: 'other' } }),
    denied,
  )
  const quota = createTenantQuota({ ...settings, store })
  await assert.rejects(quota.consume(other), denied)
  await assert.rejects(quota.consume({ tenant: 'school', user: '' }), denied)
  assert.equal(reads, 0)
  await assert.rejects(
    createTenantQuota({ ...settings, store, now: () => NaN }).consume(alice),
    failed,
  )
  const row = { tenant: 'school', limit: 2, windowMs: 100, start: 100, used: 1 }
  for (const damaged of [
    'private invalid JSON',
    '{}',
    JSON.stringify({ ...row, start: 5 }),
    JSON.stringify({ ...row, used: -1 }),
    JSON.stringify({ ...row, used: 3 }),
    JSON.stringify({ ...row, limit: 0 }),
    JSON.stringify({ ...row, extra: 'private' }),
  ]) {
    raw = damaged
    await assert.rejects(
      quota.consume(alice),
      (e) => e.code === 'RUNTIME_FAILED' && !e.message.includes('private'),
    )
  }
  raw = JSON.stringify({ ...row, tenant: 'other' })
  await assert.rejects(quota.consume(alice), denied)
  assert.equal(writes, 0)
})
