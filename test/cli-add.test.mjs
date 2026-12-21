import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const cli = resolve('dist/cli.js')
function run(args, code = 0) {
  const proc = spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd: resolve('.'),
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(proc.status, code, proc.stderr)
  const data = JSON.parse(code ? proc.stderr : proc.stdout)
  assert.equal(data.ok, code === 0)
  return data
}

test('add plugin previews a pinned community plugin without executing code', () => {
  const data = run(['add', 'plugin', 'dsh-calc-tool@0.1.0', '--dry-run'])
  assert.equal(data.dryRun, true)
  assert.equal(data.selector, 'dsh-calc-tool@0.1.0')
  assert.equal(data.manifest, 'plugins.json')
  assert.equal(data.executesPlugin, false)
})

test('add plugin refuses to run untrusted third-party code', () => {
  const data = run(['add', 'plugin', 'dsh-calc-tool@0.1.0'], 1)
  assert.equal(data.code, 'DENIED')
})

test('add plugin requires exactly one selector', () => {
  const data = run(['add', 'plugin'], 1)
  assert.equal(data.code, 'INVALID_INPUT')
})
