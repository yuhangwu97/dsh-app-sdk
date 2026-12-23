// Shared pure helpers for invoking declared DSH plugin tools through a scripted
// local model: argument snapshot/validation, request inventory, tool receipts,
// plugin patch mounting and run-event correlation. Used by the per-call
// `callPluginTool` path and the warm `createPluginWorker` harness so both apply
// exactly the same safeguards.
import { createRequire } from 'node:module'
import { access, mkdir, symlink, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '../contracts/errors.js'
import type { ModelRequest, Script } from '../contracts/model.js'
import { manifest, type Plugin } from '../contracts/plugin.js'
import {
  SDK_MINIMAL_BUNDLE,
  isMissingDshDependency,
  resolveBundleDirFor,
  type DshRunResult,
  type DshTools,
  type ParameterSchemaSpec,
} from './dsh-adapter/index.js'

export interface PluginToolInfo {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Owning plugin id when reported by the warm worker. */
  plugin?: string
}

export interface PluginCallOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

/** Maximum serialized size of one plugin tool argument object. */
export const PLUGIN_ARG_LIMIT = 64_000
/** Maximum text returned by one plugin tool call. */
export const PLUGIN_OUTPUT_LIMIT = 4 * 1024 * 1024
export const PLUGIN_TIMEOUT_DEFAULT = 30_000
export const PLUGIN_TIMEOUT_MAX = 2_147_483_647
/** Model requests allowed for one tool call: inventory, DSH compaction/title auxiliaries, receipt. */
export const PLUGIN_CALL_MODEL_LIMIT = 8

const inputs = manifest.element.shape

// Keep JSON arguments intact across the asynchronous startup of the DSH worker.
// Reject unsupported values instead of dropping fields or turning NaN into null.
export function snapshotToolArgs(
  args: Record<string, unknown>,
  dshTools: DshTools,
): Record<string, unknown> {
  try {
    if (dshTools.validateJsonSchemaValue({ type: 'object' }, args).length) throw Error()
    const json = JSON.stringify(args)
    if (Buffer.byteLength(json) > PLUGIN_ARG_LIMIT) throw Error()
    return JSON.parse(json)
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a JSON argument object up to 64000 bytes')
  }
}

/** Validate a plugin tool name before any plugin code or harness starts. */
export function pluginToolName(name: string): string {
  if (!inputs.id.safeParse(name).success) throw new AppError('INVALID_INPUT')
  return name
}

// defineTool() sends an object JSON Schema. Some community modules register
// the DSH parameter map directly. Use DSH's own compiler for that shorthand.
// Keep unsupported schemas visible without blocking unrelated tools.
export function normalizeToolSchema(
  raw: Record<string, unknown> | undefined,
  { parameterSchemaSpecToJsonSchema }: DshTools,
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  if (typeof raw.type === 'string') return raw
  try {
    return { ...parameterSchemaSpecToJsonSchema(raw as ParameterSchemaSpec) }
  } catch {
    return raw
  }
}

// Some third-party tools advertise full JSON Schema rather than DSH's
// structured-output subset. Validate locally and never load external refs.
export function validateToolArgs(
  schema: Record<string, unknown>,
  args: Record<string, unknown>,
  dshTools: DshTools,
) {
  let valid = false
  try {
    dshTools.assertObjectJsonSchema(schema)
    valid = !dshTools.validateJsonSchemaValue(schema, args).length
  } catch {
    try {
      if (schema.type !== 'object' || schema.$async) throw Error()
      const require = createRequire(import.meta.url)
      const Ajv = require(
        schema.$schema === 'https://json-schema.org/draft/2020-12/schema' ? 'ajv/dist/2020' : 'ajv',
      )
      const ajv = new Ajv({
        strict: true,
        strictRequired: false,
        strictTypes: false,
        logger: false,
        ownProperties: true,
      })
      require('ajv-formats')(ajv)
      valid = ajv.compile(schema)(args) === true
    } catch {
      throw new AppError('INVALID_OUTPUT', 'Unsupported schema for the selected DSH tool')
    }
  }
  if (!valid) throw new AppError('INVALID_INPUT', 'Arguments do not match the DSH tool schema')
}

/**
 * Validate the selected plugin declarations and clone them so later caller
 * mutation cannot change what a running worker or call dispatches.
 */
export function preparePluginSelection(
  selected: readonly Plugin[],
  call?: { tool: string; args: Record<string, unknown> },
): { plugins: Plugin[]; expected: Set<string> } {
  if (!Array.isArray(selected)) throw new AppError('INVALID_INPUT')
  let plugins: Plugin[]
  try {
    plugins = structuredClone(selected)
  } catch {
    throw new AppError('INVALID_INPUT')
  }
  const ids = new Set(['business-tools', 'app-llm-pi-ai'])
  const expected = new Set<string>()
  for (const p of plugins) {
    if (
      !inputs.id.safeParse(p?.id).success ||
      ids.has(p.id) ||
      !inputs.tools.safeParse(p.tools).success ||
      !inputs.contextIncludes.safeParse(p.contextIncludes).success ||
      (!p.tools.length && !p.contextIncludes)
    )
      throw new AppError('INVALID_INPUT')
    ids.add(p.id)
    for (const tool of p.tools) {
      if (expected.has(tool)) throw new AppError('INVALID_INPUT', 'Duplicate plugin tool')
      expected.add(tool)
    }
  }
  if (call && !expected.has(call.tool))
    throw new AppError('DENIED', 'Tool not declared by selected plugins')
  return { plugins, expected }
}

/** Validate the actual model tool inventory and context markers from DSH. */
export function pluginInventory(
  request: ModelRequest,
  plugins: readonly Plugin[],
  expected: ReadonlySet<string>,
  dshTools: DshTools,
): PluginToolInfo[] {
  const remaining = new Set(expected)
  const tools = (request.tools ?? []).map(({ name, description, input_schema }) => {
    if (!remaining.delete(name)) throw new AppError('UNEXPECTED_TOOL')
    return {
      name,
      description: typeof description === 'string' ? description : '',
      inputSchema: normalizeToolSchema(input_schema, dshTools),
    }
  })
  if (remaining.size) throw new AppError('PLUGIN_CAPABILITY_MISSING')
  const messages = JSON.stringify(request.messages)
  if (plugins.some((p) => p.contextIncludes && !messages.includes(p.contextIncludes)))
    throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Missing context marker')
  return tools.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

// frames() issues call_0 on the first step. Only accept its matching tool
// result, never a model's final answer or arbitrary context from another plugin.
export function pluginReceipt(request: ModelRequest, name: string): string {
  const blocks = (role: string) =>
    request.messages.flatMap((m) => (m.role === role && Array.isArray(m.content) ? m.content : []))
  const calls = blocks('assistant').filter((b) => b?.type === 'tool_use' && b.id === 'call_0')
  const results = blocks('user').filter(
    (b) => b?.type === 'tool_result' && b.tool_use_id === 'call_0',
  )
  if (calls.length !== 1 || calls[0].name !== name || results.length !== 1)
    throw new AppError('MISSING_RECEIPT')
  const { is_error, content } = results[0]
  if (is_error) throw new AppError('TOOL_FAILED')
  if (typeof content === 'string') return content
  if (
    !Array.isArray(content) ||
    !content.length ||
    content.some((b) => b?.type !== 'text' || typeof b.text !== 'string')
  )
    throw new AppError('INVALID_OUTPUT', 'Expected a text tool result')
  return content.map((b) => b.text).join('\n')
}

export interface PluginScriptState {
  tools?: PluginToolInfo[]
  text?: string
}

/** Scripted model turns shared by per-call and warm plugin invocations. */
export function pluginScript(
  plugins: readonly Plugin[],
  expected: ReadonlySet<string>,
  call: { tool: string; args: Record<string, unknown> } | undefined,
  dshTools: DshTools,
  state: PluginScriptState,
): Script {
  return (request, turn) => {
    if (turn === 0) {
      // Probe and execution share one worker. Do not reinitialize the plugin
      // or replay the tool call after a failure.
      state.tools = pluginInventory(request, plugins, expected, dshTools)
      if (!call) return 'checked'
      const target = state.tools.find((tool) => tool.name === call.tool)
      if (!target) throw new AppError('PLUGIN_CAPABILITY_MISSING')
      validateToolArgs(target.inputSchema, call.args, dshTools)
      return call
    }
    if (!call) throw new AppError('MODEL_LIMIT')
    // DSH may issue auxiliary model requests (for example a CONTEXT CHECKPOINT
    // COMPACTION after a large tool result) before sending the tool result. They
    // carry no call_0 receipt; reply with neutral text and never treat it as one.
    const blocks = (role: string) =>
      request.messages.flatMap((m) => (m.role === role && Array.isArray(m.content) ? m.content : []))
    const seenReceipt =
      blocks('assistant').some((b) => b?.type === 'tool_use' && b.id === 'call_0') ||
      blocks('user').some((b) => b?.type === 'tool_result' && b.tool_use_id === 'call_0')
    if (!seenReceipt) return 'checked'
    state.text = pluginReceipt(request, call.tool)
    return 'completed'
  }
}

/** Correlated tool names observed in one DSH run's events, never arguments or results. */
export function executedPluginTools(result: Pick<DshRunResult, 'events'>): string[] {
  const calls = new Map<string, string>()
  const executed: string[] = []
  for (const event of result.events) {
    if (event.type === 'assistant/message') {
      for (const block of event.data.message.content) {
        if (block.type === 'tool-call') calls.set(block.id, block.name)
      }
    } else if (event.type === 'tool/result') {
      const name = calls.get(event.data.message.toolCallId)
      if (name) executed.push(name)
    }
  }
  return executed
}

/**
 * Mount selected plugins into a fresh DSH profile directory and write the
 * profile patch. `extraInsert` carries host entries (business tools, adapters,
 * question channel); plugins are inserted after them.
 */
export async function writePluginPatch(
  root: string,
  plugins: readonly Plugin[],
  extraInsert: readonly unknown[] = [],
): Promise<string> {
  const insert: unknown[] = [...extraInsert]
  const bundles: Record<string, string> = Object.create(null)
  const profile = join(root, 'dsh', 'profiles', 'sdk-minimal')
  for (const p of plugins) {
    try {
      const name = fileURLToPath(p.entry)
      await access(name)
      if (p.bundle) {
        const pkg = p.bundle.package
        if (
          !/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(pkg) ||
          Object.hasOwn(bundles, pkg) ||
          pkg === SDK_MINIMAL_BUNDLE ||
          p.config
        )
          throw Error()
        const link = join(profile, 'node_modules', pkg)
        await mkdir(dirname(link), { recursive: true })
        await symlink(name, link, 'junction')
        const actual = await resolveBundleDirFor(pkg, profile)
        if ((await realpath(actual)) !== (await realpath(name))) {
          // DSH checks its own installation first. A different copy may
          // exist there. Mount only an unambiguous self-insert by absolute
          // path in that case, or fail rather than executing the other copy.
          const { resolveSource } = await import('./plugin-source.js')
          const resolved = await resolveSource(name, { id: p.id, version: p.bundle.version })
          insert.push({
            id: p.id,
            name: fileURLToPath(resolved.plugin.entry),
            config: resolved.plugin.config ?? {},
          })
          continue
        }
        bundles[pkg] = p.bundle.version
      } else insert.push({ id: p.id, name, config: p.config ?? {} })
    } catch (error) {
      if (isMissingDshDependency(error)) throw error
      throw new AppError(
        'PLUGIN_CAPABILITY_MISSING',
        p.id + ' · check entry URL and package version',
      )
    }
  }
  // Let DSH resolve its own entry names, multi-file overlays and service graph.
  // User-selected bundles load below the host's final restrictions.
  if (Object.keys(bundles).length) {
    await writeFile(
      join(profile, 'package.json'),
      JSON.stringify({
        name: 'dsh-profile-sdk-minimal',
        private: true,
        dependencies: bundles,
        dsh: { profile: { bundles: [SDK_MINIMAL_BUNDLE, ...Object.keys(bundles)] } },
      }),
      { mode: 0o600 },
    )
  }
  const patch: unknown[] = [
    'persistent-bash',
    'persistent-pwsh',
    'tool-fs',
    'tool-working-directory',
  ].map((id) => ({ id, disabled: true }))
  if (insert.length) patch.push({ insert })
  const path = join(root, 'service.patch.yml')
  await writeFile(path, JSON.stringify(patch), { mode: 0o600 })
  return path
}
