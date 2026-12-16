import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { loadPlugins } from '../../runtime/plugin-loader.js'
import { installCommunityPlugin } from './community-install.js'
import { callPluginTool, describePluginTools } from './call.js'

const object = z.record(z.string(), z.json())
const entry = z
  .strictObject({
    selector: z.string().min(1).max(1024),
    tool: z
      .string()
      .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
      .optional(),
    args: object.optional(),
    expectedText: z.string().max(64000).optional(),
    config: object.optional(),
    contextIncludes: z.string().trim().min(1).max(4096).optional(),
  })
  .refine((row) =>
    row.tool === undefined
      ? row.args === undefined && row.expectedText === undefined
      : row.args !== undefined && Buffer.byteLength(JSON.stringify(row.args)) <= 64000,
  )

const batch = z.array(entry).min(1).max(100)
const settings = z.strictObject({
  trust: z.boolean().default(false),
  call: z.boolean().default(false),
  concurrency: z.int().min(1).max(4).default(2),
})

export type PluginBatchEntry = z.input<typeof entry>
export type PluginBatchOptions = z.input<typeof settings>

type Status = 'pass' | 'skip' | 'fail'
export interface PluginBatchResult {
  schema: 'dsh-compat/1'
  checkedAt: string
  sdk: string
  node: string
  client: 'node'
  selector: string
  tools: string[]
  tool: string | null
  contextChecked: boolean
  stages: { install: Status; discovery: Status; call: Status | 'executed' }
  errorCode?:
    | 'INSTALL_FAILED'
    | 'DISCOVERY_FAILED'
    | 'TOOL_NOT_FOUND'
    | 'CALL_FAILED'
    | 'OUTPUT_MISMATCH'
    | 'CLEANUP_FAILED'
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Review the batch, unique exact pins and call fixtures')
}

// Validate all pins with the SDK before creating workspaces. Reject mutable
// selectors first so even the installer preview cannot fetch an index or HEAD.
async function preflight(input: readonly PluginBatchEntry[]) {
  try {
    if (!Array.isArray(input) || input.length > 100) invalid()
    const rows = batch.parse(input)
    if (Buffer.byteLength(JSON.stringify(rows)) > 4 * 1024 * 1024) invalid()
    const seen = new Set<string>()
    for (const row of rows) {
      const pin = row.selector
      if (pin.startsWith('github:') ? !/#[0-9a-f]{40}$/i.test(pin) : pin.lastIndexOf('@') <= 0)
        invalid()
      const preview = await installCommunityPlugin(pin, { dryRun: true })
      row.selector = preview.selector
      // GitHub owner/repo casing is insignificant, subdirectory casing is not.
      const id = row.selector.replace(/^github:[^/]+\/[^/#]+/, (root) => root.toLowerCase())
      if (seen.has(id)) invalid()
      seen.add(id)
    }
    return rows
  } catch {
    invalid()
  }
}

async function runCheck(row: PluginBatchEntry, sdk: string, invoke: boolean) {
  const result: PluginBatchResult = {
    schema: 'dsh-compat/1',
    checkedAt: new Date().toISOString(),
    sdk,
    node: process.version,
    client: 'node',
    selector: row.selector,
    tools: [],
    tool: invoke && row.tool ? row.tool : null,
    contextChecked: false,
    stages: { install: 'skip', discovery: 'skip', call: 'skip' },
  }
  let project: string | undefined
  let stage: keyof PluginBatchResult['stages'] = 'install'
  try {
    // Let plugins resolve shared DSH imports from the reviewed host project.
    project = await mkdtemp(resolve('.dsh-batch-'))
    const installed = await installCommunityPlugin(row.selector, {
      directory: project,
      trust: true,
      config: row.config,
      contextIncludes: row.contextIncludes,
    })
    if (
      installed.dryRun ||
      installed.selector !== row.selector ||
      (row.contextIncludes && !installed.contextChecked)
    )
      throw Error()
    result.contextChecked = installed.contextChecked
    result.stages.install = 'pass'

    stage = 'discovery'
    const plugins = await loadPlugins(join(project, 'plugins.json'))
    const tools = await describePluginTools(plugins)
    result.tools = tools.map((tool) => tool.name).sort()
    if (
      !isDeepStrictEqual(result.tools, [...installed.tools].sort()) ||
      (!result.tools.length && !result.contextChecked)
    )
      throw Error()
    if (result.tool && !result.tools.includes(result.tool)) {
      result.errorCode = 'TOOL_NOT_FOUND'
      throw Error()
    }
    result.stages.discovery = 'pass'

    if (result.tool) {
      stage = 'call'
      const actual = await callPluginTool(plugins, result.tool, row.args!)
      if (actual.tool !== result.tool) throw Error()
      if (row.expectedText !== undefined && row.expectedText !== actual.text) {
        result.errorCode = 'OUTPUT_MISMATCH'
        throw Error()
      }
      result.stages.call = row.expectedText === undefined ? 'executed' : 'pass'
    }
  } catch {
    // Never copy thrown messages, inputs, configuration or outputs into reports.
    result.stages[stage] = 'fail'
    result.errorCode ??=
      stage === 'install'
        ? 'INSTALL_FAILED'
        : stage === 'discovery'
          ? 'DISCOVERY_FAILED'
          : 'CALL_FAILED'
  } finally {
    if (project) {
      try {
        await rm(project, { recursive: true, force: true, maxRetries: 3 })
      } catch {
        result.errorCode = 'CLEANUP_FAILED'
      }
    }
  }
  return result
}

/** Check reviewed exact pins in input order. No execution without explicit trust.
 * Temporary projects prevent manifest conflicts, not access to host resources.
 */
export async function checkPluginBatch(
  input: readonly PluginBatchEntry[],
  options: PluginBatchOptions = {},
) {
  const parsed = settings.safeParse(options)
  if (!parsed.success || (parsed.data.call && !parsed.data.trust)) invalid()
  const { concurrency, trust, call } = parsed.data
  const rows = await preflight(input)
  const sdk: string = createRequire(import.meta.resolve('@yuhangwu97/dsh-app-sdk'))(
    '../package.json',
  ).version
  const meta = { sdk, node: process.version, checkedAt: new Date().toISOString(), concurrency }
  if (!trust) {
    return {
      ...meta,
      schema: 'dsh-batch-plan/1' as const,
      mode: 'dry-run' as const,
      ok: true,
      selectors: rows.map((row) => row.selector),
    }
  }
  const results: PluginBatchResult[] = []
  let next = 0
  async function worker() {
    while (next < rows.length) {
      const index = next++
      results[index] = await runCheck(rows[index], sdk, call)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, worker))
  const summary = {
    total: results.length,
    installed: results.filter((row) => row.stages.install === 'pass').length,
    discovered: results.filter((row) => row.stages.discovery === 'pass').length,
    matched: results.filter((row) => row.stages.call === 'pass').length,
    executed: results.filter((row) => row.stages.call === 'executed').length,
    skipped: results.filter((row) => row.stages.call === 'skip').length,
    failed: results.filter((row) => row.errorCode !== undefined).length,
  }
  return {
    ...meta,
    schema: 'dsh-batch/1' as const,
    mode: call ? ('call' as const) : ('discover' as const),
    ok: summary.failed === 0,
    summary,
    results,
  }
}
