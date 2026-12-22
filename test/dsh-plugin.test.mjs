import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { createAgent, loadDshPlugin } from '@yuhangwu97/dsh-app-sdk'
import { inspectDshPlugin } from '@yuhangwu97/dsh-app-sdk/runtime'
import { DeepSeekHarness } from '@yuhangwu97/dsh-app-sdk/native'

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bundle-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const calc = 'dsh-plugin-calculator'
const names = [
  'basic_arithmetic',
  'evaluate_expression',
  'scientific_calculation',
  'unit_conversion',
]
const from = import.meta.url
test('a simple DSH self-insert bundle can be inspected by name then activated from a local directory', async () => {
  const report = await inspectDshPlugin(calc, { from, version: '0.2.1' })
  assert.deepEqual(report, {
    id: 'calculator',
    package: calc,
    version: '0.2.1',
    tools: names,
    contextChecked: false,
    profile: 'sdk-minimal',
  })
  const plugin = await loadDshPlugin(new URL('../node_modules/dsh-plugin-calculator/', from), {
    version: '0.2.1',
    tools: names,
  })
  assert.equal(plugin.id, 'calculator')
  assert.deepEqual((await createAgent({ plugins: [plugin] }).ready()).tools, names)
  const partial = await loadDshPlugin(calc, { tools: ['evaluate_expression'] })
  await assert.rejects(createAgent({ plugins: [partial] }).ready(), { code: 'UNEXPECTED_TOOL' })
})
test('native CLI observes configuration-dependent tools and omits untrusted configuration', async (t) => {
  const dir = await directory(t)
  const options = join(dir, 'test.json')
  await writeFile(
    options,
    JSON.stringify({
      version: createRequire(import.meta.url)('@deepseek-ai/dsh-tool-todo/package.json').version,
      config: { allowParallelInProgress: false },
    }),
  )
  const proc = spawnSync(
    process.execPath,
    [
      'dist/cli.js',
      'plugins',
      'inspect',
      '@deepseek-ai/dsh-tool-todo',
      '--options',
      options,
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(proc.status, 0, proc.stderr)
  assert.deepEqual(JSON.parse(proc.stdout).tools, ['todo_write'])
  assert.ok(!proc.stdout.includes('allowParallelInProgress'))
  assert.ok(!proc.stdout.includes(dir))
  await assert.rejects(inspectDshPlugin('@deepseek-ai/dsh-tool-todo'), {
    code: 'PLUGIN_CAPABILITY_MISSING',
  })
})
test('context plugins must leave the expected marker', async () => {
  const result = await inspectDshPlugin('dsh-message-datetime', {
    contextIncludes: 'Current time:',
    config: { timeZone: 'UTC' },
  })
  assert.equal(result.contextChecked, true)
  assert.deepEqual(result.tools, [])
  await assert.rejects(
    inspectDshPlugin('dsh-message-datetime', { contextIncludes: 'MISSING MARKER' }),
    { code: 'PLUGIN_CAPABILITY_MISSING' },
  )
})
test('a compiled third-party entry can run outside the six-package catalog', async (t) => {
  const dir = await directory(t)
  await symlink(resolve('node_modules'), join(dir, 'node_modules'), 'junction')
  const cli = resolve('dist/cli.js')
  const created = spawnSync(process.execPath, [cli, 'plugins', 'create', 'service-ticket'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(created.status, 0, created.stderr)
  const { directory: folder, tool } = JSON.parse(created.stdout)
  const root = join(dir, folder)
  const info = await inspectDshPlugin(pathToFileURL(join(root, 'index.js')), {
    id: 'service-ticket',
  })
  assert.deepEqual(info.tools, [tool])
  assert.equal(info.package, null)
  const plugin = await loadDshPlugin(root, { tools: [tool], version: '0.1.0' })
  const agent = createAgent({
    plugins: [plugin],
    model: {
      script: (req, i) => {
        if (i === 0) return { tool, args: { number: 87 } }
        return JSON.stringify(req.messages).includes('T-000087') ? 'verified' : 'failed'
      },
    },
  })
  const result = await agent.run('Look up the ticket.', { tenant: 'example', user: 'tester' })
  assert.equal(result.text, 'verified')
  assert.deepEqual(result.executedTools, [tool])
})
test('reject ranges, builtins, unsupported patches and unpinned capabilities before code runs', async (t) => {
  const dir = await directory(t)
  const packageFile = join(dir, 'package.json')
  const name = 'customer-module'
  const write = (patch) =>
    writeFile(packageFile, JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch } } }))
  await write('./cordis.patch.yml')
  await writeFile(join(dir, 'index.js'), "throw Error('must not run')")
  await writeFile(
    join(dir, 'cordis.patch.yml'),
    '- insert:\n    - id: x\n      name: customer-module\n      disabled: true\n',
  )
  await assert.rejects(inspectDshPlugin(dir), { code: 'INVALID_INPUT' })
  for (const bad of [
    'fs',
    'https://example.com/plugin',
    'node:path',
    'git+https://example.com/pkg.git',
  ])
    await assert.rejects(inspectDshPlugin(bad))
  await assert.rejects(loadDshPlugin(calc, { version: '^0.2.1', tools: names }), {
    code: 'INVALID_INPUT',
  })
  await assert.rejects(loadDshPlugin(calc, { tools: [] }), { code: 'INVALID_INPUT' })
  await assert.rejects(loadDshPlugin(calc, { version: '0.0.1', tools: names }), {
    code: 'PLUGIN_CAPABILITY_MISSING',
  })
})
test('the native subpath starts an upstream DSH client with an explicit host patch', async (t) => {
  const dir = await directory(t)
  const file = join(dir, 'custom.patch.yml')
  await writeFile(
    file,
    JSON.stringify([
      { id: 'persistent-bash', disabled: true },
      { id: 'persistent-pwsh', disabled: true },
    ]),
  )
  const client = new DeepSeekHarness({
    profile: 'sdk-minimal',
    patches: [file],
    cwd: dir,
    processCwd: dir,
    dshHome: join(dir, 'home'),
    env: { HOME: dir, PATH: process.env.PATH, TMPDIR: dir },
  })
  try {
    await client.start()
    assert.ok(client.client)
  } finally {
    await client.close()
  }
})
