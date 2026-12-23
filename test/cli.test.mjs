import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const cli = resolve('dist/cli.js')
function run(cwd, args, code = 0) {
  const proc = spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(proc.status, code, proc.stderr)
  const data = JSON.parse(code ? proc.stderr : proc.stdout)
  assert.equal(data.ok, code === 0)
  return data
}

test('doctor boots the matching runtime without credentials', () => {
  const info = run('.', ['doctor'])
  assert.equal(info.client, info.runtime)
  assert.equal(info.profile, 'sdk-minimal')
  assert.deepEqual(info.tools, [])
  assert.equal(info.nodeMinimum, '>=22')
  assert.equal(info.dshNodeMinimum, '^24.22.3 || >=26.13.1')
  assert.equal(info.nodeSupportsDsh, true)
  assert.equal(info.dshInstalled, true)
  assert.equal('warnings' in info, false)
})

test('doctor warns on Node 22 while reporting host/no-DSH support', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'doctor-node22-'))
  try {
    const preload = join(dir, 'node-version.mjs')
    await writeFile(preload, "Object.defineProperty(process, 'version', { value: 'v22.22.1' })\n")
    const proc = spawnSync(process.execPath, ['--import', preload, cli, 'doctor', '--json'], {
      cwd: '.',
      encoding: 'utf8',
      timeout: 30000,
    })
    assert.equal(proc.status, 0, proc.stderr)
    const info = JSON.parse(proc.stdout)
    assert.equal(info.ok, true)
    assert.equal(info.node, 'v22.22.1')
    assert.equal(info.nodeMinimum, '>=22')
    assert.equal(info.dshNodeMinimum, '^24.22.3 || >=26.13.1')
    assert.equal(info.nodeSupportsDsh, false)
    assert.equal(info.client, info.runtime)
    assert.equal(info.profile, 'sdk-minimal')
    assert.ok(Array.isArray(info.warnings))
    assert.match(info.warnings.join(' '), /host\/no-DSH mode/)
    assert.match(info.warnings.join(' '), />=26\.13\.1/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('doctor works without the optional DSH packages and points to host mode', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'doctor-no-dsh-'))
  try {
    const preload = join(dir, 'block-dsh.cjs')
    await writeFile(
      preload,
      [
        "const Module = require('node:module')",
        'const original = Module._resolveFilename',
        'Module._resolveFilename = function (request, ...args) {',
        "  if (typeof request === 'string' && request.startsWith('@deepseek-ai/')) {",
        "    const error = new Error('Cannot find module ' + request)",
        "    error.code = 'MODULE_NOT_FOUND'",
        '    throw error',
        '  }',
        '  return original.call(this, request, ...args)',
        '}',
        '',
      ].join('\n'),
    )
    const proc = spawnSync(process.execPath, ['--import', preload, cli, 'doctor', '--json'], {
      cwd: '.',
      encoding: 'utf8',
      timeout: 30000,
    })
    assert.equal(proc.status, 0, proc.stderr)
    const info = JSON.parse(proc.stdout)
    assert.equal(info.ok, true)
    assert.equal(info.client, null)
    assert.equal(info.runtime, null)
    assert.equal(info.nodeMinimum, '>=22')
    assert.equal(info.dshNodeMinimum, '^24.22.3 || >=26.13.1')
    assert.equal(info.dshInstalled, false)
    assert.equal(info.profile, 'host')
    assert.deepEqual(info.tools, [])
    assert.ok(Array.isArray(info.warnings))
    assert.match(info.warnings.join(' '), /optional DSH packages/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('init never overwrites a user file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'init-sdk-'))
  try {
    const { created } = run(dir, ['init'])
    await writeFile(join(dir, created), 'keep')
    assert.equal(run(dir, ['init'], 1).code, 'EEXIST')
    assert.equal(await readFile(join(dir, created), 'utf8'), 'keep')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('plugin compatibility report checks behavior as well as versions', async () => {
  const dir = await mkdtemp(resolve('.sdk-cli-'))
  try {
    const file = join(dir, 'plugins.json')
    const entries = JSON.parse(await readFile('examples/plugins.json', 'utf8'))
    const args = ['plugins', 'verify', file]
    await writeFile(file, JSON.stringify(entries))
    const { checks } = run('.', args)
    assert.equal(checks[0].verifiedTool, 'evaluate_expression')
    assert.equal(checks[1].contextChecked, true)
    entries[0].probe.expectedText = 'incorrect'
    await writeFile(file, JSON.stringify(entries))
    assert.equal(run('.', args, 1).code, 'MISSING_RECEIPT')
    entries[0].version = '0.0.0'
    await writeFile(file, JSON.stringify(entries))
    assert.equal(run('.', args, 1).code, 'PLUGIN_CAPABILITY_MISSING')
    await writeFile(file, '[{"package":"../unsafe"}]')
    assert.equal(run('.', args, 1).code, 'INVALID_MANIFEST')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function withReport(check) {
  const dir = await mkdtemp(resolve('.sdk-cli-'))
  try {
    const file = join(dir, 'plugins.json')
    const samples = JSON.parse(await readFile('examples/plugins.json', 'utf8'))
    await check(samples, async (entries, code = 0, format = '--json') => {
      await writeFile(file, JSON.stringify(entries))
      const proc = spawnSync(process.execPath, [cli, 'plugins', 'report', file, format], {
        encoding: 'utf8',
        timeout: 45000,
      })
      assert.equal(proc.status, code, proc.stderr)
      assert.doesNotMatch(proc.stdout + proc.stderr, /REPORT_CANARY|\.sdk-cli-/)
      return format === '--json' ? JSON.parse(proc.stdout) : proc.stdout
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('report verifies each plugin and its probes, then checks the full composition', async () => {
  await withReport(async ([calc, clock], report) => {
    const result = await report([calc, clock])
    assert.equal(result.ok, true)
    assert.equal(result.schemaVersion, 1)
    assert.deepEqual(
      result.plugins.map((p) => p.code),
      ['PASS', 'PASS'],
    )
    assert.deepEqual(result.plugins[0].verifiedTools, ['evaluate_expression'])
    assert.equal(result.plugins[1].contextChecks, 1)
    assert.deepEqual(result.combined.verifiedTools, ['evaluate_expression'])
    assert.equal(result.combined.contextChecks, 1)
  })
})

test('report retains successful rows after a failed probe without echoing its input or output', async () => {
  await withReport(async ([calc, clock], report) => {
    calc.probe.expectedText = 'REPORT_CANARY'
    const result = await report([calc, clock], 1)
    assert.equal(result.ok, false)
    assert.deepEqual(
      result.plugins.map((p) => p.code),
      ['MISSING_RECEIPT', 'PASS'],
    )
    assert.equal(result.combined.code, 'MISSING_RECEIPT')
  })
})

test('report flags a combination-only tool name conflict', async () => {
  await withReport(async ([calc], report) => {
    const result = await report([calc, { ...calc, id: 'second' }], 1)
    assert.deepEqual(
      result.plugins.map((p) => p.code),
      ['PASS', 'PASS'],
    )
    assert.equal(result.combined.code, 'INVALID_INPUT')
    assert.equal(result.ok, false)
  })
})

test('markdown skips a malformed combination without suppressing valid rows', async () => {
  await withReport(async ([, clock], report) => {
    const body = await report([{ config: 'REPORT_CANARY' }, clock], 1, '--markdown')
    assert.match(body, /Invalid entry \| INVALID_MANIFEST/)
    assert.match(body, /dsh-message-datetime@0\.1\.3 \| PASS/)
    assert.match(body, /Standalone passes 1\/2 · Combined check SKIPPED_INVALID_MANIFEST/)
  })
})
