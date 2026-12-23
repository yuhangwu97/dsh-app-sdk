import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import type { Step } from '../../contracts/model.js'
import { manifest, type Entry } from '../../contracts/plugin.js'
import { createAgent } from '../../runtime/agent.js'
import { resolveDshVersions } from '../../runtime/dsh-adapter/index.js'
import { resolvePlugins } from '../../runtime/plugin-loader.js'
import { profileEntries } from './catalog.js'

const require = createRequire(import.meta.url)

export const NODE_MINIMUM = '>=22'
/** @deepseek-ai/dsh@0.3 engines; host-only mode still supports Node >= 22. */
export const DSH_NODE_MINIMUM = '^24.22.3 || >=26.13.1'

export interface NodeSupport {
  nodeMinimum: string
  dshNodeMinimum: string
  nodeSupportsDsh: boolean
  warnings?: string[]
}

export function nodeSupportsDsh(version: string = process.version): boolean {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (!match) return false
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])]
  // Matches the DSH 0.3 engine range `^24.22.3 || >=26.13.1`; Node 25 is unsupported.
  return (
    (major === 24 && (minor > 22 || (minor === 22 && patch >= 3))) ||
    major > 26 ||
    (major === 26 && (minor > 13 || (minor === 13 && patch >= 1)))
  )
}

/** Node 22 LTS runs the core/host path; DSH-backed commands need the DSH 0.3 engine range. */
export function nodeSupport(version: string = process.version): NodeSupport {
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

export interface PluginEnvironment extends NodeSupport {
  sdk: string
  node: string
  platform: string
  arch: string
  client: string
  runtime: string
}

/** Environment recorded in plugin compatibility reports. Resolves the installed DSH packages. */
export function pluginEnvironment(): PluginEnvironment {
  const dsh = resolveDshVersions()
  return {
    sdk: require('../../../package.json').version as string,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    client: dsh.client,
    runtime: dsh.runtime,
    ...nodeSupport(),
  }
}

export interface PluginCheck {
  ok: boolean
  code: string
  toolCount?: number
  verifiedTools?: string[]
  contextChecks?: number
}

export interface PluginCheckRow {
  id: string
  package: string
  version: string
  contextChecked: boolean
  verifiedTool: string | null
}

export interface PluginVerifyResult {
  profile: 'sdk-minimal' | 'host'
  tools: string[]
  plugins: string[]
  checks: PluginCheckRow[]
}

export type PluginReportRow =
  | { index: number; ok: false; code: 'INVALID_MANIFEST' }
  | ({ index: number; id: string; package: string; version: string } & PluginCheck)

export interface PluginReport extends PluginEnvironment {
  schemaVersion: 1
  profile: 'sdk-minimal'
  ok: boolean
  plugins: PluginReportRow[]
  combined: PluginCheck
}

/**
 * Run one manifest's plugins through a local DSH runtime, executing each
 * declared probe and verifying its expected text. Third-party plugin code runs.
 */
export async function verifyPluginEntries(file: string, entries: Entry[]): Promise<PluginVerifyResult> {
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

/** Plugin manifests and reports are bounded JSON documents, like the catalog entries. */
export const PLUGIN_FILE_MAX_BYTES = 4 * 1024 * 1024

/**
 * Read one bounded regular JSON file without following symlinks. Malformed JSON stays a
 * SyntaxError so the CLIs keep reporting INVALID_MANIFEST; unreadable, non-regular,
 * symlinked or oversized files fail with a fixed INVALID_INPUT error.
 */
async function readBoundedPluginFile(file: string, label: string): Promise<string> {
  let handle: FileHandle | undefined
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.size > PLUGIN_FILE_MAX_BYTES)
      throw new AppError('INVALID_INPUT', 'Expected a regular ' + label + ' up to 4 MiB')
    const buffer = Buffer.alloc(PLUGIN_FILE_MAX_BYTES + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > PLUGIN_FILE_MAX_BYTES)
      throw new AppError('INVALID_INPUT', 'Expected a regular ' + label + ' up to 4 MiB')
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))
    } catch {
      throw new SyntaxError('Invalid JSON in ' + label)
    }
  } catch (error) {
    if (error instanceof AppError || error instanceof SyntaxError) throw error
    throw new AppError('INVALID_INPUT', 'Expected a readable ' + label + ' up to 4 MiB')
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Strict manifest read: malformed JSON or schema throws (INVALID_MANIFEST at the CLI). */
export async function verifyPluginManifest(file: string | URL): Promise<PluginVerifyResult> {
  const path = file instanceof URL ? fileURLToPath(file) : file
  const entries = manifest.parse(JSON.parse(await readBoundedPluginFile(path, 'plugin manifest')))
  return verifyPluginEntries(path, entries)
}

/** Summarize one plugin's compatibility check. Only declared identifiers and fixed codes are returned. */
export async function checkPluginEntries(file: string, entries: Entry[]): Promise<PluginCheck> {
  try {
    const { tools, checks } = await verifyPluginEntries(file, entries)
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

/**
 * Build the schemaVersion 1 compatibility report for raw manifest data.
 * Each valid entry is checked on its own and the full requested set is checked
 * together; an invalid entry keeps successful rows but fails the combined check.
 */
export async function pluginReport(
  file: string,
  data: unknown,
  environment: PluginEnvironment = pluginEnvironment(),
): Promise<PluginReport> {
  const raw = z.array(z.unknown()).min(1).parse(data)
  const entries: Entry[] = []
  const plugins: PluginReportRow[] = []
  for (const [index, item] of raw.entries()) {
    const parsed = manifest.element.safeParse(item)
    if (!parsed.success) {
      plugins.push({ index, ok: false, code: 'INVALID_MANIFEST' })
      continue
    }
    const entry = parsed.data
    entries.push(entry)
    const { id, package: pkg, version } = entry
    plugins.push({ index, id, package: pkg, version, ...(await checkPluginEntries(file, [entry])) })
  }
  // A successful subset cannot establish compatibility of the requested set.
  const combined =
    entries.length === raw.length
      ? await checkPluginEntries(file, entries)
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

export function pluginReportMarkdown(result: PluginReport): string {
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

export interface PluginReportInput {
  manifest?: string | URL
  profile?: string | URL
}

/** Resolve a manifest file or a built sdk-minimal profile into the strict manifest entries. */
export async function resolvePluginManifestInput(
  input: PluginReportInput,
): Promise<{ file: string; entries: Entry[] }> {
  if (input.profile !== undefined) {
    const native = await profileEntries(input.profile)
    return { file: native.file, entries: manifest.parse(native.entries) }
  }
  if (input.manifest === undefined) throw new AppError('INVALID_INPUT', 'Expected a plugin manifest')
  const file = input.manifest instanceof URL ? fileURLToPath(input.manifest) : resolve(input.manifest)
  const entries = manifest.parse(JSON.parse(await readBoundedPluginFile(file, 'plugin manifest')))
  return { file, entries }
}

/** Resolve a manifest file or profile into raw data for the lenient report pipeline. */
export async function resolvePluginReportInput(
  input: PluginReportInput,
): Promise<{ file: string; data: unknown }> {
  if (input.profile !== undefined) {
    const native = await profileEntries(input.profile)
    return { file: native.file, data: native.entries }
  }
  if (input.manifest === undefined) throw new AppError('INVALID_INPUT', 'Expected a plugin manifest')
  const file = input.manifest instanceof URL ? fileURLToPath(input.manifest) : resolve(input.manifest)
  return { file, data: JSON.parse(await readBoundedPluginFile(file, 'plugin manifest')) }
}

const checkFields = {
  ok: z.boolean(),
  code: z.string(),
  toolCount: z.number().int().nonnegative().optional(),
  verifiedTools: z.array(z.string()).optional(),
  contextChecks: z.number().int().nonnegative().optional(),
}

const pluginReportSchema = z.object({
  schemaVersion: z.literal(1),
  sdk: z.string(),
  node: z.string(),
  platform: z.string(),
  arch: z.string(),
  client: z.string(),
  runtime: z.string(),
  nodeMinimum: z.string(),
  dshNodeMinimum: z.string(),
  nodeSupportsDsh: z.boolean(),
  warnings: z.array(z.string()).optional(),
  profile: z.literal('sdk-minimal'),
  ok: z.boolean(),
  plugins: z.array(
    z.union([
      z.strictObject({
        index: z.number().int().nonnegative(),
        ok: z.literal(false),
        code: z.literal('INVALID_MANIFEST'),
      }),
      z.object({
        index: z.number().int().nonnegative(),
        id: z.string(),
        package: z.string(),
        version: z.string(),
        ...checkFields,
      }),
    ]),
  ),
  combined: z.object(checkFields),
})

/** Validate an externally supplied plugin report (for badges, matrices and archives). */
export function parsePluginReport(value: unknown): PluginReport {
  const parsed = pluginReportSchema.safeParse(value)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid plugin report')
  return parsed.data as PluginReport
}

export async function readPluginReport(file: string | URL): Promise<PluginReport> {
  try {
    const path = file instanceof URL ? fileURLToPath(file) : file
    return parsePluginReport(JSON.parse(await readBoundedPluginFile(path, 'plugin report')))
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('INVALID_INPUT', 'Invalid plugin report')
  }
}
