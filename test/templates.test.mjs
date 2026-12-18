import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { extract } from 'tar'
import pkg from '../package.json' with { type: 'json' }
import { expenseFlow } from '../examples/templates/approval.mjs'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'

const run = promisify(execFile)
test('init produces runnable standalone projects and never overwrites a directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-templates-'))
  try {
    for (const name of ['general', 'support', 'approval', 'knowledge']) {
      const target = join(root, name)
      const args = [resolve('dist/cli.js'), 'init', name, target]
      const result = JSON.parse((await run(process.execPath, args)).stdout)
      assert.equal(result.directory, target)
      const metadata = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
      assert.equal(metadata.private, true)
      assert.ok(metadata.dependencies[pkg.name].includes(pkg.version))
      if (pkg.version.includes('-dev.')) {
        const archive = 'dsh-app-sdk-' + pkg.version + '.tgz'
        assert.equal(metadata.dependencies[pkg.name], 'file:./' + archive)
        await extract({ cwd: target, file: join(target, archive) })
        for (const path of ['dist/gateway/tenant.js', 'dist/index.d.ts', 'examples/plugins.json']) {
          assert.deepEqual(await readFile(join(target, 'package', path)), await readFile(path))
        }
        await assert.rejects(readFile(join(target, 'package/src/gateway/tenant.ts')), { code: 'ENOENT' })
      }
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

test('finance can reject over-limit expenses without granting authority to approve them', async () => {
  const owner = { tenant: 'demo', user: 'staff' }
  const reviewer = { tenant: 'demo', user: 'finance' }
  const accept = { step: 'finance', reviewer, decision: 'approve' }
  const reject = { ...accept, decision: 'reject' }
  const recorded = []
  const flow = expenseFlow(memoryCheckpointStore(), (draft) => recorded.push(draft.cents))
  for (const cents of [99999, 100000, 100001]) {
    const id = String(cents)
    await flow.start(id, { cents }, owner)
    if (cents <= 100000) {
      assert.equal((await flow.review(id, owner, accept)).status, 'completed')
      continue
    }
    await assert.rejects(flow.review(id, owner, accept), { code: 'DENIED' })
    await assert.rejects(flow.review(id, owner, { ...reject, reviewer: owner }), { code: 'DENIED' })
    assert.equal((await flow.review(id, owner, reject)).status, 'rejected')
  }
  assert.deepEqual(recorded, [99999, 100000])
})

test('general template checks reviewed capabilities without any model or implicit API key', async () => {
  const env = {
    ...process.env,
    USE_DEEPSEEK: '0',
    DSH_APP_BASE_URL: '',
    DEEPSEEK_API_KEY: 'unused',
    DSH_PLUGIN_MANIFEST: './examples/plugins.json',
    DSH_SKILL: './examples/skills/returns',
  }
  const args = ['examples/templates/general.mjs']
  const { stdout } = await run(process.execPath, args, { env })
  const report = JSON.parse(stdout)
  assert.deepEqual(report.skills, ['returns'])
  assert.deepEqual(report.plugins, ['calculator', 'clock'])
  assert.ok(report.tools.includes('evaluate_expression'))
  await assert.rejects(run(process.execPath, [...args, 'a task'], { env }), /Set USE_DEEPSEEK/)
})
