/**
 * Structural Vercel AI SDK adapter.
 *
 * This wraps the `tool({ description, inputSchema, execute })` shape. It does not
 * import the `ai` package and is tested against a structural fake, not a real
 * Vercel AI SDK version. `execute` returns the kernel result so the host can route
 * pending_approval / pending / rejected / unknown states; unwrap `output` only after
 * `status === 'completed'`.
 */
import { assertPlainObject, fail, resolveBoundPrincipal } from '../internal.js'
import type { GuardrailCallOptions, GuardrailCallResult, GuardrailPrincipal, WriteGuardrail } from '../kernel.js'

export interface VercelToolCallOptions {
  abortSignal?: AbortSignal
  signal?: AbortSignal
  principal?: GuardrailPrincipal
}

export interface VercelToolShape {
  description: string
  inputSchema?: unknown
  execute(input: unknown, options?: VercelToolCallOptions): Promise<GuardrailCallResult>
}

export interface GuardrailToVercelToolOptions {
  description?: string
  inputSchema?: unknown
  /** Host-bound principal, or a callback resolving it from the tool-call options. */
  principal?: GuardrailPrincipal | ((options?: VercelToolCallOptions) => GuardrailPrincipal | Promise<GuardrailPrincipal>)
}

export function guardrailToVercelTool(
  guardrail: WriteGuardrail,
  name: string,
  options: GuardrailToVercelToolOptions = {},
): VercelToolShape {
  assertPlainObject(guardrail, 'Invalid guardrail')
  if (typeof guardrail.call !== 'function' || typeof guardrail.describeTools !== 'function')
    fail('INVALID_INPUT', 'Invalid guardrail')
  if (typeof name !== 'string' || !name.trim()) fail('INVALID_INPUT', 'Invalid tool name')
  assertPlainObject(options, 'Invalid adapter options')
  if (options.principal !== undefined && (typeof options.principal !== 'object' || options.principal === null) && typeof options.principal !== 'function')
    fail('INVALID_INPUT', 'Invalid adapter principal')
  const described = guardrail.describeTools().find((tool) => tool.name === name)
  const description =
    typeof options.description === 'string' && options.description.trim()
      ? options.description
      : described?.description ?? name
  return {
    description,
    ...(options.inputSchema !== undefined && { inputSchema: options.inputSchema }),
    async execute(input, callOptions) {
      if (callOptions !== undefined) assertPlainObject(callOptions, 'Invalid tool call options')
      const principal = await resolveBoundPrincipal(options.principal, callOptions, callOptions?.principal)
      const signal = callOptions?.abortSignal ?? callOptions?.signal
      const callOptionsOut: GuardrailCallOptions = signal === undefined ? {} : { signal }
      return guardrail.call(principal, name, input, callOptionsOut)
    },
  }
}
