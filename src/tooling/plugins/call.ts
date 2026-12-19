import type { ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import { createRequire } from 'node:module'
import { AppError } from '../../contracts/errors.js'
import type { ModelRequest, Script } from '../../contracts/model.js'
import { manifest, type Plugin } from '../../contracts/plugin.js'
import { requireDsh } from '../../runtime/dsh-dependencies.js'
import { runOnce } from '../../runtime/runner.js'

export interface PluginToolInfo {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface PluginCallOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

const inputs = manifest.element.shape
type DshTools = typeof import('@deepseek-ai/dsh-tools')
const loadTools = () => requireDsh<DshTools>('@deepseek-ai/dsh-tools')

// Keep JSON arguments intact across the asynchronous startup of the DSH worker.
// Reject unsupported values instead of dropping fields or turning NaN into null.
function snapshot(
  args: Record<string, unknown>,
  { validateJsonSchemaValue }: DshTools,
): Record<string, unknown> {
  try {
    if (validateJsonSchemaValue({ type: 'object' }, args).length) throw Error()
    const json = JSON.stringify(args)
    if (Buffer.byteLength(json) > 64_000) throw Error()
    return JSON.parse(json)
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a JSON argument object up to 64000 bytes')
  }
}

// defineTool() sends an object JSON Schema. Some community modules register
// the DSH parameter map directly. Use DSH's own compiler for that shorthand.
// Keep unsupported schemas visible without blocking unrelated tools.
function normalizeSchema(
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
function validateArgs(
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

function inventory(
  request: ModelRequest,
  plugins: readonly Plugin[],
  expected: Set<string>,
  dshTools: DshTools,
) {
  const remaining = new Set(expected)
  const tools = (request.tools ?? []).map(({ name, description, input_schema }) => {
    if (!remaining.delete(name)) throw new AppError('UNEXPECTED_TOOL')
    return {
      name,
      description: typeof description === 'string' ? description : '',
      inputSchema: normalizeSchema(input_schema, dshTools),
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
function receipt(request: ModelRequest, name: string): string {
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

async function execute(
  selected: readonly Plugin[],
  options: PluginCallOptions,
  invocation?: { call: { tool: string; args: Record<string, unknown> }; dshTools: DshTools },
) {
  const call = invocation?.call
  const timeoutMs = options?.timeoutMs ?? 30_000
  const signal = options?.signal ?? new AbortController().signal
  if (
    !Array.isArray(selected) ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647 ||
    !(signal instanceof AbortSignal)
  )
    throw new AppError('INVALID_INPUT')
  if (signal.aborted) throw new AppError('ABORTED')
  const plugins: Plugin[] = structuredClone(selected)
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
  const dshTools = invocation?.dshTools ?? loadTools()
  let tools: PluginToolInfo[] | undefined
  let text: string | undefined
  const script: Script = (request, turn) => {
    if (turn === 0) {
      // Probe and execution share one worker. Do not reinitialize the plugin
      // or replay the tool call after a failure.
      tools = inventory(request, plugins, expected, dshTools)
      if (!call) return 'checked'
      const target = tools.find((tool) => tool.name === call.tool)
      if (!target) throw new AppError('PLUGIN_CAPABILITY_MISSING')
      validateArgs(target.inputSchema, call.args, dshTools)
      return call
    }
    if (!call || turn !== 1) throw new AppError('MODEL_LIMIT')
    text = receipt(request, call.tool)
    return 'completed'
  }
  const result = await runOnce(
    { plugins, tools: [], timeoutMs, maxModelCalls: call ? 2 : 1, model: { script } },
    'Check selected plugin capabilities.',
    { principal: { tenant: 'local', user: 'caller' }, signal },
    !call,
  )
  if (!tools) throw new AppError('RUNTIME_FAILED')
  if (call && (result.executedTools.length !== 1 || result.executedTools[0] !== call.tool))
    throw new AppError('MISSING_RECEIPT')
  return { tools, text }
}

/** Inspect trusted plugins in DSH. Loads plugin code but requests no tool calls. */
export async function describePluginTools(
  plugins: readonly Plugin[],
  options: PluginCallOptions = {},
): Promise<PluginToolInfo[]> {
  return (await execute(plugins, options)).tools
}

/** Invoke one declared DSH plugin tool using a local model. The host owns authorization. */
export async function callPluginTool(
  plugins: readonly Plugin[],
  name: string,
  args: Record<string, unknown>,
  options: PluginCallOptions = {},
): Promise<{ tool: string; text: string }> {
  if (!inputs.id.safeParse(name).success) throw new AppError('INVALID_INPUT')
  const dshTools = loadTools()
  const call = { tool: name, args: snapshot(args, dshTools) }
  const { text } = await execute(plugins, options, { call, dshTools })
  if (text === undefined) throw new AppError('MISSING_RECEIPT')
  return { tool: name, text }
}
