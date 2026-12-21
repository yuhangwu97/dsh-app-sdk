import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, writeFile, mkdir, rm, readdir, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { create as tar } from 'tar'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'
import {
  checkPluginBatch,
  installCommunityPlugin,
  callPluginTool,
  searchPluginDirectory,
} from '@yuhangwu97/dsh-app-sdk/tooling'

const execute = promisify(execFile)
const cli = resolve('dist/cli.js')
const hash = 'a2'.repeat(20)
const version = '1.2.3'
const moduleSource = `
export const name="demo-lookup"
export const inject=["tools"]
export function apply(ctx){
 ctx.effect(()=>ctx.tools.register({
 name:"lookup_ticket",parameters:{reference:{type:"string",required:true}},
 description:"Look up a ticket",
 output:{schema:{type:"string"},render:(_,value)=>[{type:"text",text:value}]},
 async execute({reference}){return 'Ticket '+reference}
 }))
}
`
async function fixture(t, name = 'dsh-demo-lookup', opts = {}, source = moduleSource) {
  const dir = await mkdtemp(join(tmpdir(), 'sdk-community-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'plugins.json')
  const root = join(dir, 'package')
  await mkdir(root)
  const metadata = {
    name,
    version,
    type: 'module',
    exports: { '.': { import: './entry.js', default: './entry.js' } },
    scripts: { postinstall: 'node -e "process.exit(1)"' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    ...opts,
  }
  await writeFile(join(root, 'package.json'), JSON.stringify(metadata))
  await writeFile(join(root, 'entry.js'), source)
  await writeFile(
    join(root, 'cordis.patch.yml'),
    JSON.stringify([{ insert: [{ id: 'demo-lookup', name }] }]),
  )
  const pack = join(dir, 'archive.tgz')
  await tar({ cwd: dir, file: pack, gzip: true }, ['package'])
  const data = await readFile(pack)
  const registry = createServer((req, res) => {
    if (req.url === '/archive.tgz') return res.end(data)
    if (decodeURIComponent(req.url) !== '/' + name) {
      res.writeHead(404)
      return res.end()
    }
    const dist = {
      tarball: base + '/archive.tgz',
      integrity: 'sha512-' + createHash('sha512').update(data).digest('base64'),
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        name,
        versions: { [version]: { ...metadata, dist } },
        'dist-tags': { latest: version },
      }),
    )
  })
  registry.listen(0, '127.0.0.1')
  await once(registry, 'listening')
  t.after(() => {
    registry.closeAllConnections()
    registry.close()
  })
  const base = 'http://127.0.0.1:' + registry.address().port
  const env = {
    ...process.env,
    npm_config_offline: 'false',
    npm_config_registry: base + '/',
    npm_config_cache: join(dir, 'cache'),
    HOME: dir,
  }
  const run = async (...args) =>
    JSON.parse(
      (
        await execute(process.execPath, [cli, 'plugins', ...args, '--json'], {
          cwd: dir,
          env,
          timeout: 45000,
        })
      ).stdout,
    )
  const index = join(dir, 'market.json')
  await writeFile(
    index,
    JSON.stringify({
      format: 1,
      title: 'Private',
      plugins: [
        {
          name,
          title: 'Ticket',
          description: '工单',
          versions: [{ version, source: { type: 'npm' }, publishTimestamp: 1 }],
        },
      ],
    }),
  )
  await writeFile(join(dir, 'package.json'), '{"name":"existing-app","private":true}\n')
  await writeFile(join(dir, 'package-lock.json'), '{"name":"untouched"}')
  return { dir, file, name, selector: name + '@' + version, run, index }
}
test('preview an exact npm selector directly from search, without extra source flags', async (t) => {
  const { dir, selector, run } = await fixture(t)
  const before = await readdir(dir)
  assert.deepEqual(await run('install', selector, '--dry-run'), {
    ok: true,
    dryRun: true,
    selector,
    manifest: 'plugins.json',
    executesPlugin: false,
  })
  assert.deepEqual(await readdir(dir), before)
})
test('an unlisted npm tool goes from search to a real CLI call with no adapter or project lockfile edits', async (t) => {
  const { dir, file, name, selector, run, index } = await fixture(t)
  const page = await run('search', '工单', '--index', index)
  assert.equal(page.matches[0].selector, selector)
  const before = await readdir(dir)
  assert.equal((await run('install', name, '--index', index, '--dry-run')).selector, selector)
  assert.deepEqual(await readdir(dir), before)
  const result = await run('install', selector, '--trust', '--index', index)
  assert.deepEqual(result.tools, ['lookup_ticket'])
  assert.equal(result.added, true)
  const first = await readFile(file, 'utf8')
  assert.equal(JSON.parse(first)[0].community, selector)
  assert.equal(first.includes(dir), false)
  const info = await run('tools')
  assert.deepEqual(info.tools[0].inputSchema.required, ['reference'])
  const called = await run('call', 'lookup_ticket', '{"reference":"A41"}')
  assert.deepEqual(called, { ok: true, tool: 'lookup_ticket', text: 'Ticket A41' })
  assert.equal((await run('install', selector, '--trust')).added, false)
  assert.equal(await readFile(file, 'utf8'), first)
  assert.equal(
    await readFile(join(dir, 'package.json'), 'utf8'),
    '{"name":"existing-app","private":true}\n',
  )
  assert.equal(await readFile(join(dir, 'package-lock.json'), 'utf8'), '{"name":"untouched"}')
  const [installed] = await loadPlugins(file)
  assert.deepEqual(installed.tools, ['lookup_ticket'])
  await assert.rejects(
    run('install', name + '@2.0.0', '--trust'),
    (e) => JSON.parse(e.stderr).code === 'PLUGIN_CONFLICT',
  )
  await assert.rejects(run('call', 'shell', '{}'), (e) => JSON.parse(e.stderr).code === 'DENIED')
  await rm(join(dir, '.dsh-plugins'), { recursive: true })
  assert.equal((await run('restore', '--dry-run')).plugins[0].selector, selector)
  await run('restore', '--trust')
  assert.equal(await readFile(file, 'utf8'), first)
  assert.equal((await run('list')).plugins[0].resolved, true)
  const broken = JSON.parse(first)
  broken[0].version = '3.0.0'
  await writeFile(file, JSON.stringify(broken))
  await assert.rejects(loadPlugins(file), { code: 'INVALID_INPUT' })
})
test('a partial restore leaves the restored tool callable but still validates the full manifest', async (t) => {
  const { file, name, selector, run } = await fixture(t)
  const ready = {
    id: name,
    package: name,
    version,
    community: selector,
    tools: ['lookup_ticket'],
  }
  const missing = {
    id: 'missing',
    package: 'dsh-missing',
    version,
    community: 'dsh-missing@' + version,
    tools: ['missing_tool'],
  }
  const call = () => run('call', 'lookup_ticket', '{"reference":"R3"}')
  const errorCode = (code) => (error) => JSON.parse(error.stderr).code === code
  await writeFile(file, JSON.stringify([ready, missing]))
  await assert.rejects(run('restore', '--trust'), errorCode('INSTALL_FAILED'))
  assert.equal((await call()).text, 'Ticket R3')
  await assert.rejects(run('call', 'missing_tool'), errorCode('PLUGIN_CAPABILITY_MISSING'))
  await assert.rejects(run('tools'), errorCode('PLUGIN_CAPABILITY_MISSING'))
  await assert.rejects(loadPlugins(file), { code: 'PLUGIN_CAPABILITY_MISSING' })
  for (const invalid of [
    { tools: 'missing_tool' },
    { tools: ready.tools },
    { id: ready.id },
    { community: 'dsh-missing@9.0.0' },
    { community: 'github:example-org/missing' },
  ]) {
    await writeFile(file, JSON.stringify([ready, { ...missing, ...invalid }]))
    await assert.rejects(call(), errorCode('INVALID_INPUT'))
  }
})
test('an incompatible downloaded package never becomes active or leaves an install directory', async (t) => {
  const { dir, selector, run } = await fixture(t, 'dsh-incompatible', {
    engines: { dsh: '>=9999' },
  })
  await assert.rejects(
    run('install', selector, '--trust'),
    (e) => JSON.parse(e.stderr).code === 'PLUGIN_CAPABILITY_MISSING',
  )
  assert.deepEqual(
    (await readdir(dir)).filter((n) => n === 'plugins.json' || n.startsWith('.dsh-')),
    [],
  )
})
test('a plain import-only entry also works when package.json is not exported', async (t) => {
  const { file, selector, run } = await fixture(t, '@demo.scope/lookup', {
    dsh: undefined,
    exports: { '.': { import: './entry.js' } },
  })
  await run('install', selector, '--trust')
  const plugins = await loadPlugins(file)
  assert.equal(
    (await callPluginTool(plugins, 'lookup_ticket', { reference: 'B8' })).text,
    'Ticket B8',
  )
})
test('a host package with the same name cannot replace the separately selected version', async (t) => {
  const { file, selector, run } = await fixture(t, 'dsh-plugin-calculator')
  await run('install', selector, '--trust')
  const plugins = await loadPlugins(file)
  assert.deepEqual(plugins[0].tools, ['lookup_ticket'])
  assert.equal(
    (await callPluginTool(plugins, 'lookup_ticket', { reference: 'C8' })).text,
    'Ticket C8',
  )
})
test('GitHub subdirectory selection installs a prebuilt tool at an immutable commit', async (t) => {
  const { dir, file } = await fixture(t)
  const repo = 'collection-' + hash
  await mkdir(join(dir, repo))
  const { cp } = await import('node:fs/promises')
  await cp(join(dir, 'package'), join(dir, repo, 'sub'), { recursive: true })
  const archive = join(dir, 'git.tgz')
  await tar({ cwd: dir, file: archive, gzip: true }, [repo])
  const bytes = await readFile(archive)
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === 'https://api.github.com/repos/example-org/collection/commits/HEAD')
      return new Response(hash)
    assert.equal(url, 'https://codeload.github.com/example-org/collection/tar.gz/' + hash)
    return new Response(bytes)
  })
  const result = await installCommunityPlugin('github:example-org/collection/sub', {
    directory: dir,
    trust: true,
  })
  assert.equal(result.selector, 'github:example-org/collection/sub#' + hash)
  assert.equal(
    (await callPluginTool(await loadPlugins(file), 'lookup_ticket', { reference: 'D7' })).text,
    'Ticket D7',
  )
})
test('trust, pins, sources, locks and store paths are validated before installation', async (t) => {
  const { dir, index, name, selector } = await fixture(t)
  await assert.rejects(installCommunityPlugin(selector, { directory: dir }), { code: 'DENIED' })
  for (const input of [
    '--global',
    'fs',
    'git+https://example.invalid/abc',
    'dsh@^1',
    'dsh@latest',
    'dsh@1.2.3 && foo',
    'file:../dsh',
    'github:bad/../repo',
  ]) {
    await assert.rejects(installCommunityPlugin(input, { directory: dir, dryRun: true }), {
      code: 'INVALID_INPUT',
    })
  }
  const project = { directory: dir, trust: true, index }
  await assert.rejects(installCommunityPlugin(name + '@1.0.0', project), { code: 'INVALID_INPUT' })
  const lock = join(dir, '.dsh-app-install.lock')
  await writeFile(lock, 'another install')
  await assert.rejects(installCommunityPlugin(selector, project), { code: 'PLUGIN_CONFLICT' })
  assert.equal(await readFile(lock, 'utf8'), 'another install')
  await rm(lock)
  await symlink(join(dir, 'package'), join(dir, '.dsh-plugins'), 'junction')
  await assert.rejects(installCommunityPlugin(selector, project), { code: 'PLUGIN_CONFLICT' })
  const other = join(dir, 'other.json')
  await writeFile(
    other,
    JSON.stringify({
      plugins: [
        {
          name: 'dsh-ticket',
          npm: null,
          url: 'https://github.com/example-org/tickets',
          description: '工单',
        },
      ],
    }),
  )
  const page = await searchPluginDirectory('工单', {
    index,
    githubIndex: other,
    limit: 1,
    offset: 1,
  })
  assert.equal(page.indexed, 2)
  assert.equal(page.matches.length, 1)
  assert.equal(page.total, 2)
})

test('batch plans validate every exact pin without trusting, downloading or echoing fixtures', async (t) => {
  const { dir, selector, run } = await fixture(t)
  const row = {
    selector,
    tool: 'lookup_ticket',
    args: { reference: 'INPUT_HIDDEN' },
    expectedText: 'EXPECTED_HIDDEN',
    config: { key: 'CONFIG_HIDDEN' },
  }
  const github = 'github:Org/Project/tools/one#' + hash
  const before = await readdir(dir)
  const plan = await checkPluginBatch([row, { selector: github }])
  assert.equal(plan.schema, 'dsh-batch-plan/1')
  assert.equal(plan.mode, 'dry-run')
  assert.deepEqual(plan.selectors, [selector, github])
  assert.doesNotMatch(JSON.stringify(plan), /HIDDEN|lookup_ticket/)
  assert.deepEqual(await readdir(dir), before)
  await writeFile(join(dir, 'review.json'), JSON.stringify([row]))
  assert.equal((await run('batch', 'review.json')).mode, 'dry-run')
  for (const args of [
    ['--call'],
    ['--dry-run', '--trust'],
    ['--trust', '--trust'],
    ['--concurrency', '5'],
    ['--concurrency', '1.5'],
    ['--index', 'index.json'],
    ['extra'],
  ]) {
    await assert.rejects(run('batch', 'review.json', ...args), (error) => {
      assert.equal(JSON.parse(error.stderr).code, 'INVALID_INPUT')
      return true
    })
  }
  for (const bad of [
    [],
    [row, row],
    Array(101).fill(row),
    [row, { selector: 'unpinned' }],
    [{ selector: '@scoped/pkg' }],
    [{ selector: 'pkg@latest' }],
    [{ selector: 'pkg@^1.0.0' }],
    [{ selector: 'github:Org/Project' }],
    [{ selector: 'github:Org/Project#main' }],
    [{ selector: github }, { selector: 'github:org/project/tools/one#' + hash.toUpperCase() }],
    [{ selector, args: {} }],
    [{ selector, tool: 'lookup_ticket' }],
    [{ selector, expectedText: 'EXPECTED_HIDDEN' }],
    [{ ...row, args: [] }],
    [{ ...row, args: { payload: 'A'.repeat(64000) } }],
    [{ ...row, command: 'UNTRUSTED' }],
  ])
    await assert.rejects(checkPluginBatch(bad, { trust: true, call: true }), {
      code: 'INVALID_INPUT',
    })
  for (const bad of [
    { call: true },
    { trust: 'yes' },
    { concurrency: 0 },
    { concurrency: 5 },
    { arbitrary: true },
  ]) {
    await assert.rejects(checkPluginBatch([row], bad), { code: 'INVALID_INPUT' })
  }
})

test('batch continues after failure, verifies exact output and leaves no project files', async (t) => {
  // Some plugins import shared runtime modules available only in the parent project.
  const source = 'import "fixture-dsh-runtime"\n' + moduleSource
  const { dir, selector, name, run } = await fixture(t, 'dsh-demo-lookup', {}, source)
  const runtime = join(dir, 'node_modules', 'fixture-dsh-runtime')
  await mkdir(runtime, { recursive: true })
  await writeFile(join(runtime, 'package.json'), '{"exports":"./index.js"}')
  await writeFile(join(runtime, 'index.js'), 'module.exports = {}')
  const row = {
    selector,
    tool: 'lookup_ticket',
    args: { reference: 'INPUT_HIDDEN' },
    expectedText: 'Ticket INPUT_HIDDEN',
  }
  const missing = { selector: name + '@2.0.0' }
  const file = join(dir, 'review.json')
  await writeFile(file, JSON.stringify([missing, row]))
  const before = await readdir(dir)
  const checkFailure = async () => {
    const error = await run('batch', file, '--trust', '--call', '--concurrency', '2').then(
      () => assert.fail('expected a nonzero exit'),
      (e) => e,
    )
    assert.equal(error.code, 1)
    assert.doesNotMatch(error.stdout + error.stderr, /HIDDEN|sdk-community-|dsh-batch-/)
    return JSON.parse(error.stdout)
  }
  const result = await checkFailure()
  assert.equal(result.schema, 'dsh-batch/1')
  assert.equal(result.ok, false)
  assert.equal(result.mode, 'call')
  assert.deepEqual(
    result.results.map((row) => row.selector),
    [missing.selector, selector],
  )
  assert.equal(result.results[0].errorCode, 'INSTALL_FAILED')
  assert.deepEqual(result.results[0].stages, { install: 'fail', discovery: 'skip', call: 'skip' })
  assert.deepEqual(result.results[1].stages, { install: 'pass', discovery: 'pass', call: 'pass' })
  assert.deepEqual(result.results[1].tools, ['lookup_ticket'])
  assert.deepEqual(result.summary, {
    total: 2,
    installed: 1,
    discovered: 1,
    matched: 1,
    executed: 0,
    skipped: 1,
    failed: 1,
  })

  await writeFile(file, JSON.stringify([{ ...row, expectedText: 'WRONG_HIDDEN' }]))
  const mismatch = await checkFailure()
  assert.equal(mismatch.results[0].errorCode, 'OUTPUT_MISMATCH')
  assert.equal(mismatch.results[0].stages.call, 'fail')
  const discovery = await run('batch', file, '--trust')
  assert.equal(discovery.mode, 'discover')
  assert.equal(discovery.results[0].stages.call, 'skip')
  assert.equal(discovery.results[0].tool, null)
  await writeFile(file, JSON.stringify([{ ...row, expectedText: undefined }]))
  const unverified = await run('batch', file, '--trust', '--call')
  assert.equal(unverified.summary.matched, 0)
  assert.equal(unverified.summary.executed, 1)
  assert.equal(unverified.results[0].stages.call, 'executed')
  await writeFile(file, JSON.stringify([{ ...row, tool: 'missing_tool' }]))
  const absent = await checkFailure()
  assert.equal(absent.results[0].errorCode, 'TOOL_NOT_FOUND')
  assert.deepEqual(absent.results[0].stages, { install: 'pass', discovery: 'fail', call: 'skip' })
  await writeFile(file, JSON.stringify([{ ...row, args: {} }]))
  const invalidArgs = await checkFailure()
  assert.equal(invalidArgs.results[0].errorCode, 'CALL_FAILED')
  assert.equal(invalidArgs.results[0].stages.call, 'fail')
  const files = (await readdir(dir)).filter((name) => name !== 'cache')
  assert.deepEqual(files, before)
})
