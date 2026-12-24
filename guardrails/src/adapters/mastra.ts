/**
 * Structural Mastra adapter.
 *
 * Wraps a Mastra-like tool definition `{ id, description, inputSchema, execute }`.
 * It does not import `@mastra/core` and is tested against a structural fake, not a
 * real Mastra version. `execute` returns the kernel result; `mastraSuspendFromResult`
 * maps a pending_approval result to a structural suspend payload for hosts that
 * implement Mastra's suspend/resume flow themselves.
 */
import { assertPlainObject, fail, isPlainObject, resolveBoundPrincipal } from '../internal.js'
import type { GuardrailCallOptions, GuardrailCallResult, GuardrailPrincipal, WriteGuardrail } from '../kernel.js'

export interface MastraRuntimeContext {
  principal?: GuardrailPrincipal
}

export interface MastraExecuteOptions {
  principal?: GuardrailPrincipal
  runtimeContext?: MastraRuntimeContext
  signal?: AbortSignal
  abortSignal?: AbortSignal
}

export interface MastraToolShape {
  id: string
  description: string
  inputSchema?: unknown
  execute(input: unknown, options?: MastraExecuteOptions): Promise<GuardrailCallResult>
}

export interface MastraSuspendPayload {
  status: 'suspended'
  requestId: string
  tool: string
  approval: Extract<GuardrailCallResult, { status: 'pending_approval' }>['approval']
}

export interface GuardrailToMastraToolOptions {
  description?: string
  inputSchema?: unknown
  principal?: GuardrailPrincipal | ((options?: MastraExecuteOptions) => GuardrailPrincipal | Promise<GuardrailPrincipal>)
}

export function guardrailToMastraTool(
  guardrail: WriteGuardrail,
  name: string,
  options: GuardrailToMastraToolOptions = {},
): MastraToolShape {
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
    id: name,
    description,
    ...(options.inputSchema !== undefined && { inputSchema: options.inputSchema }),
    async execute(input, executeOptions) {
      if (executeOptions !== undefined) assertPlainObject(executeOptions, 'Invalid tool execute options')
      const fallback = executeOptions?.principal ?? executeOptions?.runtimeContext?.principal
      const principal = await resolveBoundPrincipal(options.principal, executeOptions, fallback)
      const signal = executeOptions?.abortSignal ?? executeOptions?.signal
      const callOptions: GuardrailCallOptions = signal === undefined ? {} : { signal }
      return guardrail.call(principal, name, input, callOptions)
    },
  }
}

/** Map a pending approval result to a structural suspend payload; null for all other results. */
export function mastraSuspendFromResult(result: GuardrailCallResult): MastraSuspendPayload | null {
  if (!isPlainObject(result) || result.status !== 'pending_approval') return null
  const pending = result as Extract<GuardrailCallResult, { status: 'pending_approval' }>
  return { status: 'suspended', requestId: pending.requestId, tool: pending.tool, approval: pending.approval }
}
