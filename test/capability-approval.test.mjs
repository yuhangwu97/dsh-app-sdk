import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, createAgent } from '@yuhangwu97/dsh-app-sdk'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { approvalPolicy, compileJsonObjectParameters } from '../dist/runtime/tool.js'
import {
  createCapabilityRuntime,
  disableCapabilityTool,
  enableCapabilityTool,
  isCapabilityAllowed,
  isCapabilityExposed,
  parseCapabilityPolicy,
  readCapabilityPolicy,
  writeCapabilityPolicy,
} from '../dist/capabilities/index.js'
import { isCapabilityApproval } from '../dist/capabilities/policy.js'
import {
  boundCapabilityOutput,
  capabilityApprovalSummary,
  createCapabilityWriteTool,
  resolveCapabilityApprovalOptions,
} from '../dist/capabilities/approval.js'
import { buildCapabilityInputSchema } from '../dist/capabilities/schema.js'

const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const cli = new URL('../dist/cli.js', import.meta.url).pathname

function capTool(name, inputSchema = { type: 'object', properties: {}, additionalProperties: false }, extra = {}) {
  return {
    name,
    description: name + ' tool',
    inputSchema,
    readOnly: false,
    ...extra,
  }
}

function requiredSchema(properties, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false }
}

const writeSchema = requiredSchema({
  id: { type: 'string' },
  amount: { type: 'integer' },
  note: { type: 'string' },
  status: { type: 'string', enum: ['open', 'closed'] },
  region: { type: 'string', const: 'eu' },
  meta: requiredSchema({
    retries: { type: 'integer' },
    tags: { type: 'array', items: { type: 'string' } },
  }, ['retries']),
}, ['id', 'amount', 'status', 'region', 'meta'])

function providerOf(id, source, tools, invoke) {
  return {
    id,
    source,
    version: '1.0.0',
    async describe() {
      return { tools, blocked: [], health: { state: 'ready' } }
    },
    async invoke(name, args, context) {
      if (invoke) return invoke(name, args, context)
      return name + ':' + JSON.stringify(args)
    },
  }
}

const writeProps = {
  id: { type: 'string', required: true },
  amount: { type: 'integer', required: true },
  note: { type: 'string' },
  status: { type: 'string', enum: ['open', 'closed'], required: true },
  region: { type: 'string', const: 'eu' },
  meta: {
    type: 'object',
    required: true,
    properties: {
      retries: { type: 'integer', required: true },
      tags: { type: 'array', items: { type: 'string' } },
    },
  },
}

function validArgs(extra = {}) {
  return { id: 'A41', amount: 500, status: 'open', region: 'eu', meta: { retries: 1 }, ...extra }
}

async function rejectsWith(promise, expected) {
  let captured
  await assert.rejects(promise, (error) => {
    captured = error
    return typeof expected === 'function' ? expected(error) === true : error?.code === expected
  })
  return captured
}

test('policy approval classification parses, serializes and validates canonical names', async () => {
  const parsed = parseCapabilityPolicy({
    version: 1,
    approval: ['write_alpha', 'beta_write_alpha'],
    tenants: { shop: { allow: ['write_alpha', 'beta_write_alpha'] } },
  })
  assert.deepEqual(parsed.approval, ['write_alpha', 'beta_write_alpha'])
  assert.equal(isCapabilityApproval(parsed, 'write_alpha'), true)
  assert.equal(isCapabilityApproval(parsed, 'beta_write_alpha'), true)
  assert.equal(isCapabilityApproval(parsed, 'read_ok'), false)
  assert.equal(isCapabilityApproval(parsed, 'bad name'), false)

  // Policies without approval are unchanged.
  const plain = parseCapabilityPolicy({ version: 1, tenants: { shop: { allow: ['x'] } } })
  assert.equal(Object.hasOwn(plain, 'approval'), false)
  assert.equal(isCapabilityApproval(plain, 'x'), false)

  // A read-only native tool cannot be approval-classified: fail closed for policy checks too.
  const nativePolicy = parseCapabilityPolicy({ version: 1, approval: ['web_search'] })
  assert.equal(
    isCapabilityExposed(nativePolicy, { name: 'web_search', source: 'native', readOnly: true }),
    false,
  )
  assert.equal(
    isCapabilityAllowed(nativePolicy, { name: 'web_search', source: 'native', readOnly: true }, owner),
    false,
  )

  // Validation: bad names, non-arrays, oversized lists and per-tenant approval lists fail closed.
  for (const bad of [
    { version: 1, approval: 'write_alpha' },
    { version: 1, approval: ['bad name'] },
    { version: 1, approval: [''] },
    { version: 1, approval: [1] },
    { version: 1, approval: Array.from({ length: 257 }, (_, index) => 't' + index) },
    { version: 1, approval: ['write_alpha'], tenants: { shop: { approval: ['write_alpha'] } } },
    { version: 1, tenants: { shop: { apps: { returns: { approval: ['x'] } } } } },
  ]) {
    assert.throws(() => parseCapabilityPolicy(bad), { code: 'INVALID_INPUT' })
  }

  // Read/write round-trip keeps approval, and enable/disable preserve it.
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cap-approval-policy-'))
  try {
    const file = join(dir, 'dsh.capabilities.json')
    const saved = await writeCapabilityPolicy(file, parsed)
    assert.deepEqual(saved.approval, ['write_alpha', 'beta_write_alpha'])
    assert.deepEqual((await readCapabilityPolicy(file)).approval, ['write_alpha', 'beta_write_alpha'])
    const enabled = enableCapabilityTool(parsed, 'read_ok', 'shop')
    assert.deepEqual(enabled.approval, ['write_alpha', 'beta_write_alpha'])
    const disabled = disableCapabilityTool(parsed, 'write_alpha', 'shop')
    assert.deepEqual(disabled.approval, ['write_alpha', 'beta_write_alpha'])
    const resaved = await writeCapabilityPolicy(file, disabled)
    assert.deepEqual(resaved.approval, ['write_alpha', 'beta_write_alpha'])
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).approval, ['write_alpha', 'beta_write_alpha'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('schema builder converts compiled parameters into a strict validated zod object', () => {
  const schema = buildCapabilityInputSchema(writeProps)
  assert.equal(schema.safeParse(validArgs()).success, true)
  assert.equal(schema.safeParse({ ...validArgs(), note: 'hello', meta: { retries: 2, tags: ['a', 'b'] } }).success, true)
  for (const bad of [
    {},
    { ...validArgs(), id: 5 },
    { ...validArgs(), amount: 1.5 },
    { ...validArgs(), amount: '500' },
    { ...validArgs(), note: 5 },
    { ...validArgs(), status: 'pending' },
    { ...validArgs(), region: 'us' },
    { ...validArgs(), meta: { retries: 1, extra: true } },
    { ...validArgs(), meta: {} },
    { ...validArgs(), meta: { retries: 1, tags: ['a', 2] } },
    { ...validArgs(), extra: true },
    { id: 'A41', amount: 1, status: 'open', region: 'eu' },
  ]) {
    assert.equal(schema.safeParse(bad).success, false, JSON.stringify(bad))
  }
  // String/number/boolean enums and consts use the JSON Schema subset supported by tool().
  const enums = buildCapabilityInputSchema({
    kind: { type: 'string', enum: ['a', 'b'] },
    level: { type: 'number', enum: [1, 2] },
    flag: { type: 'boolean', enum: [true] },
    code: { type: 'string', const: 'x' },
  })
  assert.equal(enums.safeParse({ kind: 'a', level: 2, flag: true, code: 'x' }).success, true)
  assert.equal(enums.safeParse({ kind: 'c', level: 2, flag: true, code: 'x' }).success, false)
  assert.equal(enums.safeParse({ kind: 'a', level: 3, flag: true, code: 'x' }).success, false)
  assert.equal(enums.safeParse({ kind: 'a', level: 2, flag: false, code: 'x' }).success, false)
  assert.equal(enums.safeParse({ kind: 'a', level: 2, flag: true, code: 'y' }).success, false)

  // Unsupported node shapes fail closed with INVALID_INPUT.
  for (const bad of [
    null,
    { id: { type: 'bogus' } },
    { id: { type: 'array' } },
    { id: { type: 'object', properties: { ['__proto__']: { type: 'string' } } } },
    { id: { type: 'string' }, constructor: { type: 'string' } },
    { id: { type: 'number', enum: [] } },
    { id: { type: 'string', enum: [1] } },
  ]) {
    assert.throws(() => buildCapabilityInputSchema(bad), { code: 'INVALID_INPUT' })
  }
})

test('runtime exposes write-classified tools with approval, blocks missing reviewer and native read-only tools', async () => {
  const native = providerOf('native-extra', 'native', [
    capTool('web_search', { type: 'object', properties: {} }, { readOnly: true }),
    capTool('web_fetch', { type: 'object', properties: {} }, { readOnly: true }),
    capTool('native_write', requiredSchema({ id: { type: 'string' } })),
    capTool('native_read', { type: 'object', properties: {} }, { readOnly: true }),
  ])
  const plugin = providerOf('shop-plugins', 'dsh-plugin', [
    capTool('write_alpha', writeSchema),
    capTool('write_beta', requiredSchema({ id: { type: 'string' } })),
    capTool('read_ok', requiredSchema({ id: { type: 'string' } })),
  ])
  const policy = {
    version: 1,
    approval: ['web_search', 'native_write', 'write_alpha'],
    tenants: {
      shop: {
        allow: ['native_write', 'write_alpha', 'write_beta', 'read_ok'],
      },
    },
  }

  // Without a reviewer, approval-classified tools are blocked (not thrown at creation).
  for (const approvalOption of [undefined, { reviewer: 'not-a-function' }, {}]) {
    const blockedRuntime = await createCapabilityRuntime({
      web: false,
      providers: [native, plugin],
      policy,
      ...(approvalOption !== undefined ? { approval: approvalOption } : {}),
    })
    const list = await blockedRuntime.list()
    const byId = new Map(list.map(descriptor => [descriptor.id, descriptor]))
    const blockedNative = byId.get('native-extra').blocked
    assert.ok(blockedNative.some(entry =>
      entry.name === 'web_search' && entry.reason === 'approval cannot apply to a read-only native tool'))
    assert.ok(blockedNative.some(entry =>
      entry.name === 'native_write' && entry.reason === 'approval reviewer not configured'))
    // native_read and web_fetch are not approval-classified and remain listed; native_write is blocked.
    assert.deepEqual(
      byId.get('native-extra').tools.map(entry => entry.name).sort(),
      ['native_read', 'web_fetch'],
    )
    const blockedPlugin = byId.get('shop-plugins').blocked
    assert.ok(blockedPlugin.some(entry =>
      entry.name === 'write_alpha' && entry.reason === 'approval reviewer not configured'))
    assert.deepEqual(
      byId.get('shop-plugins').tools.map(entry => entry.name).sort(),
      ['read_ok', 'write_beta'],
    )
    assert.equal(blockedRuntime.tools.some(tool => tool.name === 'write_alpha'), false)
    assert.equal(blockedRuntime.tools.some(tool => tool.name === 'web_search'), false)
    assert.equal(blockedRuntime.tools.some(tool => tool.name === 'native_write'), false)
    assert.equal(blockedRuntime.tools.some(tool => tool.name === 'read_ok'), true)
    assert.equal(blockedRuntime.toolsFor({ tenant: 'shop' }).some(tool => tool.name === 'write_alpha'), false)
    // Blocked tools are not callable: DENIED, never a provider call.
    await rejectsWith(
      blockedRuntime.call('write_alpha', validArgs(), { tenant: 'shop', user: 'lin' }),
      'DENIED',
    )
    await rejectsWith(
      blockedRuntime.call('web_search', {}, { tenant: 'shop', user: 'lin' }),
      'DENIED',
    )
    await blockedRuntime.close()
  }

  // With a reviewer, write tools are exposed as approval-capable tools with the original schema.
  let reviewerCalls = 0
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [native, plugin],
    policy,
    approval: {
      reviewer: (who, tool, args, review) => {
        reviewerCalls += 1
        return who.user === 'manager' && review.owner.user === 'lin' && tool === 'write_alpha'
      },
    },
  })
  try {
    const list = await runtime.list()
    const nativeDescriptor = list.find(descriptor => descriptor.id === 'native-extra')
    assert.ok(nativeDescriptor.blocked.some(entry => entry.name === 'web_search'))
    const names = runtime.tools.map(tool => tool.name).sort()
    assert.deepEqual(names, ['native_read', 'native_write', 'read_ok', 'web_fetch', 'write_alpha', 'write_beta'])
    // web_search is blocked by approval; web_fetch remains exposed (not approval-classified).
    assert.equal(runtime.tools.some(tool => tool.name === 'web_search'), false)
    const writeAlpha = runtime.tools.find(tool => tool.name === 'write_alpha')
    assert.equal(writeAlpha.requiresApproval, true)
    assert.deepEqual(writeAlpha.parameters, compileJsonObjectParameters(writeSchema))
    const writeBeta = runtime.tools.find(tool => tool.name === 'write_beta')
    assert.equal(writeBeta.requiresApproval, undefined)
    const nativeWrite = runtime.tools.find(tool => tool.name === 'native_write')
    assert.equal(nativeWrite.requiresApproval, true)

    // Call on a write tool fails closed with NOT_CONFIGURED('approval'), even when allowed.
    const error = await rejectsWith(
      runtime.call('write_alpha', validArgs(), { tenant: 'shop', user: 'lin' }),
      'NOT_CONFIGURED',
    )
    assert.match(error.message, /approval/)
    assert.equal(runtime.toolsFor({ tenant: 'shop' }).some(tool => tool.name === 'write_alpha'), true)
    assert.equal(await runtime.call('read_ok', { id: 'A1' }, { tenant: 'shop', user: 'lin' }), 'read_ok:{"id":"A1"}')
    // A read tool in approval (native_write is a host write tool, still approval-classified) also
    // cannot be called directly.
    await rejectsWith(runtime.call('native_write', { id: 'A1' }, { tenant: 'shop', user: 'lin' }), 'NOT_CONFIGURED')
  } finally {
    await runtime.close()
  }
  assert.equal(reviewerCalls, 0)
})

test('runtime write tools enforce policy and host authorization before any provider call', async () => {
  let providerCalls = 0
  const plugin = providerOf('shop-plugins', 'dsh-plugin', [capTool('write_alpha', writeSchema)], async (name, args) => {
    providerCalls += 1
    return 'done:' + name + ':' + args.id
  })
  const policy = {
    version: 1,
    approval: ['write_alpha'],
    tenants: { shop: { allow: ['write_alpha'] } },
  }
  const approval = { reviewer: () => true }
  let hostAllow = true
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [plugin],
    policy,
    approval,
    authorize: () => hostAllow,
  })
  try {
    const write = runtime.tools.find(tool => tool.name === 'write_alpha')
    const ctx = { principal: owner, signal: new AbortController().signal }
    // Invalid input is rejected before authorization/provider.
    await rejectsWith(write.invoke({ id: 'A41' }, ctx), 'INVALID_INPUT')
    await rejectsWith(write.invoke({ ...validArgs(), extra: true }, ctx), 'INVALID_INPUT')
    // Host authorization denial fails closed before any provider call.
    hostAllow = false
    await rejectsWith(write.invoke(validArgs(), ctx), 'DENIED')
    assert.equal(providerCalls, 0)
    hostAllow = true
    // Policy denial for another tenant fails closed before any provider call.
    await rejectsWith(
      runtime.call('write_alpha', validArgs(), { tenant: 'other', user: 'lin' }),
      'DENIED',
    )
    await rejectsWith(
      write.invoke(validArgs(), { principal: { tenant: 'other', user: 'lin' }, signal: new AbortController().signal }),
      'DENIED',
    )
    assert.equal(providerCalls, 0)
    // Revoked access before the tool call fails closed; a throwing host authorize also denies.
    await rejectsWith(
      write.invoke(validArgs(), {
        principal: owner,
        signal: new AbortController().signal,
        checkAccess: async () => { throw new Error('revoked') },
      }),
      (error) => error.message === 'revoked',
    )
    assert.equal(providerCalls, 0)
    // Authorized call still has no direct path: NOT_CONFIGURED('approval'), zero provider calls.
    await rejectsWith(write.invoke(validArgs(), ctx), 'NOT_CONFIGURED')
    assert.equal(providerCalls, 0)
  } finally {
    await runtime.close()
  }

  // createAgent without an approvals scope fails closed with NOT_CONFIGURED('approval').
  const agent = createAgent({
    model: { script: scripted({ tool: 'write_alpha', args: validArgs() }) },
    tools: [...runtime.tools],
  })
  await assert.rejects(agent.run('write', owner), (error) => error.code === 'NOT_CONFIGURED' && /approval/.test(error.message))
  assert.equal(providerCalls, 0)
})

test('createApp approval flow suspends, executes once on approve, rejects without execution and reconciles', async () => {
  const store = memoryCheckpointStore()
  const calls = []
  const receipts = new Map()
  const reconcileCalls = []
  const plugin = providerOf('shop-plugins', 'dsh-plugin', [capTool('write_alpha', writeSchema), capTool('write_lost', writeSchema)], async (name, args, context) => {
    calls.push({ name, args, principal: context.principal, app: context.app })
    if (name === 'write_lost') {
      receipts.set(args.id, 'receipt:' + args.id)
      throw new Error('response lost')
    }
    return 'done:' + name + ':' + args.id
  })
  let hostAllow = true
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [plugin],
    policy: {
      version: 1,
      approval: ['write_alpha', 'write_lost'],
      tenants: { shop: { allow: ['write_alpha', 'write_lost'] } },
    },
    authorize: () => hostAllow,
    approval: {
      reviewer: (who, tool, args, review) => who.user === 'manager' && review.owner.user === 'lin',
      summary: (tool, args) => tool + ' ' + args.id + ' for ' + args.amount + '?',
      reconcile: (context) => {
        reconcileCalls.push(context)
        if (context.tool === 'write_lost' && receipts.has(context.args.id))
          return { status: 'completed', output: receipts.get(context.args.id) }
        return null
      },
    },
  })
  const sessions = new Map([
    ['customer-session', { tenant: 'shop', user: 'lin' }],
    ['manager-session', { tenant: 'shop', user: 'manager' }],
  ])
  const app = await createApp({
    tenant: 'shop',
    authenticate: (session) => sessions.get(session) ?? null,
    model: { script: scripted({ tool: 'write_alpha', args: validArgs() }) },
    tools: [...runtime.tools],
    approvals: { name: 'capabilities', version: '1', store },
  })
  try {
    const pending = await app.run('customer-session', 'write it')
    assert.equal(pending.status, 'pending_approval')
    assert.equal(pending.approval.tool, 'write_alpha')
    assert.equal(pending.approval.message, 'write_alpha A41 for 500?')
    assert.match(pending.runId, /^[0-9a-f-]{36}$/)
    assert.equal(calls.length, 0)

    // The owner cannot approve their own write; the provider is never called.
    await rejectsWith(app.resume('customer-session', pending.runId, { decision: 'approve' }), 'DENIED')
    assert.equal(calls.length, 0)
    const approved = await app.resume('manager-session', pending.runId, { decision: 'approve' })
    assert.equal(approved.status, 'completed')
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], {
      name: 'write_alpha',
      args: validArgs(),
      principal: owner,
      app: undefined,
    })

    // Reject does not execute the provider.
    const rejecting = await createApp({
      tenant: 'shop',
      authenticate: (session) => sessions.get(session) ?? null,
      model: { script: scripted({ tool: 'write_alpha', args: validArgs({ id: 'A42' }) }) },
      tools: [...runtime.tools],
      approvals: { name: 'capabilities', version: '1', store },
    })
    try {
      const rejectedPending = await rejecting.run('customer-session', 'write again')
      assert.equal(rejectedPending.status, 'pending_approval')
      const rejected = await rejecting.resume('manager-session', rejectedPending.runId, { decision: 'reject' })
      assert.equal(rejected.status, 'rejected')
      assert.equal(calls.length, 1)
    } finally {
      await rejecting.close()
    }
  } finally {
    await app.close()
  }

  // A lost reply stays running until an approved reconcile reads the host receipt.
  const lose = await createApp({
    tenant: 'shop',
    authenticate: (session) => sessions.get(session) ?? null,
    model: { script: scripted({ tool: 'write_lost', args: validArgs({ id: 'A43', amount: 7 }) }) },
    tools: [...runtime.tools],
    approvals: { name: 'capabilities', version: '1', store: memoryCheckpointStore() },
  })
  try {
    const pending = await lose.run('customer-session', 'lose it')
    assert.equal(pending.status, 'pending_approval')
    const running = await lose.resume('manager-session', pending.runId, { decision: 'approve' })
    assert.equal(running.status, 'running')
    assert.equal(calls.filter(call => call.name === 'write_lost').length, 1)
    assert.equal(reconcileCalls.length, 0)
    const settled = await lose.resume('manager-session', pending.runId, { decision: 'reconcile' })
    assert.equal(settled.status, 'completed')
    assert.equal(calls.filter(call => call.name === 'write_lost').length, 1)
    assert.equal(reconcileCalls.length, 1)
    assert.equal(reconcileCalls[0].tool, 'write_lost')
    assert.equal(reconcileCalls[0].runId, pending.runId)
    assert.deepEqual(reconcileCalls[0].args, validArgs({ id: 'A43', amount: 7 }))
    assert.deepEqual(reconcileCalls[0].principal, owner)
    assert.equal(typeof reconcileCalls[0].idempotencyKey, 'string')
  } finally {
    await lose.close()
  }

  // Without a reconcile hook, a lost reply stays running (default null receipt).
  const boringRuntime = await createCapabilityRuntime({
    web: false,
    providers: [plugin],
    policy: { version: 1, approval: ['write_lost'], tenants: { shop: { allow: ['write_lost'] } } },
    approval: { reviewer: () => true },
  })
  const boring = await createApp({
    tenant: 'shop',
    authenticate: (session) => sessions.get(session) ?? null,
    model: { script: scripted({ tool: 'write_lost', args: validArgs({ id: 'A44', amount: 9 }) }) },
    tools: [...boringRuntime.tools],
    approvals: { name: 'capabilities', version: '1', store: memoryCheckpointStore() },
  })
  try {
    const pending = await boring.run('customer-session', 'lose again')
    const running = await boring.resume('manager-session', pending.runId, { decision: 'approve' })
    assert.equal(running.status, 'running')
    const still = await boring.resume('manager-session', pending.runId, { decision: 'reconcile' })
    assert.equal(still.status, 'running')
    assert.equal(calls.filter(call => call.name === 'write_lost').length, 2)
  } finally {
    await boring.close()
    await boringRuntime.close()
    await runtime.close()
  }

  // A host authorization revoked after approval blocks the provider call (zero calls).
  hostAllow = false
  const revokedRuntime = await createCapabilityRuntime({
    web: false,
    providers: [providerOf('shop-plugins', 'dsh-plugin', [capTool('write_alpha', writeSchema)], async () => {
      throw new Error('provider must not run')
    })],
    policy: { version: 1, approval: ['write_alpha'], tenants: { shop: { allow: ['write_alpha'] } } },
    authorize: () => hostAllow,
    approval: { reviewer: () => true },
  })
  try {
    const write = revokedRuntime.tools.find(tool => tool.name === 'write_alpha')
    await rejectsWith(
      write.invoke(validArgs(), { principal: owner, signal: new AbortController().signal }),
      'DENIED',
    )
  } finally {
    await revokedRuntime.close()
  }
})

test('aliased write tools use the alias for policy, approval, summary and reviewer while invoking the original name', async () => {
  const calls = []
  const first = providerOf('alpha', 'dsh-plugin', [capTool('write_shared', writeSchema)], async (name, args) => {
    calls.push({ provider: 'alpha', name, args })
    return 'alpha:' + args.id
  })
  const second = providerOf('beta', 'dsh-plugin', [capTool('write_shared', writeSchema)], async (name, args) => {
    calls.push({ provider: 'beta', name, args })
    return 'beta:' + args.id
  })
  const policy = {
    version: 1,
    approval: ['beta_write_shared'],
    tenants: { shop: { allow: ['write_shared', 'beta_write_shared'] } },
  }
  const seen = []
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [first, second],
    policy,
    approval: {
      reviewer: (who, tool, args, review) => {
        seen.push({ who, tool, args, review })
        return who.user === 'manager'
      },
      summary: (tool, args) => 'Alias ' + tool + ' ' + args.id,
    },
  })
  try {
    const list = await runtime.list()
    const alpha = list.find(descriptor => descriptor.id === 'alpha')
    const beta = list.find(descriptor => descriptor.id === 'beta')
    assert.deepEqual(alpha.tools.map(tool => tool.name), ['write_shared'])
    assert.deepEqual(beta.tools.map(tool => [tool.name, tool.originalName]), [['beta_write_shared', 'write_shared']])
    const names = runtime.tools.map(tool => tool.name)
    assert.equal(names.includes('write_shared'), true)
    assert.equal(names.includes('beta_write_shared'), true)
    // Only the alias is approval-classified; the other tool stays directly callable.
    assert.equal(runtime.tools.find(tool => tool.name === 'write_shared').requiresApproval, undefined)
    assert.equal(runtime.tools.find(tool => tool.name === 'beta_write_shared').requiresApproval, true)
    assert.equal(await runtime.call('write_shared', validArgs(), { tenant: 'shop', user: 'lin' }), 'alpha:A41')
    const blocked = await rejectsWith(
      runtime.call('beta_write_shared', validArgs(), { tenant: 'shop', user: 'lin' }),
      'NOT_CONFIGURED',
    )
    assert.match(blocked.message, /approval/)
    assert.equal(calls.length, 1)

    // The alias is used for approval summary/reviewer and the original name for provider.invoke.
    const store = memoryCheckpointStore()
    const sessions = new Map([
      ['customer-session', { tenant: 'shop', user: 'lin' }],
      ['manager-session', { tenant: 'shop', user: 'manager' }],
    ])
    const app = await createApp({
      tenant: 'shop',
      authenticate: (session) => sessions.get(session) ?? null,
      model: { script: scripted({ tool: 'beta_write_shared', args: validArgs() }) },
      tools: [...runtime.tools],
      approvals: { name: 'capabilities', version: '1', store },
    })
    try {
      const pending = await app.run('customer-session', 'write')
      assert.equal(pending.status, 'pending_approval')
      assert.equal(pending.approval.tool, 'beta_write_shared')
      assert.equal(pending.approval.message, 'Alias beta_write_shared A41')
      assert.equal(calls.length, 1)
      const approved = await app.resume('manager-session', pending.runId, { decision: 'approve' })
      assert.equal(approved.status, 'completed')
      assert.equal(calls.length, 2)
      assert.deepEqual(calls[1], { provider: 'beta', name: 'write_shared', args: validArgs() })
      assert.ok(seen.length >= 1)
      assert.ok(seen.every(entry => entry.tool === 'beta_write_shared'))
      assert.ok(seen.every(entry => entry.who.user === 'manager'))
      assert.ok(seen.every(entry => entry.review.owner.user === 'lin'))
    } finally {
      await app.close()
    }
  } finally {
    await runtime.close()
  }
})

test('approval summary, output text and receipt output are bounded and validated', async () => {
  // Default and custom summary bounds.
  const base = resolveCapabilityApprovalOptions({ reviewer: () => true })
  const hugeArgs = { id: 'A41', note: 'n'.repeat(4000) }
  const defaultSummary = capabilityApprovalSummary(base, 'write_alpha', hugeArgs)
  assert.ok(defaultSummary.startsWith('Approve write_alpha '))
  assert.ok(defaultSummary.length <= 2048)
  assert.ok(defaultSummary.length < 4000)
  const custom = resolveCapabilityApprovalOptions({
    reviewer: () => true,
    summary: (tool, args) => 'Review ' + tool + ' ' + args.id,
  })
  assert.equal(capabilityApprovalSummary(custom, 'write_alpha', { id: 'A1' }), 'Review write_alpha A1')
  const hugeCustom = resolveCapabilityApprovalOptions({ reviewer: () => true, summary: () => 'S'.repeat(5000) })
  assert.equal(capabilityApprovalSummary(hugeCustom, 'write_alpha', {}).length, 2048)
  const brokenCustom = resolveCapabilityApprovalOptions({
    reviewer: () => true,
    summary: () => { throw new Error('summary failed') },
  })
  assert.ok(capabilityApprovalSummary(brokenCustom, 'write_alpha', { id: 'A1' }).startsWith('Approve write_alpha '))
  const blankCustom = resolveCapabilityApprovalOptions({ reviewer: () => true, summary: () => '   ' })
  assert.ok(capabilityApprovalSummary(blankCustom, 'write_alpha', { id: 'A1' }).startsWith('Approve write_alpha '))

  // Missing reviewer is "not configured" instead of a construction error.
  assert.equal(resolveCapabilityApprovalOptions(undefined).configured, false)
  assert.equal(resolveCapabilityApprovalOptions({}).configured, false)
  assert.equal(resolveCapabilityApprovalOptions({ reviewer: 'no' }).configured, false)
  assert.equal(resolveCapabilityApprovalOptions({ reviewer: () => true }).configured, true)
  assert.equal(resolveCapabilityApprovalOptions(null).configured, false)
  assert.throws(() => resolveCapabilityApprovalOptions({ reviewer: () => true, summary: 'no' }), { code: 'INVALID_INPUT' })
  assert.throws(() => resolveCapabilityApprovalOptions({ reviewer: () => true, reconcile: 'no' }), { code: 'INVALID_INPUT' })

  // Output text bounds keep tool()'s JSON-encoded output under 64 KiB even for escaping-heavy text.
  const longAscii = boundCapabilityOutput('a'.repeat(100_000), 'write_alpha')
  assert.ok(longAscii.length <= 30_000)
  assert.ok(longAscii.endsWith('[truncated]'))
  const longQuotes = boundCapabilityOutput('"'.repeat(40_000), 'write_alpha')
  assert.ok(Buffer.byteLength(JSON.stringify(longQuotes), 'utf8') <= 63_000)
  assert.ok(Buffer.byteLength(longQuotes, 'utf8') <= 30_000)
  assert.ok(longQuotes.includes('[truncated]'))
  const control = boundCapabilityOutput('\u0001'.repeat(20_000), 'write_alpha')
  assert.ok(Buffer.byteLength(JSON.stringify(control), 'utf8') <= 63_000)
  assert.throws(() => boundCapabilityOutput(5, 'write_alpha'), { code: 'INVALID_OUTPUT' })

  // Receipt outputs share the same bound through approvalPolicy().receiptResult.
  let providerCalls = 0
  const plugin = providerOf('shop-plugins', 'dsh-plugin', [capTool('write_alpha', writeSchema)], async () => {
    providerCalls += 1
    return 'x'.repeat(100_000)
  })
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [plugin],
    policy: { version: 1, approval: ['write_alpha'], tenants: { shop: { allow: ['write_alpha'] } } },
    approval: {
      reviewer: () => true,
      reconcile: (context) => ({ status: 'completed', output: 'r'.repeat(100_000) }),
    },
  })
  try {
    const write = runtime.tools.find(tool => tool.name === 'write_alpha')
    const policy = approvalPolicy(write)
    const ctx = {
      principal: owner,
      signal: new AbortController().signal,
      runId: '00000000-0000-4000-8000-000000000000',
      idempotencyKey: 'key-1',
      checkAccess: async () => {},
    }
    const output = await policy.executeResult(validArgs(), ctx)
    assert.equal(typeof output, 'string')
    assert.ok(output.length <= 30_000)
    assert.ok(Buffer.byteLength(JSON.stringify(output), 'utf8') <= 63_000)
    assert.equal(providerCalls, 1)
    const receipt = await policy.readReceipt(ctx)
    assert.equal(receipt?.status, 'completed')
    assert.equal(typeof receipt.output, 'boolean')
    // A malformed reconcile receipt fails closed.
    const badRuntime = await createCapabilityRuntime({
      web: false,
      providers: [providerOf('bad', 'dsh-plugin', [capTool('write_alpha', writeSchema)])],
      policy: { version: 1, approval: ['write_alpha'], tenants: { shop: { allow: ['write_alpha'] } } },
      approval: { reviewer: () => true, reconcile: () => ({ status: 'completed', output: 5 }) },
    })
    try {
      const badWrite = badRuntime.tools.find(tool => tool.name === 'write_alpha')
      const badPolicy = approvalPolicy(badWrite)
      await rejectsWith(badPolicy.readReceipt(ctx), 'INVALID_OUTPUT')
    } finally {
      await badRuntime.close()
    }
  } finally {
    await runtime.close()
  }
})

test('capabilities CLI reports approval-blocked tools and still lists/calls other tools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cap-approval-cli-'))
  try {
    const policy = join(dir, 'dsh.capabilities.json')
    await writeFile(policy, JSON.stringify({ version: 1, approval: ['web_search'] }), { mode: 0o600 })
    const run = (args) => {
      const result = spawnSync(process.execPath, [cli, 'capabilities', ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000 })
      let output
      try { output = JSON.parse(result.stdout) } catch { output = undefined }
      let error
      try { error = JSON.parse(result.stderr.trim().split('\n').at(-1)) } catch { error = undefined }
      return { status: result.status, stdout: result.stdout, stderr: result.stderr, output, error }
    }
    const list = run(['list', '--json'])
    assert.equal(list.status, 0, list.stderr)
    const web = list.output.capabilities[0]
    assert.ok(web.blocked.some(entry =>
      entry.name === 'web_search' && entry.reason === 'approval cannot apply to a read-only native tool'))
    assert.deepEqual(web.tools.map(tool => tool.name), ['web_fetch'])
    const tools = run(['tools', '--tenant', 'local', '--json'])
    assert.equal(tools.status, 0, tools.stderr)
    // The CLI also exposes the native memory read tools; the approval-blocked web_search is absent.
    assert.deepEqual(
      tools.output.tools.filter(tool => tool.name.startsWith('web_')).map(tool => tool.name),
      ['web_fetch'],
    )
    assert.equal(tools.output.tools.some(tool => tool.name === 'web_search'), false)
    const call = run(['call', 'web_search', '{"query":"x"}', '--tenant', 'local', '--config', policy, '--json'])
    assert.equal(call.status, 1)
    assert.equal(call.error.code, 'DENIED')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
