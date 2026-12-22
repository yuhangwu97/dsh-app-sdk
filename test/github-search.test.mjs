import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { searchGithubPlugins } from '@yuhangwu97/dsh-app-sdk/tooling'
import { githubSnapshot } from '../dist/tooling/plugins/github-search.js'

const basic = {
  name: 'Ledger',
  owner: 'Example',
  url: 'https://github.com/Example/ledger',
  npm: null,
  version: null,
  category: 'tools',
  description: { zh: '核对账单', en: 'Check invoices' },
  capabilities: ['network'],
  install: 'do not copy or run this command',
  tarball: 'https://invalid.example/ignored.tgz',
}
const nested = {
  ...basic,
  name: 'Ledger#refunds',
  url: 'https://github.com/Example/ledger/tree/main/packages/@shop/refund-v2.1+demo',
}
const data = {
  categories: { tools: { zh: '工具', en: 'Tools' } },
  plugins: [
    nested,
    { ...basic, npm: 'existing-package', version: '0.1.0' },
    basic,
    {
      ...basic,
      owner: 'Shop',
      name: 'order-reader',
      url: 'https://github.com/Shop/order-reader',
      description: 'See Ledger for invoices',
    },
  ],
}
async function file(t, value) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-github-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const index = join(dir, 'plugins.json')
  await writeFile(index, JSON.stringify(value))
  return index
}

test('GitHub-only search handles package subdirectories, bilingual text, ranking, categories and paging', async (t) => {
  const index = await file(t, data)
  const first = await searchGithubPlugins('Ledger', { index, limit: 1 })
  assert.equal(first.indexed, 3)
  assert.equal(first.total, 3)
  assert.equal(first.offset, 0)
  assert.equal(first.matches.length, 1)
  assert.equal(first.matches[0].selector, 'github:Example/ledger')
  assert.equal(first.matches[0].version, 'HEAD')
  const next = await searchGithubPlugins('ledger', {
    index: pathToFileURL(index),
    offset: 1,
    limit: 1,
  })
  assert.equal(next.matches[0].selector, 'github:Example/ledger/packages/@shop/refund-v2.1+demo')
  assert.equal(next.matches[0].repository, nested.url)
  assert.equal(next.matches[0].source, 'github')
  assert.equal((await searchGithubPlugins('EXAMPLE 工具 核对 InVOICES', { index })).total, 2)
  assert.equal((await searchGithubPlugins('network', { index })).total, 3)
  const snapshot = await githubSnapshot(index)
  assert.deepEqual(
    snapshot.map((p) => p.package),
    ['Ledger#refunds', 'Ledger', 'order-reader'],
  )
  assert.doesNotMatch(JSON.stringify(snapshot), /do not copy|ignored.tgz|existing-package/)
})

test('selectors use validated GitHub paths, never commands, unverified owners or normalized dot segments', async (t) => {
  const repo = 'https://github.com/Example/ledger'
  const bad = [
    'http://github.com/Example/ledger',
    'https://github.com.invalid/Example/ledger',
    'https://user@github.com/Example/ledger',
    'https://github.com/Example/..',
    ...[
      '?arg=1',
      '#ref',
      '/blob/main/file',
      '/tree/../foo',
      '/tree/main/%2E%2E',
      '/tree/main/./x',
      '/tree/main/../x',
      '/tree/main/x//y',
      '/tree/main/x;echo',
      '/tree/main/$HOME',
      '/tree/main/a\\b',
      '/tree/main/x#ref',
    ].map((x) => repo + x),
  ]
  const index = await file(t, {
    plugins: [
      ...bad.map((url) => ({ ...basic, url })),
      { ...basic, owner: 'different' },
      { ...basic, npm: '' },
      {
        ...basic,
        url: repo + '/tree/master/node_modules',
        description: 'legitimate\ntext\u001b\u202e',
      },
    ],
  })
  const list = await githubSnapshot(index)
  assert.equal(list.length, 1)
  assert.equal(list[0].selector, null)
  assert.equal(list[0].summary, 'legitimate text')
})

test('GitHub selectors follow installer path rules, including Unicode and pin length limits', async (t) => {
  const dirs = ['工具包/v2+demo', 'con', '.git', 'bad.', Array(6).fill('s'.repeat(169)).join('/')]
  const index = await file(t, {
    plugins: dirs.map((path) => ({
      name: 'repo#path',
      url: basic.url + '/tree/dev/' + path,
    })),
  })
  const { matches } = await searchGithubPlugins('', { index })
  assert.deepEqual(
    matches.map((m) => m.selector),
    ['github:Example/ledger/工具包/v2+demo', null, null, null, null],
  )
})

test('invalid options and a format-1 market file cannot become GitHub install candidates', async (t) => {
  const index = await file(t, { format: 1, plugins: [basic] })
  await assert.rejects(githubSnapshot(index), { code: 'INVALID_INPUT' })
  for (const options of [
    { limit: 0 },
    { limit: 101 },
    { offset: -1 },
    { offset: 0.1 },
    { index: 'http://example.invalid/plugins.json' },
  ])
    await assert.rejects(searchGithubPlugins('', options), { code: 'INVALID_INPUT' })
  await assert.rejects(searchGithubPlugins('x'.repeat(513), { index }), { code: 'INVALID_INPUT' })
  await assert.rejects(searchGithubPlugins('', { index, signal: AbortSignal.abort() }), {
    code: 'ABORTED',
  })
})

test('query stays local, redirects are not followed and oversized community JSON is rejected', async (t) => {
  const paths = []
  const server = createServer((req, res) => {
    paths.push(req.url)
    if (req.url === '/redirect') return res.writeHead(302, { location: '/secret' }).end()
    if (req.url === '/large')
      return res.writeHead(200, { 'content-length': String(32 * 1024 * 1024 + 1) }).end()
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data))
  })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  assert.equal((await searchGithubPlugins('ledger', { index: base + '/plugins.json' })).total, 3)
  await assert.rejects(githubSnapshot(base + '/redirect'), { code: 'RUNTIME_FAILED' })
  await assert.rejects(githubSnapshot(base + '/large'), { code: 'INVALID_OUTPUT' })
  assert.deepEqual(paths, ['/plugins.json', '/redirect', '/large'])
})
