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
import {
  installCommunityPlugin,
  loadPlugins,
  callPluginTool,
  searchPluginDirectory,
} from '@yuhangwu97/dsh-app-sdk'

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
async function fixture(t, name = 'dsh-demo-lookup', opts = {}) {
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
  await writeFile(join(root, 'entry.js'), moduleSource)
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
    { community: 'github:acme/missing' },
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
    if (url === 'https://api.github.com/repos/acme/collection/commits/HEAD')
      return new Response(hash)
    assert.equal(url, 'https://codeload.github.com/acme/collection/tar.gz/' + hash)
    return new Response(bytes)
  })
  const result = await installCommunityPlugin('github:acme/collection/sub', {
    directory: dir,
    trust: true,
  })
  assert.equal(result.selector, 'github:acme/collection/sub#' + hash)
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
          url: 'https://github.com/acme/tickets',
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
