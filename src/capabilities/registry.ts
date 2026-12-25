import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { Plugin } from '../contracts/plugin.js'
import type { BusinessTool } from '../contracts/tool.js'
import { compileJsonObjectParameters, validateJsonObjectArguments } from '../runtime/tool.js'
import type { WebToolsOptions } from '../connectors/web.js'
import { createCapabilityWriteTool, resolveCapabilityApprovalOptions } from './approval.js'
import { createSafeCapabilityAuditSink, type CapabilityAuditEvent, type CapabilityAuditSink } from './audit.js'
import { dshPluginProvider, type DshPluginProviderOptions } from './dsh-plugin.js'
import { nativeMemoryProvider, type CapabilityMemoryOptions } from './memory.js'
import { createMemoryCapabilityMemoryStore } from './memory-store.js'
import type { CapabilityPolicyStore } from './policy-store.js'
import { createCapabilityQuotas, type CapabilityQuotaOptions, type CapabilityQuotas } from './quota.js'
import {
  isCapabilityAllowed,
  isCapabilityApproval,
  isCapabilityExposed,
  parseCapabilityPolicy,
  readCapabilityPolicy,
} from './policy.js'
import type {
  CapabilityApprovalOptions,
  CapabilityBlockedTool,
  CapabilitySource,
  CapabilityDescriptor,
  CapabilityHealth,
  CapabilityPolicy,
  CapabilityProvider,
  CapabilityTool,
} from './types.js'
import { nativeWebProvider } from './web-provider.js'

const TOOL_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const MAX_OUTPUT_BYTES = 63_000
const TRUNCATED = '\n…[truncated]'

export interface CapabilityRuntimeOptions {
  /** Extra providers (custom/native) evaluated after built-ins; duplicate ids fail closed. */
  providers?: readonly CapabilityProvider[]
  /** Native web pack options; false disables the built-in web pack. Default enabled. */
  web?: WebToolsOptions | false
  /**
   * Native memory pack options (explicit tenant/user-scoped store; default store is
   * a fresh in-memory store). Disabled unless provided (`true` enables the pack
   * with an ephemeral in-memory store; `false`/undefined disables it). The pack's
   * read tools are default-enabled native read-only tools; `memory_remember` and
   * `memory_forget` are write-classified (`requiresApproval`) and also need a
   * policy allowlist and a configured `approval.reviewer`.
   */
  memory?: CapabilityMemoryOptions | boolean
  /** Installed DSH plugins manifest, URL, or explicit entries; false/undefined disables the DSH plugin provider. */
  plugins?: string | URL | readonly Plugin[] | false
  /**
   * DSH plugin classification and advanced worker options (readOnlyTools, readOnlyPlugins,
   * writeTools, timeoutMs, maxTenants, workerFactory). DSH tool definitions have no
   * read-only marker, so every DSH plugin tool requires intrinsic approval by default;
   * hosts opt safe tools/plugins into read-only explicitly. Requires plugins.
   */
  dshPlugins?: Omit<DshPluginProviderOptions, 'plugins'>
  /** Inline policy; takes precedence over policyFile. */
  policy?: CapabilityPolicy
  /** Local policy file; a missing file is the empty policy. */
  policyFile?: string
  /** App scope applied to the default `tools` wrappers and policy resolution. */
  app?: string
  /** Extra host authorization hook called after policy resolution. */
  authorize?: (principal: Principal, tool: string, args: Record<string, unknown>) => Promise<boolean> | boolean
  /**
   * Host approval wiring for policy `approval`-classified tools (global write
   * classification). Without a reviewer, those tools stay blocked fail-closed and
   * the runtime still lists/calls other tools. `reconcile` reads an authoritative
   * receipt for lost replies (default null); `summary` customizes approval text.
   */
  approval?: CapabilityApprovalOptions
  /**
   * Shared enterprise policy store (file, memory or PostgreSQL). Takes precedence
   * over inline policy and policyFile at creation; the policy is re-read before
   * policy checks at most every policyRefreshMs (default 5000 ms; 0 re-reads each
   * check). Tool exposure is fixed when the runtime is created; deny/allow changes
   * take effect after a refresh. Store read failures fail closed.
   */
  policyStore?: CapabilityPolicyStore
  /** Max age of a policy read from policyStore before re-reading; default 5000 ms, 0 re-reads each check. */
  policyRefreshMs?: number
  /** Per-tenant request-rate and concurrency limits for this process (in-memory, per node). */
  quota?: CapabilityQuotaOptions
  /** Shared quota limiter instance (for example the PostgreSQL-backed limiter); takes precedence over quota options. */
  quotas?: CapabilityQuotas
  /** Best-effort audit sink for capability invoke/deny/error/quota events (no args, prompts or results). */
  audit?: CapabilityAuditSink
}

export interface CapabilityCallOptions {
  tenant: string
  user: string
  app?: string
  signal?: AbortSignal
}

export interface CapabilityRuntime {
  /** Model-facing tools exposed under the loaded policy (pass to createAgent/createApp tools). */
  readonly tools: readonly BusinessTool[]
  readonly providers: readonly CapabilityProvider[]
  /** Tools allowed for one tenant/app scope; every call still checks the runtime principal and policy. */
  toolsFor(scope: { tenant: string; app?: string }): readonly BusinessTool[]
  list(): Promise<readonly CapabilityDescriptor[]>
  health(): Promise<readonly { providerId: string; source: string; version: string; health: CapabilityHealth }[]>
  call(tool: string, args: unknown, options: CapabilityCallOptions): Promise<string>
  close(): Promise<void>
}

interface Entry {
  tool: CapabilityTool
  /** Name passed to the provider; equals tool.name unless a collision alias was assigned. */
  invokeName: string
  source: CapabilitySource
  provider: CapabilityProvider
  parameters: Record<string, unknown>
  /** True when the policy classifies the canonical tool name as requiring host approval. */
  write: boolean
}

function aliasPrefix(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '')
  const prefix = cleaned || 'dsh'
  return /^[A-Za-z]/.test(prefix) ? prefix : 'dsh_' + prefix
}

/** Deterministic host alias for a colliding tool, derived from its origin/plugin id and original name. */
function collisionAlias(origin: string, original: string, taken: Set<string>): string {
  const prefix = aliasPrefix(origin)
  let base = prefix + '_' + original
  if (base.length > 64) base = base.slice(0, 64)
  let alias = base
  let suffix = 1
  while (taken.has(alias)) {
    suffix += 1
    const marker = '_' + suffix
    alias = (base.length + marker.length > 64 ? base.slice(0, 64 - marker.length) : base) + marker
  }
  return alias
}

function boundText(text: unknown, name: string): string {
  if (typeof text !== 'string') throw new AppError('INVALID_OUTPUT', name)
  if (Buffer.byteLength(text, 'utf8') <= MAX_OUTPUT_BYTES) return text
  const limit = MAX_OUTPUT_BYTES - Buffer.byteLength(TRUNCATED, 'utf8')
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= limit) low = mid
    else high = mid - 1
  }
  return text.slice(0, low) + TRUNCATED
}

/**
 * Create a capability runtime over the built-in native web pack and installed
 * DSH plugin tools. Tools are wrapped with per-tenant/app policy, optional host
 * authorization and bounded output; no capability is exposed without policy.
 */
export async function createCapabilityRuntime(options: CapabilityRuntimeOptions = {}): Promise<CapabilityRuntime> {
  let policy: CapabilityPolicy
  if (options.policyStore) {
    const snapshot = await options.policyStore.read()
    policy = parseCapabilityPolicy(snapshot.policy)
  } else if (options.policy) policy = parseCapabilityPolicy(options.policy)
  else if (options.policyFile) policy = await readCapabilityPolicy(options.policyFile)
  else policy = { version: 1 }
  const policyRefreshMs = options.policyRefreshMs ?? 5_000
  if (!Number.isSafeInteger(policyRefreshMs) || policyRefreshMs < 0 || policyRefreshMs > 3_600_000)
    throw new AppError('INVALID_INPUT', 'Invalid capability runtime options')
  let policyLoadedAt = Date.now()
  const refreshPolicy = async () => {
    if (!options.policyStore || Date.now() - policyLoadedAt < policyRefreshMs) return
    const snapshot = await options.policyStore.read()
    policy = parseCapabilityPolicy(snapshot.policy)
    policyLoadedAt = Date.now()
  }
  const quotas = options.quotas ?? (options.quota ? createCapabilityQuotas(options.quota) : undefined)
  const auditSink = options.audit ? createSafeCapabilityAuditSink(options.audit) : undefined
  const emitAudit = async (event: Omit<CapabilityAuditEvent, 'at'> & { at?: string }) => {
    if (auditSink) await auditSink({ ...event, at: event.at ?? new Date().toISOString() })
  }
  const approval = resolveCapabilityApprovalOptions(options.approval)
  const providers: CapabilityProvider[] = []
  if (options.web !== false) providers.push(nativeWebProvider(options.web ?? {}))
  if (options.memory !== undefined && options.memory !== false) {
    providers.push(
      nativeMemoryProvider(
        options.memory === true || options.memory === undefined
          ? { store: createMemoryCapabilityMemoryStore() }
          : options.memory,
      ),
    )
  }
  if (options.dshPlugins && !options.plugins) throw new AppError('INVALID_INPUT', 'dshPlugins requires plugins')
  if (options.plugins) providers.push(dshPluginProvider({ plugins: options.plugins, ...(options.dshPlugins ?? {}) }))
  for (const provider of options.providers ?? []) providers.push(provider)
  const providerIds = new Set<string>()
  for (const provider of providers) {
    if (!provider || typeof provider.id !== 'string' || !provider.id || providerIds.has(provider.id))
      throw new AppError('INVALID_INPUT', 'Duplicate capability provider')
    providerIds.add(provider.id)
  }
  const entries: Entry[] = []
  const seen = new Map<string, Entry>()
  const descriptors: CapabilityDescriptor[] = []
  for (const provider of providers) {
    let described: { tools: readonly CapabilityTool[]; blocked?: readonly CapabilityBlockedTool[]; health: CapabilityHealth }
    try {
      described = await provider.describe()
    } catch (error) {
      if (error instanceof AppError && error.code === 'NOT_CONFIGURED')
        described = { tools: [], blocked: [], health: { state: 'unavailable', detail: 'Capability provider unavailable' } }
      else throw error
    }
    const blocked: CapabilityBlockedTool[] = [...(described.blocked ?? [])]
    const own: CapabilityTool[] = []
    for (const tool of described.tools) {
      if (!tool || typeof tool.name !== 'string' || !TOOL_NAME.test(tool.name)) {
        blocked.push({ name: String(tool?.name ?? 'unknown'), reason: 'invalid tool name' })
        continue
      }
      let parameters: Record<string, unknown>
      try {
        parameters = compileJsonObjectParameters(tool.inputSchema)
      } catch {
        blocked.push({ name: tool.name, reason: 'unsupported input schema' })
        continue
      }
      const original = tool.name
      let canonical = original
      let originalName: string | undefined
      let origin = tool.origin
      if (seen.has(canonical)) {
        origin = typeof tool.origin === 'string' && tool.origin.length ? tool.origin : provider.id
        canonical = collisionAlias(origin, original, new Set(seen.keys()))
        originalName = original
      }
      const normalized: CapabilityTool = {
        ...tool,
        name: canonical,
        ...(origin !== undefined && { origin }),
        ...(originalName !== undefined && { originalName }),
        readOnly: provider.source === 'native' ? tool.readOnly === true : false,
      }
      const entry: Entry = {
        tool: normalized,
        invokeName: original,
        source: provider.source,
        provider,
        parameters,
        write: false,
      }
      // Reserve the canonical name for deterministic aliases before approval classification;
      // blocked tools keep their names reserved so later collisions still alias correctly.
      seen.set(normalized.name, entry)
      // Policy `approval` classification or the tool's intrinsic `requiresApproval` flag.
      const approvalRequired =
        isCapabilityApproval(policy, normalized.name) || normalized.requiresApproval === true
      const blockReason =
        approvalRequired && provider.source === 'native' && normalized.readOnly
          ? 'approval cannot apply to a read-only native tool'
          : approvalRequired && !approval.configured
            ? 'approval reviewer not configured'
            : undefined
      if (blockReason !== undefined) {
        blocked.push({ name: normalized.name, reason: blockReason })
        continue
      }
      entry.write = approvalRequired
      entries.push(entry)
      own.push(normalized)
    }
    descriptors.push({
      id: provider.id,
      source: provider.source,
      version: provider.version,
      tools: own,
      blocked,
      health: described.health,
    })
  }

  const authorizeHost = options.authorize
  const authorize = async (principal: Principal, entry: Entry, args: Record<string, unknown>, app?: string) => {
    await refreshPolicy()
    try {
      if (!isCapabilityAllowed(policy, { ...entry.tool, source: entry.source }, principal, app))
        throw new AppError('DENIED', entry.tool.name)
      if (authorizeHost && (await authorizeHost(principal, entry.tool.name, args)) !== true)
        throw new AppError('DENIED', entry.tool.name)
    } catch (error) {
      if (error instanceof AppError && error.code === 'DENIED')
        await emitAudit({
          type: 'capability.deny',
          tenant: principal.tenant,
          user: principal.user,
          ...(app !== undefined && { app }),
          tool: entry.tool.name,
          source: entry.source,
          provider: entry.provider.id,
          version: entry.provider.version,
          outcome: 'denied',
          code: 'DENIED',
        })
      throw error
    }
  }

  // Shared quota/audit wrapper around every provider invocation (read, write and call).
  const invokeProvider = async (
    entry: Entry,
    owner: Principal,
    args: Record<string, unknown>,
    app: string | undefined,
    signal: AbortSignal,
  ): Promise<string> => {
    const started = Date.now()
    let release: (() => void) | undefined
    try {
      release = await quotas?.acquire(owner.tenant, signal)
      const text = await entry.provider.invoke(entry.invokeName, args, { principal: owner, ...(app !== undefined && { app }), signal })
      await emitAudit({
        type: 'capability.invoke',
        tenant: owner.tenant,
        user: owner.user,
        ...(app !== undefined && { app }),
        tool: entry.tool.name,
        source: entry.source,
        provider: entry.provider.id,
        version: entry.provider.version,
        outcome: 'ok',
        durationMs: Date.now() - started,
      })
      return text
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'TOOL_FAILED'
      const limited = code === 'TENANT_BUSY'
      await emitAudit({
        type: limited ? 'capability.quota' : 'capability.error',
        tenant: owner.tenant,
        user: owner.user,
        ...(app !== undefined && { app }),
        tool: entry.tool.name,
        source: entry.source,
        provider: entry.provider.id,
        version: entry.provider.version,
        outcome: limited ? 'limited' : 'error',
        code,
        durationMs: Date.now() - started,
      })
      throw error
    } finally {
      release?.()
    }
  }

  const makeTool = (entry: Entry, app?: string): BusinessTool => {
    if (entry.write) {
      return createCapabilityWriteTool({
        name: entry.tool.name,
        description: entry.tool.description,
        parameters: entry.parameters,
        ...(app !== undefined ? { app } : {}),
        invokeName: entry.invokeName,
        provider: {
          ...entry.provider,
          invoke: (name, args, context) =>
            invokeProvider(entry, context.principal, args, context.app, context.signal),
        },
        authorize: (principal, args) =>
          authorize(principal, entry, args, app).then(() => true, () => false),
        approval,
      })
    }
    return {
      name: entry.tool.name,
      description: entry.tool.description,
      parameters: entry.parameters,
      async invoke(args, context) {
        context.signal.throwIfAborted()
        const owner = identity(context.principal)
        await context.checkAccess?.()
        context.signal.throwIfAborted()
        validateJsonObjectArguments(entry.parameters, args, entry.tool.name)
        const data = args as Record<string, unknown>
        await authorize(owner, entry, data, app)
        context.signal.throwIfAborted()
        const text = await invokeProvider(entry, owner, data, app, context.signal)
        context.signal.throwIfAborted()
        await context.checkAccess?.()
        return boundText(text, entry.tool.name)
      },
    }
  }

  const tools = entries
    .filter(entry => isCapabilityExposed(policy, { ...entry.tool, source: entry.source }, options.app))
    .map(entry => makeTool(entry, options.app))

  const call = async (tool: string, args: unknown, options2: CapabilityCallOptions): Promise<string> => {
    const entry = entries.find(candidate => candidate.tool.name === tool)
    if (!entry) {
      const known = seen.get(tool)
      const owner = identity({ tenant: options2.tenant, user: options2.user })
      if (known)
        await emitAudit({
          type: 'capability.deny',
          tenant: owner.tenant,
          user: owner.user,
          ...(options2.app !== undefined && { app: options2.app }),
          tool: known.tool.name,
          source: known.source,
          provider: known.provider.id,
          version: known.provider.version,
          outcome: 'denied',
          code: 'DENIED',
        })
      throw new AppError('DENIED', tool)
    }
    const owner = identity({ tenant: options2.tenant, user: options2.user })
    validateJsonObjectArguments(entry.parameters, args, tool)
    const data = args as Record<string, unknown>
    await authorize(owner, entry, data, options2.app)
    // A write tool has no direct execution path: it only runs through host approval.
    if (entry.write) throw new AppError('NOT_CONFIGURED', 'approval')
    const signal = options2.signal ?? new AbortController().signal
    signal.throwIfAborted()
    const text = await invokeProvider(entry, owner, data, options2.app, signal)
    signal.throwIfAborted()
    return boundText(text, tool)
  }

  let closed = false
  return {
    tools,
    providers,
    toolsFor(scope) {
      const principal: Principal = { tenant: scope.tenant, user: 'capability' }
      return entries
        .filter(entry => isCapabilityAllowed(policy, { ...entry.tool, source: entry.source }, principal, scope.app))
        .map(entry => makeTool(entry, scope.app))
    },
    async list() {
      return descriptors
    },
    async health() {
      return descriptors.map(descriptor => ({
        providerId: descriptor.id,
        source: descriptor.source,
        version: descriptor.version,
        health: descriptor.health,
      }))
    },
    call,
    async close() {
      if (closed) return
      closed = true
      await Promise.allSettled(providers.map(provider => provider.close?.()))
    },
  }
}
