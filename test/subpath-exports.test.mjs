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

  // Verify identity with root exports
  assert.equal(contracts.AppError, root.AppError)
  assert.equal(contracts.identity, root.identity)
  assert.equal(runtime.tool, root.tool)
  assert.equal(runtime.createAgent, root.createAgent)
  assert.equal(runtime.loadPlugins, root.loadPlugins)
  assert.equal(runtime.mcpTool, root.mcpTool)
  assert.equal(runtime.loadSkill, root.loadSkill)
  assert.equal(runtime.loadDshPlugin, root.loadDshPlugin)
  assert.equal(orchestration.workflow, root.workflow)
  assert.equal(orchestration.dag, root.dag)
  assert.equal(orchestration.createAgentTeam, root.createAgentTeam)
  assert.equal(orchestration.durableWorkflow, root.durableWorkflow)
  assert.equal(orchestration.memoryCheckpointStore, root.memoryCheckpointStore)
  assert.equal(knowledge.textKnowledge, root.textKnowledge)
  assert.equal(knowledge.markdownKnowledge, root.markdownKnowledge)
  assert.equal(knowledge.askKnowledge, root.askKnowledge)
  assert.equal(knowledge.syncKnowledge, root.syncKnowledge)
  // Tooling/PostgreSQL symbols moved off the root entrypoint to their subpaths.
  assert.equal(knowledge.postgresKnowledge, postgres.postgresKnowledge)
  assert.equal(postgres.postgresKnowledge, knowledge.postgresKnowledge)
  assert.equal(typeof postgres.postgresCheckpointStore, 'function')
  assert.equal(typeof postgres.postgresSchema, 'string')
  assert.equal(typeof postgres.postgresKeywordIndex, 'string')
  for (const name of [
    'postgresKnowledge',
    'postgresCheckpointStore',
    'postgresSchema',
    'postgresKeywordIndex',
  ]) {
    assert.equal(name in root, false, `root must not export ${name}`)
  }
  assert.equal(connectors.readConnector, root.readConnector)
  assert.equal(connectors.openApiGetTool, root.openApiGetTool)
  assert.equal(governance.createMemory, root.createMemory)
  assert.equal(governance.createTenantQuota, root.createTenantQuota)
  assert.equal(governance.createBudget, root.createBudget)
  assert.equal(governance.createAuditJournal, root.createAuditJournal)
  assert.equal(governance.estimateTokenCost, root.estimateTokenCost)
  assert.equal(governance.createOtelTraceSink, root.createOtelTraceSink)
  assert.equal(governance.createPrometheusCollector, root.createPrometheusCollector)
  assert.equal(gateway.createTenantGateway, root.createTenantGateway)
  assert.equal(gateway.createHttpHandler, root.createHttpHandler)
  assert.equal(gateway.oauthIntrospection, root.oauthIntrospection)
  for (const name of [
    'searchPlugins',
    'verifyEnterprise',
    'verifyProduction',
    'createEnterpriseConsole',
  ]) {
    assert.equal(typeof tooling[name], 'function', `${name} must be exposed by ./tooling`)
    assert.equal(name in root, false, `root must not export ${name}`)
  }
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
