import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppError, createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import {
  assertPluginCompatibility,
  checkPluginCompatibility,
  createPluginRegistry,
  createPluginTestHarness,
  createSkillRegistry,
  definePlugin,
  defineSkill,
  evaluateSkill,
  isSkill,
  pluginDescriptor,
  renderSkill,
  runPluginSelfTest,
  runSkillEval,
  satisfiesVersionRange,
  skillFromMarkdown,
  skillInstructions,
  validatePlugin,
} from '@yuhangwu97/dsh-app-sdk/runtime'

const skillInput = (extra = {}) => ({
  name: 'refund-policy',
  description: 'Refund policy guidance for order agents',
  instructions: 'Verify the return window before offering a refund. Never refund final-sale items.',
  version: '1.2.0',
  license: 'MIT',
  compatibility: 'dsh-app-sdk >=0.12',
  metadata: { owner: 'support' },
  allowedTools: ['lookup_order', 'refund_order'],
  resources: ['references/policy.md'],
  scripts: ['check_policy.sh'],
  permissions: ['tools:lookup_order'],
  tags: ['returns', 'policy'],
  ...extra,
})

const pluginInput = (extra = {}) => ({
  id: 'order-tools',
  version: '1.2.0',
  entry: './order-tools.js',
  bundle: { package: '@acme/order-plugin', version: '1.2.0' },
  tools: ['lookup_order', 'refund_order'],
  contextIncludes: 'Order context for the current tenant',
  config: { baseURL: 'https://erp.example.test', timeoutMs: 5000 },
  permissions: { tools: ['lookup_order'], network: ['https://erp.example.test'] },
  dependencies: { 'dsh-app-sdk': '>=0.12.0', 'inventory-plugin': '^1.0.0' },
  compat: { sdk: '>=0.12.0', node: '>=22.0.0', runtime: '^1.0.0' },
  ...extra,
})

const env = {
  sdkVersion: '0.13.0',
  nodeVersion: 'v24.24.0',
  runtime: '1.2.0',
  dependencies: { 'inventory-plugin': '1.4.0', 'dsh-app-sdk': '0.13.0' },
}

function invalid(error) {
  assert.ok(error instanceof AppError)
  assert.equal(error.code, 'INVALID_INPUT')
  assert.doesNotMatch(error.message, /secret|password|sk-|path|private/i)
  return true
}

test('defineSkill validates, freezes, normalizes allowed-tools and activates through createAgent', async () => {
  const skill = defineSkill(skillInput())
  assert.equal(skill.name, 'refund-policy')
  assert.equal(skill.version, '1.2.0')
  assert.deepEqual(skill.allowedTools, ['lookup_order', 'refund_order'])
  assert.equal(skill['allowed-tools'], 'lookup_order refund_order')
  assert.deepEqual(skill.metadata, { owner: 'support' })
  assert.deepEqual(skill.resources, ['references/policy.md'])
  assert.deepEqual(skill.scripts, ['check_policy.sh'])
  assert.equal(Object.isFrozen(skill), true)
  assert.equal(Object.isFrozen(skill.metadata), true)
  assert.equal(Object.isFrozen(skill.allowedTools), true)
  assert.equal(isSkill(skill), true)
  assert.equal(renderSkill(skill), skill.instructions)
  assert.equal(skillInstructions(skill), skill.instructions)
  // Allowed tools accept a string (space/comma separated) and the existing kebab key.
  const fromString = defineSkill({ name: 'other-skill', description: 'Other skill', instructions: 'Do the other thing carefully.', allowedTools: 'lookup_order, refund_order' })
  assert.deepEqual(fromString.allowedTools, ['lookup_order', 'refund_order'])
  const kebab = defineSkill({ name: 'kebab-skill', description: 'Kebab skill', instructions: 'Do kebab things carefully.', 'allowed-tools': 'lookup_order' })
  assert.deepEqual(kebab.allowedTools, ['lookup_order'])
  // Defined skills are activatable by createAgent without loadSkill().
  const agent = createAgent({
    skills: [skill],
    model: { protocol: 'host', name: 'fake-host', step: async () => ({ text: 'policy applied' }) },
    publicText: true,
  })
  const result = await agent.run('Check the return window for order A1', { tenant: 'shop', user: 'lin' })
  assert.equal(result.text, 'policy applied')

  // Invalid shapes fail closed with fixed INVALID_INPUT details.
  const bad = [
    { ...skillInput(), name: 'Refund-Policy' },
    { ...skillInput(), name: 'refund_policy' },
    { ...skillInput(), name: 'x'.repeat(65) },
    { ...skillInput(), description: ' ' },
    { ...skillInput(), description: 'x'.repeat(1025) },
    { ...skillInput(), instructions: ' ' },
    { ...skillInput(), instructions: 'x'.repeat(16_001) },
    { ...skillInput(), version: '1.2' },
    { ...skillInput(), allowedTools: ['bad tool'] },
    { ...skillInput(), allowedTools: ['lookup_order', 'bad/tool'] },
    { ...skillInput(), allowedTools: ['lookup_order'], 'allowed-tools': 'refund_order' },
    { ...skillInput(), metadata: { apiKey: 'value' } },
    { ...skillInput(), metadata: { owner: 'sk-1234567890abcdef' } },
    { ...skillInput(), metadata: { owner: 'https://user:pass@example.test' } },
    { ...skillInput(), resources: ['../secret.md'] },
    { ...skillInput(), scripts: ['../run.sh'] },
    { ...skillInput(), permissions: ['bad permission'] },
    { ...skillInput(), tags: [''] },
    { ...skillInput(), unknownField: true },
    { ...skillInput(), secrets: ['x'] },
  ]
  for (const input of bad) assert.throws(() => defineSkill(input), invalid)
  assert.throws(() => renderSkill({ name: 'x', instructions: '' }), invalid)
})

test('skillFromMarkdown parses reviewed SKILL.md frontmatter/instructions without leaking source lines', () => {
  const markdown = [
    '---',
    'name: returns-policy',
    'description: Handle return window questions',
    'license: MIT',
    'compatibility: dsh-app-sdk',
    'allowed-tools: lookup_order refund_order',
    'metadata:',
    '  owner: support',
    '---',
    'Check the return window before approving a return.',
  ].join('\n')
  const skill = skillFromMarkdown(markdown)
  assert.equal(skill.name, 'returns-policy')
  assert.equal(skill.description, 'Handle return window questions')
  assert.equal(skill.license, 'MIT')
  assert.deepEqual(skill.metadata, { owner: 'support' })
  assert.deepEqual(skill.allowedTools, ['lookup_order', 'refund_order'])
  assert.equal(skill.instructions, 'Check the return window before approving a return.')
  assert.equal(skill.version, '1.0.0')
  assert.equal(isSkill(skill), true)
  // Unknown fields, missing frontmatter and malformed YAML fail closed with no source echo.
  for (const source of [
    'no frontmatter here',
    '---\nname: Bad-Name\ndescription: x\n---\nDo it.',
    '---\nname: returns-policy\ndescription: x\nunknown: value\n---\nDo it.',
    '---\nname: returns-policy\ndescription: "unterminated\n---\nDo it.',
    '---\nname: returns-policy\ndescription: x\n---\n   ',
  ]) {
    assert.throws(() => skillFromMarkdown(source), (error) => {
      invalid(error)
      assert.equal(JSON.stringify(error).includes('unterminated'), false)
      assert.equal(JSON.stringify(error).includes('unknown: value'), false)
      return true
    })
  }
})

test('evaluateSkill checks declared allowed-tools against actual calls, expected tools and text bounds offline', () => {
  const skill = defineSkill(skillInput())
  const ok = evaluateSkill(skill, { toolCalls: ['lookup_order', { name: 'refund_order' }], expectedTools: ['lookup_order'] })
  assert.equal(ok.ok, true)
  assert.equal(ok.skill, 'refund-policy')
  assert.equal(ok.version, '1.2.0')
  assert.deepEqual(ok.allowedTools, ['lookup_order', 'refund_order'])
  assert.deepEqual(ok.usedTools, ['lookup_order', 'refund_order'])
  assert.deepEqual(ok.violations, [])
  assert.equal(ok.checks.find((check) => check.name === 'tool-calls-allowed').ok, true)
  assert.deepEqual(runSkillEval(skill, { toolCalls: ['lookup_order'] }), evaluateSkill(skill, { toolCalls: ['lookup_order'] }))

  // Undeclared actual call → violation; expected tool missing from declarations → failure.
  const undeclared = evaluateSkill(skill, { toolCalls: ['lookup_order', 'delete_order'], expectedTools: ['delete_order'] })
  assert.equal(undeclared.ok, false)
  assert.deepEqual(undeclared.violations, ['delete_order'])
  assert.equal(undeclared.checks.find((check) => check.name === 'tool-calls-allowed').ok, false)
  assert.equal(undeclared.checks.find((check) => check.name === 'expected-tools').ok, false)
  assert.match(undeclared.checks.find((check) => check.name === 'tool-calls-allowed').detail, /delete_order/)

  // expectedTools with actual calls: a declared expected tool that was not called fails.
  const expectedNotCalled = evaluateSkill(skill, { toolCalls: ['lookup_order'], expectedTools: ['refund_order'] })
  assert.equal(expectedNotCalled.ok, false)
  assert.equal(expectedNotCalled.checks.find((check) => check.name === 'expected-tools').ok, false)
  assert.match(expectedNotCalled.checks.find((check) => check.name === 'expected-tools').detail, /not called/)
  assert.equal(evaluateSkill(skill, { expectedTools: ['refund_order'] }).ok, true)

  // requireAllowedTools, instruction/description bounds, empty allowed tools.
  const empty = defineSkill({ name: 'empty-skill', description: 'Empty allowed-tools skill', instructions: 'Do things carefully.' })
  assert.equal(evaluateSkill(empty, { toolCalls: [] }).ok, true)
  assert.equal(evaluateSkill(empty, { requireAllowedTools: true }).ok, false)
  assert.equal(evaluateSkill(empty, { toolCalls: ['lookup_order'] }).ok, false)
  const short = evaluateSkill(skill, { minInstructionsChars: 1000, minDescriptionChars: 100 })
  assert.equal(short.ok, false)
  assert.equal(short.checks.find((check) => check.name === 'instructions').ok, false)
  assert.equal(short.checks.find((check) => check.name === 'description').ok, false)
  const bounded = evaluateSkill(skill, { maxInstructionsChars: 10, maxDescriptionChars: 5 })
  assert.equal(bounded.ok, false)

  // Invalid skill is a failed report (no throw); secret metadata fails no-secrets/validity.
  const invalidSkill = evaluateSkill({ ...skillInput(), metadata: { token: 'value' } })
  assert.equal(invalidSkill.ok, false)
  assert.equal(invalidSkill.checks.find((check) => check.name === 'skill-valid').ok, false)
  assert.equal(invalidSkill.checks.find((check) => check.name === 'no-secrets').ok, false)
  assert.equal(JSON.stringify(invalidSkill).includes('value'), false)
  // Malformed options/tool calls throw INVALID_INPUT.
  assert.throws(() => evaluateSkill(skill, { toolCalls: [42] }), invalid)
  assert.throws(() => evaluateSkill(skill, { unknown: true }), invalid)
  assert.throws(() => evaluateSkill(skill, { minInstructionsChars: 100, maxInstructionsChars: 10 }), invalid)
})

test('skill registry supports versions, CAS revisions, stable/rollback, tenant fallback and atomic 0600 persistence', async (t) => {
  const registry = createSkillRegistry()
  const v1 = defineSkill(skillInput({ version: '1.0.0', instructions: 'Version one instructions for refunds.' }))
  const v2 = defineSkill(skillInput({ version: '1.1.0', instructions: 'Version two instructions for refunds.' }))
  const summary1 = await registry.publish(v1)
  assert.deepEqual(summary1, { name: 'refund-policy', versions: ['1.0.0'], stable: '1.0.0' })
  assert.equal((await registry.get('refund-policy')).instructions, v1.instructions)
  assert.equal((await registry.resolve('refund-policy')).version, '1.0.0')

  // Same version requires the matching expectedRevision; a matching CAS replaces it.
  await assert.rejects(registry.publish(v1), (error) => error.code === 'REVISION_CONFLICT')
  await assert.rejects(registry.publish(v1, { expectedRevision: 99 }), (error) => error.code === 'REVISION_CONFLICT')
  const updated = defineSkill(skillInput({ version: '1.0.0', instructions: 'Patched version one instructions.' }))
  const summary2 = await registry.publish(updated, { expectedRevision: 1 })
  assert.deepEqual(summary2.versions, ['1.0.0'])
  assert.equal((await registry.get('refund-policy')).instructions, 'Patched version one instructions.')
  await assert.rejects(registry.publish(updated, { expectedRevision: 1 }), (error) => error.code === 'REVISION_CONFLICT')

  // New version is not promoted unless stable:true; rollback switches stable without deleting versions.
  const summary3 = await registry.publish(v2)
  assert.equal(summary3.stable, '1.0.0')
  assert.equal((await registry.get('refund-policy')).version, '1.0.0')
  await assert.rejects(registry.publish(v2, { stable: true }), (error) => error.code === 'REVISION_CONFLICT')
  const promoted = await registry.publish(v2, { stable: true, expectedRevision: 1 })
  assert.equal(promoted.stable, '1.1.0')
  assert.equal((await registry.get('refund-policy')).instructions, v2.instructions)
  const rolled = await registry.rollback('refund-policy', '1.0.0')
  assert.equal(rolled.stable, '1.0.0')
  assert.equal((await registry.get('refund-policy', '1.1.0')).version, '1.1.0')
  await assert.rejects(registry.rollback('refund-policy', '9.9.9'), (error) => error.code === 'NOT_FOUND')
  await assert.rejects(registry.get('missing-skill'), (error) => error.code === 'NOT_FOUND')
  await assert.rejects(registry.get('refund-policy', '9.9.9'), (error) => error.code === 'NOT_FOUND')
  await assert.rejects(registry.publish(v1, { expectedRevision: 1, tenant: 'bad tenant' }), invalid)

  // Tenant fallback: global entry remains visible; tenant entry overrides resolve/get.
  const tenantSkill = defineSkill(skillInput({ name: 'tenant-skill', version: '2.0.0' }))
  await registry.publish(tenantSkill, { tenant: 'shop' })
  assert.equal((await registry.resolve('tenant-skill', { tenant: 'shop' })).version, '2.0.0')
  await assert.rejects(registry.resolve('tenant-skill', { tenant: 'other' }), (error) => error.code === 'NOT_FOUND')
  await registry.publish(v2, { tenant: 'shop', stable: true })
  assert.equal((await registry.resolve('refund-policy', { tenant: 'shop' })).version, '1.1.0')
  assert.equal((await registry.resolve('refund-policy', { tenant: 'other' })).version, '1.0.0')
  assert.ok((await registry.list({ tenant: 'shop' })).some((entry) => entry.name === 'tenant-skill'))
  assert.equal((await registry.list()).length, 3)
  assert.equal(await registry.remove('tenant-skill', { tenant: 'shop' }), true)
  assert.equal(await registry.remove('tenant-skill', { tenant: 'shop' }), false)
  assert.equal((await registry.state()).version, 1)

  // Optional atomic 0600 JSON file survives reload, and corrupt/symlinked files fail closed.
  const dir = await mkdtemp(join(tmpdir(), 'skill-registry-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'skills.json')
  const disk = createSkillRegistry({ file })
  await disk.publish(v1)
  await disk.publish(v2, { stable: true })
  const reloaded = createSkillRegistry({ file })
  assert.equal((await reloaded.get('refund-policy')).version, '1.1.0')
  assert.equal((await reloaded.get('refund-policy', '1.0.0')).version, '1.0.0')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.match(await readFile(file, 'utf8'), /"version":1/)
  await writeFile(file, '{not json')
  await assert.rejects(createSkillRegistry({ file }).get('refund-policy'), (error) => error.code === 'INVALID_INPUT')
})

test('definePlugin validates id/tools/entry/config/permissions/dependencies/compat/skills and rejects secrets and unknown fields', () => {
  const skill = defineSkill(skillInput())
  const plugin = definePlugin(pluginInput({ skills: [skill, 'returns-policy'] }))
  assert.equal(plugin.id, 'order-tools')
  assert.equal(plugin.version, '1.2.0')
  assert.deepEqual(plugin.tools, ['lookup_order', 'refund_order'])
  assert.deepEqual(plugin.permissions, ['tools:lookup_order', 'network:https://erp.example.test'])
  assert.deepEqual(plugin.dependencies, { 'dsh-app-sdk': '>=0.12.0', 'inventory-plugin': '^1.0.0' })
  assert.deepEqual(plugin.compat, { sdk: '>=0.12.0', node: '>=22.0.0', runtime: '^1.0.0' })
  assert.equal(plugin.config.baseURL, 'https://erp.example.test')
  assert.equal(Object.isFrozen(plugin), true)
  assert.equal(Object.isFrozen(plugin.config), true)
  assert.equal(plugin.skills.length, 2)

  const descriptor = pluginDescriptor(plugin)
  assert.deepEqual(descriptor, {
    id: 'order-tools', version: '1.2.0', tools: ['lookup_order', 'refund_order'],
    contextIncludes: 'Order context for the current tenant', entry: './order-tools.js',
    bundle: { package: '@acme/order-plugin', version: '1.2.0' },
    permissions: ['tools:lookup_order', 'network:https://erp.example.test'],
    dependencies: { 'dsh-app-sdk': '>=0.12.0', 'inventory-plugin': '^1.0.0' },
    compat: { sdk: '>=0.12.0', node: '>=22.0.0', runtime: '^1.0.0' },
    skills: ['refund-policy', 'returns-policy'],
  })
  assert.equal(Object.keys(descriptor).includes('config'), false)
  assert.equal(JSON.stringify(descriptor).includes('timeoutMs'), false)
  // Array permissions and empty tools with contextIncludes are accepted.
  const minimal = definePlugin({ id: 'context-only', tools: [], contextIncludes: 'context', permissions: ['tools:lookup_order'] })
  assert.deepEqual(minimal.permissions, ['tools:lookup_order'])
  assert.deepEqual(minimal.skills, [])

  const badPlugin = [
    { ...pluginInput(), id: 'bad id' },
    { ...pluginInput(), id: 'business-tools' },
    { ...pluginInput(), tools: [], contextIncludes: undefined },
    { ...pluginInput(), tools: ['lookup_order', 'lookup_order'] },
    { ...pluginInput(), tools: ['bad tool'] },
    { ...pluginInput(), version: '1.2' },
    { ...pluginInput(), entry: '/absolute/path.js' },
    { ...pluginInput(), entry: '../escape.js' },
    { ...pluginInput(), entry: 'https://example.test/plugin.js' },
    { ...pluginInput(), bundle: { package: 'Bad Package', version: '1.0.0' } },
    { ...pluginInput(), config: { apiKey: 'value' } },
    { ...pluginInput(), config: { password: 'value' } },
    { ...pluginInput(), config: { header: 'Bearer abcdefghijk' } },
    { ...pluginInput(), config: { endpoint: 'https://user:pass@example.test' } },
    { ...pluginInput(), config: { fn: () => 1 } },
    { ...pluginInput(), config: { when: new Date() } },
    { ...pluginInput(), dependencies: { 'bad dep': '^1.0.0' } },
    { ...pluginInput(), dependencies: { 'inventory-plugin': 'not a range' } },
    { ...pluginInput(), compat: { python: '>=3' } },
    { ...pluginInput(), compat: { sdk: '>=0.12.0 || >=0.13.0' } },
    { ...pluginInput(), permissions: ['bad permission'] },
    { ...pluginInput(), permissions: { unknown: ['x'] } },
    { ...pluginInput(), permissions: { network: ['x'.repeat(200)] } },
    { ...pluginInput(), skills: [skill, skill] },
    { ...pluginInput(), skills: ['Bad-Skill'] },
    { ...pluginInput(), unknownField: true },
    { ...pluginInput(), secrets: { token: 'x' } },
    { ...pluginInput(), contextIncludes: '   ' },
  ]
  for (const input of badPlugin) assert.throws(() => definePlugin(input), invalid)
  assert.throws(() => definePlugin(pluginInput({ config: { big: 'x'.repeat(17_000) } })), invalid)
  const cyclic = { baseURL: 'https://erp.example.test' }
  cyclic.self = cyclic
  assert.throws(() => definePlugin(pluginInput({ config: cyclic })), invalid)
})

test('compatibility and dependency checks honor ranges, missing/mismatched/invalid host values and assert fail closed', () => {
  assert.equal(satisfiesVersionRange('1.2.3', '1.2.3'), true)
  assert.equal(satisfiesVersionRange('1.2.3', '=1.2.3'), true)
  assert.equal(satisfiesVersionRange('1.2.4', '^1.2.3'), true)
  assert.equal(satisfiesVersionRange('2.0.0', '^1.2.3'), false)
  assert.equal(satisfiesVersionRange('1.2.9', '~1.2.3'), true)
  assert.equal(satisfiesVersionRange('1.3.0', '~1.2.3'), false)
  assert.equal(satisfiesVersionRange('0.13.0', '>=0.12.0'), true)
  assert.equal(satisfiesVersionRange('0.11.9', '>=0.12.0'), false)
  assert.equal(satisfiesVersionRange('1.9.0', '1.x'), true)
  assert.equal(satisfiesVersionRange('2.0.0', '1.x'), false)
  assert.equal(satisfiesVersionRange('1.2.9', '1.2.x'), true)
  assert.equal(satisfiesVersionRange('v24.24.0', '>=22.0.0'), true)
  assert.equal(satisfiesVersionRange('1.0.0', '*'), true)
  assert.throws(() => satisfiesVersionRange('1.0.0', 'not a range'), invalid)

  const plugin = definePlugin(pluginInput())
  const ok = checkPluginCompatibility(plugin, env)
  assert.deepEqual(ok, { ok: true, issues: [] })
  assert.deepEqual(assertPluginCompatibility(plugin, env), ok)
  const mismatch = checkPluginCompatibility(plugin, {
    sdkVersion: '0.11.0',
    nodeVersion: '20.0.0',
    runtime: '2.0.0',
    dependencies: { 'inventory-plugin': '2.0.0', 'dsh-app-sdk': '0.13.0' },
  })
  assert.equal(mismatch.ok, false)
  assert.deepEqual(mismatch.issues.map((issue) => [issue.kind, issue.target, issue.reason]), [
    ['compat', 'sdk', 'mismatch'],
    ['compat', 'node', 'mismatch'],
    ['compat', 'runtime', 'mismatch'],
    ['dependency', 'inventory-plugin', 'mismatch'],
  ])
  const missing = checkPluginCompatibility(plugin, {})
  assert.equal(missing.ok, false)
  assert.equal(missing.issues.every((issue) => issue.reason === 'missing'), true)
  assert.equal(missing.issues.length, 5)
  const invalidActual = checkPluginCompatibility(plugin, { sdkVersion: 'not-semver', nodeVersion: '24.0.0', runtime: '1.0.0', dependencies: { 'inventory-plugin': '1.0.0' } })
  assert.equal(invalidActual.ok, false)
  assert.equal(invalidActual.issues[0].reason, 'invalid')
  assert.throws(() => assertPluginCompatibility(plugin, { sdkVersion: '0.11.0', nodeVersion: '24.0.0', runtime: '1.0.0', dependencies: { 'inventory-plugin': '1.0.0' } }), (error) => {
    assert.equal(error.code, 'NOT_CONFIGURED')
    assert.match(error.message, /plugin compatibility/)
    return true
  })
  assert.throws(() => checkPluginCompatibility(plugin, { unknown: 'x' }), invalid)
  assert.throws(() => checkPluginCompatibility(plugin, { sdkVersion: 42 }), invalid)
  // A plugin with no compat/dependencies passes any environment, including empty.
  assert.deepEqual(checkPluginCompatibility(definePlugin({ id: 'plain', tools: ['lookup_order'] }), {}), { ok: true, issues: [] })
})

test('validatePlugin and plugin self-test harness report structural, tool/skill availability, compat and probe checks offline', async () => {
  const skill = defineSkill(skillInput())
  const plugin = definePlugin(pluginInput({ skills: [skill] }))
  const ok = validatePlugin(plugin, { availableTools: ['lookup_order', 'refund_order'], availableSkills: ['refund-policy'], environment: env })
  assert.equal(ok.ok, true)
  assert.equal(ok.checks.every((check) => check.ok), true)
  assert.deepEqual(ok.plugin, { id: 'order-tools', version: '1.2.0', tools: ['lookup_order', 'refund_order'], skills: ['refund-policy'] })
  assert.equal(validatePlugin(plugin).ok, true)

  const missingTools = validatePlugin(plugin, { availableTools: ['lookup_order'] })
  assert.equal(missingTools.ok, false)
  assert.equal(missingTools.checks.find((check) => check.name === 'tools-available').ok, false)
  assert.match(missingTools.checks.find((check) => check.name === 'tools-available').detail, /refund_order/)
  const missingSkills = validatePlugin(plugin, { availableSkills: [] })
  assert.equal(missingSkills.ok, false)
  assert.equal(missingSkills.checks.find((check) => check.name === 'skills-available').ok, false)
  const badEnv = validatePlugin(plugin, { environment: { ...env, sdkVersion: '0.10.0', dependencies: {} } })
  assert.equal(badEnv.ok, false)
  assert.equal(badEnv.checks.find((check) => check.name === 'compat').ok, false)
  assert.equal(badEnv.checks.find((check) => check.name === 'dependencies').ok, false)
  // Invalid plugin is a failed report, never a throw; probes are skipped when invalid.
  const invalidPlugin = validatePlugin({ id: 'bad id', tools: [] })
  assert.equal(invalidPlugin.ok, false)
  assert.equal(invalidPlugin.checks.find((check) => check.name === 'plugin-definition').ok, false)
  assert.throws(() => validatePlugin(plugin, { unknown: true }), invalid)

  // Self-test: optional host probe (boolean or {ok, detail}); failures use fixed codes, no raw messages.
  const noProbe = await runPluginSelfTest(plugin, { availableTools: ['lookup_order', 'refund_order'], environment: env })
  assert.equal(noProbe.ok, true)
  assert.equal(noProbe.checks.some((check) => check.name === 'probe'), false)
  const probed = await runPluginSelfTest(plugin, { availableTools: ['lookup_order', 'refund_order'], environment: env, probe: async (p) => ({ ok: p.id === 'order-tools', detail: 'fake probe passed' }) })
  assert.equal(probed.ok, true)
  assert.equal(probed.checks.find((check) => check.name === 'probe').ok, true)
  const failedProbe = await runPluginSelfTest(plugin, { availableTools: ['lookup_order', 'refund_order'], probe: async () => false })
  assert.equal(failedProbe.ok, false)
  assert.equal(failedProbe.checks.find((check) => check.name === 'probe').ok, false)
  const throwingProbe = await runPluginSelfTest(plugin, { probe: async () => { throw new AppError('TOOL_FAILED', 'private probe detail') } })
  assert.equal(throwingProbe.ok, false)
  const probeCheck = throwingProbe.checks.find((check) => check.name === 'probe')
  assert.equal(probeCheck.detail, 'TOOL_FAILED')
  assert.equal(JSON.stringify(throwingProbe).includes('private probe detail'), false)
  const skippedProbe = await runPluginSelfTest({ id: 'bad id' }, { probe: () => true })
  assert.equal(skippedProbe.ok, false)
  assert.equal(skippedProbe.checks.find((check) => check.name === 'probe').ok, false)
  await assert.rejects(runPluginSelfTest(plugin, { probe: 'not a function' }), invalid)

  // Harness: local fake tool invocation is scoped to declared plugin tools; unknown/undeclared/errors fail closed.
  const calls = []
  const lookup = tool({
    name: 'lookup_order', description: 'Look up an order', input: z.object({ id: z.string() }), output: z.object({ id: z.string(), state: z.string() }),
    authorize: () => true,
    execute: async (input) => { calls.push(input.id); return { id: input.id, state: 'shipped' } },
  })
  const refund = tool({
    name: 'refund_order', description: 'Refund an order', input: z.object({ id: z.string() }), output: z.object({ ok: z.boolean() }),
    authorize: () => true,
    execute: async () => { throw new AppError('TOOL_FAILED', 'private refund failure') },
  })
  const harness = createPluginTestHarness({ plugin, tools: [lookup, refund], availableSkills: ['refund-policy'], environment: env, probe: () => true })
  assert.equal(harness.validate().ok, true)
  assert.equal((await harness.selfTest()).ok, true)
  const invoked = await harness.invoke('lookup_order', { id: 'A1' })
  assert.equal(invoked.ok, true)
  assert.deepEqual(JSON.parse(invoked.output), { id: 'A1', state: 'shipped' })
  assert.deepEqual(calls, ['A1'])
  assert.deepEqual(await harness.invoke('delete_order', {}), { ok: false, code: 'DENIED' })
  assert.deepEqual(await harness.invoke('refund_order', { id: 'A1' }), { ok: false, code: 'TOOL_FAILED' })
  const missingToolHarness = createPluginTestHarness({ plugin, tools: [lookup] })
  assert.equal(missingToolHarness.validate().ok, false)
  const noToolsHarness = createPluginTestHarness({ plugin })
  assert.deepEqual(await noToolsHarness.invoke('lookup_order', { id: 'A1' }), { ok: false, code: 'NOT_FOUND' })
  assert.throws(() => createPluginTestHarness({ plugin, unknown: true }), invalid)
})

test('plugin registry supports versions, CAS, rollback, tenant fallback and atomic 0600 persistence', async (t) => {
  const registry = createPluginRegistry()
  const p1 = definePlugin(pluginInput({ version: '1.0.0', config: { baseURL: 'https://erp.example.test', revision: 1 } }))
  const p2 = definePlugin(pluginInput({ version: '1.1.0', config: { baseURL: 'https://erp.example.test', revision: 2 } }))
  const s1 = await registry.publish(p1)
  assert.deepEqual(s1, { name: 'order-tools', versions: ['1.0.0'], stable: '1.0.0' })
  assert.equal((await registry.get('order-tools')).config.revision, 1)
  await assert.rejects(registry.publish(p1), (error) => error.code === 'REVISION_CONFLICT')
  await assert.rejects(registry.publish(p1, { expectedRevision: 5 }), (error) => error.code === 'REVISION_CONFLICT')
  const patched = definePlugin(pluginInput({ version: '1.0.0', config: { baseURL: 'https://erp.example.test', revision: 10 } }))
  await registry.publish(patched, { expectedRevision: 1 })
  assert.equal((await registry.get('order-tools')).config.revision, 10)
  await assert.rejects(registry.publish(patched, { expectedRevision: 1 }), (error) => error.code === 'REVISION_CONFLICT')
  const s2 = await registry.publish(p2)
  assert.equal(s2.stable, '1.0.0')
  await registry.publish(p2, { stable: true, expectedRevision: 1 })
  assert.equal((await registry.resolve('order-tools')).version, '1.1.0')
  assert.equal((await registry.get('order-tools')).config.revision, 2)
  assert.equal((await registry.rollback('order-tools', '1.0.0')).stable, '1.0.0')
  assert.equal((await registry.get('order-tools', '1.1.0')).version, '1.1.0')
  await assert.rejects(registry.rollback('order-tools', '9.9.9'), (error) => error.code === 'NOT_FOUND')
  await assert.rejects(registry.get('missing-plugin'), (error) => error.code === 'NOT_FOUND')
  await assert.rejects(registry.publish({ id: 'bad id', tools: ['lookup_order'] }), invalid)

  // Tenant-specific plugin overrides global; unlisted tenant sees the global entry.
  const tenantPlugin = definePlugin(pluginInput({ id: 'tenant-plugin', version: '2.0.0' }))
  await registry.publish(tenantPlugin, { tenant: 'shop' })
  assert.equal((await registry.resolve('tenant-plugin', { tenant: 'shop' })).version, '2.0.0')
  await assert.rejects(registry.resolve('tenant-plugin', { tenant: 'other' }), (error) => error.code === 'NOT_FOUND')
  assert.equal((await registry.list({ tenant: 'shop' })).some((entry) => entry.name === 'tenant-plugin'), true)
  assert.equal(await registry.remove('tenant-plugin', { tenant: 'shop' }), true)
  assert.equal(await registry.remove('tenant-plugin', { tenant: 'shop' }), false)
  assert.equal(registry.state().version, 1)

  // File persistence roundtrip, 0600 mode, corrupt file failure.
  const dir = await mkdtemp(join(tmpdir(), 'plugin-registry-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'plugins.json')
  const disk = createPluginRegistry({ file })
  await disk.publish(p1)
  await disk.publish(p2, { stable: true })
  const reloaded = createPluginRegistry({ file })
  assert.equal((await reloaded.get('order-tools')).version, '1.1.0')
  assert.equal((await reloaded.get('order-tools', '1.0.0')).config.revision, 1)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  await writeFile(file, JSON.stringify({ version: 2, entries: [] }))
  await assert.rejects(createPluginRegistry({ file }).get('order-tools'), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => createPluginRegistry({ file, state: { version: 1, entries: [] } }), invalid)
})

test('skill registry persists tenant entries and rollback state across file reloads without clobbering on CAS conflict', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-registry-tenant-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'skills.json')
  const registry = createSkillRegistry({ file })
  const global = defineSkill(skillInput({ name: 'shared-skill', version: '1.0.0' }))
  const shopV1 = defineSkill(skillInput({ name: 'shop-skill', version: '1.0.0', instructions: 'Shop v1 instructions for refunds.' }))
  const shopV2 = defineSkill(skillInput({ name: 'shop-skill', version: '1.1.0', instructions: 'Shop v2 instructions for refunds.' }))
  await registry.publish(global)
  await registry.publish(shopV1, { tenant: 'shop' })
  await registry.publish(shopV2, { tenant: 'shop', stable: true, expectedRevision: 0 })
  // CAS conflict does not alter the persisted state.
  await assert.rejects(registry.publish(shopV2, { tenant: 'shop', expectedRevision: 99 }), (error) => error.code === 'REVISION_CONFLICT')
  const reloaded = createSkillRegistry({ file })
  assert.equal((await reloaded.resolve('shop-skill', { tenant: 'shop' })).version, '1.1.0')
  assert.equal((await reloaded.resolve('shared-skill', { tenant: 'shop' })).version, '1.0.0')
  assert.equal((await reloaded.resolve('shared-skill', { tenant: 'other' })).version, '1.0.0')
  await assert.rejects(reloaded.resolve('shop-skill', { tenant: 'other' }), (error) => error.code === 'NOT_FOUND')
  await reloaded.rollback('shop-skill', '1.0.0', { tenant: 'shop' })
  const afterRollback = createSkillRegistry({ file })
  assert.equal((await afterRollback.resolve('shop-skill', { tenant: 'shop' })).version, '1.0.0')
  assert.equal((await afterRollback.list({ tenant: 'shop' })).length, 2)
})

test('plugin registry persists tenant entries/rollback across reloads and rejects corrupt or oversized files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-registry-tenant-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'plugins.json')
  const registry = createPluginRegistry({ file })
  const p1 = definePlugin(pluginInput({ version: '1.0.0', config: { baseURL: 'https://erp.example.test', revision: 1 } }))
  const p2 = definePlugin(pluginInput({ version: '1.1.0', config: { baseURL: 'https://erp.example.test', revision: 2 } }))
  await registry.publish(p1)
  await registry.publish(p2, { stable: true, expectedRevision: 0 })
  await registry.publish(definePlugin(pluginInput({ id: 'shop-plugin', version: '3.0.0' })), { tenant: 'shop' })
  await assert.rejects(registry.publish(p2, { expectedRevision: 99 }), (error) => error.code === 'REVISION_CONFLICT')
  const reloaded = createPluginRegistry({ file })
  assert.equal((await reloaded.resolve('order-tools')).version, '1.1.0')
  assert.equal((await reloaded.resolve('shop-plugin', { tenant: 'shop' })).version, '3.0.0')
  assert.equal((await reloaded.list({ tenant: 'shop' })).length, 2)
  await reloaded.rollback('order-tools', '1.0.0')
  assert.equal((await createPluginRegistry({ file }).get('order-tools')).config.revision, 1)
  // Corrupt, wrong-version and oversized files fail closed; no partial state is returned.
  const corrupt = join(dir, 'corrupt.json')
  await writeFile(corrupt, '{"version":1,"entries":[{"name":"order-tools"}]}')
  await assert.rejects(createPluginRegistry({ file: corrupt }).list(), (error) => error.code === 'INVALID_INPUT')
  const oversized = join(dir, 'oversized.json')
  await writeFile(oversized, 'x'.repeat(1024 * 1024 + 1))
  await assert.rejects(createPluginRegistry({ file: oversized }).list(), (error) => error.code === 'INVALID_INPUT')
})
