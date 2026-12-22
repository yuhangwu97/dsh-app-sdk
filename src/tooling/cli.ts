import { copyFile, readFile, open, mkdir, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { z } from 'zod'
import { profileEntries, searchPlugins } from './plugins/catalog.js'
import { searchPluginMarket } from './plugins/market.js'
import { scaffoldPlugin } from './plugins/scaffold.js'
import { installManifest, installPlugins, pluginList } from './plugins/install.js'
import { manifest, resolvePlugins, type Entry } from '../runtime/plugin-loader.js'
import { resolveDshVersions } from '../runtime/dsh-adapter/index.js'
import { AppError } from '../contracts/errors.js'
import type { Step } from '../contracts/model.js'
import { createAgent } from '../runtime/agent.js'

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

const flags = process.argv.slice(2)
const json = flags.includes('--json')
const markdown = flags.includes('--markdown')
const args = flags.filter((f) => f !== '--json' && f !== '--markdown')
const usage =
  'dsh-app doctor | business [domain] [--json] | add plugin <package[@version]|github:owner/repo[/dir][#sha]> --dry-run|--trust [--index file-or-url] [--options file.json] | add skill <path> [--config file] | add mcp <url|command [args...]> [--id id] [--config file] [--tools a,b] | migrate [dir] [--write] [--await] | test [pattern] [--json] | add business <spec.json> --select operation=getId write=postId:receiptId [--mapping aliases.json] --output operations.json | add openapi <spec.json> [--list | --select id:field,field ...] [--ui] [--output directory] [--json] | dev [./debug.mjs] [--port n] | console --demo|--studio [--port n] [--app-port n] [requires @yuhangwu97/dsh-app-studio] | diagnose knowledge|knowledge-access --config private.json [--json] [requires @yuhangwu97/dsh-app-studio] | verify --production [--config private.json] [--allow-paid] [--allow-load] [--json] [--output new-directory] [requires @yuhangwu97/dsh-app-studio] | verify --enterprise [--json] [--output new-directory] [--max-p95-ms n] [requires @yuhangwu97/dsh-app-studio] | pilot [industry] [--json] | init [enterprise (requires @yuhangwu97/dsh-app-studio)|office|hr|finance|inventory|procurement|sales|service|replenishment|general|knowledge|support|approval|returns|web|pilot-<industry> <dir>] | plugins digest <directory> [--json] | plugins inspect <installed-package|local-path> [--options file.json] | plugins search [term] [--community|--local|--github] [--index file-or-url] [--limit n] [--offset n] [--json] | plugins search --dshworks [term] [--limit n] [--offset n] [--json] | plugins discover <index.json> <query> | plugins browse <output.html> [--community|--index index.json] [--report compatibility.json] | plugins create <id> | plugins install <id... | --manifest file> [--dry-run] | plugins install <package[@version]|github:owner/repo[/dir][#sha]> --dry-run|--trust [--index file-or-url] [--options file.json] | plugins batch <file.json> [--dry-run | --trust [--call]] [--concurrency 1-4] [--json] | plugins tools [--manifest file] | plugins call <tool> [json|--file args.json] [--manifest file] [--timeout ms] | plugins restore --dry-run|--trust | plugins list | plugins verify|report <manifest.json | --profile directory> [--json | --markdown]'

const NODE_MINIMUM = '>=22'
const DSH_NODE_MINIMUM = '>=24.9.0'

function nodeSupportsDsh(version: string): boolean {
  const match = /^v?(\d+)\.(\d+)\./.exec(version)
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > 24 || (major === 24 && minor >= 9)
}

/** Node 22 LTS runs the core/host path; DSH-backed commands still need Node >= 24.9. */
function nodeSupport(version = process.version) {
  const supported = nodeSupportsDsh(version)
  return {
    nodeMinimum: NODE_MINIMUM,
    dshNodeMinimum: DSH_NODE_MINIMUM,
    nodeSupportsDsh: supported,
    ...(supported
      ? {}
      : {
          warnings: [
            `Node ${version} supports host/no-DSH mode (core requires Node ${NODE_MINIMUM}), but DSH runtime commands require Node ${DSH_NODE_MINIMUM}. Upgrade Node before using DSH-backed commands.`,
          ],
        }),
  }
}

function versions() {
  const dsh = resolveDshVersions()
  return {
    sdk: require('../../package.json').version,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    client: dsh.client,
    runtime: dsh.runtime,
    ...nodeSupport(),
  }
}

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
      `DSH optional dependencies are not installed. Only host/no-DSH mode is available; install the optional DSH packages on Node ${DSH_NODE_MINIMUM} for DSH-backed commands.`,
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

async function verify(file: string, entries: Entry[]) {
  const plugins = await resolvePlugins(file, entries)
  const probes = entries.flatMap((p) => (p.probe ? [p.probe] : []))
  const verified = new Set<string>()
  const agent = createAgent({
    plugins,
    maxModelCalls: probes.length + 1,
    model: {
      script: (request, index): Step => {
        const previous = probes[index - 1]
        if (previous) {
          const hits = request.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
          const ok = hits.some(
            (r) =>
              r?.type === 'tool_result' &&
              r.tool_use_id === 'call_' + (index - 1) &&
              !r.is_error &&
              Array.isArray(r.content) &&
              r.content.some((c: { text?: string }) => c.text === previous.expectedText),
          )
          if (ok) verified.add(previous.tool)
        }
        const next = probes[index]
        return next ? { tool: next.tool, args: next.args } : 'checked'
      },
    },
  })
  const report = await agent.ready()
  if (probes.length) {
    await agent.run('Run the configured plugin checks.', { tenant: 'probe', user: 'probe' })
    for (const probe of probes)
      if (!verified.has(probe.tool)) throw new AppError('MISSING_RECEIPT', probe.tool)
  }
  return {
    ...report,
    checks: entries.map((p) => ({
      id: p.id,
      package: p.package,
      version: p.version,
      contextChecked: !!p.contextIncludes,
      verifiedTool: p.probe?.tool ?? null,
    })),
  }
}

// Only publish declared identifiers and fixed error codes. Runtime messages can
// contain private paths, plugin configuration, model inputs or tool results.
async function check(file: string, entries: Entry[]) {
  try {
    const { tools, checks } = await verify(file, entries)
    return {
      ok: true,
      code: 'PASS',
      toolCount: tools.length,
      verifiedTools: checks.flatMap((p) => (p.verifiedTool ? [p.verifiedTool] : [])),
      contextChecks: checks.filter((p) => p.contextChecked).length,
    }
  } catch (error) {
    return { ok: false, code: error instanceof AppError ? error.code : 'CHECK_FAILED' }
  }
}

async function report(file: string, data: unknown, environment: ReturnType<typeof versions>) {
  const raw = z.array(z.unknown()).min(1).parse(data)
  const entries: Entry[] = []
  const plugins = []
  for (const [index, item] of raw.entries()) {
    const parsed = manifest.element.safeParse(item)
    if (!parsed.success) {
      plugins.push({ index, ok: false, code: 'INVALID_MANIFEST' })
      continue
    }
    const entry = parsed.data
    entries.push(entry)
    const { id, package: pkg, version } = entry
    plugins.push({ index, id, package: pkg, version, ...(await check(file, [entry])) })
  }
  // A successful subset cannot establish compatibility of the requested set.
  const combined =
    entries.length === raw.length
      ? await check(file, entries)
      : { ok: false, code: 'SKIPPED_INVALID_MANIFEST' }
  return {
    schemaVersion: 1,
    ...environment,
    profile: 'sdk-minimal',
    ok: combined.ok && plugins.every((p) => p.ok),
    plugins,
    combined,
  }
}

function formatMarkdown(result: Awaited<ReturnType<typeof report>>) {
  const passed = result.plugins.filter((p) => p.ok).length
  const rows = result.plugins.map((p) => {
    const pkg = 'package' in p ? [p.package, p.version].join('@') : 'Invalid entry'
    const probes = ('verifiedTools' in p && p.verifiedTools?.join(', ')) || '—'
    const context = 'contextChecks' in p && p.contextChecks ? 'PASS' : '—'
    return ['|', p.index + 1, '|', pkg, '|', p.code, '|', probes, '|', context, '|'].join(' ')
  })
  return [
    '# DSH plugin compatibility',
    '',
    [
      'SDK',
      result.sdk,
      '· DSH client',
      result.client,
      '· runtime',
      result.runtime,
      '·',
      result.profile,
      '· Node',
      result.node,
      '·',
      result.platform,
      result.arch,
    ].join(' '),
    '',
    '| # | Package | Standalone | Verified tools | Context |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
    'Standalone passes ' +
      passed +
      '/' +
      result.plugins.length +
      ' · Combined check ' +
      result.combined.code,
  ].join('\n')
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

async function main() {
  const profile = args.length === 4 && args[2] === '--profile'
  const checkArgs = (args.length === 3 && args[2] !== '--profile') || profile
  const isReport = checkArgs && args[0] === 'plugins' && args[1] === 'report'
  if (markdown && (json || !isReport)) throw new AppError('INVALID_INPUT', usage)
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
  const environment = versions()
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
    const native = profile ? await profileEntries(args[3]) : undefined
    const file = native?.file ?? resolve(args[2])
    const data: unknown = native?.entries ?? JSON.parse(await readFile(file, 'utf8'))
    if (!isReport) return { ...environment, ...(await verify(file, manifest.parse(data))) }
    const result = await report(file, data, environment)
    console.log(markdown ? formatMarkdown(result) : JSON.stringify(result, null, json ? 0 : 2))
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
