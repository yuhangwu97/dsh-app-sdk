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
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const repoRoot = new URL('..', import.meta.url)

function distFileFor(subpath) {
  const entry = pkg.exports['./' + subpath]
  assert.ok(entry, `package.json exports is missing ./${subpath}`)
  return entry.import.replace(/^\.\//, '')
}

function importSubpath(specifier) {
  const subpath = specifier.slice(PACKAGE.length + 1)
  return import(new URL(distFileFor(subpath), repoRoot).href)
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

test('every moved runtime value is exposed by its target subpath and every moved type is declared', async () => {
  const dtsCache = new Map()
  const dtsFor = (subpath) => {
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
  const modules = new Map()
  for (const specifier of targets) {
    const subpath = specifier.slice(PACKAGE.length + 1)
    modules.set(subpath, await importSubpath(specifier))
  }
  for (const [name, specifier] of Object.entries(MOVED_RUNTIME_EXPORTS)) {
    const subpath = specifier.slice(PACKAGE.length + 1)
    const module = modules.get(subpath)
    assert.ok(name in module, `./${subpath} is missing runtime export ${name}`)
    assert.notEqual(module[name], undefined, `./${subpath} export ${name} is undefined`)
  }
  for (const [name, specifier] of Object.entries(MOVED_TYPE_EXPORTS)) {
    const subpath = specifier.slice(PACKAGE.length + 1)
    const declared = dtsFor(subpath)
    assert.ok(
      declared.types.has(name) || declared.values.has(name),
      `./${subpath} declarations are missing type ${name}`,
    )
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
