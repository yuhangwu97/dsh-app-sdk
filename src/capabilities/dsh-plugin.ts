import { AppError } from '../contracts/errors.js'
import type { Plugin } from '../contracts/plugin.js'
import { resolveDshVersions } from '../runtime/dsh-adapter/index.js'
import { loadPlugins } from '../runtime/plugin-loader.js'
import { createPluginWorker } from '../runtime/plugin-worker.js'
import { compileJsonObjectParameters } from '../runtime/tool.js'
import type { PluginToolInfo } from '../runtime/plugin-worker-core.js'
import type {
  CapabilityBlockedTool,
  CapabilityHealth,
  CapabilityProvider,
  CapabilityTool,
} from './types.js'

/** DSH plugin tools have no trustworthy read-only annotation; the host classifies them explicitly. */
export interface DshPluginClassificationOptions {
  /** Raw DSH tool names the host explicitly trusts as read-only (no intrinsic approval). Default: every tool is a write. */
  readOnlyTools?: readonly string[]
  /** Plugin ids whose tools the host trusts as read-only (no intrinsic approval). */
  readOnlyPlugins?: readonly string[]
  /** Raw DSH tool names explicitly treated as writes; overrides read-only classification. Default: every non-read-only tool. */
  writeTools?: readonly string[]
}

export interface DshPluginToolClassification {
  readOnly: boolean
  requiresApproval: boolean
}

/** Minimal worker surface used by the provider; injectable for offline tests and advanced hosts. */
export interface DshPluginWorkerLike {
  tools(options?: { signal?: AbortSignal }): Promise<PluginToolInfo[]>
  invoke(
    tool: string,
    args: Record<string, unknown>,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<{ tool: string; text: string }>
  close?(): Promise<void>
}

export type DshPluginWorkerFactory = (options: {
  plugins: readonly Plugin[]
  timeoutMs?: number
}) => DshPluginWorkerLike

export interface DshPluginProviderOptions extends DshPluginClassificationOptions {
  /** Installed DSH plugins manifest (plugins.json), URL, or explicit plugin entries. */
  plugins: string | URL | readonly Plugin[]
  /** Per-invocation timeout forwarded to the warm plugin worker. */
  timeoutMs?: number
  /** Maximum number of warm per-tenant DSH harnesses kept by this provider. Default 16. */
  maxTenants?: number
  /**
   * Advanced/testing: replace the warm DSH worker. The default uses createPluginWorker
   * (real DSH child subprocess); injected workers must never run plugin code in the host.
   */
  workerFactory?: DshPluginWorkerFactory
}

const TOOL_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const PLUGIN_ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
const MAX_CLASSIFIED = 512

interface NormalizedClassification {
  readOnlyTools: ReadonlySet<string>
  readOnlyPlugins: ReadonlySet<string>
  writeTools: ReadonlySet<string>
}

function normalizeClassification(options: DshPluginClassificationOptions): NormalizedClassification {
  const list = (value: unknown, pattern: RegExp): ReadonlySet<string> => {
    if (value === undefined) return new Set()
    if (!Array.isArray(value) || value.length > MAX_CLASSIFIED)
      throw new AppError('INVALID_INPUT', 'Invalid DSH plugin classification')
    const out = new Set<string>()
    for (const entry of value) {
      if (typeof entry !== 'string' || !pattern.test(entry) || out.has(entry))
        throw new AppError('INVALID_INPUT', 'Invalid DSH plugin classification')
      out.add(entry)
    }
    return out
  }
  const readOnlyTools = list(options.readOnlyTools, TOOL_NAME)
  const readOnlyPlugins = list(options.readOnlyPlugins, PLUGIN_ID)
  const writeTools = list(options.writeTools, TOOL_NAME)
  for (const name of readOnlyTools) {
    if (writeTools.has(name))
      throw new AppError('INVALID_INPUT', 'Conflicting DSH plugin classification')
  }
  return { readOnlyTools, readOnlyPlugins, writeTools }
}

/**
 * Classify one DSH plugin tool. DSH tool definitions carry no read-only marker, so the
 * default is fail-closed: every tool is a write requiring intrinsic approval until the
 * host explicitly trusts it as read-only (or the whole owning plugin via readOnlyPlugins).
 * writeTools always wins over read-only classification.
 */
export function classifyDshPluginTool(
  tool: { name: string; plugin?: string },
  options: DshPluginClassificationOptions = {},
): DshPluginToolClassification {
  if (options.writeTools?.includes(tool.name))
    return { readOnly: false, requiresApproval: true }
  if (options.readOnlyTools?.includes(tool.name))
    return { readOnly: true, requiresApproval: false }
  if (tool.plugin !== undefined && options.readOnlyPlugins?.includes(tool.plugin))
    return { readOnly: true, requiresApproval: false }
  return { readOnly: false, requiresApproval: true }
}

type Described = {
  tools: CapabilityTool[]
  parameters: Map<string, Record<string, unknown>>
  blocked: CapabilityBlockedTool[]
  health: CapabilityHealth
}

function dshVersion(): string {
  try {
    return resolveDshVersions().runtime
  } catch {
    return 'unavailable'
  }
}

/**
 * Adopt installed DSH plugin tools through a warm DSH runtime per tenant.
 * Plugin code runs in the DSH child subprocess; this provider only holds a thin
 * worker client and never imports DSH plugin modules into the host process.
 */
export function dshPluginProvider(options: DshPluginProviderOptions): CapabilityProvider {
  const classification = normalizeClassification(options)
  const workerOptions: { timeoutMs?: number } = options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}
  const createWorker = (loaded: readonly Plugin[]): DshPluginWorkerLike =>
    options.workerFactory
      ? options.workerFactory({ plugins: loaded, ...workerOptions })
      : createPluginWorker({ plugins: loaded, ...workerOptions })
  let pluginsPromise: Promise<readonly Plugin[]> | undefined
  const plugins = (): Promise<readonly Plugin[]> => {
    if (pluginsPromise) return pluginsPromise
    const source = options.plugins
    const loaded =
      typeof source === 'string' || source instanceof URL ? loadPlugins(source) : Promise.resolve(source)
    pluginsPromise = loaded
    return loaded
  }
  let described: Promise<Described> | undefined
  let probe: DshPluginWorkerLike | undefined
  const workers = new Map<string, DshPluginWorkerLike>()
  const maxTenants = options.maxTenants ?? 16
  let closed = false

  const describe = (): Promise<Described> => {
    if (described) return described
    described = (async () => {
      const loaded = await plugins()
      let worker: DshPluginWorkerLike
      try {
        worker = createWorker(loaded)
        probe = worker
        const rawTools = await worker.tools()
        const tools: CapabilityTool[] = []
        const parameters = new Map<string, Record<string, unknown>>()
        const blocked: CapabilityBlockedTool[] = []
        const knownNames = new Set(rawTools.map((raw) => raw?.name).filter((name): name is string => typeof name === 'string'))
        for (const name of [...classification.readOnlyTools, ...classification.writeTools]) {
          if (!knownNames.has(name))
            throw new AppError('INVALID_INPUT', 'Unknown DSH plugin tool classification')
        }
        const classificationOptions = {
          readOnlyTools: [...classification.readOnlyTools],
          readOnlyPlugins: [...classification.readOnlyPlugins],
          writeTools: [...classification.writeTools],
        }
        for (const raw of rawTools) {
          if (!raw || typeof raw.name !== 'string' || typeof raw.description !== 'string')
            continue
          let compiled: Record<string, unknown>
          try {
            compiled = compileJsonObjectParameters(raw.inputSchema ?? {})
          } catch {
            blocked.push({ name: raw.name, reason: 'unsupported input schema' })
            continue
          }
          parameters.set(raw.name, compiled)
          const plugin = typeof (raw as { plugin?: unknown }).plugin === 'string' ? (raw as { plugin: string }).plugin : 'dsh-plugin'
          const kind = classifyDshPluginTool(
            { name: raw.name, ...(plugin !== 'dsh-plugin' && { plugin }) },
            classificationOptions,
          )
          tools.push({
            name: raw.name,
            description: raw.description,
            inputSchema: raw.inputSchema ?? { type: 'object', properties: {} },
            readOnly: kind.readOnly,
            ...(kind.requiresApproval && { requiresApproval: true }),
            origin: plugin,
          })
        }
        return {
          tools,
          parameters,
          blocked,
          health: { state: blocked.length ? 'degraded' : 'ready', ...(blocked.length ? { code: 'blocked-tools', detail: 'Unsupported DSH plugin tools were omitted' } : {}) },
        }
      } catch (error) {
        if (error instanceof AppError && (error.code === 'NOT_CONFIGURED' || error.code === 'RUNTIME_FAILED')) {
          return { tools: [], parameters: new Map(), blocked: [], health: { state: 'unavailable', code: 'DSH_UNAVAILABLE', detail: 'DSH runtime or plugin worker unavailable' } }
        }
        throw error
      }
    })()
    return described
  }

  const tenantWorker = async (tenant: string) => {
    const existing = workers.get(tenant)
    if (existing) return existing
    if (workers.size >= maxTenants) throw new AppError('TENANT_BUSY', 'Dsh plugin worker capacity')
    const loaded = await plugins()
    const worker = createWorker(loaded)
    workers.set(tenant, worker)
    return worker
  }

  return {
    id: 'dsh-plugins',
    source: 'dsh-plugin',
    version: dshVersion(),
    async describe() {
      const result = await describe()
      return { tools: result.tools, blocked: result.blocked, health: result.health }
    },
    async invoke(tool, args, context) {
      if (closed) throw new AppError('NOT_CONFIGURED', 'Dsh plugin provider closed')
      const result = await describe()
      if (!result.parameters.has(tool)) throw new AppError('DENIED', tool)
      const worker = await tenantWorker(context.principal.tenant)
      const outcome = await worker.invoke(tool, args, {
        signal: context.signal,
        ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
      })
      return outcome.text
    },
    async close() {
      if (closed) return
      closed = true
      const active = [probe, ...workers.values()].filter(Boolean)
      probe = undefined
      workers.clear()
      await Promise.allSettled(active.map(worker => worker?.close?.()))
    },
  }
}
