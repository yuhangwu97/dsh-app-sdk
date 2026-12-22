import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, realpath, writeFile, mkdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { dirname, resolve, join } from 'node:path'
import { create as tar } from 'tar'
import { loadExtensions } from '@yuhangwu97/dsh-app-sdk'

const execute = promisify(execFile)
const cli = resolve('dist/cli.js')
const version = '1.2.3'
const name = 'dsh-demo-lookup'
const selector = name + '@' + version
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

async function fixture(t, packageName = name) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-plugin-register-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'package')
  await mkdir(root)
  const metadata = {
    name: packageName,
    version,
    type: 'module',
    exports: { '.': { import: './entry.js', default: './entry.js' } },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }
  await writeFile(join(root, 'package.json'), JSON.stringify(metadata))
  await writeFile(join(root, 'entry.js'), moduleSource)
  await writeFile(
    join(root, 'cordis.patch.yml'),
    JSON.stringify([{ insert: [{ id: 'demo-lookup', name: packageName }] }]),
  )
  const pack = join(dir, 'archive.tgz')
  await tar({ cwd: dir, file: pack, gzip: true }, ['package'])
  const data = await readFile(pack)
  const registry = createServer((req, res) => {
    if (req.url === '/archive.tgz') return res.end(data)
    if (decodeURIComponent(req.url) !== '/' + packageName) {
      res.writeHead(404)
      return res.end()
    }
    const dist = {
      tarball: base + '/archive.tgz',
      integrity: 'sha512-' + createHash('sha512').update(data).digest('base64'),
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({
      name: packageName,
      versions: { [version]: { ...metadata, dist } },
      'dist-tags': { latest: version },
    }))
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
  const run = async (args, code = 0) => {
    try {
      const { stdout } = await execute(process.execPath, [cli, ...args, '--json'], {
        cwd: dir,
        env,
        timeout: 60000,
      })
      assert.equal(code, 0)
      return JSON.parse(stdout)
    } catch (error) {
      assert.equal(code, 1)
      assert.ok(error.stderr, 'expected JSON error on stderr')
      return JSON.parse(String(error.stderr).trim().split('\n').at(-1))
    }
  }
  await writeFile(join(dir, 'package.json'), '{"name":"existing-app","private":true}\n')
  return { dir, env, run, packageName }
}

test('add plugin --dry-run with --config never writes the extension config', async (t) => {
  const { dir, run } = await fixture(t)
  const config = join(dir, 'dsh.extensions.json')
  const result = await run(['add', 'plugin', selector, '--dry-run', '--config', config])
  assert.equal(result.dryRun, true)
  assert.equal(result.selector, selector)
  assert.equal(result.extensions, undefined)
  await assert.rejects(readFile(config), { code: 'ENOENT' })
  await assert.rejects(readFile(join(dir, 'plugins.json')), { code: 'ENOENT' })
})

test('add plugin --trust --config installs and registers a loadable extension entry', async (t) => {
  const { dir, run } = await fixture(t)
  const config = join(dir, 'dsh.extensions.json')
  await writeFile(config, JSON.stringify({ version: 1, skills: [] }))
  const result = await run(['add', 'plugin', selector, '--trust', '--config', config])
  assert.equal(result.added, true)
  assert.equal(result.selector, selector)
  assert.deepEqual(result.tools, ['lookup_ticket'])
  assert.equal(result.extensions, './dsh.extensions.json')
  assert.equal(result.next, "createAgent({ extensions: './dsh.extensions.json' })")
  assert.equal(result.id, name)
  const hash = createHash('sha256').update(selector).digest('hex')
  const source = './.dsh-plugins/' + hash + '/node_modules/' + name
  const saved = JSON.parse(await readFile(config, 'utf8'))
  assert.deepEqual(saved, {
    version: 1,
    skills: [],
    plugins: [{
      id: name,
      source,
      trust: true,
      version,
      tools: ['lookup_ticket'],
    }],
  })
  const loaded = await loadExtensions(config)
  assert.equal(loaded.plugins.length, 1)
  assert.equal(loaded.plugins[0].id, name)
  assert.deepEqual(loaded.plugins[0].tools, ['lookup_ticket'])

  // Re-running the same selector is idempotent and leaves the config untouched.
  const before = await readFile(config, 'utf8')
  const again = await run(['add', 'plugin', selector, '--trust', '--config', config])
  assert.equal(again.added, false)
  assert.equal(again.extensions, './dsh.extensions.json')
  assert.equal(await readFile(config, 'utf8'), before)

  // Sources are stored relative to the config file directory (not just the project root).
  const nestedConfig = join(dir, 'nested', 'dsh.extensions.json')
  await mkdir(dirname(nestedConfig), { recursive: true })
  const nested = await run(['add', 'plugin', selector, '--trust', '--config', nestedConfig])
  assert.equal(nested.extensions, './nested/dsh.extensions.json')
  assert.equal(nested.next, "createAgent({ extensions: './nested/dsh.extensions.json' })")
  const nestedSaved = JSON.parse(await readFile(nestedConfig, 'utf8'))
  assert.equal(nestedSaved.plugins[0].source, '../.dsh-plugins/' + hash + '/node_modules/' + name)
  assert.equal((await loadExtensions(nestedConfig)).plugins[0].id, name)

  // Installing first without --config and then again with --config registers the existing install.
  const other = await fixture(t, 'dsh-demo-lookup-two')
  const otherConfig = join(other.dir, 'dsh.extensions.json')
  const installed = await other.run(['add', 'plugin', 'dsh-demo-lookup-two@' + version, '--trust'])
  assert.equal(installed.added, true)
  await assert.rejects(readFile(otherConfig), { code: 'ENOENT' })
  const registered = await other.run([
    'add', 'plugin', 'dsh-demo-lookup-two@' + version, '--trust', '--config', otherConfig,
  ])
  assert.equal(registered.added, false)
  assert.equal(registered.extensions, './dsh.extensions.json')
  const otherSaved = JSON.parse(await readFile(otherConfig, 'utf8'))
  assert.equal(otherSaved.plugins.length, 1)
  assert.equal(otherSaved.plugins[0].source, './.dsh-plugins/' +
    createHash('sha256').update('dsh-demo-lookup-two@' + version).digest('hex') +
    '/node_modules/dsh-demo-lookup-two')
  assert.equal((await loadExtensions(otherConfig)).plugins[0].id, 'dsh-demo-lookup-two')
})

test('add plugin --config fails closed on duplicate id, source, tool and invalid config', async (t) => {
  const { dir, run } = await fixture(t)
  const config = join(dir, 'dsh.extensions.json')
  const hash = createHash('sha256').update(selector).digest('hex')
  const source = './.dsh-plugins/' + hash + '/node_modules/' + name
  const entry = { id: name, source, trust: true, version, tools: ['lookup_ticket'] }

  for (const [label, existing, code] of [
    ['duplicate id', { id: name, source: './other', trust: true, version, tools: ['other_tool'] }, 'INVALID_INPUT'],
    ['duplicate source', { id: 'other', source, trust: true, version, tools: ['other_tool'] }, 'INVALID_INPUT'],
    ['duplicate tool', { id: 'other', source: './other', trust: true, version, tools: ['lookup_ticket'] }, 'INVALID_INPUT'],
    ['unknown key', { version: 1, plugins: [entry], unknown: true }, 'INVALID_INPUT'],
    ['bad version', { version: 2, plugins: [] }, 'INVALID_INPUT'],
    ['invalid plugin entry', { version: 1, plugins: [{ id: 'x' }] }, 'INVALID_INPUT'],
    ['duplicate tools in existing config', { version: 1, plugins: [entry, { ...entry, id: 'second', source: './second' }] }, 'INVALID_INPUT'],
  ]) {
    await writeFile(config, JSON.stringify(existing))
    const before = await readFile(config, 'utf8')
    const result = await run(['add', 'plugin', selector, '--trust', '--config', config], 1)
    assert.equal(result.code, code, label)
    assert.equal(await readFile(config, 'utf8'), before, label)
  }

  // Invalid config is rejected before installing anything for a fresh project.
  const fresh = await fixture(t, 'dsh-demo-lookup-fresh')
  const freshConfig = join(fresh.dir, 'dsh.extensions.json')
  await writeFile(freshConfig, JSON.stringify({ version: 1, plugins: 'nope' }))
  const rejected = await fresh.run(['add', 'plugin', 'dsh-demo-lookup-fresh@' + version, '--trust', '--config', freshConfig], 1)
  assert.equal(rejected.code, 'INVALID_INPUT')
  await assert.rejects(readFile(join(fresh.dir, 'plugins.json')), { code: 'ENOENT' })
  await assert.rejects(readFile(join(fresh.dir, '.dsh-plugins')), { code: 'ENOENT' })

  // A config that is not a regular file is rejected too.
  const directoryConfig = join(dir, 'config-dir')
  await mkdir(directoryConfig)
  const bad = await run(['add', 'plugin', selector, '--trust', '--config', directoryConfig], 1)
  assert.equal(bad.code, 'INVALID_INPUT')
})
