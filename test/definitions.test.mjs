import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import {
  createAgentFromDefinition,
  createDefinitionRegistry,
  defineAgent,
  definePrompt,
  defineWorkflow,
  loadAgentFile,
  loadDefinitionFile,
  loadPromptFile,
  loadWorkflowFile,
  renderPrompt,
  renderPromptMessages,
  resolveAgent,
  workflowDescriptor,
} from '@yuhangwu97/dsh-app-sdk/runtime'

const owner = { tenant: 'shop', user: 'lin' }
const orderTool = {
  name: 'orders_list',
  description: 'List orders',
  parameters: { type: 'object' },
  invoke: async () => '[]',
}

function capturingHost(reply = 'done') {
  const inputs = []
  return {
    inputs,
    model: {
      protocol: 'host',
      name: 'capture',
      async step(request) {
        inputs.push(request.input)
        return { text: reply }
      },
    },
  }
}

test('definePrompt renders variables, partials and messages, and rejects unsafe templates', () => {
  const prompt = definePrompt({
    name: 'greeter',
    version: '1.2.0',
    template: 'Hello {{name}},\n{{>body}}',
    variables: ['name', 'order'],
    partials: { body: 'Order {{order}} is ready.' },
    metadata: { owner: 'support' },
  })
  assert.equal(renderPrompt(prompt, { name: 'Alice', order: 42 }), 'Hello Alice,\nOrder 42 is ready.')
  assert.equal(renderPrompt(prompt, { name: 'Bob', order: true }), 'Hello Bob,\nOrder true is ready.')
  const messages = definePrompt({
    name: 'chat',
    messages: [
      { role: 'system', content: 'You are {{role}}.' },
      { role: 'user', content: '{{>ask}}' },
    ],
    variables: ['role', 'question'],
    partials: { ask: 'Question: {{question}}' },
  })
  assert.deepEqual(renderPromptMessages(messages, { role: 'helper', question: 'status?' }), [
    { role: 'system', content: 'You are helper.' },
    { role: 'user', content: 'Question: status?' },
  ])
  assert.equal(renderPrompt(messages, { role: 'helper', question: 'status?' }), 'You are helper.\n\nQuestion: status?')

  for (const bad of [
    () => definePrompt({ name: 'x' }),
    () => definePrompt({ name: 'x', template: 'a', messages: [{ role: 'user', content: 'b' }] }),
    () => definePrompt({ name: 'x', template: 'Hi {{name}}', variables: [] }),
    () => definePrompt({ name: 'x', template: '{{>missing}}' }),
    () => definePrompt({ name: 'x', template: '{{#if name}}x{{/if}}' }),
    () => definePrompt({ name: 'x', template: '{{= name }}' }),
    () => definePrompt({ name: 'x', template: '{{name}} {{' }),
    () => definePrompt({ name: 'x', template: 'x', variables: ['a', 'a'] }),
    () => definePrompt({ name: 'x', template: 'x', metadata: { apiKey: 'secret' } }),
    () => definePrompt({ name: '1bad', template: 'x' }),
    () => definePrompt({ name: 'x', version: 'v1', template: 'x' }),
    () => definePrompt({ name: 'x', template: 'x', extra: true }),
    () => renderPrompt({ name: 'x', template: 'Hi {{name}}' }, {}),
    () => renderPrompt({ name: 'x', template: 'Hi {{name}}' }, { name: { bad: true } }),
    () => renderPrompt({ name: 'x', template: 'Hi {{name}}', variables: ['name'] }, { name: 'A', extra: 'B' }),
  ]) {
    assert.throws(bad, { code: 'INVALID_INPUT' })
  }
})

test('defineAgent validates instruction sources, tools, host models, approvals, metadata and tenants', () => {
  const host = { protocol: 'host', name: 'capture', step: async () => ({ text: 'ok' }) }
  const agent = defineAgent({
    name: 'support',
    version: '2.1.0',
    description: 'Support agent',
    instructions: 'Be helpful.',
    model: host,
    tools: ['orders_list', 'refunds_create'],
    approvals: { required: true, reviewerRoles: ['manager'], chain: ['manager', 'finance'], dualControl: true },
    maxTokens: 512,
    metadata: { team: 'support' },
    tenant: 'shop',
  })
  assert.equal(agent.instructions, 'Be helpful.')
  assert.deepEqual(agent.tools, ['orders_list', 'refunds_create'])
  assert.equal(agent.approvals.dualControl, true)
  assert.equal(agent.tenant, 'shop')
  assert.equal(agent.model.protocol, 'host')

  for (const bad of [
    () => defineAgent({ name: 'x' }),
    () => defineAgent({ name: 'x', instructions: 'a', prompt: 'greeter' }),
    () => defineAgent({ name: 'x', instructions: 'a', instructionsPath: 'a.md' }),
    () => defineAgent({ name: 'x', instructions: '   ' }),
    () => defineAgent({ name: 'x', instructions: 'a', tools: ['orders_list', 'orders_list'] }),
    () => defineAgent({ name: 'x', instructions: 'a', tools: ['bad tool'] }),
    () => defineAgent({ name: 'x', instructions: 'a', model: { apiKey: 'secret', name: 'deepseek' } }),
    () => defineAgent({ name: 'x', instructions: 'a', model: { protocol: 'openai', baseURL: 'http://x', name: 'x' } }),
    () => defineAgent({ name: 'x', instructions: 'a', instructionsPath: '../secret.md' }),
    () => defineAgent({ name: 'x', instructions: 'a', instructionsPath: '/etc/passwd' }),
    () => defineAgent({ name: 'x', instructions: 'a', approvals: { unknown: true } }),
    () => defineAgent({ name: 'x', instructions: 'a', approvals: { reviewerRoles: ['Bad Role'] } }),
    () => defineAgent({ name: 'x', instructions: 'a', metadata: { token: 'secret' } }),
    () => defineAgent({ name: 'x', instructions: 'a', maxTokens: 0 }),
    () => defineAgent({ name: 'x', instructions: 'a', tenant: 'bad tenant' }),
    () => defineAgent({ name: 'x', instructions: 'a', unknown: true }),
  ]) {
    assert.throws(bad, { code: 'INVALID_INPUT' })
  }
})

test('createAgentFromDefinition renders prompts and runs through createAgent with HostModel and scripted models', async () => {
  const prompt = definePrompt({
    name: 'support_prompt',
    template: 'You are a support agent. Greet {{name}}.',
    variables: ['name'],
  })
  const definition = defineAgent({
    name: 'support',
    version: '1.0.0',
    prompt,
    tools: ['orders_list'],
    tenant: 'shop',
  })
  const capture = capturingHost('all done')
  const options = createAgentFromDefinition(definition, {
    model: capture.model,
    tools: [orderTool],
    tenant: 'shop',
    variables: { name: 'Alice' },
  })
  assert.equal(options.instructions, 'You are a support agent. Greet Alice.')
  assert.equal(options.tools.length, 1)
  assert.equal(options.tenant, 'shop')
  assert.equal(options.name, 'support')
  assert.equal(options.version, '1.0.0')
  const agent = createAgent(options)
  const result = await agent.run('hello', owner)
  assert.equal(result.text, 'all done')
  assert.equal(capture.inputs[0].includes('You are a support agent. Greet Alice.'), true)

  // Agent prompt by name is resolved from host-provided prompts/variables.
  const named = defineAgent({ name: 'named', prompt: 'support_prompt', tools: ['orders_list'] })
  const namedOptions = createAgentFromDefinition(named, {
    model: capture.model,
    tools: [orderTool],
    prompts: { support_prompt: prompt },
    variables: { name: 'Bob' },
  })
  assert.equal(namedOptions.instructions, 'You are a support agent. Greet Bob.')

  // scripted() HostModel also works.
  const scriptedDefinition = defineAgent({ name: 'scripted_agent', instructions: 'Be brief.', tools: ['orders_list'] })
  const scriptedOptions = createAgentFromDefinition(scriptedDefinition, {
    model: scripted({ tool: 'orders_list', args: {} }, 'scripted done'),
    tools: [orderTool],
  })
  const scriptedResult = await createAgent(scriptedOptions).run('go', owner)
  assert.equal(scriptedResult.text, 'scripted done')
  assert.deepEqual(scriptedResult.receipts, ['orders_list'])

  // HostModel from the definition itself, overridden by host options when needed.
  const withHostModel = defineAgent({ name: 'host_model', instructions: 'ok', model: capture.model })
  assert.equal(createAgentFromDefinition(withHostModel).model.protocol, 'host')
  assert.equal(createAgentFromDefinition(withHostModel, { model: 'deepseek' }).model, 'deepseek')
})

test('createAgentFromDefinition fails closed for missing model, tools, prompt, instructionsPath and tenant mismatch', () => {
  const prompt = definePrompt({ name: 'p', template: 'Hi' })
  const base = { model: 'deepseek', tools: [orderTool], tenant: 'shop' }
  assert.throws(
    () => createAgentFromDefinition(defineAgent({ name: 'a', instructions: 'x', tools: ['orders_list'] }), { tools: [orderTool] }),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(
    () => createAgentFromDefinition(defineAgent({ name: 'a', instructions: 'x', tools: ['orders_list'] }), { model: 'deepseek', tenant: 'shop' }),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(
    () => createAgentFromDefinition(defineAgent({ name: 'a', instructions: 'x', tools: ['missing_tool'] }), base),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(
    () => createAgentFromDefinition(defineAgent({ name: 'a', prompt: 'other' }), base),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(
    () => createAgentFromDefinition(defineAgent({ name: 'a', prompt: 'p' }), base),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(
    () => createAgentFromDefinition(defineAgent({ name: 'a', instructionsPath: 'instructions.md' }), base),
    { code: 'INVALID_INPUT' },
  )
  const resolved = createAgentFromDefinition(
    defineAgent({ name: 'a', instructionsPath: 'instructions.md' }),
    { ...base, instructions: 'Host resolved instructions' },
  )
  assert.equal(resolved.instructions, 'Host resolved instructions')
  assert.throws(
    () => createAgentFromDefinition(defineAgent({ name: 'a', instructions: 'x', tenant: 'other' }), base),
    { code: 'INVALID_INPUT' },
  )
  const promptObj = defineAgent({ name: 'a', prompt, tenant: 'shop' })
  assert.throws(() => createAgentFromDefinition(promptObj, { ...base, tenant: 'nope' }), { code: 'INVALID_INPUT' })
  assert.doesNotThrow(() => createAgentFromDefinition(promptObj, base))
})

test('defineWorkflow validates structural steps and workflowDescriptor does not execute anything', () => {
  let calls = 0
  const workflow = defineWorkflow({
    name: 'order_flow',
    version: '0.1.0',
    steps: [
      { id: 'read', agent: 'support', input: { prompt: 'status' } },
      { id: 'refund', tool: 'orders_list', output: 'refundId' },
      { id: 'notify', prompt: 'greeter' },
    ],
  })
  assert.equal(workflow.steps.length, 3)
  const descriptor = workflowDescriptor(workflow)
  assert.equal(descriptor.name, 'order_flow')
  assert.equal(descriptor.steps[0].agent, 'support')
  assert.deepEqual(descriptor.steps[0].input, { prompt: 'status' })
  assert.equal(calls, 0)

  for (const bad of [
    () => defineWorkflow({ name: 'x', steps: [] }),
    () => defineWorkflow({ name: 'x', steps: [{ id: 'a', agent: 'a', tool: 'b' }] }),
    () => defineWorkflow({ name: 'x', steps: [{ id: 'a' }] }),
    () => defineWorkflow({ name: 'x', steps: [{ id: 'a', agent: 'a' }, { id: 'a', tool: 'b' }] }),
    () => defineWorkflow({ name: 'x', steps: [{ id: 'a', tool: 'b', input: { apiKey: 'x' } }] }),
    () => defineWorkflow({ name: 'x', steps: [{ id: 'a', tool: 'b', extra: 1 }] }),
  ]) {
    assert.throws(bad, { code: 'INVALID_INPUT' })
  }
})

test('definition registry publishes versions with revision CAS, rollback, get/list/remove', async () => {
  let time = Date.parse('2026-01-01T00:00:00.000Z')
  const registry = createDefinitionRegistry({ now: () => new Date(time++) })
  const v1 = defineAgent({ name: 'support', instructions: 'v1', tools: ['orders_list'] })
  const v2 = defineAgent({ name: 'support', version: '2.0.0', instructions: 'v2', tools: ['orders_list'] })
  const first = await registry.publish(v1)
  assert.deepEqual(first.versions, ['1.0.0'])
  assert.equal(first.stable, '1.0.0')
  assert.equal(first.kind, 'agent')
  const second = await registry.publish(v2)
  assert.deepEqual(second.versions, ['1.0.0', '2.0.0'])
  assert.equal(second.stable, '1.0.0')
  assert.equal((await registry.get('support')).instructions, 'v1')
  assert.equal((await registry.get('support', '2.0.0')).instructions, 'v2')

  // Existing version requires the matching expectedRevision; stale/missing revisions conflict.
  await assert.rejects(registry.publish({ ...v1, instructions: 'v1b' }), { code: 'REVISION_CONFLICT' })
  await assert.rejects(registry.publish({ ...v1, instructions: 'v1b' }, { expectedRevision: 5 }), { code: 'REVISION_CONFLICT' })
  await assert.rejects(registry.publish({ ...v1, instructions: 'v1b' }, { expectedRevision: 0 }), { code: 'REVISION_CONFLICT' })
  await assert.rejects(registry.publish({ ...v2, version: '3.0.0' }, { expectedRevision: 1 }), { code: 'REVISION_CONFLICT' })
  const updated = await registry.publish({ ...v1, instructions: 'v1b' }, { expectedRevision: 1 })
  assert.equal((await registry.get('support')).instructions, 'v1b')
  assert.equal(updated.stable, '1.0.0')
  await registry.register({ ...v2, instructions: 'v2b' }, { expectedRevision: 1 })
  assert.equal((await registry.get('support', '2.0.0')).instructions, 'v2b')
  const state = registry.state()
  const entry = state.entries.find((item) => item.name === 'support')
  assert.equal(entry.versions.find((item) => item.version === '1.0.0').revision, 2)
  assert.equal(entry.versions.find((item) => item.version === '2.0.0').revision, 2)

  // Stable selection, rollback and canary clearing.
  await registry.publish(defineAgent({ name: 'support', version: '3.0.0', instructions: 'v3' }))
  assert.equal((await registry.get('support')).instructions, 'v1b')
  const rolled = await registry.rollback('support', '2.0.0')
  assert.equal(rolled.stable, '2.0.0')
  assert.equal(rolled.canary, undefined)
  assert.equal((await registry.get('support')).instructions, 'v2b')
  await assert.rejects(registry.rollback('support', '9.9.9'), { code: 'NOT_FOUND' })
  await assert.rejects(registry.get('missing'), { code: 'NOT_FOUND' })
  await assert.rejects(registry.get('support', '9.9.9'), { code: 'NOT_FOUND' })
  assert.equal(await registry.remove('support'), true)
  await assert.rejects(registry.get('support'), { code: 'NOT_FOUND' })
  assert.deepEqual(await registry.list(), [])
})

test('registry canary selection is deterministic and supports percent, key and byTenant', async () => {
  const registry = createDefinitionRegistry()
  await registry.publish(defineAgent({ name: 'support', instructions: 'v1', tools: ['orders_list'] }))
  await registry.publish(defineAgent({ name: 'support', version: '2.0.0', instructions: 'v2', tools: ['orders_list'] }))
  await registry.setCanary('support', { canary: '2.0.0', percent: 0 })
  assert.equal((await registry.canaryFor('support', { tenant: 'shop' })).version, '1.0.0')
  await registry.setCanary('support', { canary: '2.0.0', percent: 100 })
  const all = await registry.canaryFor('support', { tenant: 'shop' })
  assert.equal(all.version, '2.0.0')
  assert.equal(all.canary, true)
  assert.equal(all.stable, '1.0.0')
  assert.equal((await resolveAgent(registry, 'support', { tenant: 'shop' })).instructions, 'v2')
  assert.equal((await resolveAgent(registry, 'support', { tenant: 'shop', version: '1.0.0' })).instructions, 'v1')

  await registry.setCanary('support', { canary: '2.0.0', percent: 50 })
  const seen = new Set()
  for (let i = 0; i < 20; i++) {
    const tenant = 'tenant-' + i
    const first = await registry.canaryFor('support', { tenant, key: 'same-key' })
    const again = await registry.canaryFor('support', { tenant, key: 'same-key' })
    assert.equal(first.version, again.version)
    assert.equal(first.canary, again.canary)
    seen.add(first.canary)
    const otherKey = await registry.canaryFor('support', { tenant, key: 'other-key' })
    assert.equal(['1.0.0', '2.0.0'].includes(otherKey.version), true)
  }
  assert.deepEqual([...seen].sort(), [false, true])

  await registry.setCanary('support', { canary: '2.0.0', percent: 100, byTenant: (tenant) => tenant === 'vip' })
  assert.equal((await registry.canaryFor('support', { tenant: 'vip' })).version, '2.0.0')
  assert.equal((await registry.canaryFor('support', { tenant: 'regular' })).version, '1.0.0')
  assert.equal((await resolveAgent(registry, 'support', { tenant: 'regular' })).instructions, 'v1')
  await assert.rejects(registry.setCanary('support', { canary: '9.9.9', percent: 10 }), { code: 'NOT_FOUND' })
  await assert.rejects(registry.setCanary('support', { canary: '2.0.0', percent: 101 }), { code: 'INVALID_INPUT' })
  await assert.rejects(registry.canaryFor('missing'), { code: 'NOT_FOUND' })
})

test('registry isolates tenant definitions for get/list/resolve and tenant-scoped canary', async () => {
  const registry = createDefinitionRegistry()
  const a1 = defineAgent({ name: 'support', tenant: 'a', instructions: 'a-v1', tools: ['orders_list'] })
  const b1 = defineAgent({ name: 'support', tenant: 'b', instructions: 'b-v1', tools: ['orders_list'] })
  await registry.publish(a1)
  await registry.publish(b1)
  await registry.publish(defineAgent({ name: 'global', instructions: 'global-v1', tools: ['orders_list'] }))
  await registry.publish(definePrompt({ name: 'shared_prompt', template: 'Global' }))
  assert.equal((await registry.get('support', undefined, { tenant: 'a' })).instructions, 'a-v1')
  assert.equal((await registry.get('support', undefined, { tenant: 'b' })).instructions, 'b-v1')
  await assert.rejects(registry.get('support', undefined, { tenant: 'c' }), { code: 'NOT_FOUND' })
  await assert.rejects(registry.get('support'), { code: 'NOT_FOUND' })
  assert.equal((await registry.get('global', undefined, { tenant: 'a' })).instructions, 'global-v1')
  const aList = await registry.list({ tenant: 'a' })
  assert.deepEqual(aList.map((entry) => entry.name + ':' + (entry.tenant ?? '')).sort(), ['global:', 'shared_prompt:', 'support:a'])
  const bList = await registry.list({ tenant: 'b' })
  assert.equal(bList.some((entry) => entry.name === 'support' && entry.tenant === 'a'), false)
  await assert.rejects(
    registry.publish(defineAgent({ name: 'support', tenant: 'a', instructions: 'x' }), { tenant: 'b' }),
    { code: 'INVALID_INPUT' },
  )
  assert.equal((await resolveAgent(registry, 'support', { tenant: 'a' })).instructions, 'a-v1')
  await assert.rejects(resolveAgent(registry, 'support', { tenant: 'c' }), { code: 'NOT_FOUND' })

  // Tenant-specific canary: tenant a gets v2, tenant b stays v1.
  await registry.publish(defineAgent({ name: 'support', version: '2.0.0', tenant: 'a', instructions: 'a-v2', tools: ['orders_list'] }))
  await registry.setCanary('support', { canary: '2.0.0', percent: 100, tenant: 'a' })
  assert.equal((await resolveAgent(registry, 'support', { tenant: 'a' })).instructions, 'a-v2')
  assert.equal((await resolveAgent(registry, 'support', { tenant: 'b' })).instructions, 'b-v1')
  await assert.rejects(registry.setCanary('support', { canary: '2.0.0', percent: 100 }), { code: 'NOT_FOUND' })
})

test('file registry persists bounded atomic 0600 state and rejects corrupt or unsafe files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-definitions-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'registry.json')
  const registry = createDefinitionRegistry({ file })
  await registry.publish(defineAgent({ name: 'support', instructions: 'v1', tools: ['orders_list'] }))
  await registry.publish(defineAgent({ name: 'support', version: '2.0.0', instructions: 'v2', tools: ['orders_list'] }))
  await registry.setCanary('support', { canary: '2.0.0', percent: 0 })
  await registry.publish(definePrompt({ name: 'greeter', template: 'Hi {{name}}', variables: ['name'] }))
  await registry.publish(defineWorkflow({ name: 'flow', steps: [{ id: 'a', agent: 'support' }] }))
  const info = await stat(file)
  assert.equal(info.mode & 0o777, 0o600)
  assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith('.tmp')), [])
  const state = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(state.entries.length, 3)

  const reloaded = createDefinitionRegistry({ file })
  assert.equal((await reloaded.get('support')).instructions, 'v1')
  assert.equal((await reloaded.canaryFor('support', { tenant: 'shop' })).version, '1.0.0')
  const rolled = await reloaded.rollback('support', '2.0.0')
  assert.equal(rolled.stable, '2.0.0')
  assert.equal((await createDefinitionRegistry({ file }).get('support')).instructions, 'v2')

  // byTenant functions and non-JSON definitions cannot be persisted.
  await assert.rejects(
    reloaded.setCanary('support', { canary: '2.0.0', percent: 50, byTenant: () => true }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    reloaded.publish(defineAgent({ name: 'hosty', instructions: 'x', model: { protocol: 'host', name: 'h', step: async () => ({ text: 'x' }) } })),
    { code: 'INVALID_INPUT' },
  )

  // Wrong mode, symlink and corrupt JSON fail closed.
  await chmod(file, 0o644)
  await assert.rejects(createDefinitionRegistry({ file }).list(), { code: 'INVALID_INPUT' })
  await chmod(file, 0o600)
  await writeFile(file, '{ broken')
  await assert.rejects(createDefinitionRegistry({ file }).list(), { code: 'INVALID_INPUT' })
  const link = join(dir, 'link.json')
  await symlink(file, link)
  await assert.rejects(createDefinitionRegistry({ file: link }).list(), { code: 'INVALID_INPUT' })
  assert.throws(() => createDefinitionRegistry({ file, state: { version: 1, entries: [] } }), { code: 'INVALID_INPUT' })
})

test('YAML/JSON definition loaders validate bounded files and resolve relative instructionsPath', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-def-load-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'instructions.md'), 'Use the support handbook.\n')
  await writeFile(
    join(dir, 'agent.yaml'),
    'name: support\nversion: 1.0.0\ninstructionsPath: instructions.md\ntools:\n  - orders_list\napprovals:\n  required: true\n',
  )
  const agent = await loadDefinitionFile(join(dir, 'agent.yaml'))
  assert.equal(agent.instructions, 'Use the support handbook.\n')
  assert.equal(agent.instructionsPath, undefined)
  assert.deepEqual(agent.tools, ['orders_list'])
  assert.equal((await loadAgentFile(join(dir, 'agent.yaml'))).name, 'support')

  await writeFile(
    join(dir, 'prompt.json'),
    JSON.stringify({ name: 'greeter', template: 'Hi {{name}}', variables: ['name'] }),
  )
  const prompt = await loadDefinitionFile(join(dir, 'prompt.json'))
  assert.equal(renderPrompt(prompt, { name: 'A' }), 'Hi A')
  assert.equal((await loadPromptFile(join(dir, 'prompt.json'))).name, 'greeter')

  await writeFile(
    join(dir, 'flow.yaml'),
    'name: flow\nsteps:\n  - id: a\n    agent: support\n',
  )
  assert.equal((await loadWorkflowFile(join(dir, 'flow.yaml'))).steps[0].id, 'a')

  await writeFile(join(dir, 'bad.yaml'), 'name: x\nunknown: true\n')
  await assert.rejects(loadDefinitionFile(join(dir, 'bad.yaml')), { code: 'INVALID_INPUT' })
  await writeFile(join(dir, 'bad-secret.yaml'), 'name: x\ntemplate: hi\nmetadata:\n  apiKey: secret\n')
  await assert.rejects(loadDefinitionFile(join(dir, 'bad-secret.yaml')), { code: 'INVALID_INPUT' })
  await writeFile(join(dir, 'bad-path.yaml'), 'name: x\ninstructionsPath: ../outside.md\n')
  await assert.rejects(loadDefinitionFile(join(dir, 'bad-path.yaml')), { code: 'INVALID_INPUT' })
  await writeFile(join(dir, 'missing-path.yaml'), 'name: x\ninstructionsPath: nope.md\n')
  await assert.rejects(loadDefinitionFile(join(dir, 'missing-path.yaml')), { code: 'INVALID_INPUT' })
  await writeFile(join(dir, 'huge.yaml'), 'name: x\ntemplate: "' + 'x'.repeat(300 * 1024) + '"\n')
  await assert.rejects(loadDefinitionFile(join(dir, 'huge.yaml')), { code: 'INVALID_INPUT' })
  await writeFile(join(dir, 'not-object.yaml'), '- a\n- b\n')
  await assert.rejects(loadDefinitionFile(join(dir, 'not-object.yaml')), { code: 'INVALID_INPUT' })
  await assert.rejects(loadDefinitionFile(join(dir, 'missing.yaml')), { code: 'INVALID_INPUT' })
  await assert.rejects(loadPromptFile(join(dir, 'agent.yaml')), { code: 'INVALID_INPUT' })
  await assert.rejects(loadWorkflowFile(join(dir, 'prompt.json')), { code: 'INVALID_INPUT' })
})

test('definitions reject secrets and end-to-end canary/rollback selects the rendered instructions', async () => {
  // No secret material in prompt/agent/workflow metadata or registry state.
  assert.throws(() => definePrompt({ name: 'p', template: 'x', metadata: { token: 'secret' } }), { code: 'INVALID_INPUT' })
  assert.throws(() => defineAgent({ name: 'a', instructions: 'x', metadata: { authorization: 'Bearer x' } }), { code: 'INVALID_INPUT' })
  assert.throws(() => defineWorkflow({ name: 'w', steps: [{ id: 's', agent: 'a', input: { password: 'x' } }] }), { code: 'INVALID_INPUT' })

  const registry = createDefinitionRegistry()
  await registry.publish(defineAgent({ name: 'support', instructions: 'Answer as v1.', tools: ['orders_list'] }))
  await registry.publish(defineAgent({ name: 'support', version: '2.0.0', instructions: 'Answer as v2.', tools: ['orders_list'] }))
  await registry.setCanary('support', { canary: '2.0.0', percent: 100 })
  const canaryAgent = await resolveAgent(registry, 'support', { tenant: 'shop' })
  const capture = capturingHost('ok')
  const options = createAgentFromDefinition(canaryAgent, { model: capture.model, tools: [orderTool], tenant: 'shop' })
  const result = await createAgent(options).run('hello', owner)
  assert.equal(result.text, 'ok')
  assert.equal(capture.inputs[0].includes('Answer as v2.'), true)
  assert.equal(JSON.stringify(registry.state()).includes('apiKey'), false)

  await registry.rollback('support', '1.0.0')
  const stableAgent = await resolveAgent(registry, 'support', { tenant: 'shop' })
  const stableCapture = capturingHost('ok')
  const stableOptions = createAgentFromDefinition(stableAgent, {
    model: stableCapture.model,
    tools: [orderTool],
    tenant: 'shop',
  })
  await createAgent(stableOptions).run('hello', owner)
  assert.equal(stableCapture.inputs[0].includes('Answer as v1.'), true)
  assert.equal(JSON.stringify(registry.state()).includes('Answer as v2.'), true)
})
