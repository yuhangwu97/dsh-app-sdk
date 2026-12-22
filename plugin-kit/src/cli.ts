#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { AppError } from '@yuhangwu97/dsh-app-sdk'
import { parsePluginReport, readPluginReport, type PluginReport } from '@yuhangwu97/dsh-app-sdk/tooling'
import {
  pluginReportMarkdown,
  renderBadgeSvg,
  renderMatrixHtml,
  runTests,
} from './index.js'

const USAGE = `dsh-plugin <command> [options]

Commands:
  test <manifest.json | --profile <dir>> [--json] [--report <file>]
      Validate the manifest, load each plugin in a local DSH runtime and run its
      probes. Prints a human summary (or the report JSON with --json). Exits 1
      when the report is not ok. --report writes the JSON report atomically.
  report <manifest.json | --profile <dir>> [--json | --markdown] [--output <file>]
      Print the schemaVersion 1 compatibility report (JSON by default, compact
      with --json, markdown with --markdown). --output writes it atomically
      instead of printing.
  badge <report.json> [--label <text>] [--output <file>]
      Render a deterministic shields-style SVG badge: left label (default
      "dsh-app-sdk"), right "verified" (green) or "not verified" (red).
  matrix <report.json... | --dir <dir>> [--output <file>]
      Render a self-contained static HTML compatibility matrix (plugin × DSH
      version × SDK version) from schemaVersion 1 reports. --dir reads every
      *.json file that is a plugin report (other JSON files are ignored).
  --help, -h
      Show this help.

Output defaults: badge/matrix print to stdout; report prints unless --output;
test prints a summary and also writes --report. --output/--report write
atomically (temp file + rename) with mode 0644.
Exit codes: 0 success, 1 report not ok or invalid input.
Exit status errors are JSON on stderr: {"ok":false,"code":"...","message":"..."}.

Verification executes third-party plugin code in the DSH child process. Only
run manifests you trust, and review reports before publishing them.`

class UsageError extends AppError {
  constructor() {
    super('INVALID_INPUT', 'Invalid command options. Run dsh-plugin --help.')
  }
}

function out(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : text + '\n')
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function parse(
  argv: readonly string[],
  options: { switches?: readonly string[]; values?: readonly string[] },
): { flags: Map<string, string>; positionals: string[] } {
  const switches = new Set(options.switches ?? [])
  const values = new Set(options.values ?? [])
  const flags = new Map<string, string>()
  const positionals: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg)
      continue
    }
    if (flags.has(arg)) throw new UsageError()
    if (switches.has(arg)) {
      flags.set(arg, '')
      continue
    }
    if (values.has(arg)) {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('-') || !value.trim()) throw new UsageError()
      flags.set(arg, value)
      i += 1
      continue
    }
    throw new UsageError()
  }
  return { flags, positionals }
}

function sourceOf(positionals: readonly string[], flags: Map<string, string>): string | { profile: string } {
  const profile = flags.get('--profile')
  if (profile !== undefined) {
    if (positionals.length) throw new UsageError()
    return { profile }
  }
  if (positionals.length !== 1) throw new UsageError()
  return positionals[0]
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const target = resolve(file)
  const directory = dirname(target)
  await mkdir(directory, { recursive: true })
  const temp = join(directory, '.' + basename(target) + '.' + randomUUID() + '.tmp')
  try {
    await writeFile(temp, content, { mode: 0o644, flag: 'wx' })
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

function summaryLines(report: PluginReport): string[] {
  const dsh = report.client === report.runtime ? report.client : `${report.client} / ${report.runtime}`
  const lines = [
    `DSH plugin check · SDK ${report.sdk} · DSH ${dsh} · ${report.profile} · Node ${report.node} · ${report.platform} ${report.arch}`,
  ]
  for (const row of report.plugins) {
    if ('package' in row) {
      const probes = row.verifiedTools?.length
        ? row.verifiedTools.join(', ')
        : row.contextChecks
          ? 'context'
          : '—'
      lines.push(
        `${row.ok ? 'PASS' : 'FAIL'}  ${row.id}  ${row.package}@${row.version}  ${probes}` +
          (row.ok ? '' : '  ' + row.code),
      )
    } else {
      lines.push(`FAIL  entry #${row.index + 1}  INVALID_MANIFEST`)
    }
  }
  const passed = report.plugins.filter((row) => row.ok).length
  lines.push(
    `Combined ${report.combined.ok ? 'PASS' : 'FAIL'}` +
      (report.combined.code === 'PASS' ? '' : ` (${report.combined.code})`) +
      ` · Standalone ${passed}/${report.plugins.length} passed`,
  )
  return lines
}

async function testCommand(argv: readonly string[]): Promise<void> {
  const { flags, positionals } = parse(argv, { switches: ['--json'], values: ['--report', '--profile'] })
  const report = await runTests(sourceOf(positionals, flags))
  out(flags.has('--json') ? JSON.stringify(report) : summaryLines(report).join('\n'))
  const target = flags.get('--report')
  if (target !== undefined) await writeAtomic(target, JSON.stringify(report, null, 2) + '\n')
  if (!report.ok) process.exitCode = 1
}

async function reportCommand(argv: readonly string[]): Promise<void> {
  const { flags, positionals } = parse(argv, {
    switches: ['--json', '--markdown'],
    values: ['--output', '--profile'],
  })
  if (flags.has('--json') && flags.has('--markdown')) throw new UsageError()
  const report = await runTests(sourceOf(positionals, flags))
  const text = flags.has('--markdown')
    ? pluginReportMarkdown(report)
    : JSON.stringify(report, null, flags.has('--json') ? 0 : 2)
  const target = flags.get('--output')
  if (target !== undefined) await writeAtomic(target, text + '\n')
  else out(text)
  if (!report.ok) process.exitCode = 1
}

async function badgeCommand(argv: readonly string[]): Promise<void> {
  const { flags, positionals } = parse(argv, { values: ['--label', '--output'] })
  if (positionals.length !== 1) throw new UsageError()
  const report = await readPluginReport(positionals[0])
  const label = flags.get('--label')
  const svg = renderBadgeSvg(report, label === undefined ? {} : { label })
  const target = flags.get('--output')
  if (target !== undefined) await writeAtomic(target, svg + '\n')
  else out(svg)
}

async function reportFiles(directory: string): Promise<PluginReport[]> {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.json')).sort(compare)
  const reports: PluginReport[] = []
  for (const name of names) {
    const file = join(directory, name)
    let value: unknown
    try {
      value = JSON.parse(await readFile(file, 'utf8'))
    } catch {
      continue
    }
    if (
      typeof value !== 'object' ||
      value === null ||
      (value as { schemaVersion?: unknown }).schemaVersion !== 1
    )
      continue
    reports.push(parsePluginReport(value))
  }
  return reports
}

async function matrixCommand(argv: readonly string[]): Promise<void> {
  const { flags, positionals } = parse(argv, { values: ['--dir', '--output'] })
  const directory = flags.get('--dir')
  if (directory === undefined && !positionals.length) throw new UsageError()
  const reports: PluginReport[] = []
  if (directory !== undefined) reports.push(...(await reportFiles(resolve(directory))))
  for (const file of positionals) reports.push(await readPluginReport(file))
  if (!reports.length) throw new AppError('INVALID_INPUT', 'No plugin reports found')
  const html = renderMatrixHtml(reports)
  const target = flags.get('--output')
  if (target !== undefined) await writeAtomic(target, html + '\n')
  else out(html)
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    out(USAGE)
    return
  }
  const [command, ...rest] = argv
  switch (command) {
    case 'test':
      return testCommand(rest)
    case 'report':
      return reportCommand(rest)
    case 'badge':
      return badgeCommand(rest)
    case 'matrix':
      return matrixCommand(rest)
    default:
      throw new AppError('INVALID_INPUT', 'Unknown command. Run dsh-plugin --help.')
  }
}

try {
  await main()
} catch (error) {
  const code =
    error instanceof AppError
      ? error.code
      : error instanceof SyntaxError || (error instanceof Error && error.name === 'ZodError')
        ? 'INVALID_MANIFEST'
        : ((error as NodeJS.ErrnoException)?.code ?? 'CHECK_FAILED')
  const message =
    error instanceof AppError
      ? error.message
      : 'Check the command, manifest and installed packages.'
  console.error(JSON.stringify({ ok: false, code, message }))
  process.exitCode = 1
}
