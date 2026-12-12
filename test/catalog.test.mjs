import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm, readdir, mkdir, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { searchPlugins, loadProfilePlugins } from '@yuhangwu97/dsh-app-sdk'

const cli = resolve('dist/cli.js')
const [calculator, clock] = JSON.parse(await readFile('examples/plugins.json', 'utf8'))

async function project(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-catalog-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ private: true, name: 'catalog-check', ...extra }),
  )
  return dir
}
function run(cwd, args, code = 0) {
  // No network access is required. Each test has an isolated, empty npm cache.
  const proc = spawnSync(process.execPath, [cli, 'plugins', ...args, '--json'], {
    cwd,
    encoding: 'utf8',
    timeout: 20000,
    env: {
      ...process.env,
      HOME: cwd,
      npm_config_offline: 'true',
      npm_config_cache: join(cwd, '.cache'),
    },
  })
  assert.equal(proc.status, code, proc.stderr)
  assert.ok(!(proc.stdout + proc.stderr).includes('PRIVATE_VALUE'))
  return JSON.parse(code ? proc.stderr : proc.stdout)
}
async function linkPackage(dir, entry) {
  await mkdir(join(dir, 'node_modules'), { recursive: true })
  await symlink(
    resolve('node_modules', entry.package),
    join(dir, 'node_modules', entry.package),
    'junction',
  )
}

test('bilingual search by id, tool and package returns independent catalog entries', () => {
  const items = searchPlugins()
  assert.equal(new Set(items.map((p) => p.id)).size, items.length)
  assert.ok(items.every((p) => p.summary && p.tools && p.version))
  assert.equal(searchPlugins('计算')[0].id, 'calculator')
  assert.equal(searchPlugins('TODO_WRITE')[0].id, 'todo')
  assert.equal(searchPlugins('noatmark-dsh-plugin')[0].id, 'noatmark')
  items[0].tools.push('unexpected')
  assert.deepEqual(searchPlugins('unexpected'), [])
})

test('install preview does not touch the project, even when passed duplicate selectors', async (t) => {
  const dir = await project(t)
  const before = await readFile(join(dir, 'package.json'), 'utf8')
  const result = run(dir, ['install', 'calculator', 'dsh-plugin-calculator@0.2.1', 'clock', '--dry-run'])
  assert.deepEqual(result.packages, ['dsh-plugin-calculator@0.2.1', 'dsh-message-datetime@0.1.3'])
  assert.deepEqual(result.added, ['calculator', 'clock'])
  assert.deepEqual(await readdir(dir), ['package.json'])
  assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), before)
  assert.deepEqual(run(dir, ['list']).plugins, [])
})

test('only catalog pins may reach npm and ranges cannot be silently replaced', async (t) => {
  const dir = await project(t, { dependencies: { [calculator.package]: '^0.2.1' } })
  for (const key of ['file:./PRIVATE_VALUE', 'dsh-plugin-calculator@latest', '--global', 'unknown']) {
    assert.equal(run(dir, ['install', key], 1).code, 'INVALID_INPUT')
  }
  assert.equal(run(dir, ['install', 'calculator'], 1).code, 'PLUGIN_CONFLICT')
  assert.deepEqual(await readdir(dir), ['package.json'])
})

test('adding a resolved package preserves user configuration and repeating it is a no-op', async (t) => {
  const dir = await project(t, { dependencies: { [calculator.package]: calculator.version } })
  await linkPackage(dir, calculator)
  const file = join(dir, 'plugins.json')
  const user = { ...clock, config: { timeZone: 'UTC', field: 'PRIVATE_VALUE' } }
  await writeFile(file, JSON.stringify([user]))
  assert.deepEqual(run(dir, ['install', 'calculator']).added, ['calculator'])
  const saved = await readFile(file, 'utf8')
  assert.deepEqual(JSON.parse(saved), [user, calculator])
  assert.deepEqual(run(dir, ['install', 'calculator']).packages, [])
  assert.equal(await readFile(file, 'utf8'), saved)
  assert.deepEqual(
    run(dir, ['list']).plugins.map((p) => p.resolved),
    [false, true],
  )
})

test('npm failure and conflicting manifests do not activate half-installed plugins', async (t) => {
  const dir = await project(t)
  const file = join(dir, 'plugins.json')
  const saved = JSON.stringify([clock])
  await writeFile(file, saved)
  assert.equal(run(dir, ['install', 'calculator'], 1).code, 'INSTALL_FAILED')
  assert.equal(await readFile(file, 'utf8'), saved)
  const edited = JSON.stringify([{ ...calculator, version: '0.0.1' }])
  await writeFile(file, edited)
  assert.equal(run(dir, ['install', 'calculator'], 1).code, 'PLUGIN_CONFLICT')
  assert.equal(await readFile(file, 'utf8'), edited)
  await writeFile(join(dir, '.dsh-app-install.lock'), 'locked')
  assert.equal(run(dir, ['install', 'clock'], 1).code, 'PLUGIN_CONFLICT')
  assert.equal(await readFile(join(dir, '.dsh-app-install.lock'), 'utf8'), 'locked')
})

test('explicit profile import requires supported bundles, pinned versions and unmodified layers', async (t) => {
  const dir = await project(t)
  async function profile(version, bundle = calculator.package) {
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        dependencies: { [calculator.package]: version },
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-sdk-minimal', bundle] } },
      }),
    )
  }
  for (const filename of ['cordis.yml', 'cordis.patch.yml'])
    await writeFile(join(dir, filename), '# default\n[]\n')
  await profile(calculator.version)
  await assert.rejects(loadProfilePlugins(dir), { code: 'INVALID_INPUT' })
  await linkPackage(dir, calculator)
  const [plugin] = await loadProfilePlugins(pathToFileURL(dir))
  assert.equal(plugin.id, 'calculator')
  assert.equal(plugin.entry, import.meta.resolve(calculator.package))
  await profile('^0.2.1')
  await assert.rejects(loadProfilePlugins(dir), { code: 'INVALID_INPUT' })
  await profile('1.0.0', 'other-package')
  await assert.rejects(loadProfilePlugins(dir), { code: 'INVALID_INPUT' })
  await profile(calculator.version)
  await writeFile(join(dir, 'cordis.patch.yml'), '- id: calculator\n  disabled: true')
  await assert.rejects(loadProfilePlugins(dir), { code: 'INVALID_INPUT' })
})
