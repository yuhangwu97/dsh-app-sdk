import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  readPluginReport,
  renderBadgeSvg,
  renderMatrixHtml,
  runTests,
} from '@yuhangwu97/dsh-app-plugin-kit'

const cli = resolve('plugin-kit/dist/cli.js')
const calculator = resolve('examples/plugin-kit/calculator.json')
const clock = resolve('examples/plugin-kit/clock.json')
const reportFile = resolve('examples/plugin-kit/reports/calculator.json')
const clockReportFile = resolve('examples/plugin-kit/reports/clock.json')

function run(args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    timeout: 60000,
    ...options,
  })
}

function errorOf(proc) {
  return JSON.parse(proc.stderr.trim().split('\n').at(-1))
}

async function withDir(prefix, check) {
  // Inside the repository so package names resolve from the repo node_modules.
  const dir = await mkdtemp(resolve(prefix))
  try {
    await check(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('test --json prints the schemaVersion 1 report and exits 0; human summary lists PASS', async () => {
  const proc = run(['test', calculator, '--json'])
  assert.equal(proc.status, 0, proc.stderr)
  const report = JSON.parse(proc.stdout)
  assert.equal(report.schemaVersion, 1)
  assert.equal(report.ok, true)
  assert.equal(report.sdk, JSON.parse(await readFile('package.json', 'utf8')).version)
  assert.equal(report.profile, 'sdk-minimal')
  assert.equal(report.node, process.version)
  assert.equal(report.nodeMinimum, '>=22')
  assert.equal(report.dshNodeMinimum, '^24.22.3 || >=26.13.1')
  assert.equal(report.nodeSupportsDsh, true)
  assert.match(report.client, /^\d+\./)
  assert.match(report.runtime, /^\d+\./)
  assert.deepEqual(report.plugins.map((row) => [row.id, row.code, row.ok]), [['calculator', 'PASS', true]])
  assert.equal(report.plugins[0].verifiedTools[0], 'evaluate_expression')
  assert.equal(report.combined.ok, true)
  assert.equal(report.combined.code, 'PASS')

  const human = run(['test', calculator])
  assert.equal(human.status, 0, human.stderr)
  assert.match(human.stdout, /^DSH plugin check · SDK /)
  assert.match(human.stdout, /^PASS {2}calculator {2}dsh-plugin-calculator@0\.2\.1 {2}evaluate_expression$/m)
  assert.match(human.stdout, /Combined PASS · Standalone 1\/1 passed/)
})

test('test --report writes the report atomically; a combined manifest checks both plugins', async () => {
  await withDir('plugin-kit-report-', async (dir) => {
    const entries = [
      ...JSON.parse(await readFile(calculator, 'utf8')),
      ...JSON.parse(await readFile(clock, 'utf8')),
    ]
    const manifest = join(dir, 'both.json')
    const output = join(dir, 'nested', 'report.json')
    await writeFile(manifest, JSON.stringify(entries))
    const proc = run(['test', manifest, '--json', '--report', output])
    assert.equal(proc.status, 0, proc.stderr)
    const report = JSON.parse(proc.stdout)
    assert.deepEqual(report.plugins.map((row) => row.code), ['PASS', 'PASS'])
    assert.deepEqual(report.combined.verifiedTools, ['evaluate_expression'])
    assert.equal(report.combined.contextChecks, 1)
    const written = JSON.parse(await readFile(output, 'utf8'))
    assert.deepEqual(written, report)
  })
})

test('a failed probe and an invalid manifest entry make the report not ok and exit 1', async () => {
  await withDir('plugin-kit-fail-', async (dir) => {
    const entries = JSON.parse(await readFile(calculator, 'utf8'))
    entries[0].probe.expectedText = 'deliberate mismatch'
    const failing = join(dir, 'failing.json')
    await writeFile(failing, JSON.stringify(entries))
    const failed = run(['test', failing, '--json'])
    assert.equal(failed.status, 1)
    const report = JSON.parse(failed.stdout)
    assert.equal(report.ok, false)
    assert.equal(report.plugins[0].code, 'MISSING_RECEIPT')
    assert.equal(report.combined.code, 'MISSING_RECEIPT')

    const invalid = join(dir, 'invalid.json')
    await writeFile(invalid, JSON.stringify([{ id: 'broken' }]))
    const broken = run(['test', invalid, '--json'])
    assert.equal(broken.status, 1)
    const invalidReport = JSON.parse(broken.stdout)
    assert.equal(invalidReport.ok, false)
    assert.deepEqual(invalidReport.plugins, [{ index: 0, ok: false, code: 'INVALID_MANIFEST' }])
    assert.equal(invalidReport.combined.code, 'SKIPPED_INVALID_MANIFEST')

    const malformed = join(dir, 'malformed.json')
    await writeFile(malformed, '{not json')
    const bad = run(['test', malformed, '--json'])
    assert.equal(bad.status, 1)
    assert.equal(errorOf(bad).code, 'INVALID_MANIFEST')
  })
})

test('report prints JSON (pretty or compact), markdown, or writes --output instead of stdout', async () => {
  const pretty = run(['report', calculator])
  assert.equal(pretty.status, 0, pretty.stderr)
  assert.match(pretty.stdout, /\n {2}"schemaVersion": 1,/)
  const parsed = JSON.parse(pretty.stdout)
  assert.equal(parsed.ok, true)

  const compact = run(['report', calculator, '--json'])
  assert.equal(compact.status, 0, compact.stderr)
  assert.equal(compact.stdout.trim(), JSON.stringify(parsed))

  const markdown = run(['report', calculator, '--markdown'])
  assert.equal(markdown.status, 0, markdown.stderr)
  assert.match(markdown.stdout, /^# DSH plugin compatibility\n/)
  assert.match(markdown.stdout, /\| 1 \| dsh-plugin-calculator@0\.2\.1 \| PASS \| evaluate_expression \| — \|/)
  assert.match(markdown.stdout, /Standalone passes 1\/1 · Combined check PASS/)
  assert.match(markdown.stdout, new RegExp('SDK ' + parsed.sdk + ' · DSH client ' + parsed.client))

  await withDir('plugin-kit-out-', async (dir) => {
    const output = join(dir, 'report.json')
    const written = run(['report', calculator, '--json', '--output', output])
    assert.equal(written.status, 0, written.stderr)
    assert.equal(written.stdout, '')
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), parsed)
    const both = run(['report', calculator, '--json', '--markdown'])
    assert.equal(both.status, 1)
    assert.equal(errorOf(both).code, 'INVALID_INPUT')
  })
})

test('badge renders verified/not-verified SVG, escapes the label and writes --output', async () => {
  const report = await readPluginReport(reportFile)
  const proc = run(['badge', reportFile])
  assert.equal(proc.status, 0, proc.stderr)
  const svg = proc.stdout.trimEnd()
  assert.equal(svg, renderBadgeSvg(report))
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="\d+" height="20" role="img"/)
  assert.ok(svg.includes('>dsh-app-sdk</text>'))
  assert.ok(svg.includes('>verified</text>'))
  assert.ok(svg.includes('fill="#4c1"'))
  assert.ok(!svg.includes('not verified'))

  const labelled = run(['badge', reportFile, '--label', 'A&B <x>'])
  assert.equal(labelled.status, 0, labelled.stderr)
  assert.ok(labelled.stdout.includes('>A&amp;B &lt;x&gt;</text>'))
  assert.ok(!labelled.stdout.includes('<x>'))

  await withDir('plugin-kit-badge-', async (dir) => {
    const failed = { ...report, ok: false, plugins: [{ ...report.plugins[0], ok: false, code: 'MISSING_RECEIPT' }], combined: { ok: false, code: 'MISSING_RECEIPT' } }
    const failedFile = join(dir, 'failed.json')
    await writeFile(failedFile, JSON.stringify(failed))
    const red = run(['badge', failedFile])
    assert.equal(red.status, 0, red.stderr)
    assert.ok(red.stdout.includes('>not verified</text>'))
    assert.ok(red.stdout.includes('fill="#e05d44"'))

    const output = join(dir, 'badge.svg')
    const written = run(['badge', reportFile, '--output', output])
    assert.equal(written.status, 0, written.stderr)
    assert.equal(written.stdout, '')
    assert.equal((await readFile(output, 'utf8')).trimEnd(), renderBadgeSvg(report))

    const invalid = join(dir, 'not-report.json')
    await writeFile(invalid, JSON.stringify({ ok: true }))
    const bad = run(['badge', invalid])
    assert.equal(bad.status, 1)
    assert.equal(errorOf(bad).code, 'INVALID_INPUT')
  })
})

test('matrix renders a self-contained escaped HTML matrix deterministically from files or --dir', async () => {
  const calcReport = await readPluginReport(reportFile)
  const clockReport = await readPluginReport(clockReportFile)
  const explicit = run(['matrix', reportFile, clockReportFile])
  assert.equal(explicit.status, 0, explicit.stderr)
  const html = explicit.stdout
  assert.match(html, /^<!doctype html>\n<html lang="en">/)
  assert.ok(html.includes('dsh-plugin-calculator@0.2.1'))
  assert.ok(html.includes('dsh-message-datetime@0.1.3'))
  assert.ok(html.includes('<code>calculator</code>'))
  assert.ok(html.includes('<code>clock</code>'))
  assert.ok(html.includes(`SDK ${calcReport.sdk} · DSH ${calcReport.client}`))
  assert.ok(html.includes('<span class="status pass">PASS</span>'))
  assert.ok(html.includes('1 tool'))
  assert.ok(html.includes('1 context'))
  assert.ok(!/https?:\/\//.test(html), 'matrix must not contain external URLs')
  assert.ok(!/<script/i.test(html))
  assert.ok(!/<link/i.test(html))

  const byDir = run(['matrix', '--dir', resolve('examples/plugin-kit/reports')])
  assert.equal(byDir.status, 0, byDir.stderr)
  assert.equal(byDir.stdout, html, 'directory scanning is deterministic and sorted')
  const reversed = run(['matrix', clockReportFile, reportFile])
  assert.equal(reversed.stdout, html, 'input order does not change the matrix')
  assert.equal(renderMatrixHtml([clockReport, calcReport]), html.trimEnd())

  await withDir('plugin-kit-matrix-', async (dir) => {
    const hostile = {
      schemaVersion: 1,
      sdk: '0.12.0',
      node: 'v24.24.0',
      platform: 'linux',
      arch: 'x64',
      client: '0.3.0-rc.4',
      runtime: '0.3.0-rc.4',
      nodeMinimum: '>=22',
      dshNodeMinimum: '^24.22.3 || >=26.13.1',
      nodeSupportsDsh: true,
      profile: 'sdk-minimal',
      ok: false,
      plugins: [
        {
          index: 0,
          id: 'evil<&>',
          package: '<script>alert(1)</script>',
          version: '1.0.0',
          ok: false,
          code: 'TOOL_FAILED',
          verifiedTools: ['<b>&'],
          contextChecks: 2,
        },
        { index: 1, ok: false, code: 'INVALID_MANIFEST' },
      ],
      combined: { ok: false, code: 'TOOL_FAILED' },
    }
    const hostileFile = join(dir, 'hostile.json')
    await writeFile(hostileFile, JSON.stringify(hostile))
    await writeFile(join(dir, 'notes.json'), JSON.stringify({ hello: 'not a report' }))
    const out = join(dir, 'matrix.html')
    const generated = run(['matrix', '--dir', dir, '--output', out])
    assert.equal(generated.status, 0, generated.stderr)
    assert.equal(generated.stdout, '')
    const escaped = await readFile(out, 'utf8')
    assert.ok(!escaped.includes('<script>alert(1)</script>'))
    assert.ok(escaped.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
    assert.ok(escaped.includes('evil&lt;&amp;&gt;'))
    assert.ok(escaped.includes('1 invalid manifest row omitted'))
    assert.ok(escaped.includes('combined check failed'))
    assert.ok(escaped.includes('FAIL'))
    assert.ok(!/https?:\/\//.test(escaped))
    assert.ok(escaped.includes('SDK 0.12.0'))

    await withDir('plugin-kit-empty-', async (empty) => {
      const none = run(['matrix', '--dir', empty])
      assert.equal(none.status, 1)
      assert.equal(errorOf(none).code, 'INVALID_INPUT')
    })
    assert.equal(run(['matrix']).status, 1)
  })
})

test('committed examples/plugin-kit artifacts parse and agree with each other', async () => {
  const calc = JSON.parse(await readFile(resolve('examples/plugin-kit/reports/calculator.json'), 'utf8'))
  const clockReport = JSON.parse(await readFile(resolve('examples/plugin-kit/reports/clock.json'), 'utf8'))
  assert.equal(calc.ok, true)
  assert.equal(clockReport.ok, true)
  assert.equal(calc.schemaVersion, 1)
  assert.equal(clockReport.schemaVersion, 1)
  const matrix = await readFile(resolve('examples/plugin-kit/matrix.html'), 'utf8')
  for (const value of ['dsh-plugin-calculator@0.2.1', 'dsh-message-datetime@0.1.3', 'calculator', 'clock', 'PASS', '1 tool', '1 context']) {
    assert.ok(matrix.includes(value), `matrix is missing ${value}`)
  }
  assert.ok(!/https?:\/\//.test(matrix))
  for (const name of ['calculator', 'clock']) {
    const badge = await readFile(resolve(`examples/plugin-kit/badges/${name}.svg`), 'utf8')
    assert.match(badge, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
    assert.ok(badge.includes('>verified</text>'))
  }
})

test('--help, unknown commands, bad flags and a missing profile fail with the documented codes', async () => {
  const help = run(['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /^dsh-plugin <command> \[options\]/)
  assert.equal(run([]).status, 0)

  for (const args of [
    ['nope'],
    ['test'],
    ['test', calculator, '--bogus'],
    ['test', calculator, '--profile', 'examples/plugin-kit'],
    ['report', calculator, '--json', '--label', 'x'],
    ['badge'],
    ['badge', reportFile, '--label'],
    ['matrix'],
  ]) {
    const proc = run(args)
    assert.equal(proc.status, 1, args.join(' '))
    assert.equal(errorOf(proc).code, 'INVALID_INPUT', args.join(' '))
  }

  await withDir('plugin-kit-nodir-', async (dir) => {
    const missing = run(['test', '--profile', join(dir, 'missing-profile')])
    assert.equal(missing.status, 1)
    assert.equal(errorOf(missing).code, 'INVALID_INPUT')
  })
})

test('programmatic API runs tests and reads reports with the same shapes as the CLI', async () => {
  const report = await runTests(calculator)
  assert.equal(report.ok, true)
  assert.equal(report.schemaVersion, 1)
  assert.equal(report.plugins[0].code, 'PASS')
  assert.equal(renderBadgeSvg(report).includes('>verified</text>'), true)
  assert.equal(renderBadgeSvg(report, { label: 'x' }).includes('>x</text>'), true)
  const matrix = renderMatrixHtml([report, await readPluginReport(clockReportFile)])
  assert.ok(matrix.includes('dsh-plugin-calculator@0.2.1') && matrix.includes('dsh-message-datetime@0.1.3'))

  await withDir('plugin-kit-api-', async (dir) => {
    const bad = join(dir, 'bad.json')
    await writeFile(bad, '{"ok":true}')
    await assert.rejects(readPluginReport(bad), { code: 'INVALID_INPUT' })
    const entries = JSON.parse(await readFile(calculator, 'utf8'))
    entries[0].probe.expectedText = 'wrong'
    const failing = join(dir, 'failing.json')
    await writeFile(failing, JSON.stringify(entries))
    const failed = await runTests(failing)
    assert.equal(failed.ok, false)
    assert.equal(failed.plugins[0].code, 'MISSING_RECEIPT')
    assert.equal(renderBadgeSvg(failed).includes('>not verified</text>'), true)
  })
})
