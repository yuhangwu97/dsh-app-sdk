import type { Context, Principal } from './principal.js'

/** Business idempotency key callback for approval-capable writes. */
export type ApprovalIdempotencyKey<T = unknown> = (input: T, who: Principal) => string | Promise<string>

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
