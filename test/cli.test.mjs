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
