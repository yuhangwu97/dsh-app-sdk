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
}
