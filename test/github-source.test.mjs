import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { Header } from 'tar'
import { parseSelector, pinGithubSource, stageGithubSource } from '../dist/tooling/plugins/github-source.js'

const hash = 'a1'.repeat(20)
const base = 'github:team/tools'
const root = 'tools-' + hash
const spec = base + '#' + hash
const meta = { name: '@team/plugin', version: '1.2.0-rc.1' }
const index = 'export const name = "plugin"'
const files = [
  ['package.json', JSON.stringify(meta)],
  ['dist/index.js', index],
]

function archive(items, prefix = root + '/') {
  const blocks = []
  for (const [path, body = '', type = 'File', linkpath] of items) {
    const bytes = Buffer.from(body)
    const header = new Header({
      path: prefix + path,
      size: bytes.length,
      type,
      linkpath,
      mode: 0o777,
    })
    assert.equal(header.encode(), false)
    blocks.push(header.block, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
async function staging(t) {
  const parent = await mkdtemp(join(tmpdir(), 'dsh-git-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  return [parent, join(parent, 'source')]
}
const invalid = { code: 'INVALID_INPUT' }
const failed = { code: 'INSTALL_FAILED' }

test('pin a public repository once, preserve subfolders, and refuse ambiguous Git syntax before network I/O', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(hash + '\n'))
  assert.equal(
    await pinGithubSource(base + '/plugins/@team/test'),
    base + '/plugins/@team/test#' + hash,
  )
  assert.equal(await pinGithubSource(base + '#' + hash.toUpperCase()), spec)
  for (const value of [
    'github:team',
    base + '#main',
    base + '#' + hash + '0',
    base + '#' + hash + '#ref',
    base + '.git',
    base + '/..',
    base + '/plugins/%2e%2e',
    base + '/a\\b',
    base + '/x//y',
    base + '/node_modules/foo',
    base + '?x=1',
    'git+https://example.invalid/team/tools.git',
    'github:../repo',
    'github:team/.',
    'github:team/-bad:\\repo',
    'github:team/tools\n',
  ]) {
    await assert.rejects(pinGithubSource(value), invalid)
  }
  await assert.rejects(stageGithubSource(base, 'unused'), invalid)
  assert.equal(fetch.mock.calls.length, 1)
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://api.github.com/repos/team/tools/commits/HEAD')
  assert.equal(options.redirect, 'error')
  assert.ok(options.signal instanceof AbortSignal)
})
test('accept commit metadata, reject rate limits and malformed responses, keep response contents private', async (t) => {
  const responses = [
    Response.json({ sha: hash }),
    new Response('private-details', { status: 403 }),
    new Response('private-details'),
    Response.json({ sha: 'branch-name' }),
  ]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  assert.equal(await pinGithubSource(base), spec)
  for (let i = 0; i < 3; i++) {
    await assert.rejects(
      pinGithubSource(base),
      (e) => e.code === 'INSTALL_FAILED' && !e.message.includes('private-details'),
    )
  }
})

test('expand a pinned GitHub subpackage with ordinary npm ranges, excluding npm configuration and vendored dependencies', async (t) => {
  const [, dest] = await staging(t)
  const entry = {
    ...meta,
    dependencies: { '@team/lib': '^1.2.0', 'parser-kit': '>=1.0.0 <2' },
    scripts: { prepare: 'exit 9' },
  }
  const bytes = archive([
    ['package.json', 'not the selected package'],
    ['plugins/abc/dist/index.js', 'wrong prefix'],
    ['plugins/a/', '', 'Directory'],
    ['plugins/a/package.json', JSON.stringify(entry)],
    ['plugins/a/dist/index.js', index],
    ['plugins/a/.npmrc', 'registry=private-details'],
    ['plugins/a/node_modules/pkg/index.js', 'throw Error()'],
    ['plugins/a/.git/config', 'metadata'],
    ['plugins/a/package-lock.json', '{}'],
    ['plugins/a/npm-shrinkwrap.json', '{}'],
  ])
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(bytes))
  assert.deepEqual(await stageGithubSource(base + '/plugins/a#' + hash, dest), meta)
  assert.deepEqual((await readdir(dest)).sort(), ['dist', 'package.json'])
  assert.equal(await readFile(join(dest, 'dist/index.js'), 'utf8'), index)
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://codeload.github.com/team/tools/tar.gz/' + hash)
  assert.equal(options.redirect, 'error')
})

test('refuse archive traversal, ambiguous entries, special files and links without writing any files', async (t) => {
  const [parent, dest] = await staging(t)
  let bytes
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes))
  for (const bad of [
    ['../other.txt', 'extra'],
    ['bad/../../root', 'extra'],
    ['C:/bad'],
    ['bad\\..\\root'],
    ['bad.'],
    ['.'],
    ['/absolute'],
    ['a//b'],
    ['package.json', 'duplicate'],
    ['etc', '', 'SymbolicLink', '../outside'],
    ['link', '', 'Link', 'package.json'],
    ['pipe', '', 'FIFO'],
  ]) {
    bytes = archive([...files, bad])
    await assert.rejects(stageGithubSource(spec, dest), failed)
    assert.deepEqual(await readdir(parent), [])
  }
  for (bytes of [
    archive(files, 'wrong-root/'),
    archive([['/absolute', 'x']], ''),
    Buffer.from('not gzip'),
    gzipSync(archive(files)),
    archive([['index.js', 'missing manifest']]),
  ]) {
    await assert.rejects(stageGithubSource(spec, dest), failed)
    assert.deepEqual(await readdir(parent), [])
  }
})

test('reject dependency source changes and invalid package identity before installation', async (t) => {
  const [parent, dest] = await staging(t)
  let bytes
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes))
  const unsafe = [
    'file:../host',
    'link:/tmp/input',
    'https://example.invalid/x.tgz',
    'git+https://example.invalid/project',
    'workspace:*',
    'org/repo',
    'npm:other@1.0.0',
  ]
  const options = unsafe.map((version) => ({ dependencies: { lib: version } }))
  for (const extra of [
    ...options,
    { optionalDependencies: { lib: 'file:../path' } },
    { peerDependencies: { lib: 'latest' } },
    { devDependencies: { lib: 'workspace:*' } },
    { overrides: { lib: 'other/repo' } },
    { workspaces: ['packages/*'] },
    { name: 'node:fs' },
    { name: '../escape' },
    { version: 'latest' },
  ]) {
    bytes = archive([['package.json', JSON.stringify({ ...meta, ...extra })]])
    await assert.rejects(stageGithubSource(spec, dest), failed)
    assert.deepEqual(await readdir(parent), [])
  }
})

test('reject oversized downloads and leave a preexisting working tree untouched even on failure', async (t) => {
  const [parent, dest] = await staging(t)
  let response = new Response('too big', {
    headers: { 'content-length': String(32 * 1024 * 1024) },
  })
  t.mock.method(globalThis, 'fetch', async () => response)
  await assert.rejects(stageGithubSource(spec, dest), failed)
  assert.deepEqual(await readdir(parent), [])
  response = new Response(archive([...files, ['file', 'one'], ['file/sub', 'two']]))
  await assert.rejects(stageGithubSource(spec, dest), failed)
  assert.deepEqual(await readdir(parent), [])
  await mkdir(dest)
  await writeFile(join(dest, 'mine'), 'keep')
  response = new Response(archive(files))
  await assert.rejects(stageGithubSource(spec, dest), failed)
  assert.deepEqual(await readdir(dest), ['mine'])
})

test('selectors preserve Unicode and plus signs while reserving space for a commit', () => {
  const path = 'team/tools/packages/测试+工具'
  assert.deepEqual(parseSelector('github:' + path), {
    path,
    owner: 'team',
    repo: 'tools',
    dirs: ['packages', '测试+工具'],
    hash: undefined,
  })
  const maxLength = base + ('/' + 'a'.repeat(240)).repeat(3) + '/' + 'b'.repeat(242)
  assert.equal(maxLength.length + 41, 1024)
  assert.equal(parseSelector(maxLength + '#' + hash).hash, hash)
  assert.throws(() => parseSelector(maxLength + 'b'), invalid)
  assert.throws(() => parseSelector(base + '/x;run'), invalid)
})
