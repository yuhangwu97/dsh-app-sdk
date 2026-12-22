import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as root from '../dist/index.js'
import {
  ROOT_EXPORTS,
  ROOT_TYPE_EXPORTS,
  MOVED_RUNTIME_EXPORTS,
  MOVED_TYPE_EXPORTS,
} from './public-api.snapshot.mjs'
import {
  ROOT_RUNTIME_EXPORTS,
  ROOT_TYPE_EXPORTS as MAP_ROOT_TYPES,
  SYMBOL_SUBPATHS,
} from '../dist/tooling/migrate-map.js'
import { collectDtsExports } from './dts-exports.mjs'

const PACKAGE = '@yuhangwu97/dsh-app-sdk'
const STUDIO = '@yuhangwu97/dsh-app-studio'
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const repoRoot = new URL('..', import.meta.url)
const studioModule = await import(STUDIO)
const studioDts = collectDtsExports(fileURLToPath(new URL('../studio/dist/index.d.ts', import.meta.url)))

function distFileFor(subpath) {
  const entry = pkg.exports['./' + subpath]
  assert.ok(entry, `package.json exports is missing ./${subpath}`)
  return entry.import.replace(/^\.\//, '')
}

function importSubpath(specifier) {
  const subpath = specifier.slice(PACKAGE.length + 1)
  return import(new URL(distFileFor(subpath), repoRoot).href)
}

/** Targets are core subpaths of @yuhangwu97/dsh-app-sdk or the separate Studio package. */
function assertTarget(specifier) {
  assert.ok(
    specifier === STUDIO || specifier.startsWith(PACKAGE + '/'),
    `moved symbol target must be a core subpath or ${STUDIO}, got ${specifier}`,
  )
}

test('root entrypoint exposes exactly the 18-symbol canonical snapshot', () => {
  assert.equal(ROOT_EXPORTS.length, 18)
  assert.equal(new Set(ROOT_EXPORTS).size, ROOT_EXPORTS.length, 'snapshot has duplicates')
  assert.deepEqual([...ROOT_EXPORTS].sort(), ROOT_EXPORTS, 'snapshot must stay sorted')
  assert.deepEqual(Object.keys(root).sort(), ROOT_EXPORTS)
  assert.deepEqual([...ROOT_RUNTIME_EXPORTS].sort(), ROOT_EXPORTS)
})

test('root declarations export exactly the curated types and no moved symbols', () => {
  const declarations = collectDtsExports(fileURLToPath(new URL('../dist/index.d.ts', import.meta.url)))
  assert.deepEqual([...declarations.values].sort(), ROOT_EXPORTS)
  for (const type of ROOT_TYPE_EXPORTS) {
    assert.ok(
      declarations.types.has(type) || declarations.values.has(type),
      `dist/index.d.ts is missing root type ${type}`,
    )
  }
  assert.deepEqual([...ROOT_TYPE_EXPORTS].sort(), ROOT_TYPE_EXPORTS, 'root type snapshot must stay sorted')
  assert.deepEqual([...MAP_ROOT_TYPES].sort(), ROOT_TYPE_EXPORTS)
  for (const name of [...Object.keys(MOVED_RUNTIME_EXPORTS), ...Object.keys(MOVED_TYPE_EXPORTS)]) {
    assert.equal(name in root, false, `root entrypoint must not export moved symbol ${name}`)
    assert.equal(
      declarations.values.has(name) || declarations.types.has(name),
      false,
      `dist/index.d.ts must not export moved symbol ${name}`,
    )
  }
})

test('snapshot and migrate-map agree on every moved symbol', () => {
  assert.equal(Object.keys(MOVED_RUNTIME_EXPORTS).length, 154)
  assert.equal(Object.keys(MOVED_TYPE_EXPORTS).length, 222)
  assert.equal(Object.values(MOVED_RUNTIME_EXPORTS).filter(target => target === STUDIO).length, 52)
  assert.equal(Object.values(MOVED_TYPE_EXPORTS).filter(target => target === STUDIO).length, 68)
  assert.equal(
    Object.values(MOVED_RUNTIME_EXPORTS).filter(target => target === PACKAGE + '/tooling').length,
    18,
  )
  assert.equal(
    Object.values(MOVED_TYPE_EXPORTS).filter(target => target === PACKAGE + '/tooling').length,
    13,
  )
  const combined = { ...MOVED_RUNTIME_EXPORTS, ...MOVED_TYPE_EXPORTS }
  assert.deepEqual(
    Object.fromEntries(Object.entries(combined).sort(([a], [b]) => a.localeCompare(b))),
    Object.fromEntries(Object.entries(SYMBOL_SUBPATHS).sort(([a], [b]) => a.localeCompare(b))),
  )
  for (const name of [...Object.keys(MOVED_RUNTIME_EXPORTS), ...Object.keys(MOVED_TYPE_EXPORTS)]) {
    assert.equal(ROOT_EXPORTS.includes(name), false, `${name} must not be a root runtime export`)
    assert.equal(ROOT_TYPE_EXPORTS.includes(name), false, `${name} must not be a root type export`)
  }
})

test('every moved runtime value is exposed by its target and every moved type is declared', async () => {
  const dtsCache = new Map()
  const dtsFor = (specifier) => {
    if (specifier === STUDIO) return studioDts
    const subpath = specifier.slice(PACKAGE.length + 1)
    if (!dtsCache.has(subpath)) {
      dtsCache.set(
        subpath,
        collectDtsExports(fileURLToPath(new URL(pkg.exports['./' + subpath].types, repoRoot))),
      )
    }
    return dtsCache.get(subpath)
  }
  const targets = new Set([
    ...Object.values(MOVED_RUNTIME_EXPORTS),
    ...Object.values(MOVED_TYPE_EXPORTS),
  ])
  const modules = new Map([[STUDIO, studioModule]])
  for (const specifier of targets) {
    assertTarget(specifier)
    if (specifier === STUDIO) continue
    modules.set(specifier, await importSubpath(specifier))
  }
  for (const [name, specifier] of Object.entries(MOVED_RUNTIME_EXPORTS)) {
    const module = modules.get(specifier)
    const label = specifier === STUDIO ? STUDIO : './' + specifier.slice(PACKAGE.length + 1)
    assert.ok(name in module, `${label} is missing runtime export ${name}`)
    assert.notEqual(module[name], undefined, `${label} export ${name} is undefined`)
  }
  for (const [name, specifier] of Object.entries(MOVED_TYPE_EXPORTS)) {
    const declared = dtsFor(specifier)
    const label = specifier === STUDIO ? STUDIO : './' + specifier.slice(PACKAGE.length + 1)
    assert.ok(
      declared.types.has(name) || declared.values.has(name),
      `${label} declarations are missing type ${name}`,
    )
  }
})

test('Studio symbols live on @yuhangwu97/dsh-app-studio and are gone from core /tooling', async () => {
  const tooling = await importSubpath(PACKAGE + '/tooling')
  const toolingDts = collectDtsExports(fileURLToPath(new URL(pkg.exports['./tooling'].types, repoRoot)))
  const studioRuntime = Object.entries(MOVED_RUNTIME_EXPORTS).filter(([, target]) => target === STUDIO)
  const studioTypes = Object.entries(MOVED_TYPE_EXPORTS).filter(([, target]) => target === STUDIO)
  assert.equal(studioRuntime.length, 52)
  assert.equal(studioTypes.length, 68)
  for (const [name] of studioRuntime) {
    assert.ok(name in studioModule, `${STUDIO} is missing runtime export ${name}`)
    assert.equal(name in tooling, false, `core /tooling must not export Studio symbol ${name}`)
  }
  for (const [name] of studioTypes) {
    assert.ok(
      studioDts.types.has(name) || studioDts.values.has(name),
      `${STUDIO} declarations are missing type ${name}`,
    )
    assert.equal(
      toolingDts.values.has(name) || toolingDts.types.has(name),
      false,
      `core /tooling declarations must not export Studio type ${name}`,
    )
  }
  // Studio-only additions are present on the Studio package and absent from core tooling.
  for (const name of [
    'createEnterpriseConsole', 'createConsoleHandler', 'createMultiTenantConsoleHandler',
    'createPublishedAppHandler', 'startConsoleDemo', 'createModelGateway', 'createModelLedger',
    'createSupplierStatement', 'isSupplierStatement', 'designConnector', 'verifyEnterprise',
    'verifyProduction', 'checkKnowledgeReadiness', 'diagnoseExternalKnowledge', 'signStudioWebhook',
  ]) {
    assert.notEqual(studioModule[name], undefined, `${STUDIO} is missing ${name}`)
    assert.equal(name in tooling, false, `core /tooling must not export Studio symbol ${name}`)
  }
  // Core /tooling keeps the plugin catalog, pilots and CLI helpers.
  for (const name of [
    'searchPlugins', 'loadProfilePlugins', 'searchPluginMarket', 'callPluginTool',
    'describePluginTools', 'checkPluginBatch', 'searchCommunityPlugins', 'searchGithubPlugins',
    'installCommunityPlugin', 'restoreCommunityPlugins', 'searchPluginDirectory',
    'createPilotTool', 'enterprisePilots', 'verifyPilot', 'pilotFixture',
    'startAppDebugger', 'addSkillCommand', 'addMcpCommand', 'migrateCommand',
  ]) {
    assert.notEqual(tooling[name], undefined, `core /tooling is missing ${name}`)
  }
})

test('root entrypoint keeps core 1.0 symbols', () => {
  for (const name of [
    'AppError',
    'DshError',
    'askKnowledge',
    'createAgent',
    'createAgentTeam',
    'createApp',
    'createMemory',
    'DshError',
    'identity',
    'loadDshPlugin',
    'loadExtensions',
    'loadSkill',
    'markdownKnowledge',
    'mcpTool',
    'memoryCheckpointStore',
    'textKnowledge',
    'tool',
    'workflow',
    'z',
  ]) {
    assert.ok(name in root, `root entrypoint is missing ${name}`)
  }
})
