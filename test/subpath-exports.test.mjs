import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const rootDir = new URL('..', import.meta.url).pathname

const MODULAR_SUBPATHS = [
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
  './capabilities',
]
const STUDIO = '@yuhangwu97/dsh-app-studio'
const INTERNAL_SPECIFIER = /@yuhangwu97\/dsh-app-sdk\/internal\/([A-Za-z0-9_./-]+\.js)/g

function filesUnder(dir, extensions) {
  const found = []
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (extensions.some((extension) => entry.name.endsWith(extension))) found.push(full)
    }
  }
  walk(dir)
  return found
}

/** Internal bridge specifiers Studio actually imports or emits (source + built output). */
function studioBridgeSpecifiers() {
  const specifiers = new Set()
  const files = [
    ...filesUnder(join(rootDir, 'studio', 'src'), ['.ts']),
    ...filesUnder(join(rootDir, 'studio', 'dist'), ['.js', '.d.ts']),
  ]
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(INTERNAL_SPECIFIER)) specifiers.add('./internal/' + match[1])
  }
  return [...specifiers].sort()
}

// Explicit sibling-package bridge for @yuhangwu97/dsh-app-studio internals, plus package metadata.
const INTERNAL_BRIDGE = studioBridgeSpecifiers()
const EXPECTED_SUBPATHS = [...MODULAR_SUBPATHS, ...INTERNAL_BRIDGE, './package.json']

test('package.json exports map declares all modular subpaths with matching built JS and .d.ts files', () => {
  assert.deepEqual(Object.keys(pkg.exports), EXPECTED_SUBPATHS)
  assert.equal(EXPECTED_SUBPATHS.length, MODULAR_SUBPATHS.length + INTERNAL_BRIDGE.length + 1)
  for (const subpath of MODULAR_SUBPATHS) {
    const entry = pkg.exports[subpath]
    assert.equal(typeof entry.import, 'string', `${subpath} import`)
    assert.equal(typeof entry.types, 'string', `${subpath} types`)
    assert.ok(existsSync(join(rootDir, entry.import)), `missing ${entry.import}`)
    assert.ok(existsSync(join(rootDir, entry.types)), `missing ${entry.types}`)
  }
  assert.equal(pkg.exports['./package.json'], './package.json')
  assert.ok(existsSync(join(rootDir, 'package.json')))
  assert.equal(pkg.exports['./postgres'].import, './dist/knowledge/adapters/postgres.js')
  assert.equal(pkg.exports['./postgres'].types, './dist/knowledge/adapters/postgres.d.ts')
})

test('the Studio bridge is an explicit whitelist that exactly covers Studio internal imports', () => {
  const internalKeys = Object.keys(pkg.exports).filter((key) => key.startsWith('./internal/'))
  assert.ok(internalKeys.length > 0, 'Studio bridge whitelist is empty')
  assert.equal(
    internalKeys.some((key) => key.includes('*')),
    false,
    'the ./internal namespace must not use a wildcard export',
  )
  assert.deepEqual(internalKeys, INTERNAL_BRIDGE, 'internal exports must be sorted and exactly match Studio usage')

  // Every specifier Studio uses (source, built JS, rewritten d.ts) must be exported
  // with both targets present in dist. A new Studio import cannot silently bypass the whitelist.
  for (const specifier of INTERNAL_BRIDGE) {
    const entry = pkg.exports[specifier]
    assert.ok(
      entry && typeof entry === 'object',
      `Studio imports ${specifier} but core package.json does not export it; add it to the Studio bridge whitelist`,
    )
    const rest = specifier.slice('./internal/'.length)
    assert.deepEqual(
      entry,
      { types: './dist/' + rest.replace(/\.js$/, '.d.ts'), import: './dist/' + rest },
      specifier,
    )
    assert.ok(existsSync(join(rootDir, entry.import)), `missing ${entry.import}`)
    assert.ok(existsSync(join(rootDir, entry.types)), `missing ${entry.types}`)
  }
  // The whitelist stays tight: no stale entry that Studio no longer imports.
  for (const key of internalKeys) {
    assert.ok(INTERNAL_BRIDGE.includes(key), `stale Studio bridge export (not imported by Studio): ${key}`)
  }
})

test('unlisted core internals are not importable through the package exports', async () => {
  for (const specifier of [
    '@yuhangwu97/dsh-app-sdk/internal/runtime/runner.js',
    '@yuhangwu97/dsh-app-sdk/internal/index.js',
  ]) {
    await assert.rejects(import(specifier), (error) => error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED')
  }
})

test('the internal bridge and package.json stay reachable for the Studio sibling package', async () => {
  const internal = await import('@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js')
  const contracts = await import('@yuhangwu97/dsh-app-sdk/contracts')
  assert.equal(internal.AppError, contracts.AppError)
  assert.equal(internal.DshError, contracts.DshError)
  const meta = await import('@yuhangwu97/dsh-app-sdk/package.json', { with: { type: 'json' } })
  assert.equal(meta.default.name, '@yuhangwu97/dsh-app-sdk')
  const studioPkg = JSON.parse(readFileSync(new URL('../studio/package.json', import.meta.url), 'utf8'))
  assert.equal(studioPkg.name, STUDIO)
  assert.equal(studioPkg.version, pkg.version)
  assert.equal(studioPkg.dependencies['@yuhangwu97/dsh-app-sdk'], pkg.version)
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
    [tooling, 'callPluginTool'],
    [tooling, 'createPilotTool'],
    [tooling, 'migrateCommand'],
  ]
  for (const [mod, name] of moved) {
    assert.notEqual(mod[name], undefined, `${name} must stay exposed on its subpath`)
    assert.equal(name in root, false, `root must not export ${name}`)
  }
  assert.equal(knowledge.postgresKnowledge, postgres.postgresKnowledge)
  assert.equal(typeof testing.scripted, 'function')
  assert.equal(typeof testing.frames, 'function')
  assert.equal(typeof native.DeepSeekHarness, 'function')

  // Studio symbols moved to @yuhangwu97/dsh-app-studio: present there, gone from core /tooling.
  const studio = await import(STUDIO)
  const { MOVED_RUNTIME_EXPORTS } = await import('./public-api.snapshot.mjs')
  const studioMoved = Object.entries(MOVED_RUNTIME_EXPORTS)
    .filter(([, target]) => target === STUDIO)
    .map(([name]) => name)
  assert.equal(studioMoved.length, 52)
  for (const name of studioMoved) {
    assert.notEqual(studio[name], undefined, `${STUDIO} must export ${name}`)
    assert.equal(name in tooling, false, `core /tooling must not export Studio symbol ${name}`)
    assert.equal(name in root, false, `root must not export Studio symbol ${name}`)
  }
  for (const name of [
    'createEnterpriseConsole', 'createConsoleHandler', 'createMultiTenantConsoleHandler',
    'createPublishedAppHandler', 'startConsoleDemo', 'createModelGateway', 'verifyEnterprise',
    'verifyProduction', 'designConnector', 'parseStudioKnowledgeSettings',
    'createSupplierStatement', 'isSupplierStatement',
  ]) {
    assert.notEqual(studio[name], undefined, `${STUDIO} must export ${name}`)
    assert.equal(name in tooling, false, `core /tooling must not export Studio symbol ${name}`)
  }
  const studioPkg = JSON.parse(readFileSync(new URL('../studio/package.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(studioPkg.exports), ['.', './package.json'])
  assert.equal(typeof studioPkg.dependencies['@yuhangwu97/dsh-app-sdk'], 'string')
  assert.equal(studioPkg.dependencies['@yuhangwu97/dsh-app-sdk'], pkg.version)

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
