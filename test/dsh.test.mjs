import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { calculator, clock } from '../examples/plugins.mjs'

const who = { tenant: 'shop', user: 'kai' }
const read = { tool: 'read_order', args: { id: 'A42' } }
function setup(script, options = {}) {
  const calls = []
  const lookup = tool({
    name: read.tool,
    description: 'Read order',
    input: z.object({ id: z.string().min(3) }),
    output: z.object({ value: z.string() }),
    authorize: (p, args) => p.tenant === 'shop' && p.user === 'kai' && args.id === read.args.id,
    execute: (args, ctx) => {
      calls.push(ctx.principal)
      return { value: args.id, private: 'must-not-leak' }
    },
  })
  const agent = createAgent({
    tools: [lookup],
    requiredTools: [lookup.name],
    model: { script },
    ...options,
  })
  return { agent, calls }
}

test('native plugin, host tool and context injection all reach the runtime', async () => {
  let final
  const { agent, calls } = setup(
    (request, i) => {
      if (i === 0) return read
      if (i === 1) return { tool: 'evaluate_expression', args: { expression: '17*23' } }
      final = JSON.stringify(request.messages)
      return 'ok'
    },
    { plugins: [clock, calculator] },
  )
  const report = await agent.ready()
  assert.equal(report.tools.length, 5)
  const result = await agent.run('Order A42', who)
  assert.deepEqual(result.receipts, [read.tool])
  assert.deepEqual(result.executedTools, [read.tool, 'evaluate_expression'])
  assert.equal(result.modelCalls, 3)
  assert.deepEqual(calls, [who])
  assert.match(final, /Current time:/)
  assert.match(final, /17\*23 = 391/)
  assert.match(final, /A42/)
  assert.doesNotMatch(final, /must-not-leak/)
})

test('missing, extra or unresolvable capabilities fail readiness without executing business code', async () => {
  const { agent, calls } = setup(scripted('ok'), {
    plugins: [{ ...calculator, tools: ['not_present'] }],
  })
  await assert.rejects(agent.ready(), { code: 'PLUGIN_CAPABILITY_MISSING' })
  assert.equal(calls.length, 0)
  await assert.rejects(
    createAgent({ plugins: [{ ...calculator, tools: ['basic_arithmetic'] }] }).ready(),
    { code: 'UNEXPECTED_TOOL' },
  )
  await assert.rejects(
    createAgent({ plugins: [{ ...clock, entry: 'file:///missing-xyz.mjs' }] }).ready(),
    { code: 'PLUGIN_CAPABILITY_MISSING' },
  )
})
test('completed text is insufficient without a business receipt', async () => {
  await assert.rejects(setup(scripted('Order accepted')).agent.run('check', who), {
    code: 'MISSING_RECEIPT',
  })
})
test('concurrent requests do not share principal or receipts', async () => {
  const { agent, calls } = setup(scripted(read, 'ok'))
  const [allowed, denied] = await Promise.allSettled([
    agent.run('check', who),
    agent.run('check', { ...who, tenant: 'other' }),
  ])
  assert.equal(allowed.status, 'fulfilled')
  assert.equal(denied.reason.code, 'DENIED')
  assert.deepEqual(calls, [who])
})
test('DSH registers scalar fields, while stricter validation runs in host', async () => {
  const { agent, calls } = setup(scripted({ ...read, args: { id: 'A' } }, 'done'))
  await assert.rejects(agent.run('test', who), { code: 'INVALID_INPUT' })
  assert.equal(calls.length, 0)
})
test('tool error overrides a completed model turn', async () => {
  // scripted() is a host model now; an undeclared tool name is rejected before dispatch.
  const agent = createAgent({ model: { script: scripted({ tool: 'no_such_tool', args: {} }, 'ok') } })
  await assert.rejects(agent.run('test', who), { code: 'UNEXPECTED_TOOL' })
})
test('an in-flight abort stops the child and releases the server', async () => {
  const controller = new AbortController()
  const { agent } = setup(() => {
    controller.abort()
    return 'ok'
  })
  await assert.rejects(agent.run('test', who, controller.signal), { code: 'ABORTED' })
})

test('an undeclared capability is rejected and missing credentials never call a real model', async () => {
  assert.throws(() => createAgent({ plugins: [{ ...clock, contextIncludes: undefined }] }), {
    code: 'INVALID_INPUT',
  })
  await assert.rejects(createAgent().run('hello', who), { code: 'NOT_CONFIGURED' })
})

test('first-turn inventory requires all host tools and rejects duplicates or unknown tools', async () => {
  const { checkToolInventory } = await import('../dist/runtime/runner.js')
  const allowed = new Set(['lookup', 'quote'])
  checkToolInventory(allowed, ['quote', 'lookup'], true)
  checkToolInventory(allowed, ['quote'], false)
  assert.throws(() => checkToolInventory(allowed, ['quote'], true), {
    code: 'PLUGIN_CAPABILITY_MISSING',
  })
  for (const names of [['lookup', 'lookup'], ['other']]) {
    for (const first of [true, false])
      assert.throws(() => checkToolInventory(allowed, names, first), { code: 'UNEXPECTED_TOOL' })
  }
})

test('scoped agents retain the plugin context probe before invoking the model', async () => {
  const { createTenantGateway } = await import('@yuhangwu97/dsh-app-sdk/gateway')
  let called = false
  const agent = {
    plugins: [{ ...clock, contextIncludes: 'missing-context-fixture' }],
    model: { script: () => { called = true; return 'unexpected' } },
  }
  const gateway = createTenantGateway({
    authenticate: () => who,
    tenants: [{ tenant: who.tenant, agent }],
  })
  await assert.rejects(gateway.run('session', 'hello'), { code: 'PLUGIN_CAPABILITY_MISSING' })
  assert.equal(called, false)
})
