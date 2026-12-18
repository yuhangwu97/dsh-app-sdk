import { appContextSchema } from './production-context.js'
import type { AppArgs, AppMode, AppResult } from '../contracts/app.js'
import { createServer, type RequestListener, type Server } from 'node:http'
import { once } from 'node:events'
import { resolvePreset, type PresetConfig } from './presets.js'
import { z } from 'zod'
import { readConnector, type ReadConnectorOptions } from '../connectors/base.js'
import { AppError } from '../contracts/errors.js'
import { documentSchema, type Knowledge } from '../contracts/knowledge.js'
import type { Plugin } from '../contracts/plugin.js'
import type { CheckpointStore } from '../contracts/storage.js'
import type { Model, Script } from '../contracts/model.js'
import type { BusinessTool } from '../contracts/tool.js'
import { openAudit } from '../governance/audit.js'
import type { ConversationMemory } from '../governance/memory.js'
import type { AgentOptions } from '../runtime/agent.js'
import { modelTarget } from '../runtime/model.js'
import { isSkill, type Skill } from '../runtime/skills.js'
import { compose, type Common, type ComposedApp, type ComposedConfig } from './composed.js'
import { createAppHttpHandler } from './http.js'
import { createTenantGateway, type TenantConfig } from './tenant.js'

type ModeConfig = {
  run: Pick<AgentOptions, 'tools' | 'requiredTools' | 'skills'>
  ask: { knowledge: Knowledge } & Pick<TenantConfig, 'validateAnswer'>
  lookup: { lookup: Omit<ReadConnectorOptions, 'tenant'> }
  chat: { memory: ConversationMemory } & Pick<TenantConfig, 'retain'>
}

type ModeKey = { [M in AppMode]: keyof ModeConfig[M] }[AppMode]

export type AppConfig = Common & {
  [M in AppMode]: { mode: M } & ModeConfig[M] &
    Partial<Record<Exclude<ModeKey, keyof ModeConfig[M]>, never>>
}[AppMode]

export interface App<M extends AppMode> {
  run(
    session: string,
    input: string,
    ...args: AppArgs<M>
  ): Promise<AppResult<M>>
  handler: RequestListener
}

const nonBlank = z.string().regex(/\S/)
const positiveInt = z.int().positive()
const duration = positiveInt.max(2_147_483_647)
const toolName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
const appMode = z.enum(['run', 'ask', 'lookup', 'chat'])
const callback = <T>() => z.custom<T>((value) => typeof value === 'function')

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Keep adapter instances intact so their methods retain their receiver.
function resource<T>(...methods: (keyof T)[]) {
  return z.custom<T>((value) =>
    isRecord(value) && methods.every((method) => typeof value[method] === 'function'),
  )
}

const common = {
  tenant: nonBlank,
  authenticate: callback<Common['authenticate']>(),
  model: z.unknown(),
  authorizeOperation: callback<NonNullable<Common['authorizeOperation']>>().optional(),
  quota: resource<NonNullable<Common['quota']>>('consume').optional(),
  audit: resource<NonNullable<Common['audit']>>(openAudit).optional(),
  maxConcurrent: positiveInt.optional(),
  maxModelCalls: positiveInt.optional(),
  maxTokens: positiveInt.optional(),
  timeoutMs: duration.optional(),
}

const lookupFields = z.strictObject({
  name: toolName,
  description: nonBlank,
  authorize: callback<ReadConnectorOptions['authorize']>(),
  read: callback<ReadConnectorOptions['read']>(),
  output: resource<ReadConnectorOptions['output']>('safeParse'),
  timeoutMs: positiveInt.max(60_000).optional(),
})

const configs = {
  run: z.strictObject({
    ...common,
    mode: z.literal('run'),
    tools: z.array(z.custom<BusinessTool>((value) =>
      isRecord(value) && toolName.safeParse(value.name).success &&
      typeof value.description === 'string' && isRecord(value.parameters) &&
      typeof value.invoke === 'function',
    )).optional(),
    requiredTools: z.array(toolName).optional(),
    skills: z.array(z.custom<Skill>(isSkill)).max(8).optional(),
  }),
  ask: z.strictObject({
    ...common,
    mode: z.literal('ask'),
    knowledge: resource<Knowledge>('search').refine(
      (value) => value?.reload === undefined || typeof value.reload === 'function',
      { path: ['reload'] },
    ),
    validateAnswer: callback<NonNullable<TenantConfig['validateAnswer']>>().optional(),
  }),
  lookup: z.strictObject({ ...common, mode: z.literal('lookup'), lookup: z.unknown() }),
  chat: z.strictObject({
    ...common,
    mode: z.literal('chat'),
    memory: resource<ConversationMemory>('read', 'assertCurrent', 'append'),
    retain: callback<NonNullable<TenantConfig['retain']>>().optional(),
  }),
}

const composed = z.strictObject({
  context: appContextSchema.optional(),
  ...common,
  name: nonBlank.optional(),
  instructions: nonBlank.optional(),
  tools: z.array(z.union([
    configs.run.shape.tools.unwrap().element,
    configs.run.shape.tools.unwrap(),
  ])).optional(),
  requiredTools: configs.run.shape.requiredTools,
  skills: configs.run.shape.skills,
  plugins: z.array(z.custom<Plugin>(p =>
    isRecord(p) && nonBlank.safeParse(p.id).success && nonBlank.safeParse(p.entry).success &&
    Array.isArray(p.tools) && p.tools.every(t => nonBlank.safeParse(t).success),
  )).optional(),
  knowledge: z.union([
    configs.ask.shape.knowledge,
    z.array(documentSchema.omit({ tenant: true })).min(1),
  ]).optional(),
  validateAnswer: configs.ask.shape.validateAnswer,
  memory: configs.chat.shape.memory.optional(),
  retain: configs.chat.shape.retain,
  approvals: z.strictObject({
    name: nonBlank, version: nonBlank,
    store: resource<CheckpointStore>('read', 'compareAndSwap'),
  }).optional(),
  cards: z.record(toolName, z.strictObject({
    fields: z.array(toolName).min(1).max(16),
    authorize: callback<NonNullable<ComposedConfig['cards']>[string]['authorize']>(),
  })).optional(),
  publicText: z.boolean().optional(),
})

const models = {
  script: z.strictObject({ script: callback<Script>() }),
  deepseek: z.strictObject({
    protocol: z.literal('deepseek').optional(),
    apiKey: nonBlank,
    name: nonBlank.optional(),
  }),
  openai: z.strictObject({
    protocol: z.literal('openai'),
    baseURL: nonBlank,
    name: nonBlank,
    apiKey: z.string().optional(),
    contextWindow: positiveInt.optional(),
    maxTokens: positiveInt.optional(),
  }),
}

const signalFields = { signal: z.custom<AbortSignal>((value) => value instanceof AbortSignal).optional() }
const runOptions = z.strictObject(signalFields)
const askOptions = z.strictObject({ ...signalFields, query: nonBlank.optional() })
const chatOptions = z.strictObject({ ...signalFields, thread: nonBlank.max(256) })
const paths = { run: '/v1/run', ask: '/v1/ask', lookup: '/v1/run', chat: '/v1/chat' } as const

function invalid(path: string): never {
  throw new AppError('INVALID_INPUT', path)
}

function parseFields<S extends z.ZodObject>(schema: S, value: unknown, path: string): z.output<S> {
  if (!isRecord(value)) invalid(path)
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) invalid(path)
  for (const key of Reflect.ownKeys(value)) {
    if (!Object.hasOwn(schema.shape, key)) {
      const field = typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)
        ? '.' + key
        : ''
      invalid(path + field + ' (unknown field)')
    }
  }
  const result = schema.safeParse(value)
  if (!result.success) invalid([path, ...result.error.issues[0].path].join('.'))
  return result.data
}

function parseModel(value: unknown): Model {
  if (!isRecord(value)) invalid('config.model')
  const schema = Object.hasOwn(value, 'script') ? models.script
    : value.protocol === 'openai' ? models.openai
    : models.deepseek
  const model = parseFields(schema, value, 'config.model')
  // Validate the provider route without opening a connection or starting the runtime.
  try {
    modelTarget(model)
  } catch (error) {
    if (error instanceof AppError) invalid('config.model · ' + error.message.replace(/^INVALID_INPUT · /, ''))
    invalid('config.model')
  }
  return model
}

export type PresetApp = ComposedApp & { listen(port?: number): Promise<Server> }

async function fromPreset(input: PresetConfig): Promise<PresetApp> {
  const app = createApp(await resolvePreset(input))
  return {
    ...app,
    async listen(port = 0) {
      if (!Number.isInteger(port) || port < 0 || port > 65535) invalid('port')
      const server = createServer(app.handler)
      server.listen(port, '127.0.0.1')
      await once(server, 'listening')
      return server
    },
  }
}

/** Define one tenant-scoped application and its sole HTTP operation. */
export function createApp(config: PresetConfig): Promise<PresetApp>
export function createApp(config: ComposedConfig & { mode?: never; preset?: never; approvals?: never }): ComposedApp<never>
export function createApp(config: ComposedConfig & { mode?: never; preset?: never }): ComposedApp
export function createApp<C extends AppConfig>(
  config: C & Record<Exclude<keyof C, keyof AppConfig>, never>,
): App<C['mode']>
export function createApp(config: unknown): App<AppMode> | ComposedApp | Promise<PresetApp> {
  if (!isRecord(config)) invalid('config')
  if (Object.hasOwn(config, 'preset') && !Object.hasOwn(config, 'mode')) return fromPreset(config as PresetConfig)
  if (!Object.hasOwn(config, 'mode')) {
    const parsed = parseFields(composed, config, 'config')
    try {
      return compose({ ...parsed, model: parseModel(parsed.model) })
    } catch (error) {
      if (error instanceof AppError) throw error
      invalid('config')
    }
  }
  const selected = appMode.safeParse(config.mode)
  if (!selected.success) invalid('config.mode')
  const parsed = parseFields(configs[selected.data], config, 'config')
  const { mode, tenant, authenticate, quota, audit, maxConcurrent, maxModelCalls, timeoutMs } = parsed
  const agent: TenantConfig['agent'] = {
    model: parseModel(parsed.model), maxModelCalls, maxTokens: parsed.maxTokens, timeoutMs,
  }
  const policy: TenantConfig = {
    tenant, agent, quota, audit, maxConcurrent, authorizeOperation: parsed.authorizeOperation,
  }
  if (quota && quota.tenant !== tenant) invalid('config.quota.tenant')
  if (audit && audit.tenant !== tenant) invalid('config.audit.tenant')

  switch (mode) {
    case 'run': {
      const { tools, requiredTools, skills } = parsed
      const names = new Set(tools?.map((tool) => tool.name))
      if (tools && names.size !== tools.length) invalid('config.tools (duplicate names)')
      if (requiredTools?.some((name) => !names.has(name))) invalid('config.requiredTools')
      if (skills && new Set(skills.map((skill) => skill.name)).size !== skills.length)
        invalid('config.skills (duplicate names)')
      Object.assign(agent, { tools, requiredTools, skills })
      break
    }
    case 'ask':
      policy.knowledge = parsed.knowledge
      policy.validateAnswer = parsed.validateAnswer
      break
    case 'lookup': {
      const lookup = parseFields(lookupFields, parsed.lookup, 'config.lookup')
      let connector: BusinessTool
      try {
        connector = readConnector({ ...lookup, tenant })
      } catch {
        invalid('config.lookup.output')
      }
      agent.tools = [connector]
      agent.requiredTools = [connector.name]
      break
    }
    case 'chat':
      if (parsed.memory.tenant !== undefined && parsed.memory.tenant !== tenant)
        invalid('config.memory.tenant')
      policy.memory = parsed.memory
      policy.retain = parsed.retain
      break
  }

  let gateway: ReturnType<typeof createTenantGateway<string>>
  try {
    gateway = createTenantGateway({ authenticate, tenants: [policy] })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'DataCloneError') invalid('config.tools.parameters')
    throw error
  }
  return {
    handler: createAppHttpHandler(gateway, paths[mode], timeoutMs),
    async run(session: string, input: string, ...args: [options?: unknown]) {
      if (!nonBlank.safeParse(session).success) invalid('session')
      if (!nonBlank.safeParse(input).success) invalid('input')
      if (args.length > 1) invalid('options')
      const raw = args[0] === undefined ? {} : args[0]
      const options: { signal?: AbortSignal; query?: string; thread?: string } = mode === 'chat'
        ? parseFields(chatOptions, raw, 'options')
        : mode === 'ask' ? parseFields(askOptions, raw, 'options')
        : parseFields(runOptions, raw, 'options')
      const { signal, query = input, thread } = options
      try {
        if (mode === 'ask') {
          const { answer, citations } = await gateway.ask(session, query, input, signal)
          return { text: answer, citations }
        }
        const { text, receipts, modelCalls, usage } = thread === undefined
          ? await gateway.run(session, input, signal)
          : await gateway.chat(session, thread, input, signal)
        return { text, receipts, modelCalls, usage }
      } catch (error) {
        if (signal?.aborted) throw new AppError('ABORTED')
        throw new AppError(error instanceof AppError ? error.code : 'RUNTIME_FAILED')
      }
    },
  }
}
