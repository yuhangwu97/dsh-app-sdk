import { AppError } from '../contracts/errors.js'
import type { HostModel, Model } from '../contracts/model.js'
import { resolvePiAiPluginEntry } from './dsh-adapter/index.js'

export type { Model } from '../contracts/model.js'

export const DEFAULT_OPENAI_CONTEXT_WINDOW = 32768
export const DEFAULT_OPENAI_MAX_TOKENS = 4096
export const MAX_OPENAI_CONTEXT_WINDOW = 2_000_000
export const MAX_OPENAI_MAX_TOKENS = 1_000_000

/** DeepSeek model shorthand used by `createAgent({ model })`. Never include env values in errors. */
export function parseModelShorthand(value: string): Model {
  if (value === 'deepseek') return { apiKey: process.env.DEEPSEEK_API_KEY ?? '' }
  if (value.startsWith('deepseek-')) {
    const name = value.slice('deepseek-'.length)
    if (name && name.trim() === name && !/\s/.test(name)) {
      return { apiKey: process.env.DEEPSEEK_API_KEY ?? '', name: value }
    }
  }
  throw new AppError('INVALID_INPUT', 'Unknown model shorthand')
}

export function parseHostModel(value: unknown): HostModel | undefined {
  if (value === null || typeof value !== 'object') return undefined
  // Legacy `{ script: HostModel }` wrapper (e.g. `model: { script: scripted(...) }`):
  // unwrap it so old wrapper call sites run through the host model path.
  if (Object.hasOwn(value, 'script') && !('protocol' in value)) {
    const keys = Reflect.ownKeys(value)
    if (keys.length === 1 && keys[0] === 'script') {
      const inner = (value as { script?: unknown }).script
      if (inner !== null && typeof inner === 'object' && !Array.isArray(inner)) {
        const host = parseHostModel(inner)
        if (host) return host
      }
    }
    return undefined
  }
  const { protocol } = value as Partial<HostModel>
  if (protocol !== 'host' && !('step' in value)) return undefined

  const prototype = Object.getPrototypeOf(value)
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Reflect.ownKeys(value).some((key) => key !== 'protocol' && key !== 'name' && key !== 'step')
  ) {
    throw new AppError('INVALID_INPUT', 'Host model accepts only protocol, name and step')
  }
  const { name, step } = value as Partial<HostModel>
  if (
    protocol !== 'host' || !Object.hasOwn(value, 'protocol') ||
    !Object.hasOwn(value, 'name') || typeof name !== 'string' || !name.trim() ||
    !Object.hasOwn(value, 'step') || typeof step !== 'function'
  ) {
    throw new AppError('INVALID_INPUT', 'Host model requires protocol host, a nonblank name and a step function')
  }
  return { protocol, name, step }
}

function resolveOpenAiLimits(limits?: { contextWindow?: number; maxTokens?: number }) {
  const rawContext = limits?.contextWindow
  const rawMax = limits?.maxTokens
  if (
    rawContext !== undefined &&
    (typeof rawContext !== 'number' ||
      !Number.isSafeInteger(rawContext) ||
      rawContext < 1 ||
      rawContext > MAX_OPENAI_CONTEXT_WINDOW)
  ) {
    throw new AppError('INVALID_INPUT', 'Invalid model contextWindow')
  }
  if (
    rawMax !== undefined &&
    (typeof rawMax !== 'number' ||
      !Number.isSafeInteger(rawMax) ||
      rawMax < 1 ||
      rawMax > MAX_OPENAI_MAX_TOKENS)
  ) {
    throw new AppError('INVALID_INPUT', 'Invalid model maxTokens')
  }
  const contextWindow = rawContext ?? DEFAULT_OPENAI_CONTEXT_WINDOW
  const maxTokens = rawMax ?? Math.min(DEFAULT_OPENAI_MAX_TOKENS, contextWindow)
  if (maxTokens > contextWindow) {
    throw new AppError('INVALID_INPUT', 'Model maxTokens cannot exceed contextWindow')
  }
  return { contextWindow, maxTokens }
}

export function modelTarget(model: Exclude<Model, HostModel>) {
  if ('script' in model) {
    if (
      typeof model.script !== 'function' ||
      'protocol' in model ||
      'baseURL' in model ||
      'apiKey' in model ||
      ('contextWindow' in model && model.contextWindow !== undefined) ||
      ('maxTokens' in model && model.maxTokens !== undefined)
    )
      throw new AppError('INVALID_INPUT')
    return undefined
  }
  if (model.protocol !== 'openai') {
    if (
      (model.protocol !== undefined && model.protocol !== 'deepseek') ||
      'baseURL' in model ||
      ('contextWindow' in model && model.contextWindow !== undefined) ||
      ('maxTokens' in model && model.maxTokens !== undefined)
    )
      throw new AppError('INVALID_INPUT', 'Unknown model configuration')
    return {
      url: 'https://api.deepseek.com/anthropic/v1/messages',
      path: '/v1/messages',
      name: model.name ?? 'deepseek-v4-flash',
      openAI: false as const,
    }
  }
  let endpoint: URL
  try {
    endpoint = new URL(model.baseURL)
  } catch {
    throw new AppError('INVALID_INPUT', 'Invalid model baseURL')
  }
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname)
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !(endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' && local)) ||
    !model.name?.trim() ||
    (!local && !model.apiKey?.trim())
  ) {
    throw new AppError('INVALID_INPUT', 'Use HTTPS and a server-side API key outside loopback')
  }
  const { contextWindow, maxTokens } = resolveOpenAiLimits({
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  })
  return {
    url: endpoint.href.replace(/\/+$/, '') + '/chat/completions',
    path: '/v1/chat/completions',
    name: model.name,
    openAI: true as const,
    contextWindow,
    maxTokens,
  }
}

// Supply a single, statically configured route. DSH sees only a temporary loopback token.
export function openAiAdapter(
  name: string,
  url: string,
  limits?: { contextWindow?: number; maxTokens?: number },
) {
  const { contextWindow, maxTokens } = resolveOpenAiLimits(limits)
  return {
    id: 'app-llm-pi-ai',
    name: resolvePiAiPluginEntry(),
    config: {
      providers: {
        'app-gateway': {
          api: 'openai-completions',
          baseURL: url + '/v1',
          apiKeyEnv: 'APP_MODEL_TOKEN',
          models: [{ id: name, name, contextWindow, maxTokens }],
          retryPolicy: { mode: 'normal', maxRetries: 0 },
          compat: { supportsStore: false, maxTokensField: 'max_tokens' },
        },
      },
    },
  }
}
