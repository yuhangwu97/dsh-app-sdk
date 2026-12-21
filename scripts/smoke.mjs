import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { mkdtemp, mkdir, rm, writeFile, copyFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { readFileSync, statSync } from 'node:fs'

const npm = process.env.npm_execpath
if (!npm) throw Error('Use npm run test:pack')
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const root = await mkdtemp(join(tmpdir(), 'sdk-consumer-'))
const dir = join(root, 'consumer')
const run = (cmd, args, cwd = dir) =>
  execFileSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    env: {
      ...process.env,
      USE_DEEPSEEK: '0',
      HANDBOOK: '',
      DEEPSEEK_API_KEY: '',
      DSH_SKILL: '',
      DSH_APP_BASE_URL: '',
      DSH_PLUGIN_MANIFEST: '',
    },
  })
const install = (cwd) => run(process.execPath, [
  npm,
  'install',
  '--prefer-offline',
  '--ignore-scripts',
  '--no-fund',
  '--no-audit',
  '--fetch-retries=1',
], cwd)

async function verifyRuntime(cwd) {
  const sdk = join(cwd, 'node_modules', pkg.name)
  assert.deepEqual(JSON.parse(readFileSync(join(sdk, 'package.json'), 'utf8')), pkg)
  // Both emitted JavaScript and public declarations must survive each packaging step.
  for (const name of ['index.html', 'app.js', 'style.css']) {
    const file = join('apps', 'console', name)
    assert.ok(readFileSync(join(sdk, file)).equals(readFileSync(file)), file)
  }
  const dist = join(sdk, 'dist')
  const files = (await readdir('dist', { recursive: true })).sort()
  assert.deepEqual((await readdir(dist, { recursive: true })).sort(), files)
  for (const file of files) {
    const source = join('dist', file)
    if (statSync(source).isFile()) assert.ok(readFileSync(join(dist, file)).equals(readFileSync(source)), file)
  }
  return sdk
}

try {
  await mkdir(dir)
  execFileSync(process.execPath, [npm, 'pack', '--pack-destination', dir, '--silent'], {
    stdio: 'inherit',
  })
  const file = pkg.name.slice(1).replace('/', '-') + '-' + pkg.version + '.tgz'
  const dependencies = {
    [pkg.name]: 'file:./' + file,
    pg: pkg.devDependencies.pg,
    '@types/pg': pkg.devDependencies['@types/pg'],
  }
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ type: 'module', private: true, dependencies }),
  )
  install(dir)
  const sdk = await verifyRuntime(dir)
  const cli = join(dir, 'node_modules', '.bin', 'dsh-app')
  const manifest = join(dir, 'plugins.json')
  run(cli, ['plugins', 'install', 'dsh-calc-tool@0.1.0', '--dry-run'])
  run(cli, ['plugins', 'search', 'calculator', '--local', '--json'])
  run(cli, ['plugins', 'install', 'calculator', 'clock', '--dry-run', '--json'])
  run(cli, ['plugins', 'install', 'calculator', 'clock', '--json'])
  run(cli, ['plugins', 'list', '--json'])
  await copyFile(join(sdk, 'examples/plugins.json'), join(dir, 'approved.json'))
  run(cli, ['plugins', 'install', '--manifest', 'approved.json', '--json'])
  run(cli, ['plugins', 'create', 'service-desk', '--json'])
  run(cli, ['plugins', 'verify', 'dsh-plugin-service-desk/plugins.json', '--json'])
  run(cli, ['doctor', '--json'])
  run(cli, ['verify', '--enterprise', '--json', '--output', join(dir, 'acceptance')])
  run(process.execPath, ['--input-type=module', '-e', `
    import { verifyProduction, createConsoleHandler, createEnterpriseConsole } from '${pkg.name}/tooling'
    const report = await verifyProduction()
    if (report.ok || report.checks.filter(c => c.status === 'pending').length !== 6) process.exitCode = 1
  `])
  console.log('PASS installed production gate and console assets')
  run(cli, ['pilot', '--json'])
  run(cli, ['plugins', 'inspect', './dsh-plugin-service-desk', '--json'])
  run(cli, ['plugins', 'verify', manifest, '--json'])
  run(cli, ['plugins', 'tools', '--json'])
  run(cli, ['plugins', 'call', 'evaluate_expression', '{"expression":"7-3"}', '--json'])
  run(cli, ['plugins', 'report', manifest, '--json'])
  for (const name of ['knowledge', 'general', 'support', 'approval', 'pilot-finance']) {
    // A preview must install its own runtime without resolving the consumer's SDK.
    const preview = pkg.version.includes('-dev.')
    const app = join(preview ? root : dir, name)
    run(cli, ['init', name, app])
    const template = readFileSync('examples/templates/' + (name === 'pilot-finance' ? 'pilot' : name) + '.mjs')
    assert.ok(readFileSync(join(app, 'app.mjs')).equals(template), name)
    if (preview) {
      const { dependencies } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
      assert.equal(dependencies[pkg.name], 'file:./dsh-app-sdk-' + pkg.version + '.tgz')
      install(app)
      await verifyRuntime(app)
    }
    run(process.execPath, ['app.mjs'], app)
    await rm(app, { recursive: true })
    console.log('PASS generated application', name)
  }
  run(cli, ['init'])
  run(process.execPath, ['dsh-example.mjs'])
  const examples = [
    'support.mjs',
    'course.mjs',
    'workflow.mjs',
    'knowledge.mjs',
    'tenant.mjs',
    'checkpoint.mjs',
    'memory.mjs',
    'dag.mjs',
    'service-team.mjs',
    'sync.mjs',
    'sync-batch.mjs',
    'usage-monitor.mjs',
    'expense-policy.mjs',
    'audit.mjs',
    'connectors.mjs',
    'organization.mjs',
    'pilots.mjs',
    'retrieval.mjs',
    'durable.mjs',
    'policy-review.mjs',
  ]
  for (const name of ['plugins.mjs', 'server.mjs', ...examples]) {
    await copyFile(join(sdk, 'examples', name), join(dir, name))
  }
  await copyFile('test/consumer.ts', join(dir, 'consumer.ts'))
  run(process.execPath, [
    resolve('node_modules/typescript/bin/tsc'),
    '--noEmit',
    '--strict',
    '--module',
    'NodeNext',
    '--target',
    'ES2023',
    'consumer.ts',
  ])
  for (const example of examples) run(process.execPath, [example])
  const { startDemoServer } = await import(pathToFileURL(join(dir, 'server.mjs')).href)
  const server = await startDemoServer({ port: 0, plugins: true })
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/v1/run', {
      method: 'POST',
      headers: { authorization: 'Bearer demo-session', 'content-type': 'application/json' },
      body: JSON.stringify({ input: 'Check order A41' }),
      signal: AbortSignal.timeout(60000),
    })
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.deepEqual(result.receipts, ['lookup_order'])
    assert.deepEqual(result.executedTools, ['lookup_order', 'evaluate_expression'])
    const delegated = await fetch('http://127.0.0.1:' + server.address().port + '/v1/team', {
      method: 'POST',
      headers: { authorization: 'Bearer demo-session', 'content-type': 'application/json' },
      body: JSON.stringify({ input: 'Check order A41' }),
      signal: AbortSignal.timeout(60000),
    })
    assert.equal(delegated.status, 200)
    const team = await delegated.json()
    assert.deepEqual(team.receipts, ['delegate'])
    assert.equal(team.modelCalls, 5)
    assert.ok(!('delegations' in team || 'trace' in team))
    console.log('PASS installed HTTP service and delegated lookup with catalog plugins')
  } finally {
    server.close()
    server.closeAllConnections()
  }
  if (process.env.SDK_PACK_DIR) {
    await copyFile(join(dir, file), join(process.env.SDK_PACK_DIR, file))
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
