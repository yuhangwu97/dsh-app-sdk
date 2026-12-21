#!/usr/bin/env node
/**
 * Public surface audit for @yuhangwu97/dsh-app-sdk.
 *
 * Zero external dependencies — pure Node.js >= 24 ESM.
 *
 * Measures and gates the published surface:
 *   - root entrypoint export count and curated types (must match test/public-api.snapshot.mjs)
 *   - every moved runtime value / type is absent from root and reachable on its subpath
 *   - subpath count declared in package.json `exports`
 *   - npm pack (`--dry-run --json --ignore-scripts`) file count and packed size
 *   - root entrypoint import time in milliseconds
 *
 * Prints a JSON summary on stdout. Diagnostics go to stderr and the process
 * exits non-zero when the surface drifts or any measurement fails.
 *
 * Usage:
 *   node scripts/audit-surface.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  MOVED_RUNTIME_EXPORTS,
  MOVED_TYPE_EXPORTS,
  ROOT_EXPORTS,
  ROOT_TYPE_EXPORTS,
} from '../test/public-api.snapshot.mjs'
import { collectDtsExports } from '../test/dts-exports.mjs'

const PACKAGE = '@yuhangwu97/dsh-app-sdk'
const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')
const errors = []

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
const subpaths = Object.keys(pkg.exports ?? {})
const summary = {
  ok: false,
  rootExports: 0,
  subpaths: subpaths.length,
  packFiles: 0,
  packedSize: 0,
  unpackedSize: 0,
  importMs: 0,
}

function fail(message) {
  errors.push(message)
}

function subpathEntry(specifier, field) {
  const sub = specifier.slice(PACKAGE.length + 1)
  const entry = pkg.exports?.['./' + sub]
  if (!entry?.[field]) {
    fail(`package.json exports is missing ${specifier} ${field}`)
    return null
  }
  return path.join(repoRoot, entry[field].replace(/^\.\//, ''))
}

const distIndex = path.join(repoRoot, 'dist', 'index.js')
if (!fs.existsSync(distIndex)) {
  fail(`missing ${path.relative(repoRoot, distIndex)} — run "npm run build:core" first`)
} else {
  // 1. Root import time and live export names (imported before any subpath).
  const started = performance.now()
  let root
  try {
    root = await import(new URL('../dist/index.js', import.meta.url).href)
  } catch (err) {
    fail(`failed to import dist/index.js: ${err?.message ?? err}`)
  }
  summary.importMs = Number((performance.now() - started).toFixed(2))
  if (root) {
    const liveNames = Object.keys(root).sort()
    summary.rootExports = liveNames.length
    if (JSON.stringify(liveNames) !== JSON.stringify(ROOT_EXPORTS)) {
      const missing = ROOT_EXPORTS.filter((name) => !liveNames.includes(name))
      const unexpected = liveNames.filter((name) => !ROOT_EXPORTS.includes(name))
      fail(
        `root export drift: expected ${ROOT_EXPORTS.length} runtime exports from test/public-api.snapshot.mjs, got ${liveNames.length}` +
          (missing.length ? `; missing: ${missing.join(', ')}` : '') +
          (unexpected.length ? `; unexpected: ${unexpected.join(', ')}` : ''),
      )
    }

    // Root declarations must match the snapshot too (values + curated types, no moved names).
    try {
      const declarations = collectDtsExports(path.join(repoRoot, 'dist', 'index.d.ts'))
      const declaredValues = [...declarations.values].sort()
      if (JSON.stringify(declaredValues) !== JSON.stringify(ROOT_EXPORTS)) {
        const missing = ROOT_EXPORTS.filter((name) => !declarations.values.has(name))
        const unexpected = declaredValues.filter((name) => !ROOT_EXPORTS.includes(name))
        fail(
          `dist/index.d.ts value export drift: expected ${ROOT_EXPORTS.length}, got ${declaredValues.length}` +
            (missing.length ? `; missing: ${missing.join(', ')}` : '') +
            (unexpected.length ? `; unexpected: ${unexpected.join(', ')}` : ''),
        )
      }
      for (const type of ROOT_TYPE_EXPORTS) {
        if (!declarations.types.has(type) && !declarations.values.has(type)) {
          fail(`dist/index.d.ts is missing root type export ${type}`)
        }
      }
      for (const name of [...Object.keys(MOVED_RUNTIME_EXPORTS), ...Object.keys(MOVED_TYPE_EXPORTS)]) {
        if (declarations.values.has(name) || declarations.types.has(name)) {
          fail(`dist/index.d.ts must not export moved symbol ${name}`)
        }
        if (name in root) fail(`root entrypoint must not export moved symbol ${name}`)
      }
    } catch (err) {
      fail(`failed to inspect dist/index.d.ts: ${err?.message ?? err}`)
    }

    // 3. Moved runtime values and types remain reachable through their subpaths.
    const runtimeBySubpath = new Map()
    for (const [name, specifier] of Object.entries(MOVED_RUNTIME_EXPORTS)) {
      const subpath = specifier.slice(PACKAGE.length + 1)
      if (!runtimeBySubpath.has(subpath)) runtimeBySubpath.set(subpath, [])
      runtimeBySubpath.get(subpath).push(name)
    }
    for (const [subpath, names] of runtimeBySubpath) {
      const file = subpathEntry(PACKAGE + '/' + subpath, 'import')
      if (!file) continue
      try {
        const mod = await import(pathToFileURL(file).href)
        for (const name of names) {
          if (!(name in mod) || mod[name] === undefined) {
            fail(`./${subpath} is missing moved runtime export ${name}`)
          }
        }
      } catch (err) {
        fail(`failed to import ./${subpath}: ${err?.message ?? err}`)
      }
    }
    const typeBySubpath = new Map()
    for (const [name, specifier] of Object.entries(MOVED_TYPE_EXPORTS)) {
      const subpath = specifier.slice(PACKAGE.length + 1)
      if (!typeBySubpath.has(subpath)) typeBySubpath.set(subpath, [])
      typeBySubpath.get(subpath).push(name)
    }
    for (const [subpath, names] of typeBySubpath) {
      const file = subpathEntry(PACKAGE + '/' + subpath, 'types')
      if (!file) continue
      try {
        const declared = collectDtsExports(file)
        for (const name of names) {
          if (!declared.types.has(name) && !declared.values.has(name)) {
            fail(`./${subpath} declarations are missing moved type ${name}`)
          }
        }
      } catch (err) {
        fail(`failed to inspect ./${subpath} declarations: ${err?.message ?? err}`)
      }
    }
  }
}

// 2. npm pack surface (packed from the current dist; scripts/build already ran).
function resolveNpm() {
  const execPath = process.env.npm_execpath
  if (execPath) {
    if (execPath.endsWith('.js') || execPath.endsWith('.cjs')) {
      return { command: process.execPath, args: [execPath] }
    }
    return { command: execPath, args: [] }
  }
  return { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', args: [] }
}

const npm = resolveNpm()
const packed = spawnSync(
  npm.command,
  [...npm.args, 'pack', '--dry-run', '--json', '--ignore-scripts'],
  {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  },
)
if (packed.error) {
  fail(`npm pack failed to start: ${packed.error.message}`)
} else if (packed.status !== 0) {
  fail(`npm pack exited with status ${packed.status}: ${(packed.stderr ?? '').trim()}`)
} else {
  try {
    const raw = packed.stdout ?? ''
    const start = raw.indexOf('[')
    const end = raw.lastIndexOf(']')
    const report = JSON.parse(raw.slice(start, end + 1))[0]
    summary.packFiles = Number(report.entryCount ?? report.files?.length ?? 0)
    summary.packedSize = Number(report.size ?? 0)
    summary.unpackedSize = Number(report.unpackedSize ?? 0)
    if (!Number.isInteger(summary.packFiles) || summary.packFiles <= 0) {
      fail(`npm pack reported an invalid file count: ${report.entryCount}`)
    }
    const packedPaths = new Set((report.files ?? []).map((file) => file.path))
    for (const required of [
      'dist/index.js',
      'dist/index.d.ts',
      'dist/tooling/index.js',
      'dist/tooling/migrate.js',
      'dist/tooling/migrate-map.js',
      'dist/knowledge/adapters/postgres.js',
      'package.json',
    ]) {
      if (!packedPaths.has(required)) fail(`npm pack is missing required file ${required}`)
    }
  } catch (err) {
    fail(`failed to parse npm pack --json output: ${err?.message ?? err}`)
  }
}

summary.ok = errors.length === 0
console.log(JSON.stringify(summary, null, 2))
if (errors.length > 0) {
  for (const error of errors) console.error(`surface audit error: ${error}`)
  process.exit(1)
}
