import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  CORE_SIZE_BASELINE,
  CORE_SIZE_BUDGET,
  coreSizeReport,
  measureInstall,
} from '../scripts/core-size.mjs'

const root = resolve('.')

test('core dependencies exclude DSH runtime packages; DSH stays dev-only and in the runtime package', async () => {
  const report = coreSizeReport(root)
  assert.equal(report.package.name, '@yuhangwu97/dsh-app-sdk')
  assert.deepEqual(report.dshInDependencies, [])
  assert.deepEqual(report.dshInOptionalDependencies, [])
  assert.equal(report.dependencies.length, 10)
  assert.deepEqual(report.dependencies, [
    '@modelcontextprotocol/client', 'ajv', 'ajv-formats', 'jose', 'oauth4webapi',
    'resolve.exports', 'semver', 'tar', 'yaml', 'zod',
  ])
  assert.equal(report.dshInDevDependencies.length, 8)
  assert.equal(report.runtime.name, '@yuhangwu97/dsh-app-runtime-dsh')
  assert.equal(report.runtime.version, '0.15.0-dev.1')
  assert.equal(report.runtime.dshDependencies.length, 8)
  assert.deepEqual(report.runtime.dshDependencies, report.dshInDevDependencies)
  assert.deepEqual(report.guardrails.dependencies, ['@modelcontextprotocol/client'])
  for (const [name, value] of Object.entries(report.checks))
    assert.equal(value, true, name)
})

test('the reviewed budget and recorded baseline are internally consistent and match docs/size-budget.md', async () => {
  assert.equal(CORE_SIZE_BUDGET.coreOnlyMiB, 30)
  assert.equal(CORE_SIZE_BUDGET.dshModeMiB, 750)
  assert.ok(CORE_SIZE_BASELINE.coreOnlyMiB <= CORE_SIZE_BUDGET.coreOnlyMiB)
  assert.ok(CORE_SIZE_BASELINE.dshModeMiB <= CORE_SIZE_BUDGET.dshModeMiB)
  assert.ok(CORE_SIZE_BASELINE.cutMcpTarAjvYamlMiB < CORE_SIZE_BUDGET.coreOnlyMiB)
  const docs = await readFile(join(root, 'docs/size-budget.md'), 'utf8')
  for (const value of [
    CORE_SIZE_BASELINE.coreOnlyMiB,
    CORE_SIZE_BASELINE.dshModeMiB,
    CORE_SIZE_BASELINE.dshModePackages,
    CORE_SIZE_BASELINE.mcpClientAloneMiB,
    CORE_SIZE_BASELINE.mcpClientExclusiveMiB,
    CORE_SIZE_BASELINE.cutMcpTarAjvYamlMiB,
    CORE_SIZE_BASELINE.cutMcpTarAjvYamlPackages,
  ]) assert.ok(docs.includes(String(value)), 'doc is missing ' + value)
  assert.match(docs, /≤ 30 MiB/)
  assert.match(docs, /≤ 750 MiB/)
  assert.match(docs, /< 15 MiB/)
  assert.match(docs, /@yuhangwu97\/dsh-app-runtime-dsh/)
  assert.match(docs, /@yuhangwu97\/dsh-app-mcp/)
  assert.match(docs, /zod/)
})

test('the offline CLI reports the same facts and an existing install can be measured', async () => {
  const output = JSON.parse(execFileSync(process.execPath, ['scripts/core-size.mjs', '--json'], {
    cwd: root, encoding: 'utf8',
  }))
  assert.equal(output.checks.coreHasNoDshRuntimeDependency, true)
  assert.equal(output.checks.coreOnlyBudgetMet, true)
  assert.equal(output.budgets.coreOnlyMiB, 30)
  assert.equal(output.budgets.dshModeMiB, 750)

  const dir = await mkdtemp(join(tmpdir(), 'core-size-'))
  try {
    const modules = join(dir, 'node_modules')
    await mkdir(join(modules, 'demo'), { recursive: true })
    await writeFile(join(modules, 'demo', 'package.json'), '{"name":"demo","version":"1.0.0"}\n')
    await writeFile(join(modules, 'demo', 'payload.bin'), Buffer.alloc(1024 * 1024))
    const measured = measureInstall(modules)
    assert.equal(measured.packages, 1)
    assert.ok(measured.mib >= 1, 'measured MiB should include the payload')
    const cli = JSON.parse(execFileSync(process.execPath, [
      'scripts/core-size.mjs', '--measure', modules, '--json',
    ], { cwd: root, encoding: 'utf8' }))
    assert.equal(cli.measured.packages, 1)
    assert.equal(cli.checks.measuredCoreOnlyBudgetMet, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
