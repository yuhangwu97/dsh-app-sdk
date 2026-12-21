import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  verifyEnterprise,
  parseEnterpriseReport,
  enterpriseReportHtml,
} from '@yuhangwu97/dsh-app-sdk/tooling'

const run = (...args) => promisify(execFile)(process.execPath, ['dist/cli.js', ...args])

test('CLI runs synthetic checks, exports private reports and never overwrites', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'enterprise-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'reports')
  const args = ['verify', '--enterprise', '--output', dir, '--json']
  const report = parseEnterpriseReport(JSON.parse((await run(...args)).stdout))
  assert.equal(report.ok, true)
  assert.equal(report.complete, false)
  assert.equal(report.checks.filter((c) => c.status === 'pending').length, 6)
  assert.equal(report.checks.filter((c) => c.status === 'passed').length, 8)
  const data = await readFile(join(dir, 'report.json'), 'utf8')
  assert.deepEqual(JSON.parse(data), report)
  assert.equal(await readFile(join(dir, 'report.html'), 'utf8'), enterpriseReportHtml(report))
  assert.doesNotMatch(data, /employee|privateRef|bank/)
  await assert.rejects(run(...args), /EEXIST/)
  assert.equal(await readFile(join(dir, 'report.json'), 'utf8'), data)
  const bogus = structuredClone(report)
  bogus.checks.at(-1).metrics = { cases: 1, correct: 500 }
  assert.throws(() => parseEnterpriseReport(bogus))
  assert.throws(() => enterpriseReportHtml({ ...report, checkedAt: '<script>' }))
  assert.throws(() => parseEnterpriseReport({ ...report, complete: true }))
  assert.throws(() => parseEnterpriseReport({ ...report, checks: report.checks.slice(1) }))
  await assert.rejects(run('verify', '--enterprise', '--max-p95-ms', 'no'), /INVALID_INPUT/)
})
test('strict mode, host probe timeouts, failures and redaction', async () => {
  await assert.rejects(verifyEnterprise({ requireTargets: true }), { code: 'INVALID_INPUT' })
  await assert.rejects(verifyEnterprise({ probes: { fake: () => true } }), {
    code: 'INVALID_INPUT',
  })
  let cancelled = false
  const report = await verifyEnterprise({
    timeoutMs: 20,
    requireTarget: true,
    probes: {
      directory: () => true,
      liveModel: () => {
        throw Error('sensitive credential')
      },
      restore: (signal) =>
        new Promise(() =>
          signal.addEventListener('abort', () => {
            cancelled = true
          }),
        ),
      billing: () => {
        const end = performance.now() + 30
        while (performance.now() < end) {}
        return true
      },
    },
  })
  assert.equal(report.ok, false)
  assert.equal(cancelled, true)
  assert.equal(report.checks.filter((c) => c.status === 'failed').length, 3)
  assert.doesNotMatch(JSON.stringify(report), /sensitive credential/)
  const missing = await verifyEnterprise({ requireTarget: true })
  assert.equal(missing.ok, false)
  const configured = await verifyEnterprise({
    requireTarget: true,
    probes: Object.fromEntries(
      report.checks.filter((c) => c.scope === 'target').map((c) => [c.id, () => true]),
    ),
  })
  assert.equal(configured.complete, true)
  assert.equal(configured.ok, true)
})
test('industry pilot commands validate all templates and emit editable project data', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pilot-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { pilots } = JSON.parse((await run('pilot', '--json')).stdout)
  assert.equal(pilots.length, 9)
  assert.ok(pilots.every((p) => p.passed))
  const dir = join(root, 'example')
  await run('init', 'pilot-finance', dir)
  assert.equal(JSON.parse(await readFile(join(dir, 'fixture.json'), 'utf8')).pilot, 'finance')
  assert.match(await readFile(join(dir, 'Dockerfile'), 'utf8'), /USER node/)
  await assert.rejects(run('init', 'pilot-unknown', dir), /INVALID_INPUT/)
})
