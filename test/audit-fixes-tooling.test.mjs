import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { addSkillCommand } from '../dist/tooling/ecosystem.js'
import { updateRawExtensionConfig } from '../dist/tooling/extensions-file.js'
import {
  PLUGIN_FILE_MAX_BYTES,
  readPluginReport,
  resolvePluginManifestInput,
  resolvePluginReportInput,
  verifyPluginManifest,
} from '../dist/tooling/plugins/verify.js'

const cli = resolve('dist/cli.js')

async function workspace(t, prefix) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function waitForLock(lock, timeoutMs = 2000) {
  const started = Date.now()
  for (;;) {
    try {
      await lstat(lock)
      return
    } catch {
      if (Date.now() - started > timeoutMs) throw new Error('lock was not created in time')
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5))
    }
  }
}

async function skill(dir, name) {
  const target = join(dir, 'skills', name)
  await mkdir(target, { recursive: true })
  await writeFile(
    join(target, 'SKILL.md'),
    '---\nname: ' + name + '\ndescription: ' + name + ' skill\n---\nFollow ' + name + '.\n',
  )
  return target
}

test('updateRawExtensionConfig serializes concurrent updates and preserves both', async (t) => {
  const root = await workspace(t, 'dsh-ext-lock-')
  const file = join(root, 'dsh.extensions.json')
  const gate = Promise.withResolvers()
  const first = updateRawExtensionConfig(file, async (current) => {
    await gate.promise
    return { ...(current ?? { version: 1 }), skills: [...(current?.skills ?? []), 'skills/a'] }
  })
  // The first updater is in its critical section and holds the lock file.
  await waitForLock(file + '.lock')
  const second = updateRawExtensionConfig(file, (current) => ({
    ...(current ?? { version: 1 }),
    skills: [...(current?.skills ?? []), 'skills/b'],
  }))
  gate.resolve()
  const [firstResult, secondResult] = await Promise.all([first, second])
  // The second writer re-read the row saved by the first; neither update was lost.
  assert.deepEqual(firstResult, { version: 1, skills: ['skills/a'] })
  assert.deepEqual(secondResult, { version: 1, skills: ['skills/a', 'skills/b'] })
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    version: 1,
    skills: ['skills/a', 'skills/b'],
  })
  // The lock is released and removed after every update.
  assert.deepEqual(await readdir(root), ['dsh.extensions.json'])
})

test('concurrent add skill commands keep both entries and existing config keys', async (t) => {
  const root = await workspace(t, 'dsh-ext-skill-')
  const returns = await skill(root, 'returns')
  const replies = await skill(root, 'replies')
  const file = join(root, 'dsh.extensions.json')
  await writeFile(
    file,
    JSON.stringify({ version: 1, skills: [], plugins: [{ marker: 'keep' }], mcp: [{ marker: 'keep' }] }),
  )
  await Promise.all([
    addSkillCommand([returns, '--config', file]),
    addSkillCommand([replies, '--config', file]),
  ])
  const data = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual([...data.skills].sort(), ['skills/replies', 'skills/returns'])
  assert.deepEqual(data.plugins, [{ marker: 'keep' }])
  assert.deepEqual(data.mcp, [{ marker: 'keep' }])
  assert.deepEqual(await readdir(root), ['dsh.extensions.json', 'skills'])
})

test('stale extension config locks are cleaned up and live locks fail closed', async (t) => {
  const root = await workspace(t, 'dsh-ext-stale-')
  const file = join(root, 'dsh.extensions.json')
  const lock = file + '.lock'
  await writeFile(file, JSON.stringify({ version: 1, skills: [] }))
  // A lock left behind by a crashed writer is stale and must not block updates.
  await writeFile(lock, 'stale', { mode: 0o600 })
  await utimes(lock, new Date(0), new Date(0))
  assert.deepEqual(
    await updateRawExtensionConfig(file, (current) => ({
      ...(current ?? {}),
      skills: ['skills/after'],
    })),
    { version: 1, skills: ['skills/after'] },
  )
  assert.deepEqual(await readdir(root), ['dsh.extensions.json'])

  // A live lock makes this update wait for its bounded window, then fail closed; the lock
  // itself and the stored config stay untouched.
  await writeFile(lock, 'busy', { mode: 0o600 })
  await assert.rejects(
    updateRawExtensionConfig(file, () => ({ version: 1, skills: ['skills/blocked'] })),
    { code: 'INVALID_INPUT' },
  )
  assert.equal(await readFile(lock, 'utf8'), 'busy')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1, skills: ['skills/after'] })
  await rm(lock)
})

test('global flags stop at -- so MCP server arguments keep --json', async (t) => {
  const root = await workspace(t, 'dsh-cli-flags-')
  const config = join(root, 'dsh.extensions.json')
  const fixture = resolve('test/fixtures/mcp-stdio-fixture.mjs')
  const add = spawnSync(
    process.execPath,
    [
      cli, 'add', 'mcp', process.execPath, fixture,
      '--config', config, '--id', 'cli-separator', '--json', '--', '--json',
    ],
    { cwd: resolve('.'), encoding: 'utf8', timeout: 60_000 },
  )
  assert.equal(add.status, 0, add.stderr)
  const added = JSON.parse(add.stdout)
  assert.equal(added.ok, true)
  assert.equal(added.mcp.id, 'cli-separator')
  const raw = JSON.parse(await readFile(config, 'utf8'))
  // The `--` separator kept `--json` as an MCP server argument instead of stripping it.
  assert.deepEqual(raw.mcp[0].args, [fixture, '--json'])

  // A global flag after positionals but before `--` is still stripped and parsed.
  const verify = spawnSync(
    process.execPath,
    [cli, 'plugins', 'verify', resolve('examples/plugins.json'), '--json'],
    { cwd: resolve('.'), encoding: 'utf8', timeout: 60_000 },
  )
  assert.equal(verify.status, 0, verify.stderr)
  const parsed = JSON.parse(verify.stdout)
  assert.equal(parsed.ok, true)
  assert.equal(verify.stdout.trim().includes('\n'), false, '--json must keep compact output')
})

test('plugin manifest and report reads are bounded, regular-file and symlink-safe', async (t) => {
  const root = await workspace(t, 'dsh-plugin-reads-')
  const manifest = join(root, 'plugins.json')
  await writeFile(manifest, await readFile(resolve('examples/plugins.json'), 'utf8'))
  // Sanity: an ordinary bounded manifest still resolves.
  const { data } = await resolvePluginReportInput({ manifest })
  assert.equal(Array.isArray(data), true)

  // Oversized documents are rejected before JSON parsing.
  const oversized = join(root, 'oversized.json')
  await writeFile(oversized, '[' + ' '.repeat(PLUGIN_FILE_MAX_BYTES + 1) + ']')
  for (const read of [
    () => verifyPluginManifest(oversized),
    () => resolvePluginManifestInput({ manifest: oversized }),
    () => resolvePluginReportInput({ manifest: oversized }),
  ]) {
    await assert.rejects(read(), { code: 'INVALID_INPUT' })
  }

  // Symlinks are never followed, even when pointing at a valid manifest.
  const link = join(root, 'link.json')
  await symlink(manifest, link)
  for (const read of [
    () => verifyPluginManifest(link),
    () => resolvePluginManifestInput({ manifest: link }),
    () => resolvePluginReportInput({ manifest: link }),
  ]) {
    await assert.rejects(read(), { code: 'INVALID_INPUT' })
  }
  // Directories and missing files are rejected as unreadable.
  await assert.rejects(resolvePluginReportInput({ manifest: root }), { code: 'INVALID_INPUT' })
  await assert.rejects(verifyPluginManifest(join(root, 'missing.json')), { code: 'INVALID_INPUT' })

  // Plugin report reads share the same guard.
  const report = join(root, 'report.json')
  await writeFile(report, await readFile(resolve('examples/plugin-kit/reports/calculator.json'), 'utf8'))
  assert.equal((await readPluginReport(report)).schemaVersion, 1)
  const oversizedReport = join(root, 'oversized-report.json')
  await writeFile(oversizedReport, ' '.repeat(PLUGIN_FILE_MAX_BYTES + 1))
  await assert.rejects(readPluginReport(oversizedReport), { code: 'INVALID_INPUT' })
  const reportLink = join(root, 'report-link.json')
  await symlink(report, reportLink)
  await assert.rejects(readPluginReport(reportLink), { code: 'INVALID_INPUT' })
  await assert.rejects(readPluginReport(root), { code: 'INVALID_INPUT' })

  // The CLI surfaces the fixed INVALID_INPUT error for symlinked and oversized manifests.
  for (const target of [link, oversized]) {
    const proc = spawnSync(
      process.execPath,
      [cli, 'plugins', 'verify', target, '--json'],
      { cwd: resolve('.'), encoding: 'utf8', timeout: 30_000 },
    )
    assert.notEqual(proc.status, 0)
    const error = JSON.parse(proc.stderr.trim().split('\n').at(-1))
    assert.equal(error.code, 'INVALID_INPUT')
  }
})
