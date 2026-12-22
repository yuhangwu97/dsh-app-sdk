import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const rootDir = new URL('..', import.meta.url).pathname

const EXPECTED_SUBPATHS = [
  '.',
  './app',
  './client',
  './vercel',
  './testing',
  './native',
  './contracts',
  './runtime',
  './orchestration',
  './knowledge',
  './connectors',
  './governance',
  './gateway',
  './postgres',
  './tooling',
]

test('package.json exports map declares all modular subpaths with matching built JS and .d.ts files', () => {
  assert.deepEqual(Object.keys(pkg.exports), EXPECTED_SUBPATHS)
  for (const subpath of EXPECTED_SUBPATHS) {
    const entry = pkg.exports[subpath]
    assert.equal(typeof entry.import, 'string', `${subpath} import`)
    assert.equal(typeof entry.types, 'string', `${subpath} types`)
    assert.ok(existsSync(join(rootDir, entry.import)), `missing ${entry.import}`)
    assert.ok(existsSync(join(rootDir, entry.types)), `missing ${entry.types}`)
  }
  assert.equal(pkg.exports['./postgres'].import, './dist/knowledge/adapters/postgres.js')
  assert.equal(pkg.exports['./postgres'].types, './dist/knowledge/adapters/postgres.d.ts')
})

test('every modular subpath loads cleanly and shares exact module identity with root entrypoint', async () => {
  const root = await import('@yuhangwu97/dsh-app-sdk')
  const [
    app,
    client,
    vercel,
    contracts,
    runtime,
    orchestration,
    knowledge,
    connectors,
    governance,
    gateway,
    postgres,
    tooling,
    testing,
    native,
  ] = await Promise.all([
    import('@yuhangwu97/dsh-app-sdk/app'),
    import('@yuhangwu97/dsh-app-sdk/client'),
    import('@yuhangwu97/dsh-app-sdk/vercel'),
    import('@yuhangwu97/dsh-app-sdk/contracts'),
    import('@yuhangwu97/dsh-app-sdk/runtime'),
    import('@yuhangwu97/dsh-app-sdk/orchestration'),
    import('@yuhangwu97/dsh-app-sdk/knowledge'),
    import('@yuhangwu97/dsh-app-sdk/connectors'),
    import('@yuhangwu97/dsh-app-sdk/governance'),
    import('@yuhangwu97/dsh-app-sdk/gateway'),
    import('@yuhangwu97/dsh-app-sdk/postgres'),
    import('@yuhangwu97/dsh-app-sdk/tooling'),
    import('@yuhangwu97/dsh-app-sdk/testing'),
    import('@yuhangwu97/dsh-app-sdk/native'),
  ])

  assert.equal(typeof app.createApp, 'function')
  assert.equal(typeof client.createClient, 'function')
  assert.equal(typeof client.ClientError, 'function')
  assert.equal(typeof vercel.createDshTransport, 'function')

  // The root entrypoint is the canonical slim surface; subpaths keep the moved exports.
  assert.equal(app.createApp, gateway.createApp)
  assert.equal(app.z, root.z)
  const rootIdentity = {
    AppError: contracts.AppError,
    askKnowledge: knowledge.askKnowledge,
    createAgent: runtime.createAgent,
    createAgentTeam: orchestration.createAgentTeam,
    createApp: gateway.createApp,
    createMemory: governance.createMemory,
    DshError: contracts.DshError,
    identity: contracts.identity,
    loadDshPlugin: runtime.loadDshPlugin,
    loadExtensions: runtime.loadExtensions,
    loadSkill: runtime.loadSkill,
    markdownKnowledge: knowledge.markdownKnowledge,
    mcpTool: runtime.mcpTool,
    memoryCheckpointStore: orchestration.memoryCheckpointStore,
    textKnowledge: knowledge.textKnowledge,
    tool: runtime.tool,
    workflow: orchestration.workflow,
  }
  assert.deepEqual(Object.keys(root).sort(), [...Object.keys(rootIdentity), 'z'].sort())
  for (const [name, value] of Object.entries(rootIdentity)) {
    assert.equal(value, root[name], `${name} must be the same binding as on the root entrypoint`)
  }
  // Moved symbols stay reachable through their subpath but are gone from the root.
  const moved = [
    [runtime, 'loadPlugins'],
    [runtime, 'inspectDshPlugin'],
    [orchestration, 'dag'],
    [orchestration, 'durableWorkflow'],
    [knowledge, 'syncKnowledge'],
    [connectors, 'readConnector'],
    [connectors, 'openApiGetTool'],
    [governance, 'createTenantQuota'],
    [governance, 'createBudget'],
    [governance, 'createAuditJournal'],
    [governance, 'estimateTokenCost'],
    [governance, 'createOtelTraceSink'],
    [governance, 'createPrometheusCollector'],
    [gateway, 'createTenantGateway'],
    [gateway, 'createHttpHandler'],
    [gateway, 'oauthIntrospection'],
    [postgres, 'postgresKnowledge'],
    [postgres, 'postgresCheckpointStore'],
    [postgres, 'postgresSchema'],
    [postgres, 'postgresKeywordIndex'],
    [tooling, 'searchPlugins'],
    [tooling, 'verifyEnterprise'],
    [tooling, 'verifyProduction'],
    [tooling, 'createEnterpriseConsole'],
  ]
  for (const [mod, name] of moved) {
    assert.notEqual(mod[name], undefined, `${name} must stay exposed on its subpath`)
    assert.equal(name in root, false, `root must not export ${name}`)
  }
  assert.equal(knowledge.postgresKnowledge, postgres.postgresKnowledge)
  assert.equal(typeof testing.scripted, 'function')
  assert.equal(typeof testing.frames, 'function')
  assert.equal(typeof native.DeepSeekHarness, 'function')

  // Every runtime export on the root entrypoint (except zod's `z`) is reachable from a layer barrel
  const combinedLayerKeys = new Set([
    ...Object.keys(contracts),
    ...Object.keys(runtime),
    ...Object.keys(orchestration),
    ...Object.keys(knowledge),
    ...Object.keys(connectors),
    ...Object.keys(governance),
    ...Object.keys(gateway),
    ...Object.keys(tooling),
  ])
  for (const key of Object.keys(root)) {
    if (key === 'z') continue
    assert.ok(combinedLayerKeys.has(key), `root export "${key}" missing from layer subpaths`)
  }

  // Internal-only symbols are not leaked through public layer barrels
  assert.equal('scopedAgent' in runtime, false)
  assert.equal('snapshotAgent' in runtime, false)
  assert.equal('runOnce' in runtime, false)
  assert.equal('openAudit' in governance, false)
  assert.equal('bindIngestion' in knowledge, false)
})

test('modular subpaths compose cleanly without importing the root barrel', async () => {
  const { AppError, identity } = await import('@yuhangwu97/dsh-app-sdk/contracts')
  const { workflow } = await import('@yuhangwu97/dsh-app-sdk/orchestration')
  const { textKnowledge } = await import('@yuhangwu97/dsh-app-sdk/knowledge')
  const { estimateTokenCost } = await import('@yuhangwu97/dsh-app-sdk/governance')

  const who = identity({ tenant: 'tenant-a', user: 'alice' })
  const kb = textKnowledge([{ id: 'doc1', tenant: 'tenant-a', revision: '1', text: 'refund policy' }])
  const flow = workflow()
    .step(async (q, ctx) => kb.search(q, ctx.principal, 1))
    .step((rows) => rows.map((r) => r.id))

  assert.deepEqual(await flow.run('refund', who), ['doc1'])
  assert.equal(
    estimateTokenCost(
      { inputTokens: 1_000_000, outputTokens: 500_000, totalTokens: 1_500_000, cacheReadTokens: 0 },
      { inputPerMillion: 2, outputPerMillion: 4 },
    ),
    4,
  )
  assert.equal(new AppError('DENIED').code, 'DENIED')
})
