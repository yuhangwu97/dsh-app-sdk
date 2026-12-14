import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { validBatch, validManifest } from './assets/batch-core.js'
import { validReport } from './assets/compatibility.js'

export function checkKits(out) {
  const asset = (name) => readFileSync(join(out, 'assets', name))
  const rows = JSON.parse(asset('batch-samples.json'))
  const report = JSON.parse(asset('batch-receipt.json'))
  assert(validManifest(rows))
  assert(validBatch(report, validReport))
  assert(report.ok && report.summary.matched === rows.length)
  assert.deepEqual(
    report.results.map((r) => [r.selector, r.tool]),
    rows.map((r) => [r.selector, r.tool]),
  )
  for (const bad of [
    [],
    [...rows, rows[0]],
    [{ selector: 'dsh-calc-tool@latest' }],
    [{ ...rows[0], args: undefined }],
    [{ selector: 'github:org/name' }],
    Array(101).fill(rows[0]),
  ])
    assert(!validManifest(bad))

  // Do not render plans, inconsistent totals or forged stage combinations.
  for (const bad of [
    { ...report, ok: false },
    { ...report, mode: 'discover' },
    { ...report, schema: 'dsh-batch-plan/1' },
    { ...report, summary: { ...report.summary, failed: 1 } },
    { ...report, results: rows.map(() => report.results[0]) },
  ])
    assert(!validBatch(bad, validReport))
  const failed = structuredClone(report)
  failed.ok = false
  failed.summary.matched--
  failed.summary.failed++
  failed.results[0].stages.call = 'fail'
  failed.results[0].errorCode = 'OUTPUT_MISMATCH'
  assert(validBatch(failed, validReport))
  failed.results[0].errorCode = 'INSTALL_FAILED'
  assert(!validBatch(failed, validReport))
  const runner = asset('batch-runner.txt').toString()
  execFileSync(process.execPath, ['--input-type=module', '--check'], { input: runner })
  for (const match of runner.matchAll(/from "([^"]+)"/g))
    assert(match[1].startsWith('node:') || match[1] === '@yuhangwu97/dsh-app-sdk', match[1])
  const bytes = asset('dsh-private.zip')
  const hash = createHash('sha256').update(bytes).digest('hex')
  assert.equal(asset('dsh-private.sha256').toString(), hash + '  dsh-private.zip\n')
  const files = unzipSync(bytes)
  for (const name of Object.keys(files)) {
    assert.match(name, /^dsh-private\/(?:[a-zA-Z0-9-]+\/)*[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)?$/)
    assert.doesNotMatch(name, /(?:secrets|node_modules|stack\.json|data\/|\.env|\.pem|\.key)/i)
    if (name !== 'dsh-private/README.md')
      assert.deepEqual(
        Buffer.from(files[name]),
        readFileSync(new URL('../' + name.slice(12), import.meta.url)),
      )
  }
  for (const file of [
    'README.md',
    'LICENSE',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'src/index.ts',
    'deploy/tenant/server.mjs',
    'deploy/tenant/private.mjs',
    'deploy/tenant/Dockerfile',
    'deploy/tenant/Dockerfile.dockerignore',
    'deploy/private/manage.mjs',
    'deploy/private/compose.yaml',
    'docs/enterprise.md',
  ])
    assert(files['dsh-private/' + file], file)
  console.log('Checked batch fixtures, report validation, runner syntax and private kit integrity')
}
