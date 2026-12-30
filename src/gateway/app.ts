import { createServer, type RequestListener, type Server } from 'node:http'
import { once } from 'node:events'
import { z } from 'zod'
import { businessTools, businessBindings, type IdentityGateway, type BusinessOperations } from '../connectors/business.js'
import { mergeBusinessFeatures, type BusinessFeature } from '../connectors/features.js'
import type { EnterpriseIdentity } from '../governance/office-identity.js'
import type { ApprovalStatus, PendingApproval, ToolApprovalResult, ToolReview } from '../orchestration/tool-approval.js'
import { createOfficeInbox, type InboxOptions } from './office-inbox.js'
import { stockPlanner, type ReplenishmentOptions } from './replenishment.js'

export { defineApproval, type InboxOptions } from './office-inbox.js'
export { stockReplenishment, type ReplenishmentOptions, type StockRequest, type PurchaseDemand, type PurchaseQuote, type StockNotice } from './replenishment.js'
export type * from '../contracts/inbox.js'
import type { AppMode, AppResult } from '../contracts/app.js'
import { AppError } from '../contracts/errors.js'
import type { CheckpointStore } from '../contracts/storage.js'
import { memoryCheckpointStore } from '../orchestration/checkpoint.js'
import type { Plugin } from '../contracts/plugin.js'
import type { BusinessTool } from '../contracts/tool.js'
import { loadExtensions, type ExtensionOptions } from '../runtime/extensions.js'
import { createCore, type App, type AppConfig } from './app-core.js'
import { closeComposedRuntime, type ComposedConfig, type ComposedRuntime } from './composed.js'
import { conversations, type ConversationOptions } from './conversations.js'
import { resolvePreset, type PresetConfig } from './presets.js'
import { createAppTasks, type AppTaskOptions } from './production-tasks.js'
import type { AppEvent, AppOptions, AppOutcome, CompletedRun } from './app-events.js'

export type { App, AppConfig } from './app-core.js'
export type { ConversationOptions, ConversationContext, ConversationStep } from './conversations.js'
export type * from './conversation-types.js'
export type { AskForm, AskUser } from '../contracts/questions.js'

type Office = ReturnType<typeof createOfficeInbox>
type Tasks = ReturnType<typeof createAppTasks>
export type IntegratedConfig = PresetConfig & {
  /** Shared checkpoint store. Model memory is a separate, opt-in policy. */
  storage?: CheckpointStore
  /** Reviewed extension configuration, or a local `dsh.extensions.json` path. */
  extensions?: ExtensionOptions | string
  business?: BusinessOperations | IdentityGateway
  features?: readonly BusinessFeature[]
  identity?: EnterpriseIdentity
  inbox?: InboxOptions
  replenishment?: ReplenishmentOptions
  tasks?: true | Partial<Pick<AppTaskOptions, 'name' | 'version' | 'store'>> &
    Omit<AppTaskOptions, 'name' | 'version' | 'store'>
  conversations?: true | ConversationOptions
}

/**
 * Unified application returned by `createApp` for every configuration style.
 *
 * `handler` is a Node request listener. `listen()` always binds loopback
 * (`127.0.0.1`); `close()` closes listening servers and, for integrated apps,
 * pending tasks and conversations. Single-operation (`mode`) apps only serve
 * `run`; `generate`, `stream`, `streamText`, `approvalStatus` and `resume`
 * reject with `NOT_CONFIGURED`.
 */
export interface DshApp<R = AppOutcome | AppResult<AppMode>> {
  handler: RequestListener
  run(session: string, input: string, options?: AppOptions): Promise<R>
  generate<T extends z.ZodType>(session: string, input: string, options: AppOptions & { output: T }):
    Promise<(CompletedRun & { data: z.output<T> }) | PendingApproval>
  stream(session: string, input: string, options?: AppOptions): AsyncGenerator<AppEvent>
  streamText(session: string, input: string, options?: AppOptions): AsyncGenerator<string>
  approvalStatus(session: string, runId: string, signal?: AbortSignal): Promise<ApprovalStatus>
  resume(session: string, runId: string, review: ToolReview): Promise<ToolApprovalResult>
  listen(port?: number): Promise<Server>
  close(): Promise<void>
}

export type PresetApp = DshApp<AppOutcome>

export interface IntegratedApp extends DshApp<AppOutcome> {
  inbox?: Office['service']
  replenish?: Office['replenish']
  tasks?: Tasks
  conversations?: ReturnType<typeof conversations>
}

function invalid(path: string): never {
  throw new AppError('INVALID_INPUT', path)
}

function notConfigured(): never {
  throw new AppError('NOT_CONFIGURED')
}

/** Add loopback listening, post-close 503s and idempotent shutdown to a request handler. */
function serve(handler: RequestListener) {
  const servers = new Set<Server>()
  let closing: Promise<void> | undefined
  const guarded: RequestListener = (req, res) => {
    if (closing) return void res.writeHead(503).end()
    return handler(req, res)
  }
  return {
    handler: guarded,
    async listen(port = 0) {
      if (closing) throw new AppError('ABORTED')
      if (!Number.isInteger(port) || port < 0 || port > 65535) invalid('port')
      const server = createServer(guarded)
      servers.add(server)
      server.once('close', () => servers.delete(server))
      server.listen(port, '127.0.0.1')
      try { await once(server, 'listening') }
      catch (error) { servers.delete(server); throw error }
      return server
    },
    close() {
      return closing ??= Promise.all(Array.from(servers, server =>
        new Promise<void>(resolve => {
          // Stop new accepts, then close idle and active sockets (streams included) so a
          // keep-alive client cannot delay DshApp.close(). Matches runner/debug teardown.
          server.close(() => resolve())
          server.closeAllConnections()
        }))).then(() => undefined)
    },
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isPluginEntry(value: unknown): value is Plugin {
  return isRecordObject(value) &&
    typeof value.id === 'string' && value.id.trim() !== '' &&
    typeof value.entry === 'string' && value.entry.trim() !== '' &&
    Array.isArray(value.tools) &&
    value.tools.every((name) => typeof name === 'string' && name.trim() !== '')
}

/**
 * Load `extensions` once and merge tools/skills/plugins into a non-preset composed
 * config before validation, mirroring createAgent's buildState. Duplicate tool or
 * plugin names, missing observable capabilities and required tool references fail
 * closed in `compose`/`snapshotAgent` after merging. The `extensions` key is
 * removed so the app-core schema sees only the resolved config.
 */
async function withComposedExtensions(config: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { extensions, ...base } = config
  if (extensions === undefined) return base
  const extra = await loadExtensions(extensions as ExtensionOptions | string)
  const rawTools = base.tools === undefined ? [] : base.tools
  if (!Array.isArray(rawTools)) invalid('config.tools')
  const tools = rawTools.flat() as BusinessTool[]
  if (tools.some((tool) => !isRecordObject(tool) || typeof tool.name !== 'string'))
    invalid('config.tools')
  const skills = base.skills === undefined ? [] : base.skills
  if (!Array.isArray(skills)) invalid('config.skills')
  const plugins = base.plugins === undefined ? [] : base.plugins
  if (!Array.isArray(plugins) || !plugins.every(isPluginEntry)) invalid('config.plugins')
  const mergedPlugins = [...plugins, ...extra.plugins]
  const names = [
    ...tools.map((tool) => tool.name),
    ...extra.tools.map((tool) => tool.name),
    ...mergedPlugins.flatMap((plugin) => plugin.tools),
  ]
  const ids = ['business-tools', 'app-llm-pi-ai', ...mergedPlugins.map((plugin) => plugin.id)]
  if (new Set(names).size !== names.length || new Set(ids).size !== ids.length)
    invalid('config.extensions (duplicate tool or plugin names)')
  if (mergedPlugins.some((plugin) => !plugin.tools.length && !plugin.contextIncludes?.trim()))
    invalid('config.plugins (declare an observable plugin capability)')
  return {
    ...base,
    tools: [...tools, ...extra.tools],
    skills: [...skills, ...extra.skills],
    plugins: mergedPlugins,
  }
}

/** Adapt the legacy object-form generate to the canonical positional signature. */
function positionalGenerate(generate: ComposedRuntime['generate']): DshApp['generate'] {
  return function <T extends z.ZodType>(session: string, input: string, { output, ...options }: AppOptions & { output: T }) {
    return generate({ ...options, session, input, output })
  }
}

type SingleRun = (session: string, input: string, options?: AppOptions) => Promise<AppResult<AppMode>>

/** Wrap a `createCore` result (composed runtime or single-operation app) as a unified DshApp. */
function unify(core: App<AppMode> | ComposedRuntime): DshApp {
  const lifecycle = serve(core.handler)
  if ('generate' in core) {
    return {
      ...core,
      handler: lifecycle.handler,
      generate: positionalGenerate(core.generate),
      listen: lifecycle.listen,
      close() {
        closeComposedRuntime(core)
        return lifecycle.close()
      },
    }
  }
  const run = core.run as unknown as SingleRun
  return {
    handler: lifecycle.handler,
    run: (session, input, options) => run(session, input, options),
    generate: async () => notConfigured(),
    stream: async function* (): AsyncGenerator<AppEvent> { notConfigured() },
    streamText: async function* (): AsyncGenerator<string> { notConfigured() },
    approvalStatus: async () => notConfigured(),
    resume: async () => notConfigured(),
    listen: lifecycle.listen,
    close: lifecycle.close,
  }
}

async function fromPreset(input: IntegratedConfig): Promise<IntegratedApp> {
  if (![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).some(k => typeof k !== 'string' || !Object.prototype.propertyIsEnumerable.call(input, k)))
    invalid('config')
  const { storage, extensions, business, features, identity, inbox, replenishment, tasks: jobs, conversations: history, ...base } = input
  const config = await resolvePreset(base)
  let office: Office | undefined
  if (business !== undefined || features !== undefined) {
    if (business !== undefined && (!business || typeof business !== 'object' || Array.isArray(business))) invalid('business')
    const tenant = config.tenant
    const options = business && ('baseURL' in business ? { ...business, tenant } : { tenant, operations: business })
    const tools = features === undefined ? businessTools(options!, identity) : businessTools({
      tenant, operations: mergeBusinessFeatures(features, options ? businessBindings(options, identity) : undefined),
    }, identity)
    if (input.preset === 'office' && tools.some(tool => tool.requiresApproval) &&
        config.approvals === undefined && config.name && storage)
      config.approvals = { name: config.name, version: '1', store: storage }
    let exposed = tools
    if (inbox !== undefined) {
      if (!identity || !config.approvals || config.approvals.router) invalid('inbox')
      const planner = replenishment === undefined ? undefined : stockPlanner(replenishment, tools, identity)
      office = createOfficeInbox(config, config.approvals, identity, inbox, tools, planner)
      config.approvals = { ...config.approvals, router: office.router }
      // Only the planning trigger is model-facing. The inbox owns the actual writes.
      if (planner) exposed = [...tools.filter(t => !planner.route.targets.includes(t.name)), planner.trigger]
    }
    config.tools = [...config.tools ?? [], ...exposed]
  }
  if ((inbox !== undefined || replenishment !== undefined) && !office) invalid('inbox')
  if (extensions !== undefined) {
    const extra = await loadExtensions(extensions)
    config.tools = [...config.tools ?? [], ...extra.tools]
    config.skills = [...config.skills ?? [], ...extra.skills]
    config.plugins = [...config.plugins ?? [], ...extra.plugins]
  }
  const core = createCore(config)
  const store = storage ?? memoryCheckpointStore()
  if (!store || typeof store.read !== 'function' || typeof store.compareAndSwap !== 'function' ||
    (store.tenant !== undefined && store.tenant !== config.tenant)) invalid('storage')
  if (jobs !== undefined && jobs !== true && (!jobs || typeof jobs !== 'object' || Array.isArray(jobs))) invalid('tasks')
  const options = jobs && jobs !== true ? jobs : {}
  const name = config.name ?? input.preset
  const tasks = jobs ? createAppTasks(config, { name, version: '1', store, ...options }) : undefined
  let chat: IntegratedApp['conversations']
  try {
    if (history !== undefined) chat = conversations(config, core, tasks, store, name, history === true ? {} : history, !!options.readResult)
  } catch (e) {
    await tasks?.close()
    throw e
  }
  const handler: RequestListener = (req, res) => {
    if (req.url === '/v1/inbox' && office) return office.service.handler(req, res)
    if (req.url === '/v1/tasks' && tasks) return tasks.handler(req, res)
    if (req.url === '/v1/conversations' && chat) return chat.handler(req, res)
    return core.handler(req, res)
  }
  const { handler: guarded, listen, close: closeServers } = serve(handler)
  let closing: Promise<void> | undefined
  const { generate, ...runtime } = core
  return {
    ...runtime,
    handler: guarded,
    generate: positionalGenerate(generate),
    ...(office && { inbox: office.service }),
    ...(office && replenishment && { replenish: office.replenish }), ...(tasks && { tasks }), ...(chat && { conversations: chat }),
    listen,
    close() {
      closeComposedRuntime(core)
      return closing ??= Promise.all([closeServers(), chat?.close(), tasks?.close()]).then(() => undefined)
    },
  }
}

export function createApp<C extends IntegratedConfig>(
  config: C & Record<Exclude<keyof C, keyof IntegratedConfig>, never>,
): Promise<IntegratedApp &
  (C extends { inbox: InboxOptions } ? { inbox: Office['service'] } : {}) &
  (C extends { replenishment: ReplenishmentOptions } ? { replenish: Office['replenish'] } : {}) &
  (C extends { tasks: NonNullable<IntegratedConfig['tasks']> } ? { tasks: Tasks } : {}) &
  (C extends { conversations: NonNullable<IntegratedConfig['conversations']> } ? { conversations: ReturnType<typeof conversations> } : {})>
export function createApp(config: ComposedConfig & { mode?: never; preset?: never; approvals?: never }): Promise<DshApp<CompletedRun>>
export function createApp(config: ComposedConfig & { mode?: never; preset?: never }): Promise<DshApp<AppOutcome>>
export function createApp<C extends AppConfig>(
  config: C & Record<Exclude<keyof C, keyof AppConfig>, never>,
): Promise<DshApp<AppResult<C['mode']>>>
export async function createApp(config: unknown): Promise<DshApp> {
  if (config && typeof config === 'object' && Object.hasOwn(config, 'preset') && !Object.hasOwn(config, 'mode'))
    return fromPreset(config as IntegratedConfig)
  if (
    isPlainRecord(config) &&
    !Object.hasOwn(config, 'mode') &&
    !Object.hasOwn(config, 'preset') &&
    Object.hasOwn(config, 'extensions')
  ) {
    const merged = await withComposedExtensions(config)
    return unify(createCore(merged as ComposedConfig & { mode?: never; preset?: never; approvals?: never }))
  }
  return unify(createCore(config as ComposedConfig & { mode?: never; preset?: never; approvals?: never }))
}
