/**
 * Structural LangGraph adapter.
 *
 * Wraps a LangGraph-style tool `{ name, description, schema, invoke }` and provides a
 * structural tool-node function over graph state. It does not import
 * `@langchain/langgraph` and is tested against a structural fake, not a real LangGraph
 * version. The node returns the kernel result in state so a host can call its own
 * `interrupt()` when it sees pending_approval; `langGraphInterruptFromResult` extracts
 * that payload.
 */
import { assertPlainObject, fail, isPlainObject, resolveBoundPrincipal } from '../internal.js'
import type { GuardrailCallOptions, GuardrailCallResult, GuardrailPrincipal, WriteGuardrail } from '../kernel.js'

export interface LangGraphConfig {
  configurable?: {
    principal?: GuardrailPrincipal
    signal?: AbortSignal
  }
  principal?: GuardrailPrincipal
  signal?: AbortSignal
  abortSignal?: AbortSignal
}

export interface LangGraphToolShape {
  name: string
  description: string
  schema?: unknown
  invoke(input: unknown, config?: LangGraphConfig): Promise<GuardrailCallResult>
}

export interface LangGraphNodeState {
  toolInput?: unknown
  input?: unknown
  args?: unknown
  [key: string]: unknown
}

export interface LangGraphNodeOutput extends LangGraphNodeState {
  tool: string
  guardrail: GuardrailCallResult
}

export interface GuardrailToLangGraphOptions {
  description?: string
  schema?: unknown
  principal?: GuardrailPrincipal | ((config?: LangGraphConfig) => GuardrailPrincipal | Promise<GuardrailPrincipal>)
}

function resolveConfig(config: LangGraphConfig | undefined): { principal?: GuardrailPrincipal; signal?: AbortSignal } {
  if (config === undefined) return {}
  assertPlainObject(config, 'Invalid LangGraph config')
  const configurable = config.configurable
  if (configurable !== undefined) assertPlainObject(configurable, 'Invalid LangGraph config')
  return {
    ...(configurable?.principal !== undefined ? { principal: configurable.principal } : config.principal !== undefined ? { principal: config.principal } : {}),
    ...(config.signal ?? configurable?.signal ?? config.abortSignal
      ? { signal: (config.signal ?? configurable?.signal ?? config.abortSignal) as AbortSignal }
      : {}),
  }
}

export function guardrailToLangGraphTool(
  guardrail: WriteGuardrail,
  name: string,
  options: GuardrailToLangGraphOptions = {},
): LangGraphToolShape {
  assertPlainObject(guardrail, 'Invalid guardrail')
  if (typeof guardrail.call !== 'function' || typeof guardrail.describeTools !== 'function')
    fail('INVALID_INPUT', 'Invalid guardrail')
  if (typeof name !== 'string' || !name.trim()) fail('INVALID_INPUT', 'Invalid tool name')
  assertPlainObject(options, 'Invalid adapter options')
  const described = guardrail.describeTools().find((tool) => tool.name === name)
  const description =
    typeof options.description === 'string' && options.description.trim()
      ? options.description
      : described?.description ?? name
  return {
    name,
    description,
    ...(options.schema !== undefined && { schema: options.schema }),
    async invoke(input, config) {
      const resolved = resolveConfig(config)
      const principal = await resolveBoundPrincipal(options.principal, config, resolved.principal)
      const callOptions: GuardrailCallOptions = resolved.signal === undefined ? {} : { signal: resolved.signal }
      return guardrail.call(principal, name, input, callOptions)
    },
  }
}

/** Node function that invokes the wrapped tool for state.input / state.toolInput / state.args. */
export function guardrailToLangGraphNode(
  guardrail: WriteGuardrail,
  name: string,
  options: GuardrailToLangGraphOptions = {},
): (state: LangGraphNodeState, config?: LangGraphConfig) => Promise<LangGraphNodeOutput> {
  const tool = guardrailToLangGraphTool(guardrail, name, options)
  return async (state, config) => {
    assertPlainObject(state, 'Invalid LangGraph state')
    const input = state.toolInput ?? state.input ?? state.args
    if (input === undefined) fail('INVALID_INPUT', 'Missing tool input in state')
    const result = await tool.invoke(input, config)
    return { ...state, tool: name, guardrail: result }
  }
}

export interface LangGraphInterruptPayload {
  tool: string
  requestId: string
  approval: Extract<GuardrailCallResult, { status: 'pending_approval' }>['approval']
}

/** Payload a host may pass to LangGraph interrupt() when the node result is pending_approval. */
export function langGraphInterruptFromResult(result: GuardrailCallResult): LangGraphInterruptPayload | null {
  if (!isPlainObject(result) || result.status !== 'pending_approval') return null
  const pending = result as Extract<GuardrailCallResult, { status: 'pending_approval' }>
  return { tool: pending.tool, requestId: pending.requestId, approval: pending.approval }
}
