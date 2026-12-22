import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'

const root = resolve('.')
const web = join(root, 'studio', 'enterprise-web')
const run = promisify(execFile)
const sourceExtensions = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'])

async function sourceFiles(dir) {
  const files = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)))
    else if (sourceExtensions.has(path.slice(path.lastIndexOf('.')))) files.push(path)
  }
  return files.sort()
}

test('the enterprise workbench imports no DSH package internals', async () => {
  const files = await sourceFiles(web)
  // Source files plus build.mjs and any freshly built bundle.
  assert.ok(files.length >= 10, 'expected the workbench sources and vendored frame files')
  const offenders = []
  for (const file of files) {
    const text = await readFile(file, 'utf8')
    // Attribution comments name the upstream packages without quotes. Quoted
    // `@deepseek-ai/...` specifiers are imports, requires or resolves, and the
    // workbench must not depend on them.
    const matches = text.match(/(['"])(@deepseek-ai\/[^'"]+)\1/g) ?? []
    if (matches.length) offenders.push(relative(web, file) + ': ' + matches.join(', '))
  }
  assert.deepEqual(offenders, [])

  const metadata = JSON.parse(await readFile(join(web, 'package.json'), 'utf8'))
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
    assert.deepEqual(
      Object.keys(metadata[field] ?? {}).filter(name => name.startsWith('@deepseek-ai/')),
      [],
      field,
    )
})

test('vendored frame files carry MIT attribution and are listed in the notices', async () => {
  const notices = await readFile(join(web, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  const adapted = [
    ['AppFrame.tsx', '@deepseek-ai/dsh-client-ui-layout'],
    ['DocumentTitle.tsx', '@deepseek-ai/dsh-client-ui-layout'],
    ['columns.ts', '@deepseek-ai/dsh-client-ui-layout'],
    ['control-row-layout.ts', '@deepseek-ai/dsh-client-ui-conversation'],
    ['message-clock.ts', '@deepseek-ai/dsh-client-ui-chat'],
  ]
  for (const [file, pkg] of adapted) {
    const source = await readFile(join(web, file), 'utf8')
    assert.ok(source.includes('Adapted from ' + pkg + ' 0.2.2-rc.5 (MIT)'), file + ' attribution')
    assert.ok(notices.includes(file), file + ' listed in THIRD_PARTY_NOTICES.md')
    assert.ok(notices.includes(pkg), pkg + ' listed in THIRD_PARTY_NOTICES.md')
  }
  for (const file of ['AppFrame.module.css', 'HeroShell.module.css']) {
    const source = await readFile(join(web, file), 'utf8')
    assert.ok(source.includes('0.2.2-rc.5 (MIT)'), file + ' attribution')
    assert.ok(notices.includes(file), file + ' listed in THIRD_PARTY_NOTICES.md')
  }
  assert.match(notices, /MIT License/)
  assert.match(notices, /Copyright \(c\) 2026 DeepSeek/)
})

test('build:web produces a self-contained workbench bundle without DSH packages', async () => {
  await run(process.execPath, [join(web, 'build.mjs')], { cwd: root, maxBuffer: 4 * 1024 * 1024 })
  const js = await readFile(join(web, 'workbench.js'), 'utf8')
  const css = await readFile(join(web, 'workbench.css'), 'utf8')
  assert.ok(js.length > 100_000, 'workbench.js should contain the React workbench bundle')
  assert.ok(css.length > 10_000, 'workbench.css should contain the theme and component styles')
  assert.ok(js.includes('wb-hero-title'), 'workbench source is bundled')
  assert.ok(js.includes('data-sidebar-collapsed'), 'vendored AppFrame is bundled')
  assert.ok(js.includes('data-model-compact'), 'vendored control-row observer is bundled')
  assert.doesNotMatch(js, /@deepseek-ai\//, 'bundle must not reference DSH packages')
  assert.match(css, /\.wb-hero/)
  assert.match(css, /--dsh-composer-card-max-width/, 'hero geometry is bundled')
  assert.match(css, /\.wb-main/)
})
