import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { ModelUsage } from '@yuhangwu97/dsh-app-sdk/internal/contracts/model.js'
import { readResponse } from '@yuhangwu97/dsh-app-sdk/internal/runtime/response-json.js'
import { registration } from './cost.js'
import { nativeModelProtocol, type ModelProtocol } from './model-protocols.js'
import { providerObserver, recordProviderEvidence, type ProviderEvidence } from './provider-evidence.js'
import { withStudioDispatch, type StudioDispatchProvider } from './studio-dispatch.js'

type ReadKey = (signal: AbortSignal) => string | undefined | Promise<string | undefined>
const correlation = z.string().regex(/^[a-zA-Z0-9_.:-]{1,160}$/)
const DEFAULT_MAX_OUTPUT_TOKENS = 2048
const DEFAULT_OPENAI_TOKEN_FIELD = 'max_completion_tokens'
const secret = z.string().regex(/^[!-~]{1,4096}$/)
const id = registration.shape.id
const model = z.string().min(1).max(100).regex(/^[!-~]+$/)
const geminiModel = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/)
const fields = {
  id, model, name: registration.shape.name, rates: registration.shape.rates.strict(),
  apiKey: z.union([secret, z.custom<ReadKey>(value => typeof value === 'function')]),
  apps: z.array(id).min(1).max(256).readonly().optional(),
  responseModels: z.array(model).min(1).max(32).readonly().optional(),
  timeoutMs: z.int().min(100).max(120000).default(30000),
  maxOutputTokens: z.int().min(1).max(16000).default(DEFAULT_MAX_OUTPUT_TOKENS),
  maxConcurrent: z.int().min(1).max(256).default(4),
  knowledgeJsonMode: z.boolean().optional(),
}
const nativeFields = { ...fields, knowledgeJsonMode: z.literal(false).optional() }
const route = z.discriminatedUnion('protocol', [
  z.strictObject({ ...fields, protocol: z.literal('deepseek') }),
  z.strictObject({
    ...fields, protocol: z.literal('openai'),
    baseURL: z.string().max(2048).refine(value => {
      try {
        const url = new URL(value)
        return url.protocol === 'https:' && !url.username && !url.password &&
          !/[?#\\\s]/.test(value) && /^https:\/\/[^/]+/.test(value)
      } catch { return false }
    }),
    tokenField: z.enum([DEFAULT_OPENAI_TOKEN_FIELD, 'max_tokens']).default(DEFAULT_OPENAI_TOKEN_FIELD),
  }),
  z.strictObject({ ...fields, protocol: z.literal('zhipu') }),
  z.strictObject({ ...nativeFields, protocol: z.literal('anthropic') }),
  z.strictObject({ ...nativeFields, protocol: z.literal('gemini'), model: geminiModel }),
])
const options = z.strictObject({ tenant: id, routes: z.array(route).min(1).max(32).readonly() })

/** One trusted, server-only registration. Never derive a route from employee input. */
export type ModelGatewayRoute = z.input<typeof route>
export type ModelGatewayOptions = z.input<typeof options>
type Route = z.output<typeof route>
type CompletionRoute = Extract<Route, { protocol: 'deepseek' | 'openai' | 'zhipu' }>
type GatewayProvider = StudioDispatchProvider & { readonly protocol: Route['protocol']; readonly apps?: readonly string[] }

const count = z.int().nonnegative()
const completion = z.object({
  model,
  choices: z.array(z.object({
    finish_reason: z.string(),
    message: z.object({
      role: z.literal('assistant'),
      content: z.string().max(16000).nullable(),
      tool_calls: z.array(z.unknown()).max(0).nullish(),
      function_call: z.null().optional(),
    }),
  })).length(1),
  usage: z.object({
    // A non-empty request and reply cannot have zero token usage. Cache hits may be zero.
    prompt_tokens: count.positive(), completion_tokens: count.positive(), total_tokens: count.positive(),
    prompt_cache_hit_tokens: count.optional(), prompt_cache_miss_tokens: count.optional(),
    prompt_tokens_details: z.object({ cached_tokens: count.nullish() }).nullish(),
  }).nullish(),
})

function parseCompletion(input: unknown, config: CompletionRoute) {
  const result = completion.safeParse(input)
  if (!result.success) throw new AppError('INVALID_OUTPUT')
  const { model, choices: [choice], usage } = result.data
  if (!(config.responseModels ?? [config.model]).includes(model)) throw new AppError('INVALID_OUTPUT')
  if (choice.finish_reason === 'length') throw new AppError('MODEL_LIMIT')
  const text = choice.message.content
  if (choice.finish_reason !== 'stop' || !text?.trim()) throw new AppError('INVALID_OUTPUT')
  if (!usage) throw new AppError('MISSING_RECEIPT')
  const { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: totalTokens,
    prompt_cache_hit_tokens: hits, prompt_cache_miss_tokens: misses } = usage
  const cached = usage.prompt_tokens_details?.cached_tokens
  const cacheReadTokens = hits ?? cached ?? null
  if (inputTokens + outputTokens !== totalTokens || outputTokens > config.maxOutputTokens ||
      (cacheReadTokens ?? 0) > inputTokens || (hits != null && cached != null && hits !== cached) ||
      (misses != null && (cacheReadTokens == null || misses + cacheReadTokens !== inputTokens)))
    throw new AppError('INVALID_OUTPUT')
  return { text, usage: { inputTokens, outputTokens, totalTokens, cacheReadTokens } satisfies ModelUsage }
}

function completionProtocol(config: CompletionRoute, jsonMode: boolean): ModelProtocol {
  const endpoint = config.protocol === 'deepseek' ? 'https://api.deepseek.com/chat/completions'
    : config.protocol === 'zhipu' ? 'https://open.bigmodel.cn/api/paas/v4/chat/completions'
    : config.baseURL.replace(/\/+$/, '') + '/chat/completions'
  const field = config.protocol === 'openai' ? config.tokenField : 'max_tokens'
  return {
    endpoint,
    request(key, instruction, input, responseFormat) {
      return {
        headers: { authorization: 'Bearer ' + key },
        body: {
          model: config.model, stream: false, [field]: config.maxOutputTokens,
          ...(jsonMode && (responseFormat === 'knowledge' || responseFormat === 'json') &&
            { response_format: { type: 'json_object' } }),
          messages: [{ role: 'system', content: instruction }, { role: 'user', content: input }],
        },
      }
    },
    parse: input => parseCompletion(input, config),
  }
}

// Bound asynchronous host lookups too. A late key must never resume an expired request.
async function lookup<T>(signal: AbortSignal, read: () => T | Promise<T>) {
  signal.throwIfAborted()
  let cancel!: () => void
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(new AppError('ABORTED'))
    signal.addEventListener('abort', cancel, { once: true })
  })
  try { return await Promise.race([Promise.resolve().then(read), aborted]) }
  finally { signal.removeEventListener('abort', cancel) }
}

function bind(tenant: string, config: Route): GatewayProvider {
  const { id, name, model, rates, apps, apiKey, maxConcurrent, timeoutMs, protocol, maxOutputTokens } = config
  const jsonMode = config.knowledgeJsonMode ?? (protocol === 'deepseek')
  const adapter = protocol === 'anthropic' || protocol === 'gemini'
    ? nativeModelProtocol(config)
    : completionProtocol(config, jsonMode)
  const tokenField = config.protocol === 'openai' ? config.tokenField : undefined
  const hasCustomGeneration = maxOutputTokens !== DEFAULT_MAX_OUTPUT_TOKENS ||
    (tokenField !== undefined && tokenField !== DEFAULT_OPENAI_TOKEN_FIELD)
  // Preserve the exact legacy hash input for routes using default generation settings.
  const routeIdentity = createHash('sha256').update(JSON.stringify([
    tenant, protocol, new URL(adapter.endpoint).href, model, jsonMode, apps?.toSorted(), config.responseModels?.toSorted(),
    ...(hasCustomGeneration ? [[maxOutputTokens, tokenField]] : []),
  ])).digest('hex')
  let active = 0

  return withStudioDispatch({
    id, name, model, rates: Object.freeze(rates), protocol, ...(apps && { apps }),
    knowledgeBinding: app => apps && !apps.includes(app) ? null : routeIdentity,
    async execute(context, _run, markDispatched) {
      const { principal, app, instruction, input, signal: caller, checkAccess, responseFormat } = context
      if (principal.tenant !== tenant || (apps && !apps.includes(app))) throw new AppError('DENIED')
      if (caller.aborted) throw new AppError('ABORTED')
      if (active >= maxConcurrent) throw new AppError('TENANT_BUSY')
      const signal = AbortSignal.any([caller, AbortSignal.timeout(timeoutMs)])
      const verify = async () => {
        try { await lookup(signal, checkAccess) }
        catch { throw new AppError('DENIED') }
        signal.throwIfAborted()
      }
      const evidence: ProviderEvidence = {}
      active++
      try {
        let key: string | undefined
        try { key = typeof apiKey === 'string' ? apiKey : await lookup(signal, () => apiKey(signal)) }
        catch { throw new AppError('NOT_CONFIGURED') }
        const checkedKey = secret.safeParse(key)
        if (!checkedKey.success) throw new AppError('NOT_CONFIGURED')
        await verify()
        const { headers, body } = adapter.request(checkedKey.data, instruction, input, responseFormat)
        const request = {
          method: 'POST', redirect: 'error' as const, signal,
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
        signal.throwIfAborted()
        markDispatched()
        const response = await fetch(adapter.endpoint, request)
        // A response identifier is scoped to the verified upstream. Never persist
        // arbitrary response bodies, headers, or a reflected credential.
        const capture = (raw: unknown) => {
          const parsed = correlation.safeParse(raw)
          if (parsed.success && !parsed.data.includes(checkedKey.data)) evidence.providerRequestId = parsed.data
        }
        capture(response.headers.get('x-request-id') ?? response.headers.get('request-id'))
        if (response.status !== 200) {
          await response.body?.cancel().catch(() => {})
          throw new AppError(response.status === 429 ? 'MODEL_LIMIT' : 'MODEL_UNAVAILABLE')
        }
        const payload = await readResponse(response, 512 * 1024)
        const meta = z.object({ id: z.unknown().optional(), responseId: z.unknown().optional(),
          model: z.unknown().optional(), modelVersion: z.unknown().optional() }).safeParse(payload)
        if (meta.success) capture(protocol === 'gemini' ? meta.data.responseId : meta.data.id)
        const result = adapter.parse(payload)
        // Only the protocol parser can validate the resolved model and token counts.
        const resolved = meta.success && (protocol === 'gemini' ? meta.data.modelVersion : meta.data.model)
        if (typeof resolved === 'string') evidence.responseModel = resolved
        evidence.usage = result.usage
        // A final authorization check can itself depend on a failing database.
        // Preserve only metering evidence first. Never return text without rechecking.
        const observe = providerObserver(context)
        if (observe) await observe(evidence)
        await verify()
        return { ...evidence, ...result }
      } catch (error) {
        const failure = new AppError(signal.aborted ? 'ABORTED' : error instanceof AppError ? error.code : 'MODEL_UNAVAILABLE')
        recordProviderEvidence(failure, evidence)
        throw failure
      } finally { active-- }
    },
  })
}

/** Register these providers in the matching enterprise console at bootstrap and each restart. */
export function createModelGateway(input: ModelGatewayOptions) {
  const parsed = options.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const { tenant, routes } = parsed.data
  if (new Set(routes.map(item => item.id)).size !== routes.length) throw new AppError('INVALID_INPUT')
  const providers = Object.freeze(routes.map(item => bind(tenant, item)))
  return Object.freeze({ tenant, providers })
}
