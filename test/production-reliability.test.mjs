import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createHttpHandler, createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  checkRestore,
  checkSustainedLoad,
  restoreSchema,
  sustainedLoadSchema,
} from '@yuhangwu97/dsh-app-studio'
// exerciseLocalLoad is an internal helper used by the reliability checks; it is not a public export.
import { exerciseLocalLoad } from '../studio/dist/enterprise/production-reliability.js'

function deployment(side) {
  return {
    baseURL: 'https://' + side + '.example.test/sdk',
    hostId: side + '-node',
    clusterId: side + '-db',
    evidenceToken: side + '-receipt',
    readers: ['alpha', 'beta'].map((name) => ({
      token: side + '-' + name,
      query: 'private-' + name,
      id: 'marker',
      revision: 'rev2',
      text: 'private-' + name,
    })),
  }
}
const source = deployment('source')
const target = deployment('target')
const config = {
  source,
  target,
  drillId: 'last-drill',
  requestTimeoutMs: 1000,
  maxRtoMs: 1500,
  maxRpoMs: 500,
}
const load = {
  baseURL: source.baseURL,
  readers: source.readers,
  durationSeconds: 300,
  concurrency: 4,
  requestsPerSecond: 10,
  requestTimeoutMs: 1500,
  maxP95Ms: 1000,
}

function facts(instance) {
  return {
    drillId: config.drillId,
    hostId: instance.hostId,
    clusterId: instance.clusterId,
    pendingReviews: 1,
    partialBatches: 1,
    duplicateWrites: 0,
    backupSha256: 'a'.repeat(64),
    approvalsSha256: 'b'.repeat(64),
    batchesSha256: 'c'.repeat(64),
  }
}
const t = Date.now() - 10000
const primary = { ...facts(source), incidentMs: t, recoveryPointMs: t - 500 }
const replica = {
  ...facts(target),
  incidentMs: t,
  recoveryPointMs: t - 500,
  restoredAtMs: t + 1500,
}
const json = (value) => Response.json(value)
async function recovered(context, change = {}, params = config, mismatch = false) {
  let calls = 0
  const fake = context.mock.method(globalThis, 'fetch', async (url, options) => {
    calls++
    const instance = new URL(url).hostname === 'source.example.test' ? source : target
    assert.equal(options.redirect, 'error')
    if (options.method === 'GET') {
      assert.equal(url, instance.baseURL + '/v1/recovery-evidence/' + config.drillId)
      assert.equal(options.headers.authorization, 'Bearer ' + instance.evidenceToken)
      return json(instance === source ? primary : { ...replica, ...change })
    }
    assert.equal(options.method, 'POST')
    assert.equal(url, instance.baseURL + '/v1/search')
    const row = instance.readers.find((r) => options.headers.authorization === 'Bearer ' + r.token)
    assert.ok(row)
    const { query, limit } = JSON.parse(options.body)
    assert.equal(limit, 5)
    const { id, revision, text } = row
    if (instance === target && mismatch === 'leak') return json([{ id, revision, text }])
    return json(
      query === row.query
        ? [{ id, revision, text: instance === target && mismatch ? 'wrong' : text }]
        : [],
    )
  })
  try {
    const result = await checkRestore(params, new AbortController().signal)
    assert.doesNotMatch(JSON.stringify(result), /source|private|alpha|beta|rev2|last-drill|\.test/)
    return { result, calls }
  } finally {
    fake.mock.restore()
  }
}

test('restore checks cross-host evidence and actual tenant reads in both deployments', async (context) => {
  const { result, calls } = await recovered(context)
  assert.deepEqual(result, {
    passed: true,
    metrics: {
      instances: 2,
      verifiedReads: 4,
      foreignReadsDenied: 4,
      rtoMs: 1500,
      rpoMs: 500,
    },
  })
  assert.equal(calls, 10)
  for (const mismatch of ['leak', 'wrong']) {
    assert.equal((await recovered(context, {}, config, mismatch)).result.passed, false)
  }
})
test('restore rejects inconsistent, expired and unauthenticated claims, and missed objectives', async (context) => {
  for (const patch of [
    { hostId: source.hostId },
    { clusterId: source.clusterId },
    { backupSha256: 'f'.repeat(64) },
    { pendingReviews: 0 },
    { partialBatches: 2 },
    { duplicateWrites: 1 },
    { approvalsSha256: 'f'.repeat(64) },
    { batchesSha256: 'f'.repeat(64) },
    { drillId: 'other' },
    { incidentMs: t + 1 },
    { restoredAtMs: t - 1 },
    { restoredAtMs: Date.now() + 60000 },
    { recoveryPointMs: t },
    { restoredAtMs: 0 },
    { restoredAtMs: t + 1501 },
  ])
    assert.equal((await recovered(context, patch)).result.passed, false)
  assert.equal((await recovered(context, {}, { ...config, maxRpoMs: 499 })).result.passed, false)
  const clock = context.mock.method(Date, 'now', () => t + 86405000)
  try {
    assert.equal((await recovered(context)).result.passed, false)
  } finally {
    clock.mock.restore()
  }
  for (const status of [301, 401, 403, 429, 500]) {
    const fake = context.mock.method(
      globalThis,
      'fetch',
      async () => new Response('private', { status }),
    )
    const output = await checkRestore(config, new AbortController().signal)
    assert.equal(output.passed, false)
    assert.doesNotMatch(JSON.stringify(output), /private/)
    fake.mock.restore()
  }
})
test('probes reject loopback, same host, reused sessions and unclear canaries before reading', async (context) => {
  const fake = context.mock.method(globalThis, 'fetch', () => {
    throw Error('Unexpected fetch')
  })
  for (const change of [
    { baseURL: 'bad url' },
    { baseURL: source.baseURL + ':8443' },
    { baseURL: 'https://source.example.test:8443/sdk' },
    { baseURL: 'http://disabled.test' },
    { baseURL: 'https://127.0.0.1' },
    { baseURL: 'https://[::1]' },
    { baseURL: 'https://localhost' },
    { baseURL: 'https://user:pass@target.example.test' },
    { baseURL: 'https://target.example.test/?redirect=bad' },
    { readers: source.readers },
    { hostId: source.hostId },
    { clusterId: source.clusterId },
    { evidenceToken: source.evidenceToken },
  ]) {
    await assert.rejects(
      checkRestore({ ...config, target: { ...target, ...change } }, new AbortController().signal),
      { code: 'INVALID_INPUT' },
    )
  }
  assert.equal(restoreSchema.safeParse({ ...config, extra: true }).success, false)
  for (const patch of [
    { baseURL: 'bad url' },
    { durationSeconds: 299 },
    { durationSeconds: 86401 },
    { baseURL: 'https://localhost' },
    { concurrency: 11 },
    { requestsPerSecond: 257 },
    { readers: [source.readers[0], source.readers[0]] },
    { readers: [source.readers[0], { ...source.readers[1], id: 'another' }] },
  ]) {
    await assert.rejects(checkSustainedLoad({ ...load, ...patch }, new AbortController().signal), {
      code: 'INVALID_INPUT',
    })
  }
  assert.ok(sustainedLoadSchema.safeParse(load).success)
  assert.equal(fake.mock.callCount(), 0)
})

async function localGateway(context, search) {
  const tenants = ['alpha', 'beta']
  const index = textKnowledge(
    source.readers.map(({ id, revision, text }, i) => ({
      id,
      revision,
      text,
      tenant: tenants[i],
    })),
  )
  const gateway = createTenantGateway({
    authenticate: (token) => ({
      tenant: tenants[source.readers.findIndex((r) => r.token === token)],
      user: 'viewer',
    }),
    tenants: tenants.map((tenant) => ({
      tenant,
      agent: {},
      maxConcurrent: 8,
      knowledge: search ? { search } : index,
    })),
  })
  const server = createServer(createHttpHandler(gateway))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  context.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return { ...load, baseURL: 'http://127.0.0.1:' + server.address().port, durationSeconds: 2 }
}

test('loopback exercise uses actual HTTP, a sliding window cap and balanced readers', async (context) => {
  const local = await localGateway(context)
  const result = await exerciseLocalLoad(local, new AbortController().signal)
  assert.equal(result.scope, 'loopback')
  assert.equal(result.passed, true)
  assert.equal(result.metrics.requests, 20)
  assert.equal(result.metrics.verifiedReads, 10)
  assert.equal(result.metrics.foreignReadsDenied, 10)
  assert.equal(result.metrics.peak, 4)
  assert.ok(result.metrics.elapsedMs >= 2000)
  assert.doesNotMatch(JSON.stringify(result), /alpha|beta|private|marker|rev2/)
})

test('load stops on overexposure, wrong content, wrong version, transport errors and timeout', async (context) => {
  const row = { id: 'marker', revision: 'rev2', text: 'private-alpha' }
  for (const lookup of [
    async () => [row],
    async () => [{ ...row, text: 'unexpected' }],
    async () => [{ ...row, revision: 'rev3' }],
    async () => [],
    async () => {
      throw Error('credential')
    },
    async () => new Promise(() => {}),
  ]) {
    const local = await localGateway(context, lookup)
    const result = await exerciseLocalLoad(
      { ...local, requestTimeoutMs: 100, maxP95Ms: 100 },
      new AbortController().signal,
    )
    assert.equal(result.passed, false)
    assert.ok(result.metrics.errors > 0)
    assert.ok(result.metrics.requests <= 4)
  }
})

test('cancellation interrupts the current observation and never counts as completion', async (context) => {
  const local = await localGateway(context)
  const result = await exerciseLocalLoad(local, AbortSignal.timeout(200))
  assert.equal(result.passed, false)
  assert.equal(result.metrics.interrupted, 1)
  assert.ok(result.metrics.requests < 20)
  const controller = new AbortController()
  controller.abort()
  const cancelled = await checkSustainedLoad(load, controller.signal)
  assert.equal(cancelled.passed, false)
  assert.equal(cancelled.metrics.requests, 0)
})

test('latency thresholds apply to successful responses as well', async (context) => {
  const local = await localGateway(context, async (query, who) => {
    await new Promise((resolve) => setTimeout(resolve, 25))
    const marker = 'private-' + who.tenant
    return query === marker ? [{ id: 'marker', revision: 'rev2', text: marker }] : []
  })
  const result = await exerciseLocalLoad({ ...local, maxP95Ms: 5 }, new AbortController().signal)
  assert.equal(result.metrics.errors, 0)
  assert.ok(result.metrics.p95Ms > 5)
  assert.equal(result.passed, false)
})

test('a suspended runner cannot count missing traffic as a successful observation', async (context) => {
  const now = Date.now
  let paused = false
  const clock = context.mock.method(Date, 'now', () => now() + (paused ? 4000 : 0))
  try {
    const local = await localGateway(context, async (query, who) => {
      paused = true
      const marker = 'private-' + who.tenant
      return query === marker ? [{ id: 'marker', revision: 'rev2', text: marker }] : []
    })
    const result = await exerciseLocalLoad(local, new AbortController().signal)
    assert.equal(result.passed, false)
    assert.equal(result.metrics.interrupted, 1)
    assert.ok(result.metrics.maxGapMs >= 4000)
    assert.equal(result.metrics.requests, 4)
  } finally {
    clock.mock.restore()
  }
})
