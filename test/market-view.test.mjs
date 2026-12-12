import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { browsePlugins } from '../dist/market-view.js'
import { searchPlugins } from '@yuhangwu97/dsh-app-sdk'

async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-browse-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return (name) => join(dir, name)
}

async function read(file) {
  const html = await readFile(file, 'utf8')
  const data = JSON.parse(
    html.match(/<script id="data" type="application\/json">(.*?)<\/script>/s)[1],
  )
  return { html, data }
}

const { id, package: pkg, version } = searchPlugins('calculator').find((p) => p.id === 'calculator')
const pin = { id, package: pkg, version }
const passed = {
  ok: true,
  code: 'PASS',
  toolCount: 4,
  verifiedTools: ['evaluate_expression'],
  contextChecks: 0,
}
const failed = { ok: false, code: 'MISSING_RECEIPT' }
const report = {
  schemaVersion: 1,
  sdk: '0.1.0',
  node: 'v24.9.0',
  platform: 'linux',
  arch: 'x64',
  client: '0.2.2-rc.5',
  runtime: '0.2.2-rc.5',
  profile: 'sdk-minimal',
  ok: true,
  plugins: [{ index: 0, ...pin, ...passed }],
  combined: passed,
}
const plugin = (name, title, registry) => ({
  name,
  title,
  versions: [{ version, source: { type: 'npm', registry }, publishTimestamp: 1 }],
})
const index = (...plugins) => JSON.stringify({ format: 1, title: 'Offline', plugins })

test('CLI renders the SDK catalog offline with no implicit probe, install or overwrite', async (t) => {
  const file = await project(t)
  const result = JSON.parse(
    execFileSync(
      process.execPath,
      [resolve('dist/cli.js'), 'plugins', 'browse', 'market.html', '--json'],
      {
        cwd: file('.'),
        encoding: 'utf8',
        env: { ...process.env, HOME: file('.'), npm_config_offline: 'true' },
      },
    ),
  )
  assert.deepEqual(result, {
    ok: true,
    created: 'market.html',
    entries: searchPlugins().length,
    indexed: 0,
    reportEntries: 0,
  })
  const { html, data } = await read(file('market.html'))
  assert.deepEqual(
    data.items.map((i) => i.catalog),
    searchPlugins(),
  )
  assert.ok(data.items.every((i) => !i.check))
  assert.match(html, /default-src 'none'/)
  for (const tag of ['script', 'style']) {
    const content = html.split('<' + tag + '>')[1].split('</' + tag + '>')[0]
    const digest = createHash('sha256').update(content).digest('base64')
    assert.ok(html.includes(tag + "-src 'sha256-" + digest + "'"))
  }
  await assert.rejects(browsePlugins([file('market.html')]), { code: 'EEXIST' })
  assert.equal(await readFile(file('market.html'), 'utf8'), html)
  assert.deepEqual(await readdir(file('.')), ['market.html'])
})

test('external metadata remains inert, and only reviewed catalog pins carry install details', async (t) => {
  const file = await project(t)
  const hostile = '</script><script>alert(1)</script>'
  await writeFile(file('index.json'), index(plugin(pkg, hostile), plugin('unlisted', hostile)))
  await writeFile(
    file('report.json'),
    JSON.stringify({
      ...report,
      config: 'PRIVATE_VALUE',
      plugins: [{ ...report.plugins[0], args: 'PRIVATE_VALUE' }],
    }),
  )
  await browsePlugins([
    file('view.html'),
    '--report',
    file('report.json'),
    '--index',
    file('index.json'),
  ])
  const { data, html } = await read(file('view.html'))
  assert.doesNotMatch(
    html,
    /PRIVATE_VALUE|alert\(1\)<\/script>|\.innerHTML|document\.write|src="https?:/,
  )
  assert.equal(html.match(/<\/script>/g).length, 2)
  assert.equal(data.indexed, 2)
  assert.equal(data.items.length, searchPlugins().length + 1)
  const row = data.items.find((i) => i.catalog?.id === id)
  assert.equal(row.market.title, hostile)
  assert.deepEqual(row.check.verifiedTools, ['evaluate_expression'])
  const added = data.items.find((i) => i.package === 'unlisted')
  assert.equal(added.market.title, hostile)
  assert.equal(added.catalog, undefined)
  assert.equal(added.check, undefined)
})

test('custom registry and other versions stay separate from SDK checks, including failed combinations', async (t) => {
  const file = await project(t)
  await writeFile(file('index.json'), index(plugin(pkg, 'Elsewhere', 'https://example.invalid/')))
  const entries = [
    { index: 0, ...pin, version: '7.8.9', ...passed },
    { index: 1, ...pin, ...failed },
    { index: 2, ok: false, code: 'INVALID_MANIFEST' },
  ]
  const combined = { ok: false, code: 'SKIPPED_INVALID_MANIFEST' }
  await writeFile(
    file('checks.json'),
    JSON.stringify({ ...report, ok: false, plugins: entries, combined }),
  )
  await browsePlugins([
    file('test.html'),
    '--index',
    file('index.json'),
    '--report',
    file('checks.json'),
  ])
  const { data } = await read(file('test.html'))
  assert.deepEqual(data.report.combined, combined)
  assert.deepEqual(data.items.find((i) => i.catalog?.id === id).check, entries[1])
  assert.equal(data.items.find((i) => i.market).check, undefined)
  assert.equal(data.items.find((i) => i.market).catalog, undefined)
  const other = data.items.find((i) => i.version === '7.8.9')
  assert.deepEqual(other.check, entries[0])
  assert.equal(other.catalog, undefined)
})

test('bad flags, unreadable input and inconsistent reports produce no page', async (t) => {
  const file = await project(t)
  const bad = file('bad.json')
  const output = file('market.html')
  await writeFile(bad, JSON.stringify({ ...report, ok: false }))
  for (const args of [
    [],
    [file('not-html.json')],
    [output, '--index'],
    [output, '--report', bad],
    [output, '--index', bad],
    [output, '--report', bad, '--report', bad],
    [output, '--fetch', 'untrusted'],
  ])
    await assert.rejects(browsePlugins(args), { code: 'INVALID_INPUT' })
  assert.deepEqual(await readdir(file('.')), ['bad.json'])
})
