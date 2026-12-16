import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  communitySnapshot,
  defaultCommunityIndex,
  isCommunityPackage,
  searchCommunityPlugins,
} from '../dist/tooling/plugins/community-search.js'

const version = (value, range, source = { type: 'npm' }) => ({
  version: value,
  source,
  publishTimestamp: 1,
  ...(range ? { engines: { dsh: range } } : {}),
})
const packageRow = (name, versions = [version('1.0.0')]) => ({ name, versions })
const dataset = (plugins) => ({
  format: 1,
  title: 'Team plugins',
  metadata: {
    labels: { finance: { title: { en: 'Finance', zh: '财务' } } },
    categories: { utility: { title: { en: 'Utilities', zh: '实用工具' } } },
  },
  plugins,
})
async function local(t, plugins) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-community-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'index.json')
  await writeFile(file, JSON.stringify(dataset(plugins)))
  return { index: pathToFileURL(file), dir }
}
async function server(t, callback) {
  const http = createServer(callback)
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(async () => {
    http.closeAllConnections()
    await new Promise((resolve) => http.close(resolve))
  })
  return 'http://127.0.0.1:' + http.address().port
}

test('search ranks exact package names and all translated fields, pages without dropping the full count', async (t) => {
  const { index, dir } = await local(t, [
    packageRow('tax-receipt'),
    {
      ...packageRow('@example.org/tax'),
      title: { en: 'Invoice verifier', zh: '发票校验' },
      author: 'Alpha',
      icon: './only-for-display.svg',
      description: { en: 'Use receipts', ja: '検査\u001b\u202e' },
      metadata: { category: 'utility', labels: ['finance'], keywords: ['decimal'] },
    },
    packageRow('tax'),
    packageRow('sales-tax'),
  ])
  const first = await searchCommunityPlugins('TAX', { index, limit: 2 })
  assert.deepEqual([first.indexed, first.total, first.offset], [4, 4, 0])
  assert.deepEqual(
    first.matches.map((m) => m.package),
    ['tax', 'tax-receipt'],
  )
  const second = await searchCommunityPlugins('tax', { index: index.href, limit: 2, offset: 2 })
  assert.deepEqual(
    second.matches.map((m) => m.package),
    ['@example.org/tax', 'sales-tax'],
  )
  const result = await searchCommunityPlugins('发票 ALPHA 财务 工具 receipt Decimal 検査', {
    index,
  })
  assert.equal(result.total, 1)
  assert.equal(result.matches[0].selector, '@example.org/tax@1.0.0')
  assert.ok(!JSON.stringify(result).includes('svg'))
  assert.doesNotMatch(result.matches[0].summary, /[\p{Cc}\p{Cf}]/u)
  assert.equal((await searchCommunityPlugins('tax', { index, exact: true })).total, 1)
  assert.deepEqual(
    (await communitySnapshot(join(dir, 'index.json'))).map((m) => m.package),
    ['tax-receipt', '@example.org/tax', 'tax', 'sales-tax'],
  )
  assert.deepEqual(await readdir(dir), ['index.json'])
})

test('selection uses the pinned DSH runtime and stable SemVer preferences, with explicit version lookup', async (t) => {
  const { index } = await local(t, [
    packageRow('stable', [
      version('2.5.0'),
      version('2.12.0'),
      version('3.0.0-rc.1'),
      version('4.0.0', '>=999.0.0'),
    ]),
    packageRow('beta', [version('1.0.0-alpha.1'), version('1.0.0-beta.3', '>=0.2.2-rc.1')]),
    packageRow('future', [version('7.0.0', '>=999.0.0')]),
    packageRow('dsh-plugin-calculator', [version('0.2.1')]),
  ])
  const [stable, beta, future, known] = await communitySnapshot(index)
  assert.equal(stable.selector, 'stable@2.12.0')
  assert.equal(beta.selector, 'beta@1.0.0-beta.3')
  assert.equal(future.compatible, false)
  assert.equal(future.selector, null)
  assert.equal(future.unavailableReason, 'incompatible')
  assert.equal(known.catalogId, 'calculator')
  const pin = (version) => searchCommunityPlugins('stable', { index, version, exact: true })
  assert.equal((await pin('3.0.0-rc.1')).matches[0].selector, 'stable@3.0.0-rc.1')
  assert.equal((await pin('4.0.0')).matches[0].selector, null)
  assert.equal((await pin('3.0.0')).total, 0)
})

test('git, private registries and reserved package names never yield default npm install selectors', async (t) => {
  const { index } = await local(t, [
    packageRow('dsh-plugin-calculator', [
      version('0.2.1', undefined, { type: 'npm', registry: 'https://private.invalid/' }),
    ]),
    packageRow('dsh-message-datetime', [
      version('0.1.3', undefined, {
        type: 'git',
        url: 'https://example.invalid/team/plugins',
        commit: 'a'.repeat(40),
        path: 'private-folder',
      }),
    ]),
    packageRow('fs'),
  ])
  const matches = await communitySnapshot(index)
  assert.deepEqual(
    matches.map((m) => m.unavailableReason),
    ['custom-registry', 'git', 'invalid-package'],
  )
  for (const m of matches) {
    assert.equal(m.selector, null)
    assert.equal(m.catalogId, null)
  }
  assert.doesNotMatch(JSON.stringify(matches), /private|example.invalid/)
  for (const invalid of [
    'fs',
    'path',
    'node:path',
    '--global',
    '../file',
    'untrusted@latest',
    '@x/file;id',
    'constructor',
    'node_modules',
    'favicon.ico',
    'x'.repeat(215),
    null,
  ])
    assert.equal(isCommunityPackage(invalid), false)
  assert.equal(isCommunityPackage('@example.org/third-party'), true)
})

test('only the index is requested. Search, full snapshot and no results avoid all named external resources', async (t) => {
  const urls = []
  const origin = await server(t, (req, res) => {
    urls.push(req.url)
    res.end(
      JSON.stringify(
        dataset([
          {
            ...packageRow('dsh-example'),
            icon: './unrequested',
            title: { zh: '取整', en: 'Round' },
          },
        ]),
      ),
    )
  })
  const index = origin + '/index.json'
  const data = await searchCommunityPlugins('取整', { index: new URL(index) })
  assert.equal(data.matches[0].selector, 'dsh-example@1.0.0')
  assert.equal((await communitySnapshot(index)).length, 1)
  assert.equal((await searchCommunityPlugins('private term', { index })).total, 0)
  assert.deepEqual(urls, ['/index.json', '/index.json', '/index.json'])
  assert.equal(new URL(defaultCommunityIndex).protocol, 'https:')
})

test('reject redirects, invalid and oversized indexes, and timeouts without returning private data', async (t) => {
  const urls = []
  const origin = await server(t, (req, res) => {
    urls.push(req.url)
    if (req.url === '/redirect') return res.writeHead(302, { Location: '/forbidden' }).end()
    if (req.url === '/big')
      return res.writeHead(200, { 'Content-Length': String(33 * 1024 * 1024) }).end('private')
    if (req.url === '/timeout') return res.write('[')
    if (req.url === '/invalid') return res.end('{"format": "private"}')
    return res.writeHead(403).end('private')
  })
  for (const [path, code] of [
    ['/redirect', 'RUNTIME_FAILED'],
    ['/big', 'INVALID_OUTPUT'],
    ['/invalid', 'INVALID_OUTPUT'],
    ['/private', 'RUNTIME_FAILED'],
    ['/timeout', 'ABORTED'],
  ]) {
    await assert.rejects(
      searchCommunityPlugins('private', {
        index: origin + path,
        timeoutMs: path === '/timeout' ? 90 : 2000,
      }),
      (error) =>
        error.code === code &&
        !error.message.includes('private') &&
        !error.message.includes(origin),
    )
  }
  assert.ok(!urls.includes('/forbidden'))
  await assert.rejects(
    searchCommunityPlugins('private', {
      index: origin + '/cancel',
      signal: AbortSignal.abort(Error('private')),
    }),
    { code: 'ABORTED' },
  )
  assert.ok(!urls.includes('/cancel'))
})

test('reject URL credentials, remote plaintext and invalid options before network access', async () => {
  for (const index of [
    'https://a:b@private.invalid/index',
    'http://private.invalid/index',
    'file://remote.invalid/index',
    'ftp://private.invalid/index',
    'https://private.invalid/#token',
  ])
    await assert.rejects(searchCommunityPlugins('', { index }), { code: 'INVALID_INPUT' })
  for (const opts of [
    { limit: 101 },
    { limit: 0 },
    { offset: -1 },
    { version: 'latest' },
    { exact: true },
    { timeoutMs: 0 },
    { unexpected: true },
  ]) {
    await assert.rejects(searchCommunityPlugins('', opts), { code: 'INVALID_INPUT' })
  }
})
