import { AppError } from '../contracts/errors.js'
import type { Plugin } from '../contracts/plugin.js'
import { resolveDshVersions } from '../runtime/dsh-adapter/index.js'
import { loadPlugins } from '../runtime/plugin-loader.js'
import { createPluginWorker } from '../runtime/plugin-worker.js'
import { compileJsonObjectParameters } from '../runtime/tool.js'
import type {
  CapabilityBlockedTool,
  CapabilityHealth,
  CapabilityProvider,
  CapabilityTool,
} from './types.js'

export interface DshPluginProviderOptions {
  /** Installed DSH plugins manifest (plugins.json), URL, or explicit plugin entries. */
  plugins: string | URL | readonly Plugin[]
  /** Per-invocation timeout forwarded to the warm plugin worker. */
  timeoutMs?: number
  /** Maximum number of warm per-tenant DSH harnesses kept by this provider. Default 16. */
  maxTenants?: number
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
  let probe: ReturnType<typeof createPluginWorker> | undefined
  const workers = new Map<string, ReturnType<typeof createPluginWorker>>()
  const maxTenants = options.maxTenants ?? 16
  let closed = false

  const describe = (): Promise<Described> => {
    if (described) return described
    described = (async () => {
      const loaded = await plugins()
      let worker: ReturnType<typeof createPluginWorker>
      try {
        worker = createPluginWorker({ plugins: loaded, ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }) })
        probe = worker
        const rawTools = await worker.tools()
        const tools: CapabilityTool[] = []
        const parameters = new Map<string, Record<string, unknown>>()
        const blocked: CapabilityBlockedTool[] = []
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
          tools.push({
            name: raw.name,
            description: raw.description,
            inputSchema: raw.inputSchema ?? { type: 'object', properties: {} },
            readOnly: false,
            origin: typeof (raw as { plugin?: unknown }).plugin === 'string' ? (raw as { plugin: string }).plugin : 'dsh-plugin',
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
    const worker = createPluginWorker({ plugins: loaded, ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }) })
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
      await Promise.allSettled(active.map(worker => worker!.close()))
    },
  }
}
