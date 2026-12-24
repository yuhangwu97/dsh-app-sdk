import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { create as tar } from 'tar'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const execute = promisify(execFile)
const cli = resolve('dist/cli.js')
const name = 'dsh-demo-lookup'
const versions = ['1.2.3', '1.3.0']
const sha = (value) => createHash('sha256').update(value).digest('hex')

function moduleSource(version) {
  return `
    export const name = 'demo-lookup'
    export const inject = ['tools']
    export function apply(ctx) {
      ctx.effect(() => ctx.tools.register({
        name: 'lookup_ticket',
        parameters: { reference: { type: 'string', required: true } },
        description: 'Look up a ticket',
        output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] },
        async execute({ reference }) { return 'Ticket ' + ${JSON.stringify(version)} + ' ' + reference },
      }))
    }
  `
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-plugin-registry-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const archives = new Map()
  for (const version of versions) {
    const root = join(dir, 'src-' + version, 'package')
    await mkdir(root, { recursive: true })
    const metadata = {
      name,
      version,
      type: 'module',
      exports: { '.': { import: './entry.js', default: './entry.js' } },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }
    await writeFile(join(root, 'package.json'), JSON.stringify(metadata))
    await writeFile(join(root, 'entry.js'), moduleSource(version))
    await writeFile(
      join(root, 'cordis.patch.yml'),
      JSON.stringify([{ insert: [{ id: 'demo-lookup', name }] }]),
    )
    const pack = join(dir, 'archive-' + version + '.tgz')
    await tar({ cwd: join(dir, 'src-' + version), file: pack, gzip: true }, ['package'])
    archives.set(version, await readFile(pack))
  }
  let base
  const registry = createServer((req, res) => {
    const url = decodeURIComponent(req.url ?? '')
    const archive = /^\/archive-(.+)\.tgz$/.exec(url)
    if (archive && archives.has(archive[1])) return res.end(archives.get(archive[1]))
    if (url !== '/' + name) {
      res.writeHead(404)
      return res.end()
    }
    const entries = Object.fromEntries(
      versions.map((version) => {
        const bytes = archives.get(version)
        return [
          version,
          {
            name,
            version,
            type: 'module',
            exports: { '.': { import: './entry.js', default: './entry.js' } },
            dsh: { bundle: { patch: './cordis.patch.yml' } },
            dist: {
              tarball: base + '/archive-' + version + '.tgz',
              integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
            },
          },
        ]
      }),
    )
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        name,
        versions: entries,
        'dist-tags': { latest: versions.at(-1) },
      }),
    )
  })
  registry.listen(0, '127.0.0.1')
  await once(registry, 'listening')
  const closeRegistry = () => {
    registry.closeAllConnections()
    return new Promise((resolveClose) => registry.close(() => resolveClose()))
  }
  t.after(() => {
    registry.closeAllConnections()
    registry.close()
  })
  base = 'http://127.0.0.1:' + registry.address().port
  const env = {
    ...process.env,
    npm_config_offline: 'false',
    npm_config_registry: base + '/',
    npm_config_cache: join(dir, 'cache'),
    HOME: dir,
  }
  const run = async (args) => {
    try {
      const { stdout } = await execute(process.execPath, [cli, ...args, '--json'], {
        cwd: dir,
        env,
        timeout: 60000,
      })
      return JSON.parse(stdout)
    } catch (error) {
      assert.ok(error.stderr, 'expected JSON error on stderr')
      return JSON.parse(String(error.stderr).trim().split('\n').at(-1))
    }
  }
  const install = (version, ...extra) =>
    run(['plugins', 'install', name + '@' + version, '--trust', ...extra])
  await writeFile(join(dir, 'package.json'), '{"name":"existing-app","private":true}\n')
  await writeFile(join(dir, 'package-lock.json'), '{"name":"untouched"}\n')
  return { dir, run, install, env, closeRegistry }
}

const registryPath = (dir) => join(dir, '.dsh-plugins', 'registry.v1.json')
const pluginsPath = (dir) => join(dir, 'plugins.json')
const readRegistryFile = async (dir) => JSON.parse(await readFile(registryPath(dir), 'utf8'))
const storeDir = (dir, selector) => join(dir, '.dsh-plugins', sha(selector))

async function tree(dir) {
  const files = {}
  async function walk(current, prefix) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.isDirectory()) await walk(full, rel)
      else if (entry.isFile()) files[rel] = (await readFile(full)).toString('base64')
    }
  }
  await walk(dir, '')
  return files
}

test('installs record history; replacing snapshots the previous store and rollback --trust restores it', async (t) => {
  const { dir, run, install } = await fixture(t)
  const first = await install('1.2.3')
  assert.equal(first.added, true)
  const firstFile = await readFile(pluginsPath(dir), 'utf8')
  const firstStore = storeDir(dir, name + '@1.2.3')
  const firstTree = await tree(firstStore)
  let registry = await readRegistryFile(dir)
  assert.equal(registry.version, 1)
  assert.equal(registry.plugins.length, 1)
  const id = registry.plugins[0].id
  assert.equal(registry.plugins[0].package, name)
  assert.equal(registry.plugins[0].version, '1.2.3')
  assert.equal(registry.plugins[0].selector, name + '@1.2.3')
  assert.equal(registry.plugins[0].kind, 'community')
  assert.equal(registry.plugins[0].trust, true)
  assert.deepEqual(registry.plugins[0].tools, ['lookup_ticket'])
  assert.equal(registry.plugins[0].previous, undefined)
  assert.equal(registry.plugins[0].history.length, 1)
  assert.equal((await lstat(registryPath(dir))).mode & 0o777, 0o600)

  const second = await install('1.3.0')
  assert.equal(second.added, false)
  assert.equal(second.updated, true)
  registry = await readRegistryFile(dir)
  const record = registry.plugins.find((item) => item.id === id)
  assert.equal(record.version, '1.3.0')
  assert.equal(record.previous.version, '1.2.3')
  assert.equal(record.previous.package, name)
  assert.equal(record.previous.selector, name + '@1.2.3')
  assert.match(record.previous.snapshot, /^\.rollback\/[^/]+\/[0-9a-f]{64}$/)
  assert.equal(record.history.length, 2)
  assert.deepEqual(
    record.history.map((item) => [item.action, item.version]),
    [['install', '1.2.3'], ['install', '1.3.0']],
  )
  const snapshotDir = join(dir, '.dsh-plugins', record.previous.snapshot)
  const snapshot = JSON.parse(await readFile(join(snapshotDir, 'manifest.json'), 'utf8'))
  assert.equal(snapshot.row.version, '1.2.3')
  assert.equal(snapshot.store.selector, name + '@1.2.3')
  assert.equal(snapshot.store.hash, sha(name + '@1.2.3'))
  assert.ok(snapshot.store.files.length > 0)
  assert.deepEqual(JSON.parse(await readFile(pluginsPath(dir), 'utf8'))[0].version, '1.3.0')

  // Remove the previous store so rollback must restore it from the snapshot.
  await rm(firstStore, { recursive: true, force: true })
  const preview = await run(['plugins', 'rollback', id])
  assert.equal(preview.ok, true)
  assert.equal(preview.executed, false)
  assert.equal(preview.plugin.version, '1.3.0')
  assert.equal(preview.previous.version, '1.2.3')
  await assert.rejects(lstat(firstStore), { code: 'ENOENT' })
  assert.equal((await readFile(pluginsPath(dir), 'utf8')).includes('"version": "1.3.0"'), true)
  const dry = await run(['plugins', 'rollback', id, '--dry-run'])
  assert.equal(dry.executed, false)
  await assert.rejects(lstat(firstStore), { code: 'ENOENT' })

  const rolledBack = await run(['plugins', 'rollback', id, '--trust'])
  assert.equal(rolledBack.ok, true)
  assert.equal(rolledBack.executed, true)
  assert.equal(rolledBack.plugin.version, '1.2.3')
  assert.equal(rolledBack.previous.version, '1.3.0')
  assert.equal(await readFile(pluginsPath(dir), 'utf8'), firstFile)
  assert.deepEqual(await tree(firstStore), firstTree)
  assert.equal((await loadPlugins(pluginsPath(dir)))[0].id, id)
  registry = await readRegistryFile(dir)
  const finalRecord = registry.plugins.find((item) => item.id === id)
  assert.equal(finalRecord.version, '1.2.3')
  assert.equal(finalRecord.previous, undefined)
  assert.deepEqual(
    finalRecord.history.map((item) => [item.action, item.version]),
    [['install', '1.2.3'], ['install', '1.3.0'], ['rollback', '1.2.3']],
  )
  // A consumed previous cannot be rolled back again.
  const again = await run(['plugins', 'rollback', id, '--trust'])
  assert.equal(again.code, 'INVALID_INPUT')
  assert.ok(again.message.endsWith('No previous plugin version recorded'))
})

test('rollback without a previous version fails with a fixed error and writes nothing', async (t) => {
  const { dir, run, install } = await fixture(t)
  const empty = await run(['plugins', 'registry'])
  assert.deepEqual(empty, { ok: true, version: 1, plugins: [] })
  const missing = await run(['plugins', 'rollback', 'dsh-demo-lookup'])
  assert.equal(missing.code, 'INVALID_INPUT')
  assert.ok(missing.message.endsWith('No previous plugin version recorded'))
  await assert.rejects(lstat(join(dir, '.dsh-plugins')), { code: 'ENOENT' })
  assert.equal(await readFile(pluginsPath(dir), 'utf8').catch(() => null), null)

  await install('1.2.3')
  const before = await readdir(join(dir, '.dsh-plugins'))
  const noPrevious = await run(['plugins', 'rollback', 'dsh-demo-lookup', '--dry-run'])
  assert.equal(noPrevious.code, 'INVALID_INPUT')
  assert.ok(noPrevious.message.endsWith('No previous plugin version recorded'))
  assert.deepEqual(await readdir(join(dir, '.dsh-plugins')), before)
})

test('corrupt, oversized, or symlinked registries fail closed and are never overwritten', async (t) => {
  const { dir, run, install } = await fixture(t)
  await install('1.2.3')
  const original = await readFile(registryPath(dir), 'utf8')
  const validStore = await tree(storeDir(dir, name + '@1.2.3'))

  // Corrupt JSON.
  await writeFile(registryPath(dir), '{"version":1,"plugins":[', { mode: 0o600 })
  for (const args of [
    ['plugins', 'registry'],
    ['plugins', 'install', name + '@1.3.0', '--trust'],
    ['plugins', 'rollback', 'dsh-demo-lookup', '--trust'],
  ]) {
    const result = await run(args)
    assert.equal(result.code, 'INVALID_INPUT')
    assert.ok(result.message.endsWith('Plugin install registry is corrupt or unreadable'))
  }
  assert.equal(await readFile(registryPath(dir), 'utf8'), '{"version":1,"plugins":[')

  // Oversized registry.
  const huge = 'x'.repeat(300 * 1024)
  await writeFile(registryPath(dir), huge, { mode: 0o600 })
  assert.equal((await run(['plugins', 'registry'])).code, 'INVALID_INPUT')
  assert.equal((await run(['plugins', 'install', name + '@1.3.0', '--trust'])).code, 'INVALID_INPUT')
  assert.equal(await readFile(registryPath(dir), 'utf8'), huge)

  // Wrong mode is rejected too.
  await rm(registryPath(dir))
  await writeFile(registryPath(dir), original, { mode: 0o644 })
  assert.equal((await run(['plugins', 'registry'])).code, 'INVALID_INPUT')
  await rm(registryPath(dir))
  await writeFile(registryPath(dir), original, { mode: 0o600 })

  // Symlinked registry file.
  const target = join(dir, 'decoy.json')
  await writeFile(target, original, { mode: 0o600 })
  await rm(registryPath(dir))
  await symlink(target, registryPath(dir))
  const linked = await run(['plugins', 'registry'])
  assert.equal(linked.code, 'INVALID_INPUT')
  await rm(registryPath(dir))
  await writeFile(registryPath(dir), original, { mode: 0o600 })
  assert.deepEqual(await tree(storeDir(dir, name + '@1.2.3')), validStore)
  assert.equal(JSON.parse(await readFile(pluginsPath(dir), 'utf8'))[0].version, '1.2.3')
})

test('corrupt or missing snapshots fail closed without a partial restore', async (t) => {
  const { dir, run, install } = await fixture(t)
  await install('1.2.3')
  const firstStore = storeDir(dir, name + '@1.2.3')
  const firstTree = await tree(firstStore)
  await install('1.3.0')
  const registry = await readRegistryFile(dir)
  const id = registry.plugins[0].id
  const record = registry.plugins[0]
  const snapshotDir = join(dir, '.dsh-plugins', record.previous.snapshot)
  const snapshot = JSON.parse(await readFile(join(snapshotDir, 'manifest.json'), 'utf8'))
  const beforeFile = await readFile(pluginsPath(dir), 'utf8')
  const beforeRegistry = await readFile(registryPath(dir), 'utf8')
  const secondStore = storeDir(dir, name + '@1.3.0')
  const secondTree = await tree(secondStore)

  // Tamper with one snapshot file.
  const entry = snapshot.store.files.find((file) => file.path.endsWith('entry.js'))
  assert.ok(entry)
  await writeFile(join(snapshotDir, 'store', entry.path), 'tampered')
  const corrupt = await run(['plugins', 'rollback', id, '--trust'])
  assert.equal(corrupt.code, 'INVALID_INPUT')
  assert.ok(corrupt.message.endsWith('Previous plugin snapshot is missing or corrupt'))
  assert.equal(await readFile(pluginsPath(dir), 'utf8'), beforeFile)
  assert.equal(await readFile(registryPath(dir), 'utf8'), beforeRegistry)
  assert.deepEqual(await tree(secondStore), secondTree)
  assert.deepEqual(await tree(firstStore), firstTree)

  // Remove the snapshot directory entirely.
  await rm(snapshotDir, { recursive: true, force: true })
  const missing = await run(['plugins', 'rollback', id, '--trust'])
  assert.equal(missing.code, 'INVALID_INPUT')
  assert.ok(missing.message.endsWith('Previous plugin snapshot is missing or corrupt'))
  assert.equal(await readFile(pluginsPath(dir), 'utf8'), beforeFile)
  assert.equal(await readFile(registryPath(dir), 'utf8'), beforeRegistry)
  assert.deepEqual(await tree(firstStore), firstTree)
})

test('dry-run and failed installs do not write the registry or snapshots', async (t) => {
  const { dir, run, install } = await fixture(t)
  const dry = await run(['plugins', 'install', name + '@1.2.3', '--trust', '--dry-run'])
  assert.equal(dry.dryRun, true)
  await assert.rejects(lstat(join(dir, '.dsh-plugins')), { code: 'ENOENT' })
  await assert.rejects(lstat(pluginsPath(dir)), { code: 'ENOENT' })

  const failed = await install('9.9.9')
  assert.equal(failed.code, 'INSTALL_FAILED')
  await assert.rejects(lstat(join(dir, '.dsh-plugins')), { code: 'ENOENT' })
  await assert.rejects(lstat(pluginsPath(dir)), { code: 'ENOENT' })
  assert.equal((await run(['plugins', 'registry'])).plugins.length, 0)

  await install('1.2.3')
  const beforeFile = await readFile(pluginsPath(dir), 'utf8')
  const beforeRegistry = await readFile(registryPath(dir), 'utf8')
  const beforeStore = await tree(storeDir(dir, name + '@1.2.3'))
  const conflict = await install('9.9.9')
  assert.equal(conflict.code, 'PLUGIN_CONFLICT')
  assert.equal(await readFile(pluginsPath(dir), 'utf8'), beforeFile)
  assert.equal(await readFile(registryPath(dir), 'utf8'), beforeRegistry)
  assert.deepEqual(await tree(storeDir(dir, name + '@1.2.3')), beforeStore)
  assert.equal(
    (await readdir(join(dir, '.dsh-plugins'))).some((item) => item === '.rollback'),
    false,
  )
})

test('rollback honors the install lock and never touches the network', async (t) => {
  const { dir, run, install, closeRegistry } = await fixture(t)
  await install('1.2.3')
  await install('1.3.0')
  const registry = await readRegistryFile(dir)
  const id = registry.plugins[0].id
  const beforeFile = await readFile(pluginsPath(dir), 'utf8')
  const beforeRegistry = await readFile(registryPath(dir), 'utf8')
  const lock = join(dir, '.dsh-app-install.lock')
  await writeFile(lock, 'another install', { mode: 0o600 })
  const blocked = await run(['plugins', 'rollback', id, '--trust'])
  assert.equal(blocked.code, 'PLUGIN_CONFLICT')
  assert.equal(await readFile(lock, 'utf8'), 'another install')
  assert.equal(await readFile(pluginsPath(dir), 'utf8'), beforeFile)
  assert.equal(await readFile(registryPath(dir), 'utf8'), beforeRegistry)
  await rm(lock)

  // Break the npm registry; rollback still works with no network.
  await closeRegistry()
  const result = await run(['plugins', 'rollback', id, '--trust'])
  assert.equal(result.ok, true)
  assert.equal(result.executed, true)
  assert.equal(result.plugin.version, '1.2.3')
  assert.equal(await readFile(join(dir, '.dsh-app-install.lock'), 'utf8').catch(() => null), null)
})

test('history is bounded to ten entries per plugin id', async (t) => {
  const { dir, install } = await fixture(t)
  await install('1.2.3')
  // Seed a full history window on the real record, then verify the next install drops the oldest.
  const registry = await readRegistryFile(dir)
  const record = registry.plugins[0]
  const template = record.history[0]
  record.history = Array.from({ length: 10 }, (_, index) => ({
    ...template,
    installedAt: '2026-01-01T00:00:0' + (index % 10) + '.000Z',
  }))
  await writeFile(registryPath(dir), JSON.stringify(registry, null, 2) + '\n', { mode: 0o600 })
  await install('1.3.0')
  const updated = await readRegistryFile(dir)
  const bounded = updated.plugins[0]
  assert.equal(bounded.history.length, 10)
  assert.equal(bounded.history[0].installedAt, '2026-01-01T00:00:01.000Z')
  assert.equal(bounded.history.at(-1).action, 'install')
  assert.equal(bounded.history.at(-1).version, '1.3.0')
})

test('manifest and catalog installs record registry entries without store snapshots', async (t) => {
  const { dir, run } = await fixture(t)
  // Catalog install resolves an already linked package and records the install.
  await mkdir(join(dir, 'node_modules'), { recursive: true })
  await symlink(
    resolve('node_modules', 'dsh-plugin-calculator'),
    join(dir, 'node_modules', 'dsh-plugin-calculator'),
    'junction',
  )
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'existing-app',
      private: true,
      dependencies: { 'dsh-plugin-calculator': '0.2.1' },
    }),
  )
  const catalog = await run(['plugins', 'install', 'calculator'])
  assert.equal(catalog.ok, true)
  assert.deepEqual(catalog.added, ['calculator'])
  let registry = await readRegistryFile(dir)
  assert.equal(registry.plugins.length, 1)
  assert.equal(registry.plugins[0].kind, 'package')
  assert.equal(registry.plugins[0].selector, 'dsh-plugin-calculator@0.2.1')
  assert.equal(registry.plugins[0].previous, undefined)
  assert.equal(registry.plugins[0].history.length, 1)
  assert.ok((await run(['plugins', 'rollback', 'calculator', '--trust'])).message.endsWith('No previous plugin version recorded'))

  // Manifest install records entries with kind manifest and no snapshot.
  const second = await fixture(t)
  await mkdir(join(second.dir, 'node_modules'), { recursive: true })
  await symlink(
    resolve('node_modules', 'dsh-plugin-calculator'),
    join(second.dir, 'node_modules', 'dsh-plugin-calculator'),
    'junction',
  )
  await writeFile(
    join(second.dir, 'package.json'),
    JSON.stringify({
      name: 'existing-app',
      private: true,
      dependencies: { 'dsh-plugin-calculator': '0.2.1' },
    }),
  )
  const manifestFile = join(second.dir, 'reviewed.json')
  await writeFile(
    manifestFile,
    JSON.stringify([
      {
        id: 'math',
        package: 'dsh-plugin-calculator',
        version: '0.2.1',
        tools: ['basic_arithmetic', 'evaluate_expression', 'scientific_calculation', 'unit_conversion'],
      },
    ]),
  )
  const manifest = await second.run(['plugins', 'install', '--manifest', 'reviewed.json'])
  assert.equal(manifest.ok, true)
  assert.deepEqual(manifest.added, ['math'])
  registry = await readRegistryFile(second.dir)
  const math = registry.plugins.find((item) => item.id === 'math')
  assert.equal(math.kind, 'manifest')
  assert.equal(math.previous, undefined)
  assert.equal(math.history.length, 1)
  assert.equal(
    (await readdir(join(second.dir, '.dsh-plugins'))).some((item) => item === '.rollback'),
    false,
  )
})

test('registry, history, and rollback preview expose bounded summaries without host paths or secrets', async (t) => {
  const { dir, run, install } = await fixture(t)
  const options = join(dir, 'options.json')
  await writeFile(
    options,
    JSON.stringify({ id: 'lookup', config: { label: 'SECRET_VALUE' }, contextIncludes: undefined }),
  )
  await install('1.2.3', '--options', options)
  await install('1.3.0', '--options', options)
  const registry = await run(['plugins', 'registry'])
  assert.equal(registry.ok, true)
  assert.equal(registry.version, 1)
  assert.equal(registry.plugins.length, 1)
  const record = registry.plugins[0]
  assert.equal(record.id, 'lookup')
  assert.equal(record.version, '1.3.0')
  assert.equal(record.previous.version, '1.2.3')
  assert.equal(record.history.length, 2)
  const history = await run(['plugins', 'history', 'lookup'])
  assert.deepEqual(history, { ok: true, id: 'lookup', history: record.history })
  const unknown = await run(['plugins', 'history', 'unknown'])
  assert.deepEqual(unknown, { ok: true, id: 'unknown', history: [] })
  const preview = await run(['plugins', 'rollback', 'lookup'])
  assert.equal(preview.executed, false)
  assert.equal(preview.previous.version, '1.2.3')
  for (const output of [registry, history, preview]) {
    const text = JSON.stringify(output)
    assert.equal(text.includes(dir), false, 'no absolute host path')
    assert.equal(text.includes('SECRET_VALUE'), false, 'no plugin config secret')
    assert.equal(text.includes('http'), false, 'no registry URL')
    assert.equal(text.includes('file:'), false, 'no file URL')
  }
  const registryText = await readFile(registryPath(dir), 'utf8')
  assert.equal(registryText.includes(dir), false)
  assert.equal(registryText.includes('SECRET_VALUE'), false)
  assert.equal(registryText.includes('http'), false)
})
