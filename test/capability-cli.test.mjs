import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = new URL('../dist/cli.js', import.meta.url).pathname
const repo = new URL('..', import.meta.url).pathname

function run(args, cwd = repo) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 60_000 })
  let output
  try {
    output = JSON.parse(result.stdout)
  } catch {
    output = undefined
  }
  let error
  try {
    error = JSON.parse(result.stderr.trim().split('\n').at(-1))
  } catch {
    error = undefined
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, output, error }
}

test('capabilities list/tools work in host mode without DSH plugins or a policy file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cap-cli-'))
  try {
    const list = run(['capabilities', 'list', '--json'], dir)
    assert.equal(list.status, 0, list.stderr)
    assert.equal(list.output.ok, true)
    assert.equal(list.output.tenant, 'local')
    assert.equal(list.output.capabilities.length, 2)
    const web = list.output.capabilities.find(capability => capability.id === 'web')
    assert.equal(web.source, 'native')
    assert.equal(web.health.state, 'ready')
    assert.deepEqual(web.tools.map(tool => tool.name).sort(), ['web_fetch', 'web_search'])
    assert.ok(web.tools.every(tool => tool.readOnly && tool.exposed && tool.allowed))
    // The native memory pack is discoverable in the CLI with an ephemeral in-memory store:
    // read tools are default-enabled; write tools are blocked without an approval reviewer.
    const memory = list.output.capabilities.find(capability => capability.id === 'memory')
    assert.equal(memory.source, 'native')
    assert.equal(memory.health.state, 'ready')
    assert.deepEqual(memory.tools.map(tool => tool.name).sort(), ['memory_recall', 'memory_search'])
    assert.ok(memory.tools.every(tool => tool.readOnly && tool.exposed && tool.allowed))
    assert.ok(memory.blocked.some(entry =>
      entry.name === 'memory_remember' && entry.reason === 'approval reviewer not configured'))
    assert.ok(memory.blocked.some(entry =>
      entry.name === 'memory_forget' && entry.reason === 'approval reviewer not configured'))
    const tools = run(['capabilities', 'tools', '--tenant', 'shop', '--json'], dir)
    assert.equal(tools.status, 0, tools.stderr)
    assert.equal(tools.output.tenant, 'shop')
    assert.deepEqual(
      tools.output.tools.map(tool => tool.name).sort(),
      ['memory_recall', 'memory_search', 'web_fetch', 'web_search'],
    )
    assert.equal(run(['capabilities', '--help']).output.ok, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('capabilities enable/disable write the local policy and enforce it for calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cap-cli-'))
  try {
    const policy = join(dir, 'dsh.capabilities.json')
    const enabled = run(['capabilities', 'enable', 'evaluate_expression', '--tenant', 'local', '--config', policy, '--json'], dir)
    assert.equal(enabled.status, 0, enabled.stderr)
    assert.equal(enabled.output.ok, true)
    assert.deepEqual(enabled.output.enabled, ['evaluate_expression'])
    assert.deepEqual(JSON.parse(await readFile(policy, 'utf8')).tenants.local.allow, ['evaluate_expression'])
    // The plugin fixture resolves from the repository manifest; the policy file stays outside it.
    const call = run(['capabilities', 'call', 'evaluate_expression', '{"expression":"17*23"}', '--tenant', 'local', '--config', policy, '--manifest', join(repo, 'examples/plugins.json'), '--read-only-plugins', 'calculator'], repo)
    assert.equal(call.status, 0, call.stderr)
    assert.equal(call.stdout.trim(), '17*23 = 391')
    const jsonCall = run(['capabilities', 'call', 'evaluate_expression', '{"expression":"2+2"}', '--tenant', 'local', '--config', policy, '--manifest', join(repo, 'examples/plugins.json'), '--read-only-plugins', 'calculator', '--json'], repo)
    assert.equal(jsonCall.status, 0, jsonCall.stderr)
    assert.deepEqual(jsonCall.output, { ok: true, tool: 'evaluate_expression', text: '2+2 = 4' })
    const denied = run(['capabilities', 'call', 'evaluate_expression', '{"expression":"2+2"}', '--tenant', 'other', '--config', policy, '--manifest', join(repo, 'examples/plugins.json'), '--read-only-plugins', 'calculator'], repo)
    assert.equal(denied.status, 1)
    assert.equal(denied.error.ok, false)
    assert.equal(denied.error.code, 'DENIED')
    const listed = run(['capabilities', 'tools', '--tenant', 'local', '--config', policy, '--manifest', join(repo, 'examples/plugins.json'), '--read-only-plugins', 'calculator', '--json'], repo)
    assert.equal(listed.status, 0, listed.stderr)
    const row = listed.output.tools.find(tool => tool.name === 'evaluate_expression')
    assert.equal(row.allowed, true)
    assert.equal(row.exposed, true)
    const disabled = run(['capabilities', 'disable', 'evaluate_expression', '--tenant', 'local', '--config', policy, '--json'], dir)
    assert.equal(disabled.status, 0, disabled.stderr)
    assert.deepEqual(disabled.output.disabled, ['evaluate_expression'])
    assert.deepEqual(JSON.parse(await readFile(policy, 'utf8')).tenants.local.deny, ['evaluate_expression'])
    const after = run(['capabilities', 'call', 'evaluate_expression', '{"expression":"2+2"}', '--tenant', 'local', '--config', policy, '--manifest', join(repo, 'examples/plugins.json'), '--read-only-plugins', 'calculator'], repo)
    assert.equal(after.status, 1)
    assert.equal(after.error.code, 'DENIED')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('capabilities call validates arguments, blocked URLs and missing tools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cap-cli-'))
  try {
    const blocked = run(['capabilities', 'call', 'web_fetch', '{"url":"http://127.0.0.1/"}'], dir)
    assert.equal(blocked.status, 1)
    assert.equal(blocked.error.code, 'DENIED')
    const invalid = run(['capabilities', 'call', 'web_fetch', '{"url":"ftp://example.com/"}'], dir)
    assert.equal(invalid.status, 1)
    assert.equal(invalid.error.code, 'DENIED')
    const missing = run(['capabilities', 'call', 'nope', '{}'], dir)
    assert.equal(missing.status, 1)
    assert.equal(missing.error.code, 'DENIED')
    const badJson = run(['capabilities', 'call', 'web_search', 'not-json'], dir)
    assert.equal(badJson.status, 1)
    assert.equal(badJson.error.code, 'INVALID_INPUT')
    const argsFile = join(dir, 'args.json')
    await writeFile(argsFile, '{"query":"x"}', { mode: 0o600 })
    const badUrl = run(['capabilities', 'call', 'web_fetch', '--file', argsFile], dir)
    assert.equal(badUrl.status, 1)
    assert.equal(badUrl.error.code, 'INVALID_INPUT')
    const badFlag = run(['capabilities', 'list', '--unknown'], dir)
    assert.equal(badFlag.status, 1)
    assert.equal(badFlag.error.code, 'INVALID_INPUT')
    const badEnable = run(['capabilities', 'enable', 'bad tool', '--config', join(dir, 'p.json')], dir)
    assert.equal(badEnable.status, 1)
    assert.equal(badEnable.error.code, 'INVALID_INPUT')
    assert.equal(run(['capabilities', 'bogus']).status, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
