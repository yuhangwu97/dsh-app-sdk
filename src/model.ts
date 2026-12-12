import { createRequire } from 'node:module'
import { AppError } from './core.js'
import type { Script } from './testing.js'

export type Model =
  | { script: Script }
  | { apiKey: string; name?: string; protocol?: 'deepseek' }
  | { protocol: 'openai'; baseURL: string; name: string; apiKey?: string }

export function modelTarget(model: Model) {
  if ('script' in model) {
    if (
      typeof model.script !== 'function' ||
      'protocol' in model ||
      'baseURL' in model ||
      'apiKey' in model
    )
      throw new AppError('INVALID_INPUT')
    return undefined
  }
  if (model.protocol !== 'openai') {
    if ((model.protocol !== undefined && model.protocol !== 'deepseek') || 'baseURL' in model)
      throw new AppError('INVALID_INPUT', 'Unknown model configuration')
    return {
      url: 'https://api.deepseek.com/anthropic/v1/messages',
      path: '/v1/messages',
      name: model.name ?? 'deepseek-v4-flash',
      openAI: false,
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
  return {
    url: endpoint.href.replace(/\/+$/, '') + '/chat/completions',
    path: '/v1/chat/completions',
    name: model.name,
    openAI: true,
  }
}

// Supply a single, statically configured route. DSH sees only a temporary loopback token.
export function openAiAdapter(name: string, url: string) {
  return {
    id: 'app-llm-pi-ai',
    name: createRequire(import.meta.url).resolve('@deepseek-ai/dsh-llm-pi-ai'),
    config: {
      providers: {
        'app-gateway': {
          api: 'openai-completions',
          baseURL: url + '/v1',
          apiKeyEnv: 'APP_MODEL_TOKEN',
          models: [{ id: name, name, contextWindow: 32768, maxTokens: 4096 }],
          retryPolicy: { mode: 'normal', maxRetries: 0 },
          compat: { supportsStore: false, maxTokensField: 'max_tokens' },
        },
      },
    },
  }
}
