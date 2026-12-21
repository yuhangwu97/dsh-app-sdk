#!/usr/bin/env node
/**
 * Public surface audit for @yuhangwu97/dsh-app-sdk.
 *
 * Zero external dependencies — pure Node.js >= 24 ESM.
 *
 * Measures and gates the published surface:
 *   - root entrypoint export count (must match test/public-api.snapshot.mjs)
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
import { fileURLToPath } from 'node:url'
import {
  MOVED_POSTGRES_EXPORTS,
  MOVED_TOOLING_EXPORTS,
  ROOT_EXPORTS,
} from '../test/public-api.snapshot.mjs'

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
        `root export drift: expected ${ROOT_EXPORTS.length} exports from test/public-api.snapshot.mjs, got ${liveNames.length}` +
          (missing.length ? `; missing: ${missing.join(', ')}` : '') +
          (unexpected.length ? `; unexpected: ${unexpected.join(', ')}` : ''),
      )
    }
    for (const name of [...MOVED_TOOLING_EXPORTS, ...MOVED_POSTGRES_EXPORTS]) {
      if (name in root) fail(`root entrypoint must not export moved symbol ${name}`)
    }

    // 3. Moved symbols remain reachable through their subpaths.
    try {
      const [tooling, postgres] = await Promise.all([
        import(new URL('../dist/tooling/index.js', import.meta.url).href),
        import(new URL('../dist/knowledge/adapters/postgres.js', import.meta.url).href),
      ])
      for (const name of MOVED_TOOLING_EXPORTS) {
        if (!(name in tooling) || tooling[name] === undefined) {
          fail(`dist/tooling/index.js is missing moved symbol ${name}`)
        }
      }
      for (const name of MOVED_POSTGRES_EXPORTS) {
        if (!(name in postgres) || postgres[name] === undefined) {
          fail(`dist/knowledge/adapters/postgres.js is missing moved symbol ${name}`)
        }
      }
    } catch (err) {
      fail(`failed to import moved-symbol subpaths: ${err?.message ?? err}`)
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
