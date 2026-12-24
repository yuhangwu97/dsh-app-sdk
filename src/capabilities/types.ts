import type { Principal } from '../contracts/principal.js'

/** Where a model-facing capability comes from. */
export type CapabilitySource = 'native' | 'dsh-plugin'

/** One declared capability tool; schemas are bounded and validated by the host. */
export interface CapabilityTool {
  /** Canonical model-facing tool name; unique across every provider. */
  name: string
  description: string
  /** Closed JSON Schema object (compiled and validated by the capability runtime). */
  inputSchema: Record<string, unknown>
  /** Host-declared read-only flag. Read-only native tools are enabled by default; all other tools require an allowlist entry. */
  readOnly: boolean
  /**
   * Intrinsic write classification: the runtime gates this tool behind host
   * approval (`tool()`) exactly like a policy `approval`-classified tool. Native
   * read-only tools cannot set it (they are blocked fail-closed).
   */
  requiresApproval?: boolean
  /** Optional origin label, e.g. the installed DSH plugin id. */
  origin?: string
  /** Declared tool name when a deterministic host alias was assigned because the name collided. */
  originalName?: string
}

export interface CapabilityBlockedTool {
  name: string
  reason: string
}

export interface CapabilityHealth {
  state: 'ready' | 'degraded' | 'unavailable'
  code?: string
  detail?: string
}

export interface CapabilityDescriptor {
  id: string
  source: CapabilitySource
  version: string
  tools: readonly CapabilityTool[]
  blocked: readonly CapabilityBlockedTool[]
  health: CapabilityHealth
}

export interface CapabilityInvokeContext {
  principal: Principal
  /** Optional app scope used by policy resolution. */
  app?: string
  signal: AbortSignal
}

/**
 * A capability provider is the only extension point for the capability layer.
 * Implementations keep their own transport and credentials; the runtime handles
 * policy, authorization, auditing and tool exposure.
 */
export interface CapabilityProvider {
  readonly id: string
  readonly source: CapabilitySource
  readonly version: string
  /** Per-provider tool listing; a provider may report blocked tools and degraded health. */
  describe(): Promise<{
    tools: readonly CapabilityTool[]
    blocked?: readonly CapabilityBlockedTool[]
    health: CapabilityHealth
  }>
  /** Invoke a declared tool under the host principal and policy; args are already validated. */
  invoke(tool: string, args: Record<string, unknown>, context: CapabilityInvokeContext): Promise<string>
  close?(): Promise<void>
}

export interface CapabilityPolicyRule {
  allow?: readonly string[]
  deny?: readonly string[]
}

export interface CapabilityPolicyTenant extends CapabilityPolicyRule {
  apps?: Record<string, CapabilityPolicyRule>
}

/**
 * Local capability policy (`dsh.capabilities.json`). Native read-only tools are
 * enabled by default; every other tool (including installed DSH plugin tools)
 * requires an explicit allowlist entry for the tenant, or for the app when the app
 * entry defines its own allow list.
 */
export interface CapabilityPolicy {
  version: 1
  /** Tools denied for every tenant. */
  deny?: readonly string[]
  tenants?: Record<string, CapabilityPolicyTenant>
  /**
   * Canonical tool names (the alias when a deterministic alias was assigned) that
   * require host approval. This is a global host write classification for P2; there
   * are no per-tenant/app approval lists. Native read-only tools cannot be
   * approval-classified and fail closed as blocked.
   */
  approval?: readonly string[]
}

/** The persisted approval decision handed to the host reviewer callback. */
export interface CapabilityApprovalReview {
  owner: Principal
  runId: string
  decision: 'approve' | 'reject'
}

/** Context for an optional host receipt reader used to reconcile an approved write. */
export interface CapabilityApprovalContext {
  principal: Principal
  tool: string
  args: Record<string, unknown>
  runId: string
  idempotencyKey: string
  signal: AbortSignal
  checkAccess?: () => Promise<void>
}

/**
 * Runtime approval wiring for policy-approval-classified tools. `reviewer` is
 * required for those tools to be exposed; without it they are blocked fail-closed
 * (never thrown at creation, so capability listing still works). `reconcile` reads an
 * authoritative downstream receipt for lost replies (default null: unknown outcome
 * stays running until the host supplies a receipt reader). `summary` customizes the
 * bounded requester-visible approval text (default `Approve <tool>` + bounded args).
 */
export interface CapabilityApprovalOptions {
  reviewer: (
    who: Principal,
    tool: string,
    args: Record<string, unknown>,
    review: CapabilityApprovalReview,
  ) => Promise<boolean> | boolean
  reconcile?: (
    context: CapabilityApprovalContext,
  ) =>
    | Promise<{ status: 'completed'; output: string } | { status: 'failed' } | null>
    | { status: 'completed'; output: string }
    | { status: 'failed' }
    | null
  summary?: (tool: string, args: Record<string, unknown>) => string
}
