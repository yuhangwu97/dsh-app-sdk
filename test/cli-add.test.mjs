import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cli = resolve('dist/cli.js')
function run(args, code = 0) {
  const proc = spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd: resolve('.'),
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(proc.status, code, proc.stderr)
  const data = JSON.parse(code ? proc.stderr : proc.stdout)
  assert.equal(data.ok, code === 0)
  return data
}

test('add plugin previews a pinned community plugin without executing code', () => {
  const data = run(['add', 'plugin', 'dsh-calc-tool@0.1.0', '--dry-run'])
  assert.equal(data.dryRun, true)
  assert.equal(data.selector, 'dsh-calc-tool@0.1.0')
  assert.equal(data.manifest, 'plugins.json')
  assert.equal(data.executesPlugin, false)
})

test('add plugin refuses to run untrusted third-party code', () => {
  const data = run(['add', 'plugin', 'dsh-calc-tool@0.1.0'], 1)
  assert.equal(data.code, 'DENIED')
})

test('add plugin requires exactly one selector', () => {
  const data = run(['add', 'plugin'], 1)
  assert.equal(data.code, 'INVALID_INPUT')
})

test('add skill registers a reviewed skill and rejects duplicates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-add-skill-'))
  try {
    const config = join(dir, 'dsh.extensions.json')
    const added = run(['add', 'skill', 'examples/skills/returns', '--config', config])
    assert.equal(added.skill.name, 'returns')
    assert.equal(added.added, true)
    const saved = JSON.parse(await readFile(config, 'utf8'))
    assert.equal(saved.version, 1)
    assert.equal(saved.skills.length, 1)
    const duplicate = run(['add', 'skill', 'examples/skills/returns', '--config', config], 1)
    assert.equal(duplicate.code, 'INVALID_INPUT')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('migrate splits root imports and awaits createApp', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-migrate-'))
  try {
    const file = join(dir, 'app.mjs')
    await writeFile(
      file,
      "import { createApp, createTenantGateway } from '@yuhangwu97/dsh-app-sdk'\n" +
        "const app = createApp({ tenant: 'local' })\nexport { app, createTenantGateway }\n",
    )
    const dry = run(['migrate', dir])
    assert.deepEqual(dry.changed, ['app.mjs'])
    assert.equal(
      await readFile(file, 'utf8'),
      "import { createApp, createTenantGateway } from '@yuhangwu97/dsh-app-sdk'\n" +
        "const app = createApp({ tenant: 'local' })\nexport { app, createTenantGateway }\n",
    )
    const written = run(['migrate', dir, '--write', '--await'])
    assert.deepEqual(written.changed, ['app.mjs'])
    const migrated = await readFile(file, 'utf8')
    assert.match(migrated, /import \{ createApp \} from '@yuhangwu97\/dsh-app-sdk'/)
    assert.match(migrated, /import \{ createTenantGateway \} from '@yuhangwu97\/dsh-app-sdk\/gateway'/)
    assert.match(migrated, /const app = await createApp\(/)
    const again = run(['migrate', dir])
    assert.deepEqual(again.changed, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
