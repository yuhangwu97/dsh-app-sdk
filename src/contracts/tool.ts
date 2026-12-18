import type { Context } from './principal.js'

export interface BusinessTool {
  name: string
  description: string
  parameters: Record<string, unknown>
  /** Requires a host approval scope. Direct invocation cannot execute the write. */
  readonly requiresApproval?: true
  invoke(args: unknown, context: Context): Promise<string>
}
