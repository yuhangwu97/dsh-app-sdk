import type { Context } from './principal.js'

export interface BusinessTool {
  name: string
  description: string
  parameters: Record<string, unknown>
  /**
   * Declares an approval-capable write. Direct invocation executes only when the
   * tool's approval predicate resolves false; otherwise a host approval scope is required.
   */
  readonly requiresApproval?: true
  invoke(args: unknown, context: Context): Promise<string>
}
