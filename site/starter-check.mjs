import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { validReport } from './assets/compatibility.js'
import { execFileSync } from 'node:child_process'
import { starterFiles as generate, starterPackage, clients } from './assets/starter.js'
import { directorySelector } from '../src/tooling/plugins/market-page.ts'

export function checkStarters(read) {
  const { version, assets, sdkIntegrity } = JSON.parse(
    readFileSync(new URL('./preview.json', import.meta.url), 'utf8'),
  )
  const lock = read('assets/starter-' + version + '.lock.json')
  const { packages } = JSON.parse(lock)
  const sdk = 'node_modules/@yuhangwu97/dsh-app-sdk'
  assert.deepEqual(packages[''].dependencies, starterPackage(version).dependencies)
  assert.equal(packages[sdk].integrity, sdkIntegrity)
  assert.equal(packages[sdk].version, version)
  assert.equal(packages[sdk].resolved, packages[''].dependencies['@yuhangwu97/dsh-app-sdk'])
  for (const [path, dep] of Object.entries(packages)) {
    if (!path || path === sdk) continue
    assert(!dep.dev && dep.integrity && dep.resolved.startsWith('https://registry.npmjs.org/'))
  }
  const templates = JSON.parse(read('assets/plugin-clients.json'))
  const starterFiles = (options) => generate({ ...options, lock, templates })
  const original = read('preview/plugins/offline.html')
  assert.equal(createHash('sha256').update(original).digest('hex'), assets['plugin-directory.html'])
  const online = read('preview/plugins/index.html')
  const data = (html) =>
    JSON.parse(html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/)[1])
  const { items } = data(original)
  assert.deepEqual(data(online).items, items)
  for (const tag of ['script', 'style']) {
    const block = online.split('<' + tag + '>')[1].split('</' + tag + '>')[0]
    const digest = createHash('sha256').update(block).digest('base64')
    assert(online.includes(tag + "-src 'sha256-" + digest + "'"))
  }
  const { selectors, settings } = JSON.parse(read('assets/plugin-pins.json'))
  assert.deepEqual(selectors, [...new Set(items.map(directorySelector).filter(Boolean))].sort())
  const allowed = new Set(selectors)
  for (const selector of selectors) {
    const files = starterFiles({ selector, version, ...settings[selector] })
    const plugin = JSON.parse(files['plugin.json'])
    assert.deepEqual(plugin, { selector, ...settings[selector] })
    assert.equal(files['args.json'].trim(), '{}')
    assert.equal(JSON.parse(files['package.json']).private, true)
  }
  const calls = JSON.parse(read('assets/community-checks.json')).calls
  for (const { selector, tool, args } of calls) {
    assert(allowed.has(selector.split('#')[0]), 'Missing sample ' + selector)
    const files = starterFiles({ selector, version, tool, args })
    assert.deepEqual(JSON.parse(files['plugin.json']), { selector, tool })
    assert.deepEqual(JSON.parse(files['args.json']), args)
    assert(files['README.md'].includes('npm run call -- ' + tool + ' args.json'))
    assert.equal(files['package-lock.json'], lock)
    for (const prefix of ['', 'en/']) {
      assert(
        read(prefix + 'preview/connect/index.html').includes(
          'href="#' + encodeURIComponent(selector) + '"',
        ),
      )
      assert(
        read(prefix + 'preview/index.html').includes(
          '/preview/connect/#' + encodeURIComponent(selector),
        ),
      )
    }
  }
  for (const [target, client] of Object.entries(clients)) {
    for (const lang of ['zh', 'en']) {
      const sample = calls[0]
      const files = starterFiles({ ...sample, sample, version, target, lang })
      const pkg = JSON.parse(files['package.json'])
      assert.equal(pkg.dshClient, target)
      assert.equal(pkg.scripts.start, client.command + ' tools')
      assert.equal(pkg.scripts.verify, 'node verify.mjs')
      assert(files[client.file].length > 200)
      assert(files['README.md'].includes('npm run quickstart -- --trust --call'))
      assert.deepEqual(JSON.parse(files['expected.json']), sample)
      const changed = starterFiles({
        ...sample,
        sample,
        version,
        target,
        lang,
        args: { value: 'different' },
      })
      assert.equal(JSON.parse(changed['expected.json']), null)
      for (const name of ['app.mjs', 'verify.mjs', client.file, 'package.json'])
        assert.equal(files[name], changed[name])
    }
    const report = {
      schema: 'dsh-compat/1',
      sdk: version,
      node: process.version,
      client: target,
      checkedAt: new Date().toISOString(),
      selector: calls[0].selector,
      tool: calls[0].tool,
      tools: [calls[0].tool],
      contextChecked: false,
      stages: { install: 'pass', discovery: 'pass', call: 'pass' },
    }
    assert(validReport(report))
    assert(!validReport({ ...report, tools: [] }))
    assert(!validReport({ ...report, selector: 'github:team/plugin' }))
    assert(!validReport({ ...report, stages: { ...report.stages, discovery: 'fail' } }))
    assert(validReport({ ...report, stages: { ...report.stages, call: 'executed' } }))
    assert(
      validReport({
        ...report,
        tool: null,
        tools: [],
        contextChecked: true,
        stages: { ...report.stages, call: 'skip' },
      }),
    )
  }
  execFileSync(process.execPath, ['--input-type=module', '--check'], { input: templates['verify.mjs'] })
  assert.throws(() => starterFiles({ version, selector: calls[0].selector, target: '../' }))
  const pin = 'github:team/repo/plugins/one'
  const opts = { selector: pin, version, lang: 'en' }
  const unpinned = starterFiles(opts)
  assert.match(unpinned['README.md'], /--trust SHA/)
  assert.doesNotMatch(unpinned['README.md'], /quickstart/)
  assert.doesNotMatch(
    starterFiles({ ...opts, selector: pin + '#' + 'f'.repeat(40) })['README.md'],
    /--trust SHA/,
  )
  for (const selector of [
    'other@latest',
    'x@1.0.0;id',
    '@scope/pkg@^1.2.0',
    pin + '#main',
    pin + '/..',
    pin + '/.git',
    'https://example.org',
  ]) {
    assert.throws(() => starterFiles({ selector, version }))
  }
  for (const bad of [
    { version: 'latest' },
    { tool: 'x && y', args: {} },
    { tool: 'calc', args: [] },
    { tool: 'calc', args: { input: 'a'.repeat(64000) } },
  ]) {
    assert.throws(() => starterFiles({ ...opts, ...bad }))
  }
  const args = { input: '</script>\n\`echo 1\`' }
  const customized = starterFiles({ ...opts, tool: 'test_tool', args })
  assert.equal(customized['app.mjs'], unpinned['app.mjs'])
  assert.equal(customized['package.json'], unpinned['package.json'])
  assert.deepEqual(JSON.parse(customized['args.json']), args)
  console.log('Checked ' + selectors.length + ' project sources and ' + calls.length + ' recorded calls')
}
