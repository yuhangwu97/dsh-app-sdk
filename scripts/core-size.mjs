#!/usr/bin/env node
/**
 * Core install-size audit for @yuhangwu97/dsh-app-sdk. Offline by default.
 *
 * - Reads root package.json dependencies/devDependencies and the DSH runtime and
 *   guardrails package manifests.
 * - Prints the reviewed budgets and the recorded install-size baseline.
 * - `--measure <node_modules dir>` measures an existing install tree without
 *   network access (bytes, packages, top-level size) so a release check can compare
 *   a real install against the budget.
 *
 * Measurement method: `npm install --ignore-scripts --no-audit --no-fund` in an
 * empty directory, then recursive byte size (equivalent to `du -sb`, MiB = 1024^2)
 * and package count at node_modules/{pkg,@scope/pkg}. Recorded baseline used
 * macOS `du -sk` (1024-byte blocks, MiB = 1024^2) on 2026-12-24.
 *
 * Usage: node scripts/core-size.mjs [--json] [--measure <node_modules>] [--help]
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Reviewed install-size budgets (MiB, includes the installed package itself). */
export const CORE_SIZE_BUDGET = Object.freeze({
  coreOnlyMiB: 30,
  dshModeMiB: 750,
})

/** Recorded baseline measurements (2026-12-24, Node 24.24.0, npm 11.21.3, macOS arm64). */
export const CORE_SIZE_BASELINE = Object.freeze({
  measuredAt: '2026-12-24',
  coreOnlyMiB: 29.4,
  coreOnlyPackages: 30,
  canaryOnlyPackages: 0,
  coreOnlySelfMiB: 4.04,
  coreOnlyDependenciesMiB: 25.36,
  dshModeMiB: 748.5,
  dshModePackages: 670,
  dshModeDshDirectories: 390,
  mcpClientAloneMiB: 17.0,
  mcpClientAlonePackages: 13,
  mcpClientExclusiveMiB: 8.5,
  cutMcpTarAjvYamlMiB: 13.05,
  cutMcpTarAjvYamlPackages: 6,
  coreOnlyBudgetMet: true,
})

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (rootDir, file) => JSON.parse(readFileSync(join(rootDir, file), 'utf8'))

function manifest(rootDir, file) {
  const path = join(rootDir, file)
  return existsSync(path) ? readJson(rootDir, file) : null
}

/** Structural facts used by the guard tests and the report. */
export function coreSizeReport(rootDir = root) {
  const core = readJson(rootDir, 'package.json')
  const runtime = manifest(rootDir, 'dsh-runtime/package.json')
  const guardrails = manifest(rootDir, 'guardrails/package.json')
  const dependencies = Object.keys(core.dependencies ?? {}).sort()
  const optional = Object.keys(core.optionalDependencies ?? {}).sort()
  const dev = Object.keys(core.devDependencies ?? {}).sort()
  const runtimeDependencies = Object.keys(runtime?.dependencies ?? {}).sort()
  const guardrailDependencies = Object.keys(guardrails?.dependencies ?? {}).sort()
  const dsh = name => name.startsWith('@deepseek-ai/')
  return {
    package: { name: core.name, version: core.version },
    dependencies,
    optionalDependencies: optional,
    dshInDependencies: dependencies.filter(dsh),
    dshInOptionalDependencies: optional.filter(dsh),
    dshInDevDependencies: dev.filter(dsh),
    runtime: runtime
      ? {
          name: runtime.name,
          version: runtime.version,
          dependencies: runtimeDependencies,
          dshDependencies: runtimeDependencies.filter(dsh),
        }
      : null,
    guardrails: guardrails
      ? { name: guardrails.name, dependencies: guardrailDependencies }
      : null,
    budgets: CORE_SIZE_BUDGET,
    baseline: CORE_SIZE_BASELINE,
    checks: {
      coreHasNoDshRuntimeDependency: dependencies.filter(dsh).length === 0,
      coreHasNoOptionalDshDependency: optional.filter(dsh).length === 0,
      dshPinnedInDevDependencies: dev.filter(dsh).length > 0,
      dshPinnedInRuntimePackage: runtimeDependencies.filter(dsh).length > 0,
      coreOnlyBudgetMet: CORE_SIZE_BASELINE.coreOnlyMiB <= CORE_SIZE_BUDGET.coreOnlyMiB,
      dshModeBudgetMet: CORE_SIZE_BASELINE.dshModeMiB <= CORE_SIZE_BUDGET.dshModeMiB,
    },
  }
}

/** Count installed packages at node_modules/<pkg> and node_modules/@scope/<pkg>. */
export function installedPackages(nodeModules) {
  let count = 0
  for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const path = join(nodeModules, entry.name)
    if (entry.name.startsWith('@')) {
      for (const child of readdirSync(path, { withFileTypes: true }))
        if (child.isDirectory() && existsSync(join(path, child.name, 'package.json'))) count++
    } else if (existsSync(join(path, 'package.json'))) count++
  }
  return count
}

/**
 * Measure one installed node_modules tree offline. Uses `du -sk` when available
 * (matches the recorded baseline method) and falls back to a recursive byte walk.
 */
export function measureInstall(nodeModules, { du = 'du' } = {}) {
  const dir = resolve(nodeModules)
  if (!existsSync(dir)) throw new Error('node_modules directory not found: ' + dir)
  let kib
  try {
    const output = execFileSync(du, ['-sk', dir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    kib = Number(output.trim().split(/\s+/)[0])
  } catch {
    kib = Math.ceil(walkBytes(dir) / 1024)
  }
  if (!Number.isFinite(kib) || kib <= 0) throw new Error('Could not measure ' + dir)
  const packages = installedPackages(dir)
  return {
    directory: dir,
    mib: Number((kib * 1024 / (1024 * 1024)).toFixed(2)),
    kib,
    packages,
    dshDirectories: existsSync(join(dir, '@deepseek-ai')) ? readdirSync(join(dir, '@deepseek-ai')).length : 0,
  }
}

function walkBytes(dir) {
  let bytes = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) bytes += walkBytes(path)
    else if (entry.isFile()) bytes += statSync(path).size
  }
  return bytes
}

function usage() {
  return `Usage: node scripts/core-size.mjs [--json] [--measure <node_modules>]

Budgets: core-only <= ${CORE_SIZE_BUDGET.coreOnlyMiB} MiB, DSH mode <= ${CORE_SIZE_BUDGET.dshModeMiB} MiB.
Reported baseline (2026-12-24): core-only ${CORE_SIZE_BASELINE.coreOnlyMiB} MiB/${CORE_SIZE_BASELINE.coreOnlyPackages} packages,
core+runtime-dsh ${CORE_SIZE_BASELINE.dshModeMiB} MiB/${CORE_SIZE_BASELINE.dshModePackages} packages.
--measure adds the measured size/count of an existing node_modules directory (offline).
See docs/size-budget.md for the decision and cut analysis.`
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage())
    return
  }
  const report = coreSizeReport(root)
  const index = args.indexOf('--measure')
  if (index !== -1) {
    const dir = args[index + 1]
    if (!dir) {
      console.error('--measure requires a node_modules directory')
      process.exitCode = 2
      return
    }
    report.measured = measureInstall(dir)
    report.checks.measuredCoreOnlyBudgetMet = report.measured.mib <= CORE_SIZE_BUDGET.coreOnlyMiB
  }
  console.log(JSON.stringify(report, null, args.includes('--json') ? 0 : 2))
  if (!Object.values(report.checks).every(Boolean)) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
