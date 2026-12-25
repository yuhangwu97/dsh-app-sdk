import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyDshPluginTool,
  createCapabilityRuntime,
  dshPluginProvider,
} from '../dist/capabilities/index.js'
import { createApp } from '../dist/index.js'
import { memoryCheckpointStore } from '../dist/orchestration/index.js'
import { scripted } from '../dist/testing.js'

const scope = { tenant: 'shop', user: 'lin' }
const plugin = { id: 'shop', entry: 'shop-plugin', tools: ['write_order', 'evaluate_expression', 'todo_write'] }
const raw = [
  { name: 'write_order', description: 'write an order', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false }, plugin: 'shop' },
  { name: 'evaluate_expression', description: 'evaluate', inputSchema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'], additionalProperties: false }, plugin: 'shop' },
  { name: 'todo_write', description: 'write todos', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false }, plugin: 'shop' },
]

function fakeWorker(calls) {
  return {
    async tools() { return raw },
    async invoke(tool, args) {
      calls.push({ tool, args })
      return { tool, text: tool === 'evaluate_expression' ? '=1' : 'done:' + args.id }
    },
    async close() {},
  }
}

async function rejectsWith(promise, code, message) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code)
    if (message) assert.match(error.message, message)
    return true
  })
}

test('classifyDshPluginTool defaults every DSH tool to write/approval and supports explicit read-only opt-in', () => {
  assert.deepEqual(classifyDshPluginTool({ name: 'write_order', plugin: 'shop' }), { readOnly: false, requiresApproval: true })
  assert.deepEqual(classifyDshPluginTool({ name: 'evaluate_expression', plugin: 'shop' }, { readOnlyTools: ['evaluate_expression'] }), { readOnly: true, requiresApproval: false })
  assert.deepEqual(classifyDshPluginTool({ name: 'evaluate_expression', plugin: 'shop' }, { readOnlyPlugins: ['shop'] }), { readOnly: true, requiresApproval: false })
  assert.deepEqual(classifyDshPluginTool({ name: 'todo_write', plugin: 'shop' }, { readOnlyPlugins: ['shop'], writeTools: ['todo_write'] }), { readOnly: false, requiresApproval: true })
  assert.deepEqual(classifyDshPluginTool({ name: 'unknown', plugin: 'shop' }, { readOnlyPlugins: ['shop'] }), { readOnly: true, requiresApproval: false })
})

test('dshPluginProvider validates classification and marks every tool requiresApproval unless trusted read-only', async () => {
  assert.throws(() => dshPluginProvider({ plugins: [plugin], readOnlyTools: ['bad name'] }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => dshPluginProvider({ plugins: [plugin], readOnlyTools: ['evaluate_expression'], writeTools: ['evaluate_expression'] }), error => error.code === 'INVALID_INPUT')
  assert.throws(() => dshPluginProvider({ plugins: [plugin], readOnlyTools: ['evaluate_expression', 'evaluate_expression'] }), error => error.code === 'INVALID_INPUT')
  const calls = []
  const provider = dshPluginProvider({
    plugins: [plugin],
    readOnlyTools: ['evaluate_expression'],
    workerFactory: () => fakeWorker(calls),
  })
  const described = await provider.describe()
  const byName = new Map(described.tools.map(tool => [tool.name, tool]))
  assert.equal(byName.get('write_order').requiresApproval, true)
  assert.equal(byName.get('write_order').readOnly, false)
  assert.equal(byName.get('todo_write').requiresApproval, true)
  assert.equal(byName.get('evaluate_expression').requiresApproval, undefined)
  assert.equal(byName.get('evaluate_expression').readOnly, true)
  assert.equal(byName.get('write_order').origin, 'shop')
  await provider.close()
  const unknown = dshPluginProvider({ plugins: [plugin], readOnlyTools: ['not_a_tool'], workerFactory: () => fakeWorker([]) })
  await rejectsWith(unknown.describe(), 'INVALID_INPUT', /Unknown DSH plugin tool classification/)
})

test('createCapabilityRuntime defaults DSH plugin tools to intrinsic approval; read-only opt-in stays direct after allowlist', async () => {
  const calls = []
  const runtime = await createCapabilityRuntime({
    web: false,
    plugins: [plugin],
    dshPlugins: { readOnlyTools: ['evaluate_expression'], workerFactory: () => fakeWorker(calls) },
    policy: { version: 1, tenants: { shop: { allow: ['write_order', 'evaluate_expression', 'todo_write'] } } },
  })
  try {
    assert.deepEqual(runtime.tools.map(tool => tool.name).sort(), ['evaluate_expression'])
    const descriptor = (await runtime.list()).find(row => row.id === 'dsh-plugins')
    assert.equal(descriptor.blocked.find(row => row.name === 'write_order')?.reason, 'approval reviewer not configured')
    assert.equal(await runtime.call('evaluate_expression', { expression: '1' }, { tenant: 'shop', user: 'lin' }), '=1')
    assert.deepEqual(calls.map(call => call.tool), ['evaluate_expression'])
    await rejectsWith(runtime.call('write_order', { id: 'A1' }, { tenant: 'shop', user: 'lin' }), 'DENIED')
    assert.equal(calls.length, 1)
  } finally {
    await runtime.close()
  }
})

test('DSH write tools intrinsic approval flows through createApp: no direct invoke, owner cannot approve, manager approves once', async () => {
  const calls = []
  const runtime = await createCapabilityRuntime({
    web: false,
    plugins: [plugin],
    dshPlugins: {
      readOnlyTools: ['evaluate_expression'],
      writeTools: ['todo_write'],
      workerFactory: () => fakeWorker(calls),
    },
    policy: { version: 1, tenants: { shop: { allow: ['write_order', 'evaluate_expression', 'todo_write'] } } },
    approval: { reviewer: (who, _tool, _args, review) => who.user === 'manager' && review.owner.user === 'lin' },
  })
  try {
    const byName = new Map(runtime.tools.map(tool => [tool.name, tool]))
    assert.equal(byName.get('write_order').requiresApproval, true)
    assert.equal(byName.get('todo_write').requiresApproval, true)
    assert.equal(byName.get('evaluate_expression').requiresApproval, undefined)
    const args = { id: 'A1' }
    await rejectsWith(runtime.call('write_order', args, { tenant: 'shop', user: 'lin' }), 'NOT_CONFIGURED')
    assert.equal(calls.length, 0, 'approval-gated DSH plugin tool has no direct execution path')

    const sessions = new Map([['customer', { tenant: 'shop', user: 'lin' }], ['manager', { tenant: 'shop', user: 'manager' }]])
    const app = await createApp({
      tenant: 'shop',
      authenticate: session => sessions.get(session) ?? null,
      model: { script: scripted({ tool: 'write_order', args }) },
      tools: [...runtime.tools],
      approvals: { name: 'capabilities', version: '1', store: memoryCheckpointStore() },
    })
    const pending = await app.run('customer', 'write the order')
    assert.equal(pending.status, 'pending_approval')
    assert.equal(calls.length, 0)
    await rejectsWith(app.resume('customer', pending.runId, { decision: 'approve' }), 'DENIED')
    assert.equal(calls.length, 0)
    const approved = await app.resume('manager', pending.runId, { decision: 'approve' })
    assert.equal(approved.status, 'completed')
    assert.deepEqual(calls.map(call => call.tool), ['write_order'])
  } finally {
    await runtime.close()
  }
})

test('dshPlugins requires plugins and readOnlyPlugins trusts the whole plugin unless writeTools overrides', async () => {
  await rejectsWith(createCapabilityRuntime({ web: false, dshPlugins: {} }), 'INVALID_INPUT', /dshPlugins requires plugins/)
  const calls = []
  const runtime = await createCapabilityRuntime({
    web: false,
    plugins: [plugin],
    dshPlugins: { readOnlyPlugins: ['shop'], writeTools: ['write_order'], workerFactory: () => fakeWorker(calls) },
    policy: { version: 1, tenants: { shop: { allow: ['write_order', 'evaluate_expression', 'todo_write'] } } },
  })
  try {
    assert.deepEqual(runtime.tools.map(tool => tool.name).sort(), ['evaluate_expression', 'todo_write'])
    const descriptor = (await runtime.list()).find(row => row.id === 'dsh-plugins')
    assert.equal(descriptor.blocked.find(row => row.name === 'write_order')?.reason, 'approval reviewer not configured')
    assert.equal(await runtime.call('todo_write', { text: 'x' }, { tenant: 'shop', user: 'lin' }), 'done:undefined')
    assert.equal(calls.length, 1)
  } finally {
    await runtime.close()
  }
})
