import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { Plugin } from '../contracts/plugin.js'
import type { BusinessTool } from '../contracts/tool.js'
import { compileJsonObjectParameters, validateJsonObjectArguments } from '../runtime/tool.js'
import type { WebToolsOptions } from '../connectors/web.js'
import { dshPluginProvider } from './dsh-plugin.js'
import { isCapabilityAllowed, isCapabilityExposed, parseCapabilityPolicy, readCapabilityPolicy } from './policy.js'
import type {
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
  /** Installed DSH plugins manifest, URL, or explicit entries; false/undefined disables the DSH plugin provider. */
  plugins?: string | URL | readonly Plugin[] | false
  /** Inline policy; takes precedence over policyFile. */
  policy?: CapabilityPolicy
  /** Local policy file; a missing file is the empty policy. */
  policyFile?: string
  /** App scope applied to the default `tools` wrappers and policy resolution. */
  app?: string
  /** Extra host authorization hook called after policy resolution. */
  authorize?: (principal: Principal, tool: string, args: Record<string, unknown>) => Promise<boolean> | boolean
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
  const policy: CapabilityPolicy = options.policy
    ? parseCapabilityPolicy(options.policy)
    : options.policyFile
      ? await readCapabilityPolicy(options.policyFile)
      : { version: 1 }
  const providers: CapabilityProvider[] = []
  if (options.web !== false) providers.push(nativeWebProvider(options.web ?? {}))
  if (options.plugins) providers.push(dshPluginProvider({ plugins: options.plugins }))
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
      const entry: Entry = { tool: normalized, invokeName: original, source: provider.source, provider, parameters }
      entries.push(entry)
      seen.set(normalized.name, entry)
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
    if (!isCapabilityAllowed(policy, { ...entry.tool, source: entry.source }, principal, app)) throw new AppError('DENIED', entry.tool.name)
    if (authorizeHost && (await authorizeHost(principal, entry.tool.name, args)) !== true)
      throw new AppError('DENIED', entry.tool.name)
  }

  const makeTool = (entry: Entry, app?: string): BusinessTool => ({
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
      const text = await entry.provider.invoke(entry.invokeName, data, { principal: owner, ...(app !== undefined && { app }), signal: context.signal })
      context.signal.throwIfAborted()
      await context.checkAccess?.()
      return boundText(text, entry.tool.name)
    },
  })

  const tools = entries
    .filter(entry => isCapabilityExposed(policy, { ...entry.tool, source: entry.source }, options.app))
    .map(entry => makeTool(entry, options.app))

  const call = async (tool: string, args: unknown, options2: CapabilityCallOptions): Promise<string> => {
    const entry = seen.get(tool)
    if (!entry) throw new AppError('DENIED', tool)
    const owner = identity({ tenant: options2.tenant, user: options2.user })
    validateJsonObjectArguments(entry.parameters, args, tool)
    const data = args as Record<string, unknown>
    await authorize(owner, entry, data, options2.app)
    const signal = options2.signal ?? new AbortController().signal
    signal.throwIfAborted()
    const text = await entry.provider.invoke(entry.invokeName, data, { principal: owner, ...(options2.app !== undefined && { app: options2.app }), signal })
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
