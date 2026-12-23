import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createCapabilityRuntime,
  createCapabilityQuotas,
  createMemoryCapabilityAuditSink,
  createMemoryCapabilityPolicyStore,
  enableCapabilityTool,
  createCapabilityWriteTool,
  buildCapabilityInputSchema,
  resolveCapabilityApprovalOptions,
  capabilityApprovalSummary,
  boundCapabilityOutput,
  postgresCapabilityPolicySchema,
  createPostgresCapabilityPolicyStore,
  createFileCapabilityPolicyStore,
} from '../dist/capabilities/index.js'
import { AppError } from '../dist/contracts/errors.js'
import { memoryCheckpointStore } from '../dist/orchestration/checkpoint.js'
import { approvalPolicy } from '../dist/runtime/tool.js'
import { createApp, z } from '../dist/index.js'
import { tool } from '../dist/runtime/tool.js'

const tenant = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const toolDescriptor = (name, extra = {}) => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  readOnly: false,
  ...extra,
})

function provider(id, tools, invoke) {
  return {
    id,
    source: 'dsh-plugin',
    version: '1.0.0',
    async describe() {
      return { tools, blocked: [], health: { state: 'ready' } }
    },
    async invoke(name, args, context) {
      return invoke ? invoke(name, args, context) : name + ':' + JSON.stringify(args)
    },
    async close() {},
  }
}

test('runtime: policyStore snapshots are refreshed per policyRefreshMs and changes fail closed', async () => {
  const store = createMemoryCapabilityPolicyStore(enableCapabilityTool({ version: 1 }, 'lookup', 'shop'))
  let reads = 0
  const counted = {
    async read() {
      reads += 1
      return store.read()
    },
    write: store.write,
  }
  const audit = createMemoryCapabilityAuditSink()
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [provider('dsh-plugins', [toolDescriptor('lookup'), toolDescriptor('other')])],
    policyStore: counted,
    policyRefreshMs: 0,
    audit,
  })
  try {
    assert.equal(reads, 1)
    assert.equal(await runtime.call('lookup', {}, { tenant: 'shop', user: 'lin' }), 'lookup:{}')
    assert.equal(reads, 2)
    // A new tenant allow list takes effect on the next policy refresh; the tool list is fixed at creation.
    const next = enableCapabilityTool((await store.read()).policy, 'other', 'shop')
    await store.write(next, (await store.read()).revision)
    assert.equal(await runtime.call('other', {}, { tenant: 'shop', user: 'lin' }), 'other:{}')
    assert.ok(!runtime.tools.some(tool => tool.name === 'other'))
    // A deny written through the store is enforced after the refresh.
    const denied = { version: 1, tenants: { shop: { deny: ['lookup'] } } }
    const snapshot = await store.read()
    await store.write(denied, snapshot.revision)
    await assert.rejects(runtime.call('lookup', {}, { tenant: 'shop', user: 'lin' }), e => e instanceof AppError && e.code === 'DENIED')
    assert.equal(audit.events.filter(e => e.type === 'capability.deny').length, 1)
    assert.equal(audit.events.filter(e => e.type === 'capability.invoke').length, 2)
    assert.equal(audit.events.every(e => !('args' in e)), true)
  } finally {
    await runtime.close()
  }
})

test('runtime: policyStore read failure fails closed while cached policy is not used', async () => {
  const audit = createMemoryCapabilityAuditSink()
  const store = {
    reads: 0,
    async read() {
      this.reads += 1
      if (this.reads === 1) return { policy: enableCapabilityTool({ version: 1 }, 'lookup', 'shop'), revision: '1' }
      throw new AppError('RUNTIME_FAILED')
    },
    async write() {
      throw new AppError('RUNTIME_FAILED')
    },
  }
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [provider('dsh-plugins', [toolDescriptor('lookup')])],
    policyStore: store,
    policyRefreshMs: 0,
    audit,
  })
  try {
    await assert.rejects(runtime.call('lookup', {}, { tenant: 'shop', user: 'lin' }), e => e instanceof AppError && e.code === 'RUNTIME_FAILED')
    assert.equal(audit.events.length, 0)
  } finally {
    await runtime.close()
  }
})

test('runtime: per-tenant quota limits calls with TENANT_BUSY and audits quota events', async () => {
  const audit = createMemoryCapabilityAuditSink()
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [provider('dsh-plugins', [toolDescriptor('lookup')])],
    policy: enableCapabilityTool(enableCapabilityTool({ version: 1 }, 'lookup', 'shop'), 'lookup', 'north'),
    quota: { requestsPerMinute: 2, concurrency: 1 },
    audit,
  })
  try {
    assert.equal(await runtime.call('lookup', {}, { tenant: 'shop', user: 'lin' }), 'lookup:{}')
    assert.equal(await runtime.call('lookup', {}, { tenant: 'shop', user: 'lin' }), 'lookup:{}')
    await assert.rejects(runtime.call('lookup', {}, { tenant: 'shop', user: 'lin' }), e => e instanceof AppError && e.code === 'TENANT_BUSY')
    // Another tenant has independent limits.
    assert.equal(await runtime.call('lookup', {}, { tenant: 'north', user: 'lin' }), 'lookup:{}')
    const limited = audit.events.filter(e => e.type === 'capability.quota')
    assert.equal(limited.length, 1)
    assert.equal(limited[0].outcome, 'limited')
    assert.equal(limited[0].tenant, 'shop')
    assert.equal(audit.events.filter(e => e.type === 'capability.invoke').length, 3)
  } finally {
    await runtime.close()
  }
})

test('runtime: audit records invoke/deny/error events without args and tolerates a failing sink', async () => {
  const events = []
  const failingSink = event => {
    events.push(event)
    throw new Error('audit down')
  }
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [
      provider('dsh-plugins', [toolDescriptor('lookup'), toolDescriptor('boom')], (name) => {
        if (name === 'boom') throw new AppError('TOOL_FAILED')
        return 'ok'
      }),
    ],
    policy: enableCapabilityTool(enableCapabilityTool({ version: 1 }, 'lookup', 'shop'), 'boom', 'shop'),
    authorize: (principal, tool) => tool !== 'lookup' || principal.tenant === 'shop',
    audit: failingSink,
  })
  try {
    assert.equal(await runtime.call('lookup', {}, { tenant: 'shop', user: 'lin' }), 'ok')
    await assert.rejects(runtime.call('lookup', {}, { tenant: 'other', user: 'lin' }), e => e.code === 'DENIED')
    await assert.rejects(runtime.call('boom', {}, { tenant: 'shop', user: 'lin' }), e => e.code === 'TOOL_FAILED')
    const types = events.map(e => e.type)
    assert.deepEqual(types, ['capability.invoke', 'capability.deny', 'capability.error'])
    assert.equal(events[1].outcome, 'denied')
    assert.equal(events[2].outcome, 'error')
    assert.equal(events[2].code, 'TOOL_FAILED')
    assert.equal(events[0].tool, 'lookup')
    assert.equal(events[0].provider, 'dsh-plugins')
    assert.equal(events[0].source, 'dsh-plugin')
    assert.equal(typeof events[0].durationMs, 'number')
    assert.equal(events.every(e => !('args' in e) && !('text' in e)), true)
  } finally {
    await runtime.close()
  }
})

test('runtime: write tool execution goes through quota and audit using the approval provider wrapper', async () => {
  const audit = createMemoryCapabilityAuditSink()
  const events = []
  const writes = []
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [
      provider('dsh-plugins', [toolDescriptor('write_order')], async (name, args) => {
        writes.push(args)
        return 'written'
      }),
    ],
    policy: enableCapabilityTool(
      enableCapabilityTool({ version: 1 }, 'write_order', 'shop'),
      'write_order',
      'shop',
    ),
    approval: {
      reviewer: (who, tool) => who.user === 'manager',
    },
    quota: { requestsPerMinute: 1, concurrency: 1 },
    audit,
  })
  try {
    // set approval classification globally through a runtime with the approval policy field
    const policy = { version: 1, approval: ['write_order'], tenants: { shop: { allow: ['write_order'] } } }
    const writeRuntime = await createCapabilityRuntime({
      web: false,
      providers: [
        provider('dsh-plugins', [toolDescriptor('write_order')], async (name, args) => {
          writes.push(args)
          return 'written'
        }),
      ],
      policy,
      approval: { reviewer: (who) => who.user === 'manager' },
      quota: { requestsPerMinute: 1, concurrency: 1 },
      audit,
    })
    const write = writeRuntime.tools.find(tool => tool.name === 'write_order')
    assert.equal(write.requiresApproval, true)
    const execution = approvalPolicy(write).executeDirect
    const result = await execution({}, {
      principal: tenant,
      signal: new AbortController().signal,
      checkAccess: async () => {},
      runId: 'run-1',
      idempotencyKey: 'key-1',
    })
    assert.equal(result, '"written"')
    assert.equal(writes.length, 1)
    assert.equal(audit.events.filter(e => e.type === 'capability.invoke').length, 1)
    await writeRuntime.close()
  } finally {
    await runtime.close()
  }
})

test('runtime: policy store conflicts and Postgres schema helpers remain usable', async () => {
  assert.match(postgresCapabilityPolicySchema, /CREATE TABLE IF NOT EXISTS dsh_app\.capability_policy/)
  assert.match(postgresCapabilityPolicySchema, /revision bigint/)
  await assert.rejects(async () => createPostgresCapabilityPolicyStore(null), e => e.code === 'INVALID_INPUT')
  await assert.rejects(createCapabilityRuntime({ web: false, policyRefreshMs: -1 }), e => e.code === 'INVALID_INPUT')
  await assert.rejects(createCapabilityRuntime({ web: false, policyRefreshMs: 3_600_001 }), e => e.code === 'INVALID_INPUT')
  await assert.rejects(createCapabilityRuntime({ web: false, quota: { requestsPerMinute: 0 } }), e => e.code === 'INVALID_INPUT')
})
