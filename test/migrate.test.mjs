import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { migrateCommand, migrateSource } from '../dist/tooling/migrate.js'

const PKG = '@yuhangwu97/dsh-app-sdk'

async function withDir(t, files = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-migrate-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel)
    await mkdir(dirname(abs), { recursive: true })
    await writeFile(abs, content, 'utf8')
  }
  return dir
}

test('dry run splits root imports by subpath, preserves aliases/type imports, and ignores skipped trees', async (t) => {
  const dir = await withDir(t, {
    'src/main.mjs': [
      `import { createApp, createAgent, createHttpHandler as handler, postgresKnowledge, AppError, z } from '${PKG}'`,
      'export const app = createApp({})',
      '',
    ].join('\n'),
    'src/types.ts': `import type { App, ConsoleAction, EnterpriseReport } from '${PKG}'\nexport type X = App\n`,
    'src/reexport.ts': `export { createHttpHandler, AppError } from '${PKG}'\n`,
    'src/keep.mjs': `import { createApp, AppError, z } from '${PKG}'\nvoid createApp\n`,
    'src/already.mjs': `import { createHttpHandler } from '${PKG}/gateway'\nvoid createHttpHandler\n`,
    'src/style.css': `@import '${PKG}';\n`,
    'node_modules/dep/index.mjs': `import { createHttpHandler } from '${PKG}'\n`,
    'dist/build.mjs': `import { createHttpHandler } from '${PKG}'\n`,
    '.git/hook.mjs': `import { createHttpHandler } from '${PKG}'\n`,
  })

  const result = await migrateCommand([dir])
  assert.equal(result.written, false)
  assert.equal(result.await, false)
  assert.equal(result.dir, await realpath(dir))
  assert.equal(result.files, 5)
  assert.deepEqual(result.changed, ['src/main.mjs', 'src/reexport.ts', 'src/types.ts'])
  assert.deepEqual(result.changes, [
    { file: 'src/main.mjs', rewrites: 1, awaitRewrites: 0 },
    { file: 'src/reexport.ts', rewrites: 1, awaitRewrites: 0 },
    { file: 'src/types.ts', rewrites: 1, awaitRewrites: 0 },
  ])

  // Dry run leaves every file untouched.
  assert.match(await readFile(join(dir, 'src/main.mjs'), 'utf8'), /postgresKnowledge, AppError, z \} from '@yuhangwu97\/dsh-app-sdk'/)

  for (const [file, expected] of Object.entries({
    'src/main.mjs': [
      `import { createApp, createAgent, AppError, z } from '${PKG}'`,
      `import { createHttpHandler as handler } from '${PKG}/gateway'`,
      `import { postgresKnowledge } from '${PKG}/postgres'`,
      'export const app = createApp({})',
      '',
    ].join('\n'),
    'src/types.ts': [
      `import type { App } from '${PKG}'`,
      `import type { ConsoleAction, EnterpriseReport } from '@yuhangwu97/dsh-app-studio'`,
      'export type X = App',
      '',
    ].join('\n'),
    'src/reexport.ts': [
      `export { AppError } from '${PKG}'`,
      `export { createHttpHandler } from '${PKG}/gateway'`,
      '',
    ].join('\n'),
  })) {
    const one = await withDir(t, { [file]: await readFile(join(dir, file), 'utf8') })
    const written = await migrateCommand([one, '--write'])
    assert.deepEqual(written.changed, [file])
    assert.equal(await readFile(join(one, file), 'utf8'), expected, file)
  }
})

test('splits Studio symbols into @yuhangwu97/dsh-app-studio across root, core subpath and Studio packages', async (t) => {
  const STUDIO = '@yuhangwu97/dsh-app-studio'
  const source = [
    `import { createApp, createEnterpriseConsole, createHttpHandler, verifyEnterprise, searchPlugins, type ConsoleAction, type AppOptions } from '${PKG}'`,
    `import type { EnterpriseReport, Dag } from '${PKG}'`,
    `export { verifyProduction, createPilotTool, AppError } from '${PKG}'`,
    'void createEnterpriseConsole',
    '',
  ].join('\n')
  const dir = await withDir(t, { 'src/studio.mjs': source })

  // Dry run reports the file but leaves it untouched.
  const dry = await migrateCommand([dir])
  assert.equal(dry.written, false)
  assert.deepEqual(dry.changed, ['src/studio.mjs'])
  assert.equal(dry.changes[0].rewrites, 3)
  assert.equal(dry.changes[0].awaitRewrites, 0)
  assert.equal(await readFile(join(dir, 'src/studio.mjs'), 'utf8'), source)

  const expected = [
    `import { createApp, type AppOptions } from '${PKG}'`,
    `import { createEnterpriseConsole, verifyEnterprise, type ConsoleAction } from '${STUDIO}'`,
    `import { createHttpHandler } from '${PKG}/gateway'`,
    `import { searchPlugins } from '${PKG}/tooling'`,
    `import type { EnterpriseReport } from '${STUDIO}'`,
    `import type { Dag } from '${PKG}/orchestration'`,
    `export { AppError } from '${PKG}'`,
    `export { verifyProduction } from '${STUDIO}'`,
    `export { createPilotTool } from '${PKG}/tooling'`,
    'void createEnterpriseConsole',
    '',
  ].join('\n')
  const written = await migrateCommand([dir, '--write'])
  assert.equal(written.written, true)
  assert.deepEqual(written.changed, ['src/studio.mjs'])
  assert.equal(await readFile(join(dir, 'src/studio.mjs'), 'utf8'), expected)

  // Studio and core-subpath imports are already canonical: a second pass changes nothing.
  const second = await migrateCommand([dir, '--write'])
  assert.deepEqual(second.changed, [])
  assert.equal(second.files, 1)
  assert.equal(await readFile(join(dir, 'src/studio.mjs'), 'utf8'), expected)

  // --await still works when Studio symbols share the root import with createApp.
  const awaitSource = `import { createApp, createEnterpriseConsole } from '${PKG}'\nexport async function boot() { return createApp({}) }\n`
  const awaitDir = await withDir(t, { 'src/boot.mjs': awaitSource })
  const awaited = await migrateCommand([awaitDir, '--await', '--write'])
  assert.equal(awaited.changes[0].rewrites, 1)
  assert.equal(awaited.changes[0].awaitRewrites, 1)
  assert.equal(
    await readFile(join(awaitDir, 'src/boot.mjs'), 'utf8'),
    [
      `import { createApp } from '${PKG}'`,
      `import { createEnterpriseConsole } from '${STUDIO}'`,
      'export async function boot() { return await createApp({}) }',
      '',
    ].join('\n'),
  )
})

test('splits Studio symbols out of old core /tooling imports and keeps core tooling symbols', async (t) => {
  const STUDIO = '@yuhangwu97/dsh-app-studio'
  const source = [
    `import { createConsoleHandler as makeConsole, searchPlugins, verifyEnterprise, type ConsoleAction } from '${PKG}/tooling'`,
    `import type { BillingCheck, PilotOptions } from '${PKG}/tooling'`,
    `export { createPilotTool, designConnector } from '${PKG}/tooling'`,
    `import { callPluginTool } from '${PKG}/tooling'`,
    'void makeConsole',
    '',
  ].join('\n')
  const dir = await withDir(t, { 'src/legacy.mjs': source })

  const dry = await migrateCommand([dir])
  assert.deepEqual(dry.changed, ['src/legacy.mjs'])
  assert.equal(dry.changes[0].rewrites, 3)
  assert.equal(await readFile(join(dir, 'src/legacy.mjs'), 'utf8'), source)

  const expected = [
    `import { searchPlugins } from '${PKG}/tooling'`,
    `import { createConsoleHandler as makeConsole, verifyEnterprise, type ConsoleAction } from '${STUDIO}'`,
    `import type { PilotOptions } from '${PKG}/tooling'`,
    `import type { BillingCheck } from '${STUDIO}'`,
    `export { createPilotTool } from '${PKG}/tooling'`,
    `export { designConnector } from '${STUDIO}'`,
    `import { callPluginTool } from '${PKG}/tooling'`,
    'void makeConsole',
    '',
  ].join('\n')
  const written = await migrateCommand([dir, '--write'])
  assert.equal(written.written, true)
  assert.deepEqual(written.changed, ['src/legacy.mjs'])
  assert.equal(await readFile(join(dir, 'src/legacy.mjs'), 'utf8'), expected)

  // Already canonical: Studio imports and core /tooling imports with only core symbols are unchanged.
  const second = await migrateCommand([dir, '--write'])
  assert.deepEqual(second.changed, [])
  assert.equal(await readFile(join(dir, 'src/legacy.mjs'), 'utf8'), expected)

  // A /tooling import with only core symbols is never rewritten.
  const keep = `import { searchPlugins, callPluginTool } from '${PKG}/tooling'\n`
  const keepDir = await withDir(t, { 'src/keep.mjs': keep })
  assert.deepEqual((await migrateCommand([keepDir])).changed, [])
  assert.equal(await readFile(join(keepDir, 'src/keep.mjs'), 'utf8'), keep)
})

test('--write rewrites only changed files atomically, preserves modes, and is idempotent', async (t) => {
  const original = `import { createHttpHandler, createTenantGateway, AppError } from '${PKG}'\nvoid createHttpHandler\n`
  const untouched = `import { createApp } from '${PKG}'\nvoid createApp\n`
  const dir = await withDir(t, {
    'src/app.mjs': original,
    'src/keep.mjs': untouched,
  })
  await chmod(join(dir, 'src/app.mjs'), 0o640)

  const first = await migrateCommand([dir, '--write'])
  assert.equal(first.written, true)
  assert.deepEqual(first.changed, ['src/app.mjs'])
  assert.equal(
    await readFile(join(dir, 'src/app.mjs'), 'utf8'),
    [
      `import { AppError } from '${PKG}'`,
      `import { createHttpHandler, createTenantGateway } from '${PKG}/gateway'`,
      'void createHttpHandler',
      '',
    ].join('\n'),
  )
  assert.equal(await readFile(join(dir, 'src/keep.mjs'), 'utf8'), untouched)
  assert.equal((await stat(join(dir, 'src/app.mjs'))).mode & 0o777, 0o640)
  assert.deepEqual((await readdir(join(dir, 'src'))).sort(), ['app.mjs', 'keep.mjs'])

  // Already canonical: second pass changes nothing.
  const second = await migrateCommand([dir, '--write'])
  assert.deepEqual(second.changed, [])
  assert.equal(second.files, 2)
})

test('--await rewrites pending createApp calls, wraps chains, skips awaited calls, and needs an SDK import', async (t) => {
  const source = [
    `import { createApp } from '${PKG}'`,
    "import assert from 'node:assert/strict'",
    'export async function boot(config) {',
    '  const app = createApp(config)',
    "  const chained = createApp(config).run('s', 'i')",
    "  const ready = await createApp(config)",
    '  return createApp(config)',
    '}',
    'export function expectsRejection(config) {',
    '  return assert.rejects(createApp(config))',
    '}',
    'export function catches(config) {',
    '  return createApp(config).catch(() => null)',
    '}',
    'export const syncArrow = (config) => createApp(config)',
    '',
  ].join('\n')
  const dir = await withDir(t, {
    'src/boot.mjs': source,
    'src/awaited.mjs': [
      `import { createApp } from '${PKG}'`,
      "const app = await createApp({}).run('s', 'i')",
      '',
    ].join('\n'),
    'src/local.mjs': ['const createApp = () => ({})', 'const app = createApp()', 'void app', ''].join('\n'),
  })

  // Without --await the import is already canonical, so nothing changes.
  const plain = await migrateCommand([dir])
  assert.deepEqual(plain.changed, [])

  const dry = await migrateCommand([dir, '--await'])
  assert.deepEqual(dry.changed, ['src/boot.mjs'])
  assert.equal(dry.changes[0].awaitRewrites, 3)
  assert.equal(dry.changes[0].rewrites, 0)
  assert.equal(await readFile(join(dir, 'src/boot.mjs'), 'utf8'), source)

  const written = await migrateCommand([dir, '--await', '--write'])
  assert.deepEqual(written.changed, ['src/boot.mjs'])
  assert.equal(
    await readFile(join(dir, 'src/boot.mjs'), 'utf8'),
    [
      `import { createApp } from '${PKG}'`,
      "import assert from 'node:assert/strict'",
      'export async function boot(config) {',
      '  const app = await createApp(config)',
      "  const chained = (await createApp(config)).run('s', 'i')",
      "  const ready = await createApp(config)",
      '  return await createApp(config)',
      '}',
      'export function expectsRejection(config) {',
      '  return assert.rejects(createApp(config))',
      '}',
      'export function catches(config) {',
      '  return createApp(config).catch(() => null)',
      '}',
      'export const syncArrow = (config) => createApp(config)',
      '',
    ].join('\n'),
  )
  assert.equal(await readFile(join(dir, 'src/local.mjs'), 'utf8'), 'const createApp = () => ({})\nconst app = createApp()\nvoid app\n')

  // Re-run: pending calls are gone (only the already-awaited one remains).
  assert.deepEqual((await migrateCommand([dir, '--await'])).changed, [])
})

test('--await keeps non-null promise chains on .then/.catch/.finally and wraps other members', async () => {
  const input = [
    `import { createApp } from '${PKG}'`,
    'export async function boot(config) {',
    '  const then = createApp(config)!.then((app) => app)',
    '  const caught = createApp(config)!.catch(() => null)',
    '  const done = createApp(config)!.finally(() => null)',
    "  const ready = createApp(config)!.run('s', 'i')",
    '  return { then, caught, done, ready }',
    '}',
    '',
  ].join('\n')
  const output = await migrateSource(input, { await: true })
  assert.equal(
    output,
    [
      `import { createApp } from '${PKG}'`,
      'export async function boot(config) {',
      '  const then = createApp(config)!.then((app) => app)',
      '  const caught = createApp(config)!.catch(() => null)',
      '  const done = createApp(config)!.finally(() => null)',
      "  const ready = (await createApp(config))!.run('s', 'i')",
      '  return { then, caught, done, ready }',
      '}',
      '',
    ].join('\n'),
  )
})

test('--await skips calls in non-async scopes and rewrites async or top-level calls', async () => {
  const input = [
    `import { createApp } from '${PKG}'`,
    'export function make(config) {',
    '  return createApp(config)',
    '}',
    'class Deferred {',
    '  make(config) { return createApp(config) }',
    '  async boot(config) { return createApp(config) }',
    '  static async load(config) { return createApp(config) }',
    '  field = createApp({})',
    '  static { createApp({}) }',
    '}',
    'export const blockArrow = (config) => { return createApp(config) }',
    'export const expressionArrow = (config) => createApp(config)',
    'export const asyncArrow = async (config) => { return createApp(config) }',
    'export const asyncExpression = async (config) => createApp(config)',
    'export async function outer(config) {',
    '  const sync = () => createApp(config)',
    '  const async = async () => createApp(config)',
    '  const inner = function () { return createApp(config) }',
    '  const innerAsync = async function () { return createApp(config) }',
    '  return { sync, async, inner, innerAsync, app: createApp(config) }',
    '}',
    'const top = createApp({})',
    '',
  ].join('\n')
  const output = await migrateSource(input, { await: true })
  assert.equal(
    output,
    [
      `import { createApp } from '${PKG}'`,
      'export function make(config) {',
      '  return createApp(config)',
      '}',
      'class Deferred {',
      '  make(config) { return createApp(config) }',
      '  async boot(config) { return await createApp(config) }',
      '  static async load(config) { return await createApp(config) }',
      '  field = createApp({})',
      '  static { createApp({}) }',
      '}',
      'export const blockArrow = (config) => { return createApp(config) }',
      'export const expressionArrow = (config) => createApp(config)',
      'export const asyncArrow = async (config) => { return await createApp(config) }',
      'export const asyncExpression = async (config) => await createApp(config)',
      'export async function outer(config) {',
      '  const sync = () => createApp(config)',
      '  const async = async () => await createApp(config)',
      '  const inner = function () { return createApp(config) }',
      '  const innerAsync = async function () { return await createApp(config) }',
      '  return { sync, async, inner, innerAsync, app: await createApp(config) }',
      '}',
      'const top = await createApp({})',
      '',
    ].join('\n'),
  )
})

test('migrateSource respects comments, strings, namespace/default imports, and method definitions', async () => {
  const input = [
    `// import { createHttpHandler } from '${PKG}'`,
    `const literal = "import { createHttpHandler } from '${PKG}'"`,
    `import * as sdk from '${PKG}'`,
    `import helper, { createHttpHandler } from '${PKG}'`,
    `class Example { createApp() { return 1 } }`,
    `function createApp() { return 2 }`,
    `const tpl = \`\${createApp()}\``,
    '',
  ].join('\n')
  const output = await migrateSource(input, { await: true })
  assert.match(output, new RegExp(`// import \\{ createHttpHandler \\} from '${PKG.replace(/[/@]/g, '\\$&')}'`))
  assert.match(output, /import \* as sdk from '@yuhangwu97\/dsh-app-sdk'/)
  assert.match(output, /import helper from '@yuhangwu97\/dsh-app-sdk'/)
  assert.match(output, /import \{ createHttpHandler \} from '@yuhangwu97\/dsh-app-sdk\/gateway'/)
  assert.match(output, /class Example \{ createApp\(\) \{ return 1 \} \}/)
  assert.match(output, /function createApp\(\) \{ return 2 \}/)
})

test('skips symlinks so nothing outside the migrated directory can change', async (t) => {
  const outside = await withDir(t, {
    'outside.mjs': `import { createHttpHandler } from '${PKG}'\n`,
  })
  const dir = await withDir(t, {
    'inside.mjs': `import { createHttpHandler } from '${PKG}'\n`,
  })
  await symlink(join(outside, 'outside.mjs'), join(dir, 'linked.mjs'))
  await symlink(outside, join(dir, 'linked-dir'))

  const result = await migrateCommand([dir, '--write'])
  assert.deepEqual(result.changed, ['inside.mjs'])
  assert.equal(
    await readFile(join(outside, 'outside.mjs'), 'utf8'),
    `import { createHttpHandler } from '${PKG}'\n`,
  )
})

test('skips oversized files and declaration files', async (t) => {
  const dir = await withDir(t, {
    'big.mjs': `import { createHttpHandler } from '${PKG}'\n` + '//' + 'x'.repeat(1024 * 1024) + '\n',
    'types.d.ts': `import type { ConsoleAction } from '${PKG}'\n`,
    'small.mjs': `import { createHttpHandler } from '${PKG}'\n`,
  })
  const result = await migrateCommand([dir])
  assert.deepEqual(result.changed, ['small.mjs'])
})

test('rejects unsafe directories, bad arguments, and duplicate flags', async (t) => {
  const dir = await withDir(t, { 'a.mjs': 'export {}\n' })
  const file = join(dir, 'a.mjs')
  for (const args of [
    ['--bogus'],
    [dir, dir],
    [join(dir, 'missing')],
    [file],
    ['/'],
    [homedir()],
    [dir, '--write', '--write'],
    [dir, '--await', '--await'],
  ]) {
    await assert.rejects(migrateCommand(args), (error) => {
      assert.equal(error.code, 'INVALID_INPUT', `args: ${args.join(' ')}`)
      return true
    })
  }
})

test('accepts the migrate keyword, directory last, and canonical unchanged files', async (t) => {
  const dir = await withDir(t, {
    'a.mjs': `import { createHttpHandler } from '${PKG}'\n`,
  })
  const result = await migrateCommand(['migrate', dir])
  assert.deepEqual(result.changed, ['a.mjs'])
  assert.equal(result.files, 1)
})
