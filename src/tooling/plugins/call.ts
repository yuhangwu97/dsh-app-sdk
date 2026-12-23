import { AppError } from '../../contracts/errors.js'
import type { Plugin } from '../../contracts/plugin.js'
import { loadDshTools, type DshTools } from '../../runtime/dsh-adapter/index.js'
import { runOnce } from '../../runtime/runner.js'
import {
  PLUGIN_CALL_MODEL_LIMIT,
  pluginScript,
  pluginToolName,
  preparePluginSelection,
  snapshotToolArgs,
  type PluginCallOptions,
  type PluginScriptState,
  type PluginToolInfo,
} from '../../runtime/plugin-worker-core.js'

export type { PluginCallOptions, PluginToolInfo } from '../../runtime/plugin-worker-core.js'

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
  const { plugins, expected } = preparePluginSelection(selected, call)
  const dshTools = invocation?.dshTools ?? loadDshTools()
  const state: PluginScriptState = {}
  const script = pluginScript(plugins, expected, call, dshTools, state)
  const result = await runOnce(
    { plugins, tools: [], timeoutMs, maxModelCalls: call ? PLUGIN_CALL_MODEL_LIMIT : 1, model: { script } },
    'Check selected plugin capabilities.',
    { principal: { tenant: 'local', user: 'caller' }, signal },
    !call,
  )
  if (state.tools === undefined) throw new AppError('RUNTIME_FAILED')
  if (call && (result.executedTools.length !== 1 || result.executedTools[0] !== call.tool))
    throw new AppError('MISSING_RECEIPT')
  return { tools: state.tools, text: state.text }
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
  const validName = pluginToolName(name)
  const dshTools = loadDshTools()
  const call = { tool: validName, args: snapshotToolArgs(args, dshTools) }
  const { text } = await execute(plugins, options, { call, dshTools })
  if (text === undefined) throw new AppError('MISSING_RECEIPT')
  return { tool: name, text }
}
