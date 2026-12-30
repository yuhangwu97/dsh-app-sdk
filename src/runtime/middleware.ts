// Composable tool/model middleware for the host runtime.
//
// Middleware is an onion: `before` hooks run in order, `after` hooks run in
// reverse order, `onError` hooks unwind from the innermost middleware, and a
// `wrap(ctx, next)` middleware controls the next step explicitly. `wrapTool`
// wraps a BusinessTool's `invoke` only; authorization, approval policies and
// receipts stay owned by the existing tool/approval layers. `wrapModel` wraps a
// HostModel (`protocol: 'host'`, including the legacy `{ script: HostModel }`
// shape) for host-step middleware; API/native DSH models are not wrapped.
import { AppError, DshError } from '../contracts/errors.js'
import type {
  HostModel,
  HostStepRequest,
  HostStepResult,
  Model,
  ModelUsage,
} from '../contracts/model.js'
import type { Context, Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { parseHostModel } from './model.js'

type MaybePromise<T> = T | Promise<T>
type JsonRecord = Record<string, unknown>

export const MIDDLEWARE_MAX_RETRIES = 5
export const MIDDLEWARE_MAX_BACKOFF_MS = 5000
export const MIDDLEWARE_MAX_TIMEOUT_MS = 60_000
export const MIDDLEWARE_DEFAULT_TIMEOUT_MS = 15_000
export const MIDDLEWARE_MAX_CACHE_ENTRIES = 1000
export const MIDDLEWARE_DEFAULT_CACHE_TTL_MS = 30_000
export const MIDDLEWARE_MAX_CACHE_TTL_MS = 3_600_000

const SECRET_KEY = /(?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|session[-_]?id|signature)/i

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainObject(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function assertPlain(value: unknown, detail: string): void {
  if (!isPlainObject(value)) invalid(detail)
}

function boundedString(value: unknown, max: number, detail: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function checkKeys(value: object, allowed: readonly string[], detail: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(detail)
}

function cloneArgs(value: unknown): JsonRecord {
  if (!isPlainObject(value)) return value as JsonRecord
  try {
    return JSON.parse(JSON.stringify(value)) as JsonRecord
  } catch {
    return value
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    const source = value as JsonRecord
    const out: JsonRecord = {}
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) out[key] = canonical(source[key])
    }
    return out
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'function' || typeof value === 'symbol') return String(value)
  return value ?? null
}

function stableKey(value: unknown): string {
  return JSON.stringify(canonical(value))
}

function isRetryable(error: unknown): boolean {
  return error instanceof AppError && error.retryable === true && error.code !== 'ABORTED'
}

function errorCode(error: unknown): string {
  return error instanceof AppError ? error.code : 'UNKNOWN'
}

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new AppError('ABORTED')
  if (ms === 0) return
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new AppError('ABORTED'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function validateRetryable(value: unknown, detail: string): void {
  if (value !== undefined && typeof value !== 'function') invalid(detail)
}

function validateRetries(value: unknown, detail: string): number {
  const retries = value === undefined ? 2 : value
  if (!Number.isInteger(retries) || (retries as number) < 0 || (retries as number) > MIDDLEWARE_MAX_RETRIES)
    invalid(detail)
  return retries as number
}

function validateBackoff(value: unknown, detail: string): number {
  const backoffMs = value === undefined ? 50 : value
  if (
    !Number.isInteger(backoffMs) ||
    (backoffMs as number) < 0 ||
    (backoffMs as number) > MIDDLEWARE_MAX_BACKOFF_MS
  )
    invalid(detail)
  return backoffMs as number
}

function validateTimeoutMs(value: unknown, detail: string): number {
  const timeoutMs = value === undefined ? MIDDLEWARE_DEFAULT_TIMEOUT_MS : value
  if (
    !Number.isInteger(timeoutMs) ||
    (timeoutMs as number) < 1 ||
    (timeoutMs as number) > MIDDLEWARE_MAX_TIMEOUT_MS
  )
    invalid(detail)
  return timeoutMs as number
}

function validateCacheTtl(value: unknown, detail: string): number {
  const ttlMs = value === undefined ? MIDDLEWARE_DEFAULT_CACHE_TTL_MS : value
  if (!Number.isInteger(ttlMs) || (ttlMs as number) < 1 || (ttlMs as number) > MIDDLEWARE_MAX_CACHE_TTL_MS)
    invalid(detail)
  return ttlMs as number
}

function validateCacheEntries(value: unknown, detail: string): number {
  const maxEntries = value === undefined ? 100 : value
  if (!Number.isInteger(maxEntries) || (maxEntries as number) < 1 || (maxEntries as number) > MIDDLEWARE_MAX_CACHE_ENTRIES)
    invalid(detail)
  return maxEntries as number
}

function validateMiddleware(value: unknown, detail: string): void {
  if (!isPlainObject(value)) invalid(detail)
  checkKeys(value, ['name', 'before', 'after', 'onError', 'wrap'], detail)
  if (value.name !== undefined) boundedString(value.name, 64, detail)
  for (const hook of ['before', 'after', 'onError', 'wrap'])
    if (value[hook] !== undefined && typeof value[hook] !== 'function') invalid(detail)
  if (value.before === undefined && value.after === undefined && value.onError === undefined && value.wrap === undefined)
    invalid(detail)
}

function validateMiddlewareList<T>(value: unknown, detail: string): T[] {
  if (!Array.isArray(value) || value.length > 32) invalid(detail)
  for (const entry of value) validateMiddleware(entry, detail)
  return value as T[]
}

// ---------------------------------------------------------------------------
// Redaction (logs only; never alters the tool/model result)
// ---------------------------------------------------------------------------

function redactString(value: string, extra: readonly string[] = []): string {
  let text = value
  text = text.replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted]')
  text = text.replace(
    /(?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key)\s*[:=]\s*[^\s,;]+/gi,
    '[redacted]',
  )
  return text.length > 512 ? text.slice(0, 509) + '...' : text
}

function redactSensitive(
  value: unknown,
  extraFields: readonly string[] = [],
  depth = 0,
): unknown {
  if (depth > 8) return '[truncated]'
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      if (parsed !== null && typeof parsed === 'object')
        return JSON.stringify(redactSensitive(parsed, extraFields, depth + 1))
    } catch {
      // Plain text is redacted for bearer/secret assignments only.
    }
    return redactString(value, extraFields)
  }
  if (Array.isArray(value)) return value.map((entry) => redactSensitive(entry, extraFields, depth + 1))
  if (isPlainObject(value)) {
    const out: JsonRecord = {}
    for (const [key, entry] of Object.entries(value)) {
      if (SECRET_KEY.test(key) || extraFields.includes(key)) {
        out[key] = '[redacted]'
        continue
      }
      out[key] = redactSensitive(entry, extraFields, depth + 1)
    }
    return out
  }
  return value
}

/** Redact secret-looking object keys/strings for logs; never mutates the input. */
export function redactMiddlewareValue(
  value: unknown,
  extraFields: readonly string[] = [],
): unknown {
  return redactSensitive(value, extraFields)
}

// ---------------------------------------------------------------------------
// Tool middleware
// ---------------------------------------------------------------------------

export interface ToolMiddlewareContext {
  /** Wrapped tool name. */
  tool: string
  /** Clone of the invocation arguments; `before` hooks may edit this object. */
  args: JsonRecord
  principal?: Principal
  signal: AbortSignal
  idempotencyKey?: string
  readOnly: boolean
  /** Per-invocation scratch space shared by middleware in this chain. */
  metadata: JsonRecord
}

export type ToolNext = (ctx?: ToolMiddlewareContext) => Promise<string>

export interface ToolMiddleware {
  name?: string
  before?: (ctx: ToolMiddlewareContext) => MaybePromise<void>
  after?: (ctx: ToolMiddlewareContext, result: string) => MaybePromise<string | void>
  onError?: (ctx: ToolMiddlewareContext, error: unknown) => MaybePromise<string | void>
  wrap?: (ctx: ToolMiddlewareContext, next: ToolNext) => Promise<string>
}

export interface WrapToolOptions {
  middlewares: readonly ToolMiddleware[]
  /** Host-declared read-only classification; default write (no retry/cache). */
  readOnly?: boolean
  write?: boolean
  /** Optional business key exposed on the middleware context (never audited). */
  idempotencyKey?:
    | string
    | ((args: JsonRecord, context: Context) => MaybePromise<string | undefined>)
}

export interface RetryMiddlewareOptions {
  name?: string
  /** Total retries after the first attempt (0..5; default 2). */
  retries?: number
  /** Base delay in ms; exponential backoff (0..5000; default 50). */
  backoffMs?: number
  retryable?: (error: unknown, ctx: ToolMiddlewareContext) => MaybePromise<boolean>
  /** Opt-in retries for write-classified tools; default false. */
  retryWrites?: boolean
}

export interface CacheMiddlewareOptions {
  name?: string
  key?: (ctx: ToolMiddlewareContext) => MaybePromise<string>
  ttlMs?: number
  maxEntries?: number
  /** Opt-in caching for write-classified tools; default false. */
  allowWrites?: boolean
  clock?: () => number
}

export interface RedactMiddlewareOptions {
  name?: string
  /** Extra field names to redact in addition to the built-in secret-key pattern. */
  fields?: string[]
  log?: (entry: { tool: string; phase: 'args' | 'output' | 'error'; value: unknown }) => void | Promise<void>
}

export interface TimeoutMiddlewareOptions {
  name?: string
  timeoutMs?: number
}

export interface ToolMetricEvent {
  tool: string
  ok: boolean
  durationMs: number
  readOnly: boolean
  errorCode?: string
  attempts?: number
  cached?: boolean
  mock?: boolean
}

export interface MetricsMiddlewareOptions {
  name?: string
  sink?: (event: ToolMetricEvent) => void | Promise<void>
}

export interface ValidateMiddlewareOptions {
  name?: string
  input?: (args: JsonRecord, ctx: ToolMiddlewareContext) => MaybePromise<boolean | void>
  output?: (result: string, ctx: ToolMiddlewareContext) => MaybePromise<boolean | void>
}

export interface MockMiddlewareOptions {
  name?: string
  result: string | ((ctx: ToolMiddlewareContext) => MaybePromise<string>)
}

function middlewareWrap<T extends { before?: any; after?: any; onError?: any; wrap?: any }>(
  mw: T,
  ctx: any,
  next: (nextCtx?: any) => Promise<any>,
): Promise<any> {
  if (mw.wrap) return mw.wrap(ctx, next)
  return (async () => {
    let result: any
    try {
      if (mw.before) await mw.before(ctx)
      result = await next()
    } catch (error) {
      if (mw.onError) {
        const recovered = await mw.onError(ctx, error)
        if (typeof recovered === 'string') result = recovered
        else throw error
      } else throw error
    }
    if (mw.after) {
      const changed = await mw.after(ctx, result)
      if (changed !== undefined) {
        if (typeof changed !== 'string') throw new AppError('INVALID_OUTPUT', 'Middleware result must be a string')
        result = changed
      }
    }
    return result
  })()
}

async function runToolChain(
  middlewares: readonly ToolMiddleware[],
  index: number,
  ctx: ToolMiddlewareContext,
  core: (ctx: ToolMiddlewareContext) => Promise<string>,
): Promise<string> {
  if (index >= middlewares.length) return core(ctx)
  const mw = middlewares[index]
  return middlewareWrap(mw, ctx, (nextCtx: ToolMiddlewareContext = ctx) =>
    runToolChain(middlewares, index + 1, nextCtx, core),
  )
}

/** Retry a tool call on retryable errors. Writes are not retried unless `retryWrites`. */
export function retry(options: RetryMiddlewareOptions = {}): ToolMiddleware {
  assertPlain(options, 'Invalid retry middleware')
  checkKeys(options, ['name', 'retries', 'backoffMs', 'retryable', 'retryWrites'], 'Invalid retry middleware')
  const retries = validateRetries(options.retries, 'Invalid retry middleware')
  const backoffMs = validateBackoff(options.backoffMs, 'Invalid retry middleware')
  validateRetryable(options.retryable, 'Invalid retry middleware')
  if (options.retryWrites !== undefined && typeof options.retryWrites !== 'boolean')
    invalid('Invalid retry middleware')
  const retryWrites = options.retryWrites === true
  const name =
    options.name === undefined ? 'retry' : boundedString(options.name, 64, 'Invalid retry middleware')
  return {
    name,
    async wrap(ctx, next) {
      if (!ctx.readOnly && !retryWrites) return next()
      if (ctx.signal.aborted) throw new AppError('ABORTED')
      let attempt = 0
      while (true) {
        try {
          const result = await next()
          ctx.metadata.attempts = attempt + 1
          return result
        } catch (error) {
          if (ctx.signal.aborted) throw new AppError('ABORTED')
          if (attempt >= retries) throw error
          let can = false
          if (error instanceof AppError && error.retryable === true && error.code !== 'ABORTED') {
            if (options.retryable) {
              try {
                can = (await options.retryable(error, ctx)) === true
              } catch {
                can = false
              }
            } else can = true
          }
          if (!can) throw error
          attempt++
          await sleep(backoffMs * 2 ** (attempt - 1), ctx.signal)
          if (ctx.signal.aborted) throw new AppError('ABORTED')
        }
      }
    },
  }
}

/** In-memory result cache. Read-only tools only unless `allowWrites` is set. */
export function cache(options: CacheMiddlewareOptions = {}): ToolMiddleware {
  assertPlain(options, 'Invalid cache middleware')
  checkKeys(options, ['name', 'key', 'ttlMs', 'maxEntries', 'allowWrites', 'clock'], 'Invalid cache middleware')
  if (options.key !== undefined && typeof options.key !== 'function') invalid('Invalid cache middleware')
  if (options.allowWrites !== undefined && typeof options.allowWrites !== 'boolean')
    invalid('Invalid cache middleware')
  if (options.clock !== undefined && typeof options.clock !== 'function') invalid('Invalid cache middleware')
  const ttlMs = validateCacheTtl(options.ttlMs, 'Invalid cache middleware')
  const maxEntries = validateCacheEntries(options.maxEntries, 'Invalid cache middleware')
  const allowWrites = options.allowWrites === true
  const clock = options.clock ?? (() => Date.now())
  const name = options.name === undefined ? 'cache' : boundedString(options.name, 64, 'Invalid cache middleware')
  const entries = new Map<string, { result: string; expiresAt: number }>()
  return {
    name,
    async wrap(ctx, next) {
      if (!ctx.readOnly && !allowWrites) return next()
      const key = options.key
        ? await options.key(ctx)
        : ctx.tool + ':' + stableKey(ctx.args)
      if (typeof key !== 'string' || !key.trim() || key.length > 1024)
        invalid('Invalid cache key')
      const now = clock()
      const hit = entries.get(key)
      if (hit) {
        if (hit.expiresAt > now) {
          ctx.metadata.cached = true
          return hit.result
        }
        entries.delete(key)
      }
      const result = await next()
      entries.delete(key)
      entries.set(key, { result, expiresAt: clock() + ttlMs })
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value as string)
      ctx.metadata.cached = false
      return result
    },
  }
}

/** Log redacted arguments/output/errors. The returned tool result is never altered. */
export function redact(options: RedactMiddlewareOptions = {}): ToolMiddleware {
  assertPlain(options, 'Invalid redact middleware')
  checkKeys(options, ['name', 'fields', 'log'], 'Invalid redact middleware')
  if (options.log !== undefined && typeof options.log !== 'function') invalid('Invalid redact middleware')
  const fields = options.fields === undefined ? [] : options.fields
  if (!Array.isArray(fields) || fields.length > 32) invalid('Invalid redact middleware')
  for (const field of fields) boundedString(field, 64, 'Invalid redact middleware')
  const name = options.name === undefined ? 'redact' : boundedString(options.name, 64, 'Invalid redact middleware')
  const emit = (entry: { tool: string; phase: 'args' | 'output' | 'error'; value: unknown }) => {
    if (!options.log) return
    try {
      void Promise.resolve(options.log(entry)).catch(() => {})
    } catch {
      // Best-effort logging never changes the operation result.
    }
  }
  return {
    name,
    before(ctx) {
      emit({ tool: ctx.tool, phase: 'args', value: redactSensitive(ctx.args, fields) })
    },
    after(ctx, result) {
      emit({ tool: ctx.tool, phase: 'output', value: redactSensitive(result, fields) })
    },
    onError(ctx, error) {
      emit({
        tool: ctx.tool,
        phase: 'error',
        value: { code: errorCode(error) },
      })
    },
  }
}

/** Bound a tool/model call by a timeout; aborts the signal and rejects ABORTED. */
export function timeout(options: TimeoutMiddlewareOptions = {}): ToolMiddleware {
  assertPlain(options, 'Invalid timeout middleware')
  checkKeys(options, ['name', 'timeoutMs'], 'Invalid timeout middleware')
  const timeoutMs = validateTimeoutMs(options.timeoutMs, 'Invalid timeout middleware')
  const name = options.name === undefined ? 'timeout' : boundedString(options.name, 64, 'Invalid timeout middleware')
  return {
    name,
    async wrap(ctx, next) {
      if (ctx.signal.aborted) throw new AppError('ABORTED')
      const controller = new AbortController()
      const signal = AbortSignal.any([ctx.signal, controller.signal])
      let timer: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new AppError('ABORTED', 'Middleware timeout'))
        }, timeoutMs)
        onAbort = () => reject(new AppError('ABORTED'))
        ctx.signal.addEventListener('abort', onAbort, { once: true })
      })
      try {
        return await Promise.race([next({ ...ctx, signal }), expired])
      } finally {
        if (timer) clearTimeout(timer)
        if (onAbort) ctx.signal.removeEventListener('abort', onAbort)
      }
    },
  }
}

/** Emit bounded tool call metrics to an injectable sink; never args/output/secrets. */
export function metrics(options: MetricsMiddlewareOptions = {}): ToolMiddleware {
  assertPlain(options, 'Invalid metrics middleware')
  checkKeys(options, ['name', 'sink'], 'Invalid metrics middleware')
  if (options.sink !== undefined && typeof options.sink !== 'function') invalid('Invalid metrics middleware')
  const name = options.name === undefined ? 'metrics' : boundedString(options.name, 64, 'Invalid metrics middleware')
  const emit = (event: ToolMetricEvent) => {
    if (!options.sink) return
    try {
      void Promise.resolve(options.sink({ ...event })).catch(() => {})
    } catch {
      // Metrics are best-effort and never change the result.
    }
  }
  return {
    name,
    async wrap(ctx, next) {
      const started = performance.now()
      try {
        const result = await next()
        emit({
          tool: ctx.tool,
          ok: true,
          durationMs: Math.round((performance.now() - started) * 1000) / 1000,
          readOnly: ctx.readOnly,
          ...(typeof ctx.metadata.attempts === 'number' && { attempts: ctx.metadata.attempts }),
          ...(typeof ctx.metadata.cached === 'boolean' && { cached: ctx.metadata.cached }),
          ...(typeof ctx.metadata.mock === 'boolean' && { mock: ctx.metadata.mock }),
        })
        return result
      } catch (error) {
        emit({
          tool: ctx.tool,
          ok: false,
          durationMs: Math.round((performance.now() - started) * 1000) / 1000,
          readOnly: ctx.readOnly,
          errorCode: errorCode(error),
          ...(typeof ctx.metadata.attempts === 'number' && { attempts: ctx.metadata.attempts }),
        })
        throw error
      }
    },
  }
}

/** Validate tool input/output with host callbacks; false/throw fails closed. */
export function validate(options: ValidateMiddlewareOptions = {}): ToolMiddleware {
  assertPlain(options, 'Invalid validate middleware')
  checkKeys(options, ['name', 'input', 'output'], 'Invalid validate middleware')
  if (options.input !== undefined && typeof options.input !== 'function') invalid('Invalid validate middleware')
  if (options.output !== undefined && typeof options.output !== 'function') invalid('Invalid validate middleware')
  const name = options.name === undefined ? 'validate' : boundedString(options.name, 64, 'Invalid validate middleware')
  return {
    name,
    async before(ctx) {
      if (!options.input) return
      let valid = false
      try {
        valid = (await options.input(ctx.args, ctx)) !== false
      } catch {
        valid = false
      }
      if (!valid) throw new AppError('INVALID_INPUT', 'Middleware input validation failed')
    },
    async after(ctx, result) {
      if (!options.output) return
      let valid = false
      try {
        valid = (await options.output(result, ctx)) !== false
      } catch {
        valid = false
      }
      if (!valid) throw new AppError('INVALID_OUTPUT', 'Middleware output validation failed')
    },
  }
}

/** Override the tool/model result (tests). Does not call the next layer. */
export function mock(resultOrOptions: string | ((ctx: ToolMiddlewareContext) => MaybePromise<string>) | MockMiddlewareOptions): ToolMiddleware {
  let result: string | ((ctx: ToolMiddlewareContext) => MaybePromise<string>)
  let name = 'mock'
  if (typeof resultOrOptions === 'string' || typeof resultOrOptions === 'function') {
    result = resultOrOptions
  } else {
    if (!isPlainObject(resultOrOptions)) invalid('Invalid mock middleware')
    checkKeys(resultOrOptions, ['name', 'result'], 'Invalid mock middleware')
    if (typeof resultOrOptions.result !== 'string' && typeof resultOrOptions.result !== 'function')
      invalid('Invalid mock middleware')
    result = resultOrOptions.result as string | ((ctx: ToolMiddlewareContext) => MaybePromise<string>)
    if (resultOrOptions.name !== undefined)
      name = boundedString(resultOrOptions.name, 64, 'Invalid mock middleware')
  }
  return {
    name,
    async wrap(ctx, next) {
      ctx.metadata.mock = true
      const value = typeof result === 'function' ? await result(ctx) : result
      if (typeof value !== 'string') throw new AppError('INVALID_OUTPUT', 'Mock result must be a string')
      return value
    },
  }
}

function validateWrapToolOptions(value: unknown): { middlewares: ToolMiddleware[]; readOnly: boolean; idempotencyKey: WrapToolOptions['idempotencyKey'] } {
  if (!isPlainObject(value)) invalid('Invalid tool middleware options')
  checkKeys(value, ['middlewares', 'readOnly', 'write', 'idempotencyKey'], 'Invalid tool middleware options')
  const middlewares = validateMiddlewareList<ToolMiddleware>(value.middlewares, 'Invalid tool middleware')
  if (value.readOnly !== undefined && typeof value.readOnly !== 'boolean') invalid('Invalid tool middleware options')
  if (value.write !== undefined && typeof value.write !== 'boolean') invalid('Invalid tool middleware options')
  if (value.readOnly === true && value.write === true) invalid('Invalid tool middleware options')
  if (value.idempotencyKey !== undefined && typeof value.idempotencyKey !== 'string' && typeof value.idempotencyKey !== 'function')
    invalid('Invalid tool middleware options')
  return {
    middlewares,
    readOnly: value.write === true ? false : value.readOnly === true,
    idempotencyKey: value.idempotencyKey as WrapToolOptions['idempotencyKey'],
  }
}

/**
 * Wrap a BusinessTool's invoke with composed middleware.
 *
 * Accepts `wrapTool(tool, mw1, mw2)` or `wrapTool(tool, { middlewares })`.
 * Defaults treat the tool as write-classified: retry/cache middleware are
 * inactive for it unless the tool is marked `readOnly: true` (or middleware opts
 * into writes). The original tool's `name`, `description`, `parameters`,
 * `requiresApproval`, authorize checks and internal approval/receipt flow are
 * unchanged; middleware runs around `invoke`.
 */
export function wrapTool(
  tool: BusinessTool,
  ...inputs: (ToolMiddleware | readonly ToolMiddleware[] | WrapToolOptions)[]
): BusinessTool {
  if (
    !isPlainObject(tool) ||
    typeof tool.name !== 'string' ||
    !tool.name.trim() ||
    typeof tool.description !== 'string' ||
    !isPlainObject(tool.parameters) ||
    typeof tool.invoke !== 'function'
  )
    invalid('Invalid tool')
  let options: { middlewares: ToolMiddleware[]; readOnly: boolean; idempotencyKey: WrapToolOptions['idempotencyKey'] }
  const first = inputs[0]
  if (isPlainObject(first) && 'middlewares' in first) {
    if (inputs.length !== 1) invalid('Invalid tool middleware options')
    options = validateWrapToolOptions(first)
  } else {
    const middlewares = inputs.flatMap((entry) =>
      Array.isArray(entry) ? [...entry] : [entry as ToolMiddleware],
    )
    options = validateWrapToolOptions({ middlewares })
  }
  if (tool.requiresApproval === true && options.readOnly)
    invalid('Approval-gated tools must be write-classified')
  const middlewares = options.middlewares
  const readOnly = options.readOnly
  const keyOption = options.idempotencyKey
  const invoke: BusinessTool['invoke'] = async (input, context) => {
    if (context.signal?.aborted) throw new AppError('ABORTED')
    const args = cloneArgs(input)
    let idempotencyKey: string | undefined
    if (typeof keyOption === 'string') idempotencyKey = keyOption
    else if (keyOption) {
      try {
        idempotencyKey = await keyOption(isPlainObject(args) ? args : {}, context)
      } catch {
        idempotencyKey = undefined
      }
    } else if (isPlainObject(args) && typeof args.idempotencyKey === 'string') {
      idempotencyKey = args.idempotencyKey
    }
    if (idempotencyKey !== undefined) boundedString(idempotencyKey, 256, 'Invalid idempotency key')
    const ctx: ToolMiddlewareContext = {
      tool: tool.name,
      args,
      ...(context.principal !== undefined && { principal: context.principal }),
      signal: context.signal,
      ...(idempotencyKey !== undefined && { idempotencyKey }),
      readOnly,
      metadata: {},
    }
    const result = await runToolChain(middlewares, 0, ctx, async (current) => {
      if (current.signal.aborted) throw new AppError('ABORTED')
      return tool.invoke(current.args, {
        ...context,
        signal: current.signal,
        ...(current.principal !== undefined && { principal: current.principal }),
      })
    })
    if (typeof result !== 'string') throw new AppError('INVALID_OUTPUT', 'Tool middleware result must be a string')
    return result
  }
  return { ...tool, invoke }
}

// ---------------------------------------------------------------------------
// Model middleware (HostModel)
// ---------------------------------------------------------------------------

export interface ModelMiddlewareContext {
  /** Selected host model name. */
  model: string
  request: HostStepRequest
  principal?: Principal
  /** Per-step scratch space shared by middleware in this chain. */
  metadata: JsonRecord
}

export type ModelNext = (ctx?: ModelMiddlewareContext, model?: HostModel) => Promise<HostStepResult>

export interface ModelMiddleware {
  name?: string
  before?: (ctx: ModelMiddlewareContext) => MaybePromise<void>
  after?: (ctx: ModelMiddlewareContext, result: HostStepResult) => MaybePromise<HostStepResult | void>
  onError?: (ctx: ModelMiddlewareContext, error: unknown) => MaybePromise<HostStepResult | void>
  wrap?: (ctx: ModelMiddlewareContext, next: ModelNext) => Promise<HostStepResult>
}

export interface WrapModelOptions {
  middlewares: readonly ModelMiddleware[]
  principal?: Principal
}

export interface FallbackMiddlewareOptions {
  name?: string
  retryable?: (error: unknown, ctx: ModelMiddlewareContext) => MaybePromise<boolean>
}

export interface ModelRoutingOptions {
  name?: string
}

export interface ModelRetryMiddlewareOptions {
  name?: string
  retries?: number
  backoffMs?: number
  retryable?: (error: unknown, ctx: ModelMiddlewareContext) => MaybePromise<boolean>
}

export interface ModelCacheMiddlewareOptions {
  name?: string
  key?: (ctx: ModelMiddlewareContext) => MaybePromise<string>
  ttlMs?: number
  maxEntries?: number
  clock?: () => number
}

export interface JsonRepairMiddlewareOptions {
  name?: string
  /** Try extracting a JSON object/array from surrounding text; default only code fences. */
  extract?: boolean
  /** Require the final text to be valid JSON (after optional repair). */
  strict?: boolean
}

export interface ModelMetricEvent {
  model: string
  ok: boolean
  durationMs: number
  errorCode?: string
  usage?: ModelUsage
  attempts?: number
  cached?: boolean
}

export interface ModelMetricsMiddlewareOptions {
  name?: string
  sink?: (event: ModelMetricEvent) => void | Promise<void>
}

function modelStepResult(value: unknown): HostStepResult {
  if (!isPlainObject(value)) throw new AppError('INVALID_OUTPUT', 'Model middleware result is invalid')
  if (typeof value.text === 'string') {
    if ('tool' in value || 'args' in value || 'toolCalls' in value)
      throw new AppError('INVALID_OUTPUT', 'Model middleware result is invalid')
    return value as HostStepResult
  }
  if ('toolCalls' in value) {
    if ('tool' in value || 'args' in value || !Array.isArray(value.toolCalls) || value.toolCalls.length === 0)
      throw new AppError('INVALID_OUTPUT', 'Model middleware result is invalid')
    for (const call of value.toolCalls) {
      if (!isPlainObject(call) || typeof call.tool !== 'string' || !call.tool.trim() || !isPlainObject(call.args))
        throw new AppError('INVALID_OUTPUT', 'Model middleware result is invalid')
    }
    return value as HostStepResult
  }
  if (typeof value.tool !== 'string' || !value.tool.trim() || !isPlainObject(value.args))
    throw new AppError('INVALID_OUTPUT', 'Model middleware result is invalid')
  return value as HostStepResult
}

async function runModelChain(
  middlewares: readonly ModelMiddleware[],
  index: number,
  ctx: ModelMiddlewareContext,
  active: HostModel,
  core: (ctx: ModelMiddlewareContext, model: HostModel) => Promise<HostStepResult>,
): Promise<HostStepResult> {
  if (index >= middlewares.length) return core(ctx, active)
  const mw = middlewares[index]
  const next: ModelNext = (nextCtx = ctx, nextModel = active) =>
    runModelChain(middlewares, index + 1, nextCtx, nextModel, core)
  if (mw.wrap) return mw.wrap(ctx, next)
  return (async () => {
    let result: HostStepResult
    try {
      if (mw.before) await mw.before(ctx)
      result = await next()
    } catch (error) {
      if (mw.onError) {
        const recovered = await mw.onError(ctx, error)
        if (recovered !== undefined) result = modelStepResult(recovered)
        else throw error
      } else throw error
    }
    if (mw.after) {
      const changed = await mw.after(ctx, result)
      if (changed !== undefined) result = modelStepResult(changed)
    }
    return result
  })()
}

function parseHostModels(value: unknown, detail: string): HostModel[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) invalid(detail)
  const models: HostModel[] = []
  for (const entry of value) {
    let host: HostModel | undefined
    try {
      host = parseHostModel(entry)
    } catch {
      invalid(detail)
    }
    if (!host) invalid(detail)
    models.push(host)
  }
  return models
}

function modelRetryable(error: unknown, predicate?: (error: unknown, ctx: ModelMiddlewareContext) => MaybePromise<boolean>, ctx?: ModelMiddlewareContext): MaybePromise<boolean> {
  if (!(error instanceof AppError) || error.retryable !== true || error.code === 'ABORTED') return false
  if (!predicate) return true
  try {
    return Promise.resolve(predicate(error, ctx!)).then((value) => value === true, () => false)
  } catch {
    return false
  }
}

function modelRequestKey(request: HostStepRequest): string {
  return stableKey({
    input: request.input,
    tools: request.tools,
    results: request.results,
    ...(request.maxTokens !== undefined && { maxTokens: request.maxTokens }),
  })
}

/** Fallback to the next host model on retryable model errors (never on abort/tool failure). */
export function fallback(
  modelsInput: readonly Model[],
  options: FallbackMiddlewareOptions = {},
): ModelMiddleware {
  assertPlain(options, 'Invalid fallback middleware')
  checkKeys(options, ['name', 'retryable'], 'Invalid fallback middleware')
  if (options.retryable !== undefined && typeof options.retryable !== 'function')
    invalid('Invalid fallback middleware')
  const models = parseHostModels(modelsInput, 'Invalid fallback middleware')
  const name = options.name === undefined ? 'fallback' : boundedString(options.name, 64, 'Invalid fallback middleware')
  return {
    name,
    async wrap(ctx, next) {
      if (ctx.request.signal.aborted) throw new AppError('ABORTED')
      try {
        return await next()
      } catch (error) {
        if (ctx.request.signal.aborted) throw new AppError('ABORTED')
        let can = false
        try {
          can = (await modelRetryable(error, options.retryable, ctx)) === true
        } catch {
          can = false
        }
        if (!can) throw error
        let last = error
        for (const model of models) {
          if (ctx.request.signal.aborted) throw new AppError('ABORTED')
          try {
            const result = await next({ ...ctx, model: model.name }, model)
            ctx.metadata.fallbackUsed = true
            return modelStepResult(result)
          } catch (nextError) {
            last = nextError
            if (ctx.request.signal.aborted) throw new AppError('ABORTED')
            let nextCan = false
            try {
              nextCan = (await modelRetryable(nextError, options.retryable, ctx)) === true
            } catch {
              nextCan = false
            }
            if (!nextCan) throw nextError
          }
        }
        throw last
      }
    },
  }
}

/** Route each host step to one model chosen by a host callback (cost/latency/tag). */
export function routing(
  modelsInput: readonly Model[],
  choose: (ctx: ModelMiddlewareContext) => MaybePromise<string | number | HostModel>,
  options: ModelRoutingOptions = {},
): ModelMiddleware {
  assertPlain(options, 'Invalid routing middleware')
  checkKeys(options, ['name'], 'Invalid routing middleware')
  if (typeof choose !== 'function') invalid('Invalid routing middleware')
  const models = parseHostModels(modelsInput, 'Invalid routing middleware')
  const name = options.name === undefined ? 'routing' : boundedString(options.name, 64, 'Invalid routing middleware')
  return {
    name,
    async wrap(ctx, next) {
      let selected: HostModel | undefined
      try {
        const choice = await choose(ctx)
        if (typeof choice === 'string') selected = models.find((model) => model.name === choice)
        else if (typeof choice === 'number' && Number.isInteger(choice))
          selected = models[choice]
        else if (choice !== null && typeof choice === 'object')
          selected = parseHostModel(choice) ?? undefined
      } catch {
        selected = undefined
      }
      if (!selected) throw new AppError('INVALID_INPUT', 'Invalid model route')
      ctx.metadata.model = selected.name
      return modelStepResult(await next({ ...ctx, model: selected.name }, selected))
    },
  }
}

/** Retry a host model step on retryable model errors; tool execution is never retried here. */
export function retryModel(options: ModelRetryMiddlewareOptions = {}): ModelMiddleware {
  assertPlain(options, 'Invalid model retry middleware')
  checkKeys(options, ['name', 'retries', 'backoffMs', 'retryable'], 'Invalid model retry middleware')
  const retries = validateRetries(options.retries, 'Invalid model retry middleware')
  const backoffMs = validateBackoff(options.backoffMs, 'Invalid model retry middleware')
  validateRetryable(options.retryable, 'Invalid model retry middleware')
  const name = options.name === undefined ? 'retry' : boundedString(options.name, 64, 'Invalid model retry middleware')
  return {
    name,
    async wrap(ctx, next) {
      if (ctx.request.signal.aborted) throw new AppError('ABORTED')
      let attempt = 0
      while (true) {
        try {
          const result = await next()
          ctx.metadata.attempts = attempt + 1
          return result
        } catch (error) {
          if (ctx.request.signal.aborted) throw new AppError('ABORTED')
          if (attempt >= retries) throw error
          let can = false
          try {
            can = (await modelRetryable(error, options.retryable, ctx)) === true
          } catch {
            can = false
          }
          if (!can) throw error
          attempt++
          await sleep(backoffMs * 2 ** (attempt - 1), ctx.request.signal)
          if (ctx.request.signal.aborted) throw new AppError('ABORTED')
        }
      }
    },
  }
}

/** In-memory host-model response cache; opt-in middleware, deterministic requests only. */
export function cacheModel(options: ModelCacheMiddlewareOptions = {}): ModelMiddleware {
  assertPlain(options, 'Invalid model cache middleware')
  checkKeys(options, ['name', 'key', 'ttlMs', 'maxEntries', 'clock'], 'Invalid model cache middleware')
  if (options.key !== undefined && typeof options.key !== 'function') invalid('Invalid model cache middleware')
  if (options.clock !== undefined && typeof options.clock !== 'function') invalid('Invalid model cache middleware')
  const ttlMs = validateCacheTtl(options.ttlMs, 'Invalid model cache middleware')
  const maxEntries = validateCacheEntries(options.maxEntries, 'Invalid model cache middleware')
  const clock = options.clock ?? (() => Date.now())
  const name = options.name === undefined ? 'cache' : boundedString(options.name, 64, 'Invalid model cache middleware')
  const entries = new Map<string, { result: HostStepResult; expiresAt: number }>()
  return {
    name,
    async wrap(ctx, next) {
      if (ctx.request.signal.aborted) throw new AppError('ABORTED')
      const key = options.key ? await options.key(ctx) : ctx.model + ':' + modelRequestKey(ctx.request)
      if (typeof key !== 'string' || !key.trim() || key.length > 4096) invalid('Invalid model cache key')
      const now = clock()
      const hit = entries.get(key)
      if (hit) {
        if (hit.expiresAt > now) {
          ctx.metadata.cached = true
          return JSON.parse(JSON.stringify(hit.result)) as HostStepResult
        }
        entries.delete(key)
      }
      const result = modelStepResult(await next())
      entries.delete(key)
      entries.set(key, { result: JSON.parse(JSON.stringify(result)) as HostStepResult, expiresAt: clock() + ttlMs })
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value as string)
      ctx.metadata.cached = false
      return result
    },
  }
}

function repairText(text: string, extract: boolean): string | undefined {
  const fence = /^\s*```(?:json)?\s*\n?([\s\S]*?)\n?\s*```\s*$/i.exec(text)
  if (fence) return fence[1]
  if (!extract) return undefined
  const start = text.search(/[{[]/)
  if (start === -1) return undefined
  const open = text[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return undefined
}

/** Repair fenced/extracted JSON in a text result (opt-in; invalid repaired JSON fails closed). */
export function repairJson(options: JsonRepairMiddlewareOptions = {}): ModelMiddleware {
  assertPlain(options, 'Invalid JSON repair middleware')
  checkKeys(options, ['name', 'extract', 'strict'], 'Invalid JSON repair middleware')
  if (options.extract !== undefined && typeof options.extract !== 'boolean')
    invalid('Invalid JSON repair middleware')
  if (options.strict !== undefined && typeof options.strict !== 'boolean')
    invalid('Invalid JSON repair middleware')
  const extract = options.extract === true
  const strict = options.strict === true
  const name = options.name === undefined ? 'json-repair' : boundedString(options.name, 64, 'Invalid JSON repair middleware')
  return {
    name,
    async after(ctx, result) {
      if (!('text' in result) || typeof result.text !== 'string') return
      const original = result.text
      let candidate = repairText(original, extract)
      if (candidate === undefined) {
        if (!strict) return
        try {
          JSON.parse(original)
          return
        } catch {
          throw new AppError('INVALID_OUTPUT', 'Model response is not valid JSON')
        }
      }
      candidate = candidate.trim()
      try {
        JSON.parse(candidate)
      } catch {
        throw new AppError('INVALID_OUTPUT', 'Model response is not valid JSON')
      }
      return { ...result, text: candidate }
    },
  }
}

/** Emit bounded model call metrics (no prompts/results/secrets) to an injectable sink. */
export function metricsModel(options: ModelMetricsMiddlewareOptions = {}): ModelMiddleware {
  assertPlain(options, 'Invalid model metrics middleware')
  checkKeys(options, ['name', 'sink'], 'Invalid model metrics middleware')
  if (options.sink !== undefined && typeof options.sink !== 'function')
    invalid('Invalid model metrics middleware')
  const name = options.name === undefined ? 'metrics' : boundedString(options.name, 64, 'Invalid model metrics middleware')
  const emit = (event: ModelMetricEvent) => {
    if (!options.sink) return
    try {
      void Promise.resolve(options.sink({ ...event })).catch(() => {})
    } catch {
      // Metrics are best-effort and never change the result.
    }
  }
  return {
    name,
    async wrap(ctx, next) {
      const started = performance.now()
      try {
        const result = await next()
        emit({
          model: ctx.model,
          ok: true,
          durationMs: Math.round((performance.now() - started) * 1000) / 1000,
          ...(result.usage !== undefined && result.usage !== null && { usage: { ...result.usage } }),
          ...(typeof ctx.metadata.attempts === 'number' && { attempts: ctx.metadata.attempts }),
          ...(typeof ctx.metadata.cached === 'boolean' && { cached: ctx.metadata.cached }),
        })
        return result
      } catch (error) {
        emit({
          model: ctx.model,
          ok: false,
          durationMs: Math.round((performance.now() - started) * 1000) / 1000,
          errorCode: errorCode(error),
          ...(typeof ctx.metadata.attempts === 'number' && { attempts: ctx.metadata.attempts }),
        })
        throw error
      }
    },
  }
}

/** Bound a host model step by a timeout; aborts the request signal and rejects ABORTED. */
export function timeoutModel(options: TimeoutMiddlewareOptions = {}): ModelMiddleware {
  assertPlain(options, 'Invalid model timeout middleware')
  checkKeys(options, ['name', 'timeoutMs'], 'Invalid model timeout middleware')
  const timeoutMs = validateTimeoutMs(options.timeoutMs, 'Invalid model timeout middleware')
  const name = options.name === undefined ? 'timeout' : boundedString(options.name, 64, 'Invalid model timeout middleware')
  return {
    name,
    async wrap(ctx, next) {
      if (ctx.request.signal.aborted) throw new AppError('ABORTED')
      const controller = new AbortController()
      const signal = AbortSignal.any([ctx.request.signal, controller.signal])
      let timer: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new AppError('ABORTED', 'Middleware timeout'))
        }, timeoutMs)
        onAbort = () => reject(new AppError('ABORTED'))
        ctx.request.signal.addEventListener('abort', onAbort, { once: true })
      })
      try {
        return modelStepResult(
          await Promise.race([next({ ...ctx, request: { ...ctx.request, signal } }), expired]),
        )
      } finally {
        if (timer) clearTimeout(timer)
        if (onAbort) ctx.request.signal.removeEventListener('abort', onAbort)
      }
    },
  }
}

function validateWrapModelOptions(value: unknown): { middlewares: ModelMiddleware[]; principal?: Principal } {
  if (!isPlainObject(value)) invalid('Invalid model middleware options')
  checkKeys(value, ['middlewares', 'principal'], 'Invalid model middleware options')
  const middlewares = validateMiddlewareList<ModelMiddleware>(value.middlewares, 'Invalid model middleware')
  let principal: Principal | undefined
  if (value.principal !== undefined) {
    if (!isPlainObject(value.principal)) invalid('Invalid model middleware options')
    const tenant = value.principal.tenant
    const user = value.principal.user
    if (
      typeof tenant !== 'string' ||
      !tenant.trim() ||
      tenant.length > 256 ||
      typeof user !== 'string' ||
      !user.trim() ||
      user.length > 256
    )
      invalid('Invalid model middleware options')
    principal = { tenant, user }
  }
  return { middlewares, ...(principal && { principal }) }
}

/**
 * Wrap a HostModel (`protocol: 'host'`; the legacy `{ script: HostModel }` wrapper
 * is unwrapped too) with composed model middleware. API/native DSH models are not
 * wrapped and fail closed with INVALID_INPUT. Middleware runs before/after each
 * host step and preserves the step result/usage; tool execution and approvals are
 * not touched.
 */
export function wrapModel(
  model: Model,
  ...inputs: (ModelMiddleware | readonly ModelMiddleware[] | WrapModelOptions)[]
): HostModel {
  let base: HostModel | undefined
  try {
    base = parseHostModel(model)
  } catch {
    base = undefined
  }
  if (!base) invalid('Model middleware requires a HostModel (protocol host)')
  let options: { middlewares: ModelMiddleware[]; principal?: Principal }
  const first = inputs[0]
  if (isPlainObject(first) && 'middlewares' in first) {
    if (inputs.length !== 1) invalid('Invalid model middleware options')
    options = validateWrapModelOptions(first)
  } else {
    const middlewares = inputs.flatMap((entry) =>
      Array.isArray(entry) ? [...entry] : [entry as ModelMiddleware],
    )
    options = validateWrapModelOptions({ middlewares })
  }
  const middlewares = options.middlewares
  const principal = options.principal
  return {
    protocol: 'host',
    name: base.name,
    async step(request) {
      if (request.signal?.aborted) throw new AppError('ABORTED')
      const ctx: ModelMiddlewareContext = {
        model: base.name,
        request,
        ...(principal && { principal }),
        metadata: {},
      }
      const result = await runModelChain(middlewares, 0, ctx, base, async (current, active) => {
        if (current.request.signal.aborted) throw new AppError('ABORTED')
        return active.step(current.request)
      })
      return modelStepResult(result)
    },
  }
}

export type { BusinessTool, HostModel, HostStepRequest, HostStepResult, Model, ModelUsage }
