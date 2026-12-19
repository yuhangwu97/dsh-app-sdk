import { createServer, type RequestListener, type Server } from 'node:http'
import { once } from 'node:events'
import { businessTools, businessBindings, type IdentityGateway, type BusinessOperations } from '../connectors/business.js'
import { mergeBusinessFeatures, type BusinessFeature } from '../connectors/features.js'
import type { EnterpriseIdentity } from '../governance/office-identity.js'
import { createOfficeInbox, type InboxOptions } from './office-inbox.js'
import { stockPlanner, type ReplenishmentOptions } from './replenishment.js'

export { defineApproval, type InboxOptions } from './office-inbox.js'
export { stockReplenishment, type ReplenishmentOptions, type StockRequest, type PurchaseDemand, type PurchaseQuote, type StockNotice } from './replenishment.js'
export type * from '../contracts/inbox.js'
import type { AppMode } from '../contracts/app.js'
import { AppError } from '../contracts/errors.js'
import type { CheckpointStore } from '../contracts/storage.js'
import { memoryCheckpointStore } from '../orchestration/checkpoint.js'
import { loadExtensions, type ExtensionOptions } from '../runtime/extensions.js'
import { createCore, type App, type AppConfig } from './app-core.js'
import type { ComposedApp, ComposedRuntime, ComposedConfig } from './composed.js'
import { conversations, type ConversationOptions } from './conversations.js'
import { resolvePreset, type PresetConfig } from './presets.js'
import { createAppTasks, type AppTaskOptions } from './production-tasks.js'

export type { App, AppConfig } from './app-core.js'
export type { ConversationOptions, ConversationContext, ConversationStep } from './conversations.js'
export type * from './conversation-types.js'
export type { AskForm, AskUser } from '../contracts/questions.js'

type Office = ReturnType<typeof createOfficeInbox>
type Tasks = ReturnType<typeof createAppTasks>
export type IntegratedConfig = PresetConfig & {
  /** Shared checkpoint store. Model memory is a separate, opt-in policy. */
  storage?: CheckpointStore
  extensions?: ExtensionOptions
  business?: BusinessOperations | IdentityGateway
  features?: readonly BusinessFeature[]
  identity?: EnterpriseIdentity
  inbox?: InboxOptions
  replenishment?: ReplenishmentOptions
  tasks?: true | Partial<Pick<AppTaskOptions, 'name' | 'version' | 'store'>> &
    Omit<AppTaskOptions, 'name' | 'version' | 'store'>
  conversations?: true | ConversationOptions
}

export type PresetApp = ComposedApp & { listen(port?: number): Promise<Server> }

export type IntegratedApp = PresetApp & ComposedRuntime & {
  close(): Promise<void>
  inbox?: Office['service']
  replenish?: Office['replenish']
  tasks?: Tasks
  conversations?: ReturnType<typeof conversations>
}

function invalid(path: string): never {
  throw new AppError('INVALID_INPUT', path)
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
      // While planning is enabled, only the host can construct either of these two writes.
      if (planner) exposed = [...tools.filter(t => !['transferStock', 'requestPurchase'].includes(t.name)), planner.trigger]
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
  if (replenishment && config.tools?.flat().some(t => ['transferStock', 'requestPurchase'].includes(t.name)))
    invalid('replenishment.tools')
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
  const servers = new Set<Server>()
  let closing: Promise<void> | undefined
  const handler: RequestListener = (req, res) => {
    if (closing) return void res.writeHead(503).end()
    if (req.url === '/v1/inbox' && office) return office.service.handler(req, res)
    if (req.url === '/v1/tasks' && tasks) return tasks.handler(req, res)
    if (req.url === '/v1/conversations' && chat) return chat.handler(req, res)
    return core.handler(req, res)
  }
  return {
    ...core, handler, ...(office && { inbox: office.service }),
    ...(office && replenishment && { replenish: office.replenish }), ...(tasks && { tasks }), ...(chat && { conversations: chat }),
    async listen(port = 0) {
      if (closing) throw new AppError('ABORTED')
      if (!Number.isInteger(port) || port < 0 || port > 65535) invalid('port')
      const server = createServer(handler)
      servers.add(server)
      server.once('close', () => servers.delete(server))
      server.listen(port, '127.0.0.1')
      try { await once(server, 'listening') }
      catch (error) { servers.delete(server); throw error }
      return server
    },
    close() {
      return closing ??= Promise.all([
        ...Array.from(servers, server => new Promise<void>(resolve => server.close(() => resolve()))),
        chat?.close(), tasks?.close(),
      ]).then(() => undefined)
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
export function createApp(config: ComposedConfig & { mode?: never; preset?: never; approvals?: never }): ComposedRuntime<never>
export function createApp(config: ComposedConfig & { mode?: never; preset?: never }): ComposedRuntime
export function createApp<C extends AppConfig>(
  config: C & Record<Exclude<keyof C, keyof AppConfig>, never>,
): App<C['mode']>
export function createApp(config: unknown): App<AppMode> | ComposedRuntime | Promise<IntegratedApp> {
  if (config && typeof config === 'object' && Object.hasOwn(config, 'preset') && !Object.hasOwn(config, 'mode'))
    return fromPreset(config as IntegratedConfig)
  return createCore(config as ComposedConfig)
}
