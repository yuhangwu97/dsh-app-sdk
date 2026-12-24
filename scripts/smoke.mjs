import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { mkdtemp, mkdir, rm, writeFile, copyFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { existsSync, readFileSync, statSync } from 'node:fs'

const npm = process.env.npm_execpath
if (!npm) throw Error('Use npm run test:pack')
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const studioPkg = JSON.parse(readFileSync('studio/package.json', 'utf8'))
const runtimePkg = JSON.parse(readFileSync('dsh-runtime/package.json', 'utf8'))
const root = await mkdtemp(join(tmpdir(), 'sdk-consumer-'))
const dir = join(root, 'consumer')
const cleanEnv = {
  ...process.env,
  USE_DEEPSEEK: '0',
  HANDBOOK: '',
  DEEPSEEK_API_KEY: '',
  DSH_SKILL: '',
  DSH_APP_BASE_URL: '',
  DSH_PLUGIN_MANIFEST: '',
}
const run = (cmd, args, cwd = dir) =>
  execFileSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    env: cleanEnv,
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
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const archiveName = (name, version) => name.slice(1).replace('/', '-') + '-' + version + '.tgz'

// Snapshot the build output right after packing so a concurrent rebuild cannot
// make the installed-package comparisons race against the working tree.
async function snapshotTree(source, label) {
  const entries = (await readdir(source, { recursive: true })).sort()
  const files = new Map()
  for (const entry of entries) {
    const path = join(source, entry)
    if (statSync(path).isFile()) files.set(entry, readFileSync(path))
  }
  return { label, entries, files }
}

async function verifySnapshot(installed, snapshot) {
  assert.deepEqual((await readdir(installed, { recursive: true })).sort(), snapshot.entries, snapshot.label + ' file list')
  for (const [file, bytes] of snapshot.files)
    assert.ok(readFileSync(join(installed, file)).equals(bytes), snapshot.label + '/' + file)
}

let packed = null

async function verifyCore(cwd) {
  const sdk = join(cwd, 'node_modules', pkg.name)
  assert.deepEqual(readJson(join(sdk, 'package.json')), pkg)
  await verifySnapshot(join(sdk, 'dist'), packed.coreDist)
  // The core package is slim: no apps, docs, studio sources or top-level examples.
  for (const absent of ['apps', 'docs', 'studio', 'src'])
    assert.equal(existsSync(join(sdk, absent)), false, `core package must not ship ${absent}`)
  return sdk
}

async function verifyStudio(cwd) {
  const studio = join(cwd, 'node_modules', studioPkg.name)
  assert.deepEqual(readJson(join(studio, 'package.json')), studioPkg)
  assert.equal(studioPkg.dependencies[pkg.name], pkg.version, 'studio must depend on the matching core version')
  for (const [tree, snapshot] of [
    ['dist', packed.studioDist],
    ['console', packed.studioConsole],
    ['enterprise-web', packed.studioEnterpriseWeb],
  ])
    await verifySnapshot(join(studio, tree), snapshot)
  for (const file of ['README.md', 'LICENSE'])
    assert.ok(readFileSync(join(studio, file)).equals(packed.studioFiles.get(file)), 'studio ' + file)
  assert.equal(existsSync(join(studio, 'src')), false, 'studio package must not ship src')
  return studio
}

async function consoleDemoCheck(cli) {
  const child = spawn(process.execPath, [cli, 'console', '--demo', '--json'], {
    cwd: dir,
    env: cleanEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    const line = await new Promise((resolvePromise, rejectPromise) => {
      let out = ''
      let err = ''
      const timer = setTimeout(() => rejectPromise(new Error('console --demo timed out: ' + err)), 20000)
      child.stdout.on('data', (chunk) => {
        out += chunk
        const newline = out.indexOf('\n')
        if (newline !== -1) {
          clearTimeout(timer)
          resolvePromise(out.slice(0, newline))
        }
      })
      child.stderr.on('data', (chunk) => {
        err += chunk
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        rejectPromise(new Error('console --demo exited early (' + code + '): ' + err))
      })
    })
    const started = JSON.parse(line)
    assert.equal(started.ok, true)
    assert.equal(started.demo, true)
    assert.match(started.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    const response = await fetch(started.origin + '/', { signal: AbortSignal.timeout(15000) })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/html/)
    console.log('PASS installed console demo serves the loopback UI through Studio')
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolvePromise) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolvePromise()
      }, 5000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolvePromise()
      })
    })
  }
}

try {
  await mkdir(dir)
  // Pack core first: its prepack builds core + studio + enterprise-web assets.
  execFileSync(process.execPath, [npm, 'pack', '--pack-destination', dir, '--silent'], {
    cwd: resolve('.'),
    stdio: 'inherit',
  })
  execFileSync(process.execPath, [npm, 'pack', '--pack-destination', dir, '--silent'], {
    cwd: resolve('studio'),
    stdio: 'inherit',
  })
  execFileSync(process.execPath, [npm, 'pack', '--pack-destination', dir, '--silent'], {
    cwd: resolve('dsh-runtime'),
    stdio: 'inherit',
  })
  const file = archiveName(pkg.name, pkg.version)
  const studioFile = archiveName(studioPkg.name, studioPkg.version)
  const runtimeFile = archiveName(runtimePkg.name, runtimePkg.version)
  for (const archive of [file, studioFile, runtimeFile])
    assert.ok(existsSync(join(dir, archive)), 'missing packed archive ' + archive)
  packed = {
    coreDist: await snapshotTree('dist', 'core dist'),
    studioDist: await snapshotTree(join('studio', 'dist'), 'studio dist'),
    studioConsole: await snapshotTree(join('studio', 'console'), 'studio console'),
    studioEnterpriseWeb: await snapshotTree(join('studio', 'enterprise-web'), 'studio enterprise-web'),
    studioFiles: new Map([
      ['README.md', readFileSync(join('studio', 'README.md'))],
      ['LICENSE', readFileSync(join('studio', 'LICENSE'))],
    ]),
  }
  const dependencies = {
    [pkg.name]: 'file:./' + file,
    [runtimePkg.name]: 'file:./' + runtimeFile,
    [studioPkg.name]: 'file:./' + studioFile,
    pg: pkg.devDependencies.pg,
    '@types/pg': pkg.devDependencies['@types/pg'],
  }
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ type: 'module', private: true, dependencies }),
  )
  install(dir)
  const sdk = await verifyCore(dir)
  const studio = await verifyStudio(dir)
  assert.ok(existsSync(join(sdk, 'examples', 'course.mjs')), 'core package must ship examples/course.mjs')
  assert.ok(existsSync(join(studio, 'enterprise-web', 'workbench.js')), 'Studio package must ship enterprise-web assets')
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
    import { verifyProduction, createConsoleHandler, createEnterpriseConsole } from '${studioPkg.name}'
    const report = await verifyProduction()
    if (report.ok || report.checks.filter(c => c.status === 'pending').length !== 6) process.exitCode = 1
  `])
  console.log('PASS installed production gate and console assets from Studio')
  await consoleDemoCheck(cli)
  run(cli, ['pilot', '--json'])
  run(cli, ['plugins', 'inspect', './dsh-plugin-service-desk', '--json'])
  run(cli, ['plugins', 'verify', manifest, '--json'])
  run(cli, ['plugins', 'tools', '--json'])
  run(cli, ['plugins', 'call', 'evaluate_expression', '{"expression":"7-3"}', '--json'])
  run(cli, ['plugins', 'report', manifest, '--json'])
  for (const name of ['knowledge', 'general', 'support', 'procurement-feishu', 'pilot-finance']) {
    // A preview must install its own runtime without resolving the consumer's SDK.
    const preview = pkg.version.includes('-dev.')
    const app = join(preview ? root : dir, name)
    run(cli, ['init', name, app])
    const template = readFileSync('examples/templates/' + (name === 'pilot-finance' ? 'pilot' : name) + '.mjs')
    assert.ok(readFileSync(join(app, 'app.mjs')).equals(template), name)
    const { dependencies: appDeps } = readJson(join(app, 'package.json'))
    assert.equal(appDeps[pkg.name], 'file:./dsh-app-sdk-' + pkg.version + '.tgz')
    assert.equal(appDeps[studioPkg.name], undefined, `${name} must not depend on Studio`)
    if (preview) {
      install(app)
      await verifyCore(app)
    }
    run(process.execPath, name === 'procurement-feishu' ? ['app.mjs', '--memory'] : ['app.mjs'], app)
    await rm(app, { recursive: true })
    console.log('PASS generated application', name)
  }
  const enterprise = join(dir, 'enterprise-project')
  run(cli, ['init', 'enterprise', enterprise])
  const enterprisePkg = readJson(join(enterprise, 'package.json'))
  assert.equal(enterprisePkg.dependencies[pkg.name], 'file:./dsh-app-sdk-' + pkg.version + '.tgz')
  assert.equal(enterprisePkg.dependencies[studioPkg.name], 'file:./dsh-app-studio-' + studioPkg.version + '.tgz')
  for (const script of ['studio', 'configure', 'connectors', 'setup', 'deploy'])
    assert.ok(enterprisePkg.scripts[script], 'enterprise script ' + script)
  assert.ok(existsSync(join(enterprise, 'web', 'index.html')), 'enterprise init must copy enterprise-web assets')
  assert.ok(existsSync(join(enterprise, 'configure', 'server.mjs')), 'enterprise init must copy configure assets')
  install(enterprise)
  await verifyCore(enterprise)
  await verifyStudio(enterprise)
  run(process.execPath, ['--input-type=module', '-e', `
    const host = await import('./studio-host.mjs')
    const onboarding = await import('./onboarding.mjs')
    const access = await import('./studio-access.mjs')
    const { createEnterpriseConsole, verifyEnterprise } = await import('${studioPkg.name}')
    if (typeof host.modelProvider !== 'function' || typeof onboarding.openEnterpriseHost !== 'function' ||
        typeof access.stagingCredentials?.safeParse !== 'function' ||
        typeof createEnterpriseConsole !== 'function' || typeof verifyEnterprise !== 'function') process.exitCode = 1
  `], enterprise)
  console.log('PASS generated enterprise project installs core and Studio from local archives')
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
  // Examples are not shipped in the core package; copy them from this checkout.
  for (const name of ['plugins.mjs', 'server.mjs', ...examples]) {
    await copyFile(resolve('examples', name), join(dir, name))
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
    await copyFile(join(dir, studioFile), join(process.env.SDK_PACK_DIR, studioFile))
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
