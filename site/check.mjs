import { checkQuality } from './quality.mjs'
import { checkKits } from './kits-check.mjs'
import { checkTemplates } from './templates-check.mjs'
import { checkFlow } from './flow-check.mjs'
import { checkStarters } from './starter-check.mjs'
import { sdkInstall } from './layout.mjs'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const out = resolve(process.env.SITE_OUT || 'dist')
const base = new URL('https://yuhangwu97.github.io/dsh-app-sdk/')
const read = (file) => readFileSync(join(out, file), 'utf8')
const files = new Set(
  readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(out, join(entry.parentPath, entry.name)).split(sep).join('/')),
)

// The build verifies release assets before rendering the online directory. The
// generated lab pages are real HTML: scan their nav links and anchors, ignoring only
// the embedded JSON directory payload inside <script id="data" type="application/json">.
const labs = new Set([
  'preview/plugins/index.html',
  'preview/plugins/offline.html',
  'preview/knowledge/index.html',
])
const embeddedData = /<script\b[^>]*\bid\s*=\s*(["'])data\1[^>]*>[\s\S]*?<\/script>/gi
const scanHtml = (html) => html.replace(embeddedData, '')
const anchors = new Map()
const errors = new Set()
for (const file of ['index.html', 'en/index.html', '404.html', ...labs]) {
  assert(files.has(file), 'Missing ' + file)
}

const decode = (value) =>
  value.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name],
  )

// Collect anchors before resolving cross-page references. The renderer emits
// quoted attributes and escapes Markdown code samples, including HTML examples.
const links = []
for (const file of files) {
  if (!file.endsWith('.html')) continue
  const ids = new Set()
  anchors.set(file, ids)
  for (const [, attrs] of scanHtml(read(file)).matchAll(/<[a-z][\w:-]*\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    for (const [, key, , raw] of attrs.matchAll(/\s([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)) {
      const value = decode(raw)
      if (key === 'id') {
        if (ids.has(value)) errors.add(file + ' duplicate id #' + value)
        ids.add(value)
      }
      if (key === 'src' || key === 'href' || key === 'poster') links.push([file, value])
      if (key === 'srcset' && !value.startsWith('data:')) {
        for (const src of value.split(',')) links.push([file, src.trim().split(/\s+/)[0]])
      }
      if (key === 'data-home') links.push([file, value + 'search.json', true])
    }
  }
}

for (const file of ['search.json', 'en/search.json']) {
  const rows = JSON.parse(read(file))
  assert(Array.isArray(rows) && rows.length > 0, 'Empty search index ' + file)
  for (const row of rows) links.push([file, row.url, true])
}
// The npm preview and the GitHub files used in generated projects have independent versions.
const npm = JSON.parse(readFileSync(new URL('./npm.json', import.meta.url), 'utf8'))
const history = JSON.parse(read('assets/community-checks.json'))
const communityDate = new Date(history.checkedAt).toISOString().slice(0, 10)
const preview = JSON.parse(readFileSync(new URL('./preview.json', import.meta.url), 'utf8'))
const github = 'https://github.com/yuhangwu97/dsh-app-sdk'
const pinned = '@yuhangwu97/dsh-app-sdk@' + npm.version
const npmUrl = 'https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/' + npm.version
const version = 'v' + preview.version
const download = github + '/releases/download/' + version + '/'
const tgz = 'yuhangwu97-dsh-app-sdk-' + preview.version + '.tgz'
const lock = JSON.parse(read('assets/starter-' + preview.version + '.lock.json'))
assert.equal(lock.packages['node_modules/@yuhangwu97/dsh-app-sdk'].resolved, download + tgz)
for (const prefix of ['', 'en/']) {
  const t = (zh, en) => prefix ? en : zh
  const options = { t, github, home: base.pathname + prefix, version, npm }
  // Cover all three states independently of the release currently pinned for visitors.
  for (const [published, release] of [[false, 'v' + npm.version], [false, 'v0.1.0-dev.0'], [true, 'v' + npm.version]]) {
    const archive = !published && release === 'v' + npm.version
    const source = !published && !archive
    const panel = sdkInstall({ ...options, version: release, npm: { ...npm, published } })
    assert.equal(panel.includes(npmUrl), published)
    assert.equal(panel.includes('npm install --save-exact --ignore-scripts ' + pinned), published)
    assert.equal(panel.includes('git switch --detach ' + npm.sourceCommit), source)
    assert.equal(panel.includes('npm install --ignore-scripts ./yuhangwu97-dsh-app-sdk-' + npm.version + '.tgz'), archive)
    assert.equal(panel.includes(t('npm 待发布', 'npm publication pending')), !published)
    assert(panel.includes(source ? 'node dist/cli.js console --demo' : 'npx --no-install dsh-app console --demo'))
  }
  for (const studioPublished of [false, true]) {
    const panel = sdkInstall({ ...options, npm: { ...npm, published: true, studioPublished } })
    const studioRegistry = '@yuhangwu97/dsh-app-studio@' + npm.version
    const studioArchive = github + '/releases/download/v' + npm.version + '/yuhangwu97-dsh-app-studio-' + npm.version + '.tgz'
    assert.equal(panel.includes(studioRegistry), studioPublished)
    assert.equal(panel.includes(studioArchive), !studioPublished)
  }
  const panel = sdkInstall(options)
  for (const path of ['index.html', 'preview/index.html']) {
    const page = read(prefix + path)
    assert(page.includes(panel))
    assert(page.includes('data-version="' + version + '"'))
    assert.equal(page.includes(npmUrl), npm.published)
    if (!npm.published && preview.version === npm.version) {
      assert(panel.includes('href="' + download + tgz + '"'))
      assert(panel.includes('href="' + download + 'SHA256SUMS"'))
    }
  }
  const downloads = read(prefix + 'preview/index.html')
  assert(downloads.includes('href="' + base.pathname + 'preview/plugins/offline.html"'))
  for (const route of ['', 'compatibility/', 'connect/']) {
    assert(read(prefix + 'preview/' + route + 'index.html').includes(communityDate))
  }
  for (const name of [tgz, 'dsh_app_sdk-' + preview.version.replace('-dev.', '.dev') + '-py3-none-any.whl',
    'SHA256SUMS']) {
    assert(downloads.includes('href="' + download + name + '"'), 'Missing download ' + name)
  }
  for(const feature of ['pilots','acceptance','quality']) {
    const path = prefix + 'preview/' + feature + '/'
    assert(files.has(path+'index.html'))
    assert(read(prefix+'index.html').includes('href="'+base.pathname+path+'"'))
    assert(read(prefix+'preview/index.html').includes('href="'+base.pathname+path+'"'))
  }
  const ragPreview = prefix + 'preview/knowledge-preview/'
  assert(read(prefix + 'preview/index.html').includes('href="' + base.pathname + ragPreview + '"'))
  for (const term of ['Dify', 'RAGFlow', '--live custom', 'rag-preview.studio.json', 'studio-workflow', 'studio-knowledge-changes',
    'npm run configure', 'npm run deploy', 'studio-knowledge-workflow.test.mjs'])
    assert(read(ragPreview + 'index.html').includes(term))
  assert.equal(read('downloads/studio-knowledge-workflow.test.mjs'),
    readFileSync(new URL('../test/studio-knowledge-published.test.mjs', import.meta.url), 'utf8'))
  assert(JSON.parse(read(prefix + 'search.json')).some(row => row.url === base.pathname + ragPreview))
  const guide = base.pathname + prefix + 'docs/enterprise-guide/'
  for (const path of ['', 'preview/', 'preview/deploy/']) {
    const page = prefix + path + 'index.html'
    assert(read(page).includes('href="' + guide + '"'), 'Missing enterprise guide link on ' + page)
  }
  assert(JSON.parse(read(prefix + 'search.json')).some(row => row.url === guide))
  for (const slug of ['console', 'production']) {
    assert(read(prefix + 'index.html').includes('docs/' + slug + '/'))
    assert(read(prefix + 'preview/acceptance/index.html').includes('docs/' + slug + '/'))
  }
  assert(read(prefix + 'docs/console/index.html').includes('console --demo'))
  assert(read(prefix + 'docs/production/index.html').includes('verify --production'))
  assert(read(prefix + 'docs/enterprise-guide/index.html').includes('examples/expense-policy.mjs'))
}
for (const [, loc] of read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)) {
  links.push(['sitemap.xml', decode(loc), true])
}

// Plugin deep links select a release example, rather than a section of the document.
for (const { selector } of history.calls) {
  for (const prefix of ['', 'en/']) anchors.get(prefix + 'preview/connect/index.html').add(selector)
}

for (const prefix of ['', 'en/']) {
  const builder = anchors.get(prefix + 'preview/connect/index.html')
  for (const pin of JSON.parse(read('assets/plugin-pins.json')).selectors) builder.add(pin)
  for (const id of ['knowledge', 'support', 'approval'])
    anchors.get(prefix + 'preview/templates/index.html').add(id)
}
let checked = 0
for (const [file, raw, local] of links) {
  try {
    const referrer = new URL(file.replace(/index\.html$/, ''), base)
    const url = new URL(raw, referrer)
    // Search results can be opened from any page, so they must be rooted.
    if (local && !(raw.startsWith('/') || raw.startsWith(base.href))) throw Error('expected rooted URL')
    if (!local && url.hostname !== base.hostname) continue
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
      throw Error('outside ' + base.pathname)
    }
    const target = decodeURIComponent(url.pathname.slice(base.pathname.length))
    const name = url.pathname.endsWith('/') ? target + 'index.html' : target
    if (!files.has(name)) throw Error('missing ' + name)
    if (url.hash && anchors.has(name) && !anchors.get(name).has(decodeURIComponent(url.hash.slice(1)))) {
      throw Error('unknown anchor in ' + name)
    }
    checked++
  } catch (error) {
    errors.add(file + ' → ' + raw + ' (' + error.message + ')')
  }
}
if (errors.size) throw Error([...errors].join('\n'))

// Exercise the same bundled DAG and knowledge lookup that the preview imports.
const { runDemo } = await import(pathToFileURL(join(out, 'assets/demo.js')).href)
for (const scenario of ['standard', 'expired', 'retry', 'denied']) {
  const { trace, order, elapsed, remaining, source, error } = await runDemo(scenario)
  const denied = scenario === 'denied'
  const expired = scenario === 'expired'
  assert.equal(order, expired ? 'B12' : 'A41', scenario)
  assert.equal(error, denied ? 'DENIED' : null, scenario)
  assert.equal(elapsed, denied ? null : expired ? 9 : 3, scenario)
  assert.equal(remaining, denied ? null : expired ? 0 : 4, scenario)
  assert.equal(source, denied ? null : 'returns#p1', scenario)
  assert.deepEqual(
    trace.map((step) => [step.name, step.status, step.attempts]),
    [
      ['policy', denied ? 'cancelled' : 'succeeded', scenario === 'retry' ? 2 : 1],
      ['delivery', denied ? 'failed' : 'succeeded', 1],
      ['draft', denied ? 'skipped' : 'succeeded', denied ? 0 : 1],
    ],
    scenario,
  )
}
console.log(`Checked ${anchors.size} HTML pages, ${checked} local references and four demo scenarios`)
checkStarters(read)

checkTemplates(read)
checkKits(out)
await checkFlow(out)

await checkQuality(out)
