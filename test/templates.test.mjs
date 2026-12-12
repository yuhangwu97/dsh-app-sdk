import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import pkg from '../package.json' with { type: 'json' }

const run = promisify(execFile)
test('init produces runnable standalone projects and never overwrites a directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-templates-'))
  try {
    for (const name of ['support', 'approval', 'knowledge']) {
      const target = join(root, name)
      const args = [resolve('dist/cli.js'), 'init', name, target]
      const result = JSON.parse((await run(process.execPath, args)).stdout)
      assert.equal(result.directory, target)
      const metadata = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
      assert.equal(metadata.private, true)
      assert.ok(metadata.dependencies[pkg.name].includes(pkg.version))
      const app = await readFile(join(target, 'app.mjs'), 'utf8')
      assert.equal(app, await readFile('examples/templates/' + name + '.mjs', 'utf8'))
      await assert.rejects(run(process.execPath, args))
      assert.equal(await readFile(join(target, 'app.mjs'), 'utf8'), app)
    }
    await assert.rejects(run(process.execPath, [resolve('dist/cli.js'), 'init', 'unknown', root]))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
test('approvals default to pending and record only on explicit approval', async () => {
  for (const [decision, status, recorded] of [
    ['pending', 'pending', 0],
    ['approve', 'completed', 1],
    ['reject', 'rejected', 0],
  ]) {
    const { stdout } = await run(process.execPath, ['examples/templates/approval.mjs', decision])
    assert.deepEqual(JSON.parse(stdout), { status, recorded })
  }
})
