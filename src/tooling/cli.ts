import { copyFile, lstat, mkdtemp, readFile, rm, open, mkdir, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { DSH_ERROR_CODES, type DshErrorCode } from '../contracts/errors.js'
import {
  compareEval, formatEvalReport, loadEvalBaseline, saveEvalBaseline, writeEvalOutput,
  type EvalReport,
} from '../runtime/eval.js'
import { searchPlugins } from './plugins/catalog.js'
import { capabilitiesCommand } from '../capabilities/cli.js'
import { connectorsCommand } from './connectors-catalog.js'
import { searchPluginMarket } from './plugins/market.js'
import { scaffoldPlugin } from './plugins/scaffold.js'
import { installManifest, installPlugins, pluginList } from './plugins/install.js'
import { resolveDshVersions } from '../runtime/dsh-adapter/index.js'
import { AppError } from '../contracts/errors.js'
import { createAgent } from '../runtime/agent.js'
import {
  DSH_NODE_MINIMUM,
  nodeSupport,
  pluginEnvironment,
  pluginReport,
  pluginReportMarkdown,
  resolvePluginManifestInput,
  resolvePluginReportInput,
  verifyPluginEntries,
} from './plugins/verify.js'

const require = createRequire(import.meta.url)
const STUDIO_PACKAGE: string = '@yuhangwu97/dsh-app-studio'
const STUDIO_INSTALL_HINT = `Install the Studio package: npm install ${STUDIO_PACKAGE}`

/** The subset of the Studio package the core CLI calls into. */
interface StudioApi {
  startConsoleDemo: (
    port?: number,
    studioOnly?: boolean,
    appPort?: number,
  ) => Promise<{ origin: string; publishOrigin: string }>
  verifyEnterprise: (options?: { maxP95Ms?: number }) => Promise<{ ok: boolean }>
  verifyProduction: (
    input: unknown,
    options: { allowPaid: boolean; allowLoad: boolean; maxP95Ms?: number; signal: AbortSignal },
  ) => Promise<{ ok: boolean }>
  enterpriseReportHtml: (report: unknown) => string
  checkKnowledgeReadiness: (input: unknown, signal: AbortSignal) => Promise<{ passed: boolean }>
  diagnoseExternalKnowledge: (input: unknown, signal: AbortSignal) => Promise<{ passed: boolean }>
}

function isStudioModuleMissing(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as NodeJS.ErrnoException).code
  if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return false
  return error.message.includes(STUDIO_PACKAGE)
}

// Studio is an optional companion package: core stays installable without it, and
// Studio commands fail closed with an actionable install hint when it is absent.
async function loadStudio(command: string): Promise<Partial<StudioApi>> {
  try {
    const studio = (await import(STUDIO_PACKAGE)) as Partial<StudioApi>
    return studio
  } catch (error) {
    if (isStudioModuleMissing(error))
      throw new AppError('NOT_CONFIGURED', `${command} requires ${STUDIO_PACKAGE}. ${STUDIO_INSTALL_HINT}`)
    throw error
  }
}

function studioFunction<K extends keyof StudioApi>(
  studio: Partial<StudioApi>,
  name: K,
  command: string,
): StudioApi[K] {
  const value = studio[name]
  if (typeof value !== 'function')
    throw new AppError(
      'NOT_CONFIGURED',
      `${command} requires ${STUDIO_PACKAGE}@0.12.0 or newer. ${STUDIO_INSTALL_HINT}`,
    )
  return value as StudioApi[K]
}

/**
 * Strip global `--json`/`--markdown` flags only before a literal `--`. Everything after
 * `--` is a command argument (for example MCP server argv) and must be preserved verbatim.
 */
function parseCliFlags(argv: readonly string[]) {
  const args: string[] = []
  let json = false
  let markdown = false
  let literal = false
  for (const flag of argv) {
    if (!literal && flag === '--') {
      literal = true
      args.push(flag)
      continue
    }
    if (!literal && flag === '--json') {
      json = true
      continue
    }
    if (!literal && flag === '--markdown') {
      markdown = true
      continue
    }
    args.push(flag)
  }
  return { args, json, markdown }
}
const { args, json, markdown } = parseCliFlags(process.argv.slice(2))
const usage =
  'dsh-app doctor | business [domain] [--json] | add plugin <package[@version]|github:owner/repo[/dir][#sha]> --dry-run|--trust [--index file-or-url] [--options file.json] [--config file] | add skill <path> [--config file] | add mcp <url|command [args...]> [--id id] [--config file] [--tools a,b] | migrate [dir] [--write] [--await] | test [pattern] [--json] | add business <spec.json> --select operation=getId write=postId:receiptId [--mapping aliases.json] --output operations.json | add openapi <spec.json> [--list | --select id:field,field ...] [--ui] [--output directory] [--json] | dev [./debug.mjs] [--port n] (reloads the entry module on change; static imports stay cached) | console --demo|--studio [--port n] [--app-port n] [requires @yuhangwu97/dsh-app-studio] | diagnose knowledge|knowledge-access --config private.json [--json] [requires @yuhangwu97/dsh-app-studio] | verify --production [--config private.json] [--allow-paid] [--allow-load] [--json] [--output new-directory] [requires @yuhangwu97/dsh-app-studio] | verify --enterprise [--json] [--output new-directory] [--max-p95-ms n] [requires @yuhangwu97/dsh-app-studio] | pilot [industry] [--json] | init [enterprise (requires @yuhangwu97/dsh-app-studio)|office|hr|finance|inventory|procurement|sales|service|replenishment|procurement-feishu|general|knowledge|support|approval|returns|web|pilot-<industry> <dir>] (primary: replenishment, procurement-feishu, returns; alias: approval -> procurement-feishu; init --help) | plugins digest <directory> [--json] | plugins inspect <installed-package|local-path> [--options file.json] | plugins search [term] [--community|--local|--github] [--index file-or-url] [--limit n] [--offset n] [--json] | plugins search --dshworks [term] [--limit n] [--offset n] [--json] | plugins discover <index.json> <query> | plugins browse <output.html> [--community|--index index.json] [--report compatibility.json] | plugins create <id> | plugins install <id... | --manifest file> [--dry-run] | plugins install <package[@version]|github:owner/repo[/dir][#sha]> --dry-run|--trust [--index file-or-url] [--options file.json] [--config file] | plugins batch <file.json> [--dry-run | --trust [--call]] [--concurrency 1-4] [--json] | plugins tools [--manifest file] | plugins call <tool> [json|--file args.json] [--manifest file] [--timeout ms] | plugins restore --dry-run|--trust | plugins rollback <id> [--dry-run|--trust] | plugins registry | plugins history <id> | plugins list | plugins verify|report <manifest.json | --profile directory> [--json | --markdown] | capabilities list|tools|call|enable|disable ... [--json] | connectors list [term] [--json] | connectors install <id|package> [--profile web] [--dry-run] [--trust] | eval <file> [--json | --markdown] [--output file] [--baseline file] [--save-baseline [file]] [--include-input] [--include-actual] [--include-details] [--redact secret]'

/**
 * Diagnostics work without the optional DSH packages: host/no-DSH mode reports
 * its own state instead of failing before the Node support warning can print.
 */
async function doctor() {
  const support = nodeSupport()
  const base = {
    sdk: require('../../package.json').version,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    ...support,
  }
  let dsh: { client: string; runtime: string } | null = null
  try {
    dsh = resolveDshVersions()
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'NOT_CONFIGURED') throw error
  }
  if (dsh === null) {
    const warnings = [
      ...('warnings' in support && Array.isArray(support.warnings) ? support.warnings : []),
      `DSH runtime is not installed. Only host/no-DSH mode is available; install @yuhangwu97/dsh-app-runtime-dsh on Node ${DSH_NODE_MINIMUM} for DSH-backed commands.`,
    ]
    return {
      ...base,
      client: null,
      runtime: null,
      dshInstalled: false,
      profile: 'host',
      tools: [],
      plugins: [],
      warnings,
    }
  }
  if (dsh.client !== dsh.runtime) throw new AppError('RUNTIME_FAILED', 'DSH version mismatch')
  return {
    ...base,
    client: dsh.client,
    runtime: dsh.runtime,
    dshInstalled: true,
    ...(await createAgent().ready()),
  }
}

async function readPrivateConfig(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (
        !stat.isFile() ||
        stat.size > 16 * 1024 * 1024 ||
        (process.platform !== 'win32' &&
          ((stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid?.()))
      )
        throw Error()
      const bytes = Buffer.alloc(stat.size + 1)
      let size = 0
      while (size < bytes.length) {
        const { bytesRead } = await file.read(bytes, size, bytes.length - size)
        if (!bytesRead) break
        size += bytesRead
      }
      if (size !== stat.size) throw Error()
      return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes.subarray(0, size)))
    } finally {
      await file.close()
    }
  } catch {
    throw new AppError(
      'INVALID_INPUT',
      'Expected private production JSON (owner only, mode 0600, up to 16 MiB)',
    )
  }
}

const EVAL_USAGE = 'Usage: dsh-app eval <file> [--json | --markdown] [--output file] [--baseline file] [--save-baseline [file]] [--include-input] [--include-actual] [--include-details] [--redact secret]'

// The eval definition is host-authored ESM/JSON. Node loads it in a short-lived child
// process (so definition console output and module errors cannot corrupt the CLI's JSON)
// and the parent handles baseline/output files, formatting and exit codes.
const EVAL_CHILD_SOURCE = [
  "import { readFileSync, writeFileSync } from 'node:fs'",
  "import { pathToFileURL } from 'node:url'",
  'const [file, testingUrl, optionsJson, resultFile] = process.argv.slice(1)',
  'const write = (value) => writeFileSync(resultFile, JSON.stringify(value), { mode: 0o600 })',
  "const known = (error) => error && typeof error === 'object' && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(error.code) && typeof error.message === 'string' && error.message.startsWith(error.code + ' · ')",
  'try {',
  '  const { defineEval, runEval } = await import(testingUrl)',
  '  let definition',
  '  try {',
  "    if (file.toLowerCase().endsWith('.json')) definition = JSON.parse(readFileSync(file, 'utf8'))",
  '    else {',
  '      const module = await import(pathToFileURL(file).href)',
  '      definition = module.default ?? module.eval ?? module.definition',
  '    }',
  '  } catch (error) {',
  "    write({ error: { code: 'INVALID_INPUT', message: known(error) ? error.message : 'Invalid eval definition' } })",
  '    process.exit(1)',
  '  }',
  '  try {',
  '    const report = await runEval(defineEval(definition), JSON.parse(optionsJson))',
  '    write(report)',
  '  } catch (error) {',
  "    write({ error: { code: known(error) ? error.code : 'INVALID_INPUT', message: known(error) ? error.message : 'Invalid eval definition' } })",
  '    process.exit(1)',
  '  }',
  '} catch {',
  "  write({ error: { code: 'RUNTIME_FAILED', message: 'Eval failed' } })",
  '  process.exit(1)',
  '}',
].join('\n')

function appErrorFromChild(error: unknown): AppError {
  if (error === null || typeof error !== 'object') return new AppError('RUNTIME_FAILED', 'Eval failed')
  const { code: rawCode, message: rawMessage } = error as { code?: unknown; message?: unknown }
  const code = typeof rawCode === 'string' && (DSH_ERROR_CODES as readonly string[]).includes(rawCode)
    ? (rawCode as DshErrorCode)
    : 'RUNTIME_FAILED'
  const raw = typeof rawMessage === 'string' ? rawMessage : ''
  const detail = raw.startsWith(code + ' · ') ? raw.slice(code.length + 3) : raw
  return new AppError(code, detail || undefined)
}

async function evalCommand(rawArgs: string[], flags: { json: boolean; markdown: boolean }) {
  if (rawArgs.includes('--help') || rawArgs.includes('-h')) return { usage: EVAL_USAGE }
  let file: string | undefined
  let output: string | undefined
  let baseline: string | undefined
  let saveBaseline: string | undefined
  const include: {
    includeInput?: boolean
    includeActual?: boolean
    includeArgs?: boolean
    includeResults?: boolean
    includeOutput?: boolean
    includeJudgeReason?: boolean
    includeTrace?: boolean
    includeDetails?: boolean
  } = {}
  const redact: string[] = []
  const takeValue = (flag: string, inline: string | undefined, index: number): [string, number] => {
    if (inline !== undefined && inline.trim()) return [inline, index]
    const value = rawArgs[index + 1]
    if (value === undefined || value.startsWith('-')) throw new AppError('INVALID_INPUT', EVAL_USAGE)
    return [value, index + 1]
  }
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index]
    if (!arg.startsWith('-')) {
      if (file !== undefined || !arg.trim()) throw new AppError('INVALID_INPUT', EVAL_USAGE)
      file = arg
      continue
    }
    const equals = arg.indexOf('=')
    const flag = equals > 0 ? arg.slice(0, equals) : arg
    const inline = equals > 0 ? arg.slice(equals + 1) : undefined
    if (flag === '--output' || flag === '--baseline') {
      const [value, next] = takeValue(flag, inline, index)
      index = next
      if (flag === '--output') {
        if (output !== undefined) throw new AppError('INVALID_INPUT', EVAL_USAGE)
        output = value
      } else {
        if (baseline !== undefined) throw new AppError('INVALID_INPUT', EVAL_USAGE)
        baseline = value
      }
      continue
    }
    if (flag === '--save-baseline') {
      if (saveBaseline !== undefined) throw new AppError('INVALID_INPUT', EVAL_USAGE)
      if (inline !== undefined) {
        if (!inline.trim()) throw new AppError('INVALID_INPUT', EVAL_USAGE)
        saveBaseline = inline
      } else if (rawArgs[index + 1] !== undefined && !rawArgs[index + 1].startsWith('-')) {
        index += 1
        saveBaseline = rawArgs[index]
      } else saveBaseline = ''
      continue
    }
    if (flag === '--redact' || flag === '--secret') {
      const [value, next] = takeValue(flag, inline, index)
      index = next
      if (!value) throw new AppError('INVALID_INPUT', EVAL_USAGE)
      redact.push(value)
      continue
    }
    if (flag === '--include-input') { include.includeInput = true; continue }
    if (flag === '--include-actual') { include.includeActual = true; continue }
    if (flag === '--include-args') { include.includeArgs = true; continue }
    if (flag === '--include-results') { include.includeResults = true; continue }
    if (flag === '--include-output') { include.includeOutput = true; continue }
    if (flag === '--include-reason') { include.includeJudgeReason = true; continue }
    if (flag === '--include-trace') { include.includeTrace = true; continue }
    if (flag === '--include-details' || flag === '--include') { include.includeDetails = true; continue }
    if (flag === '--verbose') { include.includeDetails = true; continue }
    throw new AppError('INVALID_INPUT', EVAL_USAGE)
  }
  if (file === undefined) throw new AppError('INVALID_INPUT', EVAL_USAGE)
  const target = resolve(process.cwd(), file)
  let info
  try {
    info = await lstat(target)
  } catch {
    throw new AppError('INVALID_INPUT', EVAL_USAGE)
  }
  if (!info.isFile()) throw new AppError('INVALID_INPUT', EVAL_USAGE)
  const dir = await mkdtemp(join(tmpdir(), 'dsh-eval-cli-'))
  let report: EvalReport
  try {
    const resultFile = join(dir, 'result.json')
    const testingUrl = new URL('../testing.js', import.meta.url).href
    const child = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', EVAL_CHILD_SOURCE, target, testingUrl, JSON.stringify({ ...include, redact }), resultFile],
      { cwd: process.cwd(), encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024 },
    )
    let payload: unknown
    try {
      payload = JSON.parse(await readFile(resultFile, 'utf8'))
    } catch {
      if (child.error) throw new AppError('RUNTIME_FAILED', 'Eval process failed')
      throw new AppError('INVALID_INPUT', EVAL_USAGE)
    }
    if (payload !== null && typeof payload === 'object' && 'error' in payload)
      throw appErrorFromChild((payload as { error: unknown }).error)
    report = payload as EvalReport
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  if (baseline !== undefined) {
    const baselineReport = await loadEvalBaseline(resolve(process.cwd(), baseline))
    report = { ...report, comparison: compareEval(baselineReport, report) }
  }
  const baselinePath = saveBaseline === undefined
    ? undefined
    : saveBaseline === '' ? (baseline ?? 'eval-baseline.json') : saveBaseline
  if (baselinePath !== undefined) await saveEvalBaseline(resolve(process.cwd(), baselinePath), report)
  if (output !== undefined) await writeEvalOutput(resolve(process.cwd(), output), report)
  if (flags.markdown) process.stdout.write(formatEvalReport(report, 'markdown'))
  else process.stdout.write(JSON.stringify(report, null, flags.json ? 0 : 2) + '\n')
  if (!report.ok) process.exitCode = 1
  return undefined
}

async function main() {
  const profile = args.length === 4 && args[2] === '--profile'
  const checkArgs = (args.length === 3 && args[2] !== '--profile') || profile
  const isReport = checkArgs && args[0] === 'plugins' && args[1] === 'report'
  const isEval = args[0] === 'eval'
  if (markdown && (json || !(isReport || isEval))) throw new AppError('INVALID_INPUT', usage)
  if (!args.length || args[0] === '--help') return { usage }
  if (args[0] === 'business' && args.length <= 2) {
    const { listBusinessOperations } = await import('../connectors/business.js')
    const domain = args[1] as Parameters<typeof listBusinessOperations>[0]
    return { operations: listBusinessOperations(domain) }
  }
  if (args[0] === 'add' && args[1] === 'plugin') {
    const { communityInstall } = await import('./plugins/cli.js')
    return communityInstall(args.slice(2))
  }
  if (args[0] === 'add' && args[1] === 'skill') {
    const { addSkillCommand } = await import('./ecosystem.js')
    return addSkillCommand(args.slice(2))
  }
  if (args[0] === 'add' && args[1] === 'mcp') {
    const { addMcpCommand } = await import('./mcp-add.js')
    return addMcpCommand(args.slice(2))
  }
  if (args[0] === 'migrate') {
    const { migrateCommand } = await import('./migrate.js')
    return migrateCommand(args.slice(1))
  }
  if (args[0] === 'test') {
    const { testCommand } = await import('./test.js')
    return testCommand(args.slice(1))
  }
  if (args[0] === 'add' && args[1] === 'business') {
    const { addBusinessOpenApi } = await import('./business-openapi.js')
    return addBusinessOpenApi(args.slice(2))
  }
  if (args[0] === 'add' && args[1] === 'openapi') {
    const { addOpenApi } = await import('./openapi.js')
    return addOpenApi(args.slice(2), json)
  }
  if (args[0] === 'dev') {
    const { debugCommand } = await import('./debug.js')
    return debugCommand(args.slice(1))
  }
  if (args[0] === 'console' && ['--demo', '--studio'].includes(args[1])) {
    const studio = args[1] === '--studio'
    const ports = new Map<string, number>()
    for (let i = 2; i < args.length; i += 2) {
      const flag = args[i]
      if ((flag !== '--port' && !(studio && flag === '--app-port')) ||
        ports.has(flag) || !/^\d+$/.test(args[i + 1] ?? ''))
        throw new AppError('INVALID_INPUT', usage)
      ports.set(flag, Number(args[i + 1]))
    }
    const studioApi = await loadStudio('console')
    const startConsoleDemo = studioFunction(studioApi, 'startConsoleDemo', 'console')
    const { origin, publishOrigin } = await startConsoleDemo(ports.get('--port'), studio, ports.get('--app-port'))
    return { demo: true, origin, publishOrigin }
  }
  if (args[0] === 'pilot' && args.length <= 2) {
    const { enterprisePilots, verifyPilot } = await import('./pilots.js')
    const ids = args[1] ? [args[1]] : enterprisePilots.map((card) => card.id)
    const pilots = await Promise.all(ids.map(verifyPilot))
    const ok = pilots.every((result) => result.passed)
    if (!ok) process.exitCode = 1
    return { ok, pilots }
  }
  if (args[0] === 'diagnose' && ['knowledge', 'knowledge-access'].includes(args[1])) {
    if (args.length !== 4 || args[2] !== '--config' || !args[3].trim() || args[3].startsWith('-'))
      throw new AppError('INVALID_INPUT', usage)
    const studioApi = await loadStudio(`diagnose ${args[1]}`)
    const diagnose = args[1] === 'knowledge-access'
      ? studioFunction(studioApi, 'checkKnowledgeReadiness', `diagnose ${args[1]}`)
      : studioFunction(studioApi, 'diagnoseExternalKnowledge', `diagnose ${args[1]}`)
    const input = await readPrivateConfig(args[3])
    const controller = new AbortController()
    const cancel = () => controller.abort()
    process.once('SIGINT', cancel)
    try {
      const report = await diagnose(input, controller.signal)
      if (!report.passed) process.exitCode = 1
      return { ok: report.passed, ...report }
    } finally {
      process.off('SIGINT', cancel)
    }
  }
  if (args[0] === 'verify' && (args[1] === '--enterprise' || args[1] === '--production')) {
    const production = args[1] === '--production'
    let allowPaid = false,
      allowLoad = false,
      config: string | undefined
    const studioApi = await loadStudio(`verify ${args[1]}`)
    const verifyEnterprise = studioFunction(studioApi, 'verifyEnterprise', `verify ${args[1]}`)
    const verifyProduction = studioFunction(studioApi, 'verifyProduction', `verify ${args[1]}`)
    const enterpriseReportHtml = studioFunction(studioApi, 'enterpriseReportHtml', `verify ${args[1]}`)
    let output: string | undefined, maxP95Ms: number | undefined
    for (let i = 2; i < args.length; i++) {
      if (production && args[i] === '--allow-paid' && !allowPaid) {
        allowPaid = true
        continue
      }
      if (production && args[i] === '--allow-load' && !allowLoad) {
        allowLoad = true
        continue
      }
      const flag = args[i]
      const value = args[++i]
      if (!value?.trim() || value.startsWith('-')) throw new AppError('INVALID_INPUT', usage)
      if (production && flag === '--config' && !config) config = value
      else if (flag === '--output' && !output) output = value
      else if (flag === '--max-p95-ms' && maxP95Ms === undefined && /^\d+$/.test(value))
        maxP95Ms = Number(value)
      else throw new AppError('INVALID_INPUT', usage)
    }
    const input = config ? await readPrivateConfig(config) : {}
    if (output) await mkdir(output, { mode: 0o700 })
    const controller = new AbortController()
    const cancel = () => controller.abort()
    if (production) process.once('SIGINT', cancel)
    const report = await (
      production
        ? verifyProduction(input, { allowPaid, allowLoad, maxP95Ms, signal: controller.signal })
        : verifyEnterprise({ maxP95Ms })
    ).finally(() => process.off('SIGINT', cancel))
    const data = JSON.stringify(report, null, json ? 0 : 2)
    if (output) {
      const options = { flag: 'wx', mode: 0o600 }
      await writeFile(resolve(output, 'report.json'), data + '\n', options)
      await writeFile(resolve(output, 'report.html'), enterpriseReportHtml(report), options)
    }
    console.log(data)
    if (!report.ok) process.exitCode = 1
    return
  }
  if (args[0] === 'init' && ((args.length === 2 && args[1] === '--help') || (args.length === 3 && args[2] === '--help'))) {
    const { TEMPLATE_INIT_USAGE } = await import('./templates.js')
    return { usage: TEMPLATE_INIT_USAGE }
  }
  if (args.length === 3 && args[0] === 'init') {
    const { scaffoldApp } = await import('./templates.js')
    return scaffoldApp(args[1], args[2])
  }
  if (args.length === 1 && args[0] === 'init') {
    await copyFile(
      new URL('../../examples/course.mjs', import.meta.url),
      'dsh-example.mjs',
      constants.COPYFILE_EXCL,
    )
    return { created: 'dsh-example.mjs', next: 'node dsh-example.mjs' }
  }
  if (args[0] === 'plugins') {
    if (args[1] === 'digest' && args.length === 3 && args[2].trim() && !args[2].startsWith('-')) {
      const { extensionPackageDigest } = await import('../runtime/locked-extensions.js')
      return extensionPackageDigest(args[2])
    }
    if (args[1] === 'batch') return (await import('./plugins/cli.js')).batch(args.slice(2))
    if (args[1] === 'browse') {
      const { browsePlugins } = await import('./plugins/market-view.js')
      return browsePlugins(args.slice(2))
    }
    if (args[1] === 'discover' && args.length === 4) return searchPluginMarket(args[2], args[3])
    if (args[1] === 'create' && args.length === 3) return scaffoldPlugin(args[2])
    if (args[1] === 'search') return (await import('./plugins/cli.js')).search(args.slice(2), json)
    if (args[1] === 'tools' || args[1] === 'call')
      return (await import('./plugins/cli.js')).useTools(args[1], args.slice(2))
    if (args[1] === 'rollback') return (await import('./plugins/cli.js')).rollback(args.slice(2))
    if (args[1] === 'registry') return (await import('./plugins/cli.js')).registry(args.slice(2))
    if (args[1] === 'history') return (await import('./plugins/cli.js')).history(args.slice(2))
    if (args[1] === 'restore' && args.length === 3 && ['--trust', '--dry-run'].includes(args[2])) {
      const { restoreCommunityPlugins } = await import('./plugins/community-install.js')
      return restoreCommunityPlugins({
        trust: args[2] === '--trust',
        dryRun: args[2] === '--dry-run',
      })
    }
    if (args[1] === 'list' && args.length === 2) return { plugins: await pluginList() }
    if (args[1] === 'install') {
      const input = args.slice(2)
      const targets = input.filter((a) => !a.startsWith('-'))
      const target = targets[0]
      const builtin = searchPlugins().some((p) =>
        [p.id, p.package, p.package + '@' + p.version].includes(target ?? ''),
      )
      if (
        args.some((f) => ['--trust', '--index', '--options', '--community'].includes(f)) ||
        (!args.includes('--manifest') &&
          !builtin &&
          (target?.startsWith('github:') || (targets.length === 1 && args.includes('--dry-run'))))
      ) {
        return (await import('./plugins/cli.js')).communityInstall(input)
      }
      const rest = input.filter((a) => a !== '--dry-run')
      if (rest[0] === '--manifest') {
        if (rest.length !== 2 || rest[1].startsWith('-')) throw new AppError('INVALID_INPUT', usage)
        return installManifest(rest[1], args.includes('--dry-run'))
      }
      return installPlugins(rest, args.includes('--dry-run'))
    }
  }
  if (args.length === 1 && args[0] === 'doctor') return doctor()
  if (args[0] === 'capabilities') return capabilitiesCommand(args.slice(1), { json })
  if (args[0] === 'connectors') return connectorsCommand(args.slice(1), { json })
  if (args[0] === 'eval') return evalCommand(args.slice(1), { json, markdown })
  const environment = pluginEnvironment()
  if (environment.client !== environment.runtime)
    throw new AppError('RUNTIME_FAILED', 'DSH version mismatch')
  if (
    args[0] === 'plugins' &&
    args[1] === 'inspect' &&
    (args.length === 3 || (args.length === 5 && args[3] === '--options'))
  ) {
    const { inspectDshPlugin } = await import('../runtime/dsh-plugin.js')
    const options = args[4] ? JSON.parse(await readFile(args[4], 'utf8')) : {}
    return { ...environment, ...(await inspectDshPlugin(args[2], options)) }
  }
  if (isReport || (checkArgs && args[0] === 'plugins' && args[1] === 'verify')) {
    const source = profile ? { profile: args[3] } : { manifest: args[2] }
    if (!isReport) {
      const { file, entries } = await resolvePluginManifestInput(source)
      return { ...environment, ...(await verifyPluginEntries(file, entries)) }
    }
    const { file, data } = await resolvePluginReportInput(source)
    const result = await pluginReport(file, data, environment)
    console.log(markdown ? pluginReportMarkdown(result) : JSON.stringify(result, null, json ? 0 : 2))
    if (!result.ok) process.exitCode = 1
    return
  }
  throw new AppError('INVALID_INPUT', usage)
}
try {
  const result = await main()
  if (result) console.log(JSON.stringify({ ok: true, ...result }, null, json ? 0 : 2))
} catch (error) {
  const code =
    error instanceof AppError
      ? error.code
      : error instanceof z.ZodError || error instanceof SyntaxError
        ? 'INVALID_MANIFEST'
        : ((error as NodeJS.ErrnoException).code ?? 'CHECK_FAILED')
  const message =
    error instanceof AppError
      ? error.message
      : code === 'EEXIST'
        ? 'Output already exists. No files changed.'
        : 'Check the command, manifest and installed packages.'
  console.error(JSON.stringify({ ok: false, code, message }))
  process.exitCode = 1
}
