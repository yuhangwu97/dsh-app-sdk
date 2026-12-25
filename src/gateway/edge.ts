/**
 * Web Fetch API edge/serverless adapter (P1).
 *
 * `createEdgeHandler(options)` returns `(request: Request) => Promise<Response>`
 * for Cloudflare Workers, Vercel Edge, Deno, Bun and Next.js route handlers.
 * It is self-contained and edge-safe: only browser/Web globals are used
 * (Request/Response/ReadableStream/TextEncoder/AbortController/timers/URL).
 * No Node-only imports or globals are used.
 */
import {
  AppError,
  DSH_ERROR_DEFAULTS,
  isDshErrorCode,
  type DshErrorCode,
} from '../contracts/errors.js'
import type { ModelUsage } from '../contracts/model.js'
import type { Principal } from '../contracts/principal.js'

export type EdgePath = '/v1/app' | '/v1/ask' | '/v1/chat' | '/v1/run'
const EDGE_PATHS = new Set<string>(['/v1/app', '/v1/ask', '/v1/chat', '/v1/run'])

export interface EdgeAgent {
  run(input: string, who?: Principal, signal?: AbortSignal): Promise<EdgeResult>
  stream?(input: string, options?: { who?: Principal; signal?: AbortSignal }): AsyncIterable<EdgeEvent>
}

export interface EdgeApp {
  run(session: string, input: string, options?: { signal?: AbortSignal; query?: string; thread?: string }): Promise<EdgeResult>
  stream?(session: string, input: string, options?: { signal?: AbortSignal; query?: string; thread?: string }): AsyncIterable<EdgeEvent>
}

export type EdgeResult = string | {
  text?: string
  answer?: string
  citations?: readonly { id: string; revision: string }[]
  receipts?: readonly string[]
  executedTools?: readonly string[]
  modelCalls?: number
  usage?: ModelUsage | null
  status?: string
  runId?: string
  approval?: unknown
  thread?: string
  cards?: unknown
  [key: string]: unknown
}

export interface EdgeEvent {
  type: string
  [key: string]: unknown
}

export interface EdgeRunContext {
  path: EdgePath
  principal: Principal
  /** Alias of `principal`. */
  who: Principal
  signal: AbortSignal
  request: Request
  query?: string
  question?: string
  thread?: string
  session?: string
}

export type EdgeRun = (
  input: string,
  context: EdgeRunContext,
) => EdgeResult | Promise<EdgeResult>

export type EdgeCustomHandler = (
  request: Request,
  context: { path: EdgePath; principal: Principal; signal: AbortSignal },
) => Response | EdgeResult | Promise<Response | EdgeResult>

export type EdgeAuthenticate = (
  request: Request,
) => Principal | null | undefined | false | Promise<Principal | null | undefined | false>

export interface EdgeCorsOptions {
  origin?: string
  allowOrigin?: string
  credentials?: boolean
}

export interface EdgeHandlerOptions {
  app?: EdgeApp
  run?: EdgeRun
  agent?: EdgeAgent
  handler?: EdgeCustomHandler
  apiKey?: string
  authenticate?: EdgeAuthenticate
  tenant?: string
  allowAnonymous?: boolean
  maxBodyBytes?: number
  maxInputChars?: number
  timeoutMs?: number
  heartbeatMs?: number
  cors?: boolean | string | EdgeCorsOptions
  session?: string | ((request: Request, principal: Principal) => string)
}

export type EdgeFetchHandler = (request: Request) => Promise<Response>

interface ResolvedOptions {
  app?: EdgeApp
  run?: EdgeRun
  agent?: EdgeAgent
  handler?: EdgeCustomHandler
  apiKey?: string
  authenticate?: EdgeAuthenticate
  tenant?: string
  allowAnonymous: boolean
  maxBodyBytes: number
  maxInputChars: number
  timeoutMs: number
  heartbeatMs: number
  cors?: { origin: string; credentials: boolean }
  session?: string | ((request: Request, principal: Principal) => string)
}

const DEFAULT_MAX_BODY = 64 * 1024
const DEFAULT_MAX_INPUT = 64 * 1024
const DEFAULT_TIMEOUT = 60_000
const DEFAULT_HEARTBEAT = 15_000

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function text(value: unknown, detail: string, max = 64 * 1024): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) invalid(detail)
  return value
}

function optionalText(value: unknown, detail: string, max = 64 * 1024): string | undefined {
  if (value === undefined) return undefined
  return text(value, detail, max)
}

function positiveInt(value: unknown, detail: string, fallback: number, max = 10_000_000): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) invalid(detail)
  return value
}

function nonNegativeInt(value: unknown, detail: string, fallback: number, max = 10_000_000): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) invalid(detail)
  return value
}

function resolveCors(raw: unknown): ResolvedOptions['cors'] {
  if (raw === undefined || raw === false) return undefined
  if (raw === true) return { origin: '*', credentials: false }
  if (typeof raw === 'string') {
    const origin = text(raw, 'Invalid edge CORS origin', 512)
    return { origin, credentials: origin !== '*' }
  }
  if (!isObject(raw)) invalid('Invalid edge CORS options')
  for (const key of Object.keys(raw)) {
    if (!['origin', 'allowOrigin', 'credentials'].includes(key)) invalid('Invalid edge CORS options')
  }
  const origin = text(raw.origin ?? raw.allowOrigin ?? '*', 'Invalid edge CORS origin', 512)
  if (raw.credentials !== undefined && typeof raw.credentials !== 'boolean') invalid('Invalid edge CORS credentials')
  return { origin, credentials: raw.credentials === true }
}

function resolveOptions(raw: unknown): ResolvedOptions {
  if (raw === undefined || raw === null) raw = {}
  if (!isObject(raw)) invalid('Invalid edge handler options')
  const allowed = new Set([
    'app', 'run', 'agent', 'handler', 'apiKey', 'authenticate', 'tenant', 'allowAnonymous',
    'maxBodyBytes', 'maxInputChars', 'timeoutMs', 'heartbeatMs', 'cors', 'session',
  ])
  for (const key of Object.keys(raw)) if (!allowed.has(key)) invalid('Invalid edge handler options')
  const options = raw as EdgeHandlerOptions
  const app = options.app
  if (app !== undefined && (!app || typeof app !== 'object' || typeof app.run !== 'function')) invalid('Invalid edge app')
  const agent = options.agent
  if (agent !== undefined && (!agent || typeof agent !== 'object' || typeof agent.run !== 'function')) invalid('Invalid edge agent')
  if (options.run !== undefined && typeof options.run !== 'function') invalid('Invalid edge run')
  if (options.handler !== undefined && typeof options.handler !== 'function') invalid('Invalid edge handler')
  if (app === undefined && agent === undefined && options.run === undefined && options.handler === undefined)
    throw new AppError('NOT_CONFIGURED', 'Edge handler requires app, run, agent or handler')
  const apiKey = options.apiKey === undefined ? undefined : text(options.apiKey, 'Invalid edge apiKey', 4096)
  if (options.authenticate !== undefined && typeof options.authenticate !== 'function') invalid('Invalid edge authenticate')
  const tenant = options.tenant === undefined ? undefined : text(options.tenant, 'Invalid edge tenant', 256)
  if (options.allowAnonymous !== undefined && typeof options.allowAnonymous !== 'boolean') invalid('Invalid edge allowAnonymous')
  const allowAnonymous = options.allowAnonymous === true
  // A createApp instance carries its own session authenticate; let it own that boundary when no edge auth is configured.
  if (apiKey === undefined && options.authenticate === undefined && !allowAnonymous && app === undefined)
    throw new AppError('NOT_CONFIGURED', 'Edge handler requires apiKey, authenticate, allowAnonymous or an app session')
  const maxBodyBytes = positiveInt(options.maxBodyBytes, 'Invalid edge body limit', DEFAULT_MAX_BODY, 10_000_000)
  if (maxBodyBytes < 256) invalid('Invalid edge body limit')
  const maxInputChars = positiveInt(options.maxInputChars, 'Invalid edge input limit', DEFAULT_MAX_INPUT, 1_000_000)
  const timeoutMs = positiveInt(options.timeoutMs, 'Invalid edge timeout', DEFAULT_TIMEOUT, 600_000)
  const heartbeatMs = nonNegativeInt(options.heartbeatMs, 'Invalid edge heartbeat', DEFAULT_HEARTBEAT, 60_000)
  const cors = resolveCors(options.cors)
  if (options.session !== undefined && typeof options.session !== 'string' && typeof options.session !== 'function')
    invalid('Invalid edge session resolver')
  return {
    ...(app !== undefined && { app }),
    ...(options.run !== undefined && { run: options.run }),
    ...(agent !== undefined && { agent }),
    ...(options.handler !== undefined && { handler: options.handler }),
    ...(apiKey !== undefined && { apiKey }),
    ...(options.authenticate !== undefined && { authenticate: options.authenticate }),
    ...(tenant !== undefined && { tenant }),
    allowAnonymous, maxBodyBytes, maxInputChars, timeoutMs, heartbeatMs,
    ...(cors !== undefined && { cors }),
    ...(options.session !== undefined && { session: options.session }),
  }
}

function corsHeaders(cors: ResolvedOptions['cors'], request: Request): Record<string, string> {
  if (!cors) return {}
  const origin = cors.origin === '*' && request.headers.get('origin') && !cors.credentials
    ? '*' : cors.origin
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, x-session',
    ...(cors.credentials && origin !== '*' && { 'access-control-allow-credentials': 'true' }),
    ...(origin !== '*' && { vary: 'Origin' }),
  }
}

function withCors(response: Response, cors: ResolvedOptions['cors'], request: Request): Response {
  if (!cors) return response
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(corsHeaders(cors, request))) if (!headers.has(key)) headers.set(key, value)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

function publicError(code: DshErrorCode): { code: DshErrorCode; hint: string; retryable: boolean; status: number } {
  const defaults = DSH_ERROR_DEFAULTS[code]
  return { code, hint: defaults.hint, retryable: defaults.retryable, status: defaults.status }
}

function errorResponse(
  error: unknown,
  headers: Record<string, string>,
  options: { allow?: string; timedOut?: boolean; aborted?: boolean } = {},
): { status: number; body: { error: { code: DshErrorCode; hint: string; retryable: boolean } }; headers: Record<string, string> } {
  let code: DshErrorCode = 'RUNTIME_FAILED'
  if (options.timedOut) code = 'TIMEOUT'
  else if (options.aborted) code = 'ABORTED'
  else if (error && typeof error === 'object' && isDshErrorCode((error as { code?: unknown }).code))
    code = (error as { code: DshErrorCode }).code
  else if (error instanceof DOMException && error.name === 'AbortError') code = 'ABORTED'
  const info = publicError(code)
  const responseHeaders: Record<string, string> = {
    ...headers,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  }
  if (code === 'METHOD_NOT_ALLOWED') responseHeaders.allow = options.allow ?? 'POST'
  if (code === 'UNAUTHORIZED') responseHeaders['www-authenticate'] = 'Bearer'
  return {
    status: info.status,
    body: { error: { code, hint: info.hint, retryable: info.retryable } },
    headers: responseHeaders,
  }
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

function bearerOf(request: Request): string | undefined {
  const header = request.headers.get('authorization')
  if (typeof header !== 'string') return undefined
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match || match[1].length > 4096 || /\s/.test(match[1])) return undefined
  return match[1]
}

/** Constant-time-ish comparison without Node crypto (Web/edge-safe). */
function sameToken(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  let diff = a.length ^ b.length
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index++) {
    diff |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0)
  }
  return diff === 0
}

function validPrincipal(value: unknown): value is Principal {
  if (!isObject(value)) return false
  return typeof value.tenant === 'string' && value.tenant.trim().length > 0 && value.tenant.length <= 256 &&
    !/[\u0000-\u001f\u007f]/.test(value.tenant) &&
    typeof value.user === 'string' && value.user.trim().length > 0 && value.user.length <= 256 &&
    !/[\u0000-\u001f\u007f]/.test(value.user)
}

async function authenticateRequest(request: Request, options: ResolvedOptions): Promise<Principal> {
  if (request.signal.aborted) throw new AppError('ABORTED')
  if (options.apiKey !== undefined) {
    const bearer = bearerOf(request)
    if (bearer === undefined || !sameToken(bearer, options.apiKey))
      throw new AppError('UNAUTHORIZED')
  }
  let principal: Principal
  if (options.authenticate !== undefined) {
    let result: unknown
    try {
      result = await options.authenticate(request)
    } catch (error) {
      if (error instanceof AppError && error.code === 'DENIED') throw new AppError('DENIED')
      throw new AppError('UNAUTHORIZED')
    }
    if (!validPrincipal(result)) throw new AppError('UNAUTHORIZED')
    principal = { tenant: result.tenant, user: result.user }
  } else if (options.apiKey !== undefined) {
    principal = { tenant: options.tenant ?? 'default', user: 'api-key' }
  } else if (options.allowAnonymous) {
    principal = { tenant: options.tenant ?? 'local', user: 'anonymous' }
  } else {
    // createApp boundary: the app's own session authenticate owns identity.
    principal = { tenant: options.tenant ?? 'app', user: 'app' }
  }
  if (options.tenant !== undefined && principal.tenant !== options.tenant)
    throw new AppError('DENIED')
  return principal
}

async function readBody(request: Request, options: ResolvedOptions): Promise<Record<string, unknown>> {
  if (request.signal.aborted) throw new AppError('ABORTED')
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > options.maxBodyBytes)
    throw new AppError('BODY_TOO_LARGE')
  if (request.body === null) throw new AppError('INVALID_INPUT')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      if (request.signal.aborted) throw new AppError('ABORTED')
      const { done, value } = await reader.read()
      if (done) break
      if (!(value instanceof Uint8Array)) throw new AppError('INVALID_INPUT')
      size += value.byteLength
      if (size > options.maxBodyBytes) {
        await reader.cancel().catch(() => {})
        throw new AppError('BODY_TOO_LARGE')
      }
      chunks.push(value)
    }
  } finally {
    try { reader.releaseLock() } catch { /* already released */ }
  }
  if (!size) throw new AppError('INVALID_INPUT')
  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(concatBytes(chunks, size))
  } catch {
    throw new AppError('INVALID_INPUT')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    throw new AppError('INVALID_INPUT')
  }
  if (!isObject(parsed)) throw new AppError('INVALID_INPUT')
  return parsed
}

function concatBytes(chunks: Uint8Array[], size: number): Uint8Array {
  const output = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

function wantsSse(request: Request, body: Record<string, unknown> | null): boolean {
  if (body && body.stream !== undefined && typeof body.stream !== 'boolean') invalid('Invalid stream flag')
  if (body?.stream === true) return true
  const accept = request.headers.get('accept') ?? ''
  const accepts = accept.toLowerCase().split(',').some((item) => {
    const [type, ...params] = item.split(';')
    return type.trim() === 'text/event-stream' && !params.some((p) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(p))
  })
  if (accepts) return true
  try {
    const url = new URL(request.url)
    return url.searchParams.get('stream') === '1'
  } catch {
    return false
  }
}

function hasOnly(body: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(body).every((key) => allowed.includes(key))
}

interface ParsedRoute {
  path: EdgePath
  stream: boolean
  input: string
  query?: string
  question?: string
  thread?: string
  session?: string
}

function parseRoute(path: EdgePath, body: Record<string, unknown>, maxInputChars: number, request: Request): ParsedRoute {
  const stream = wantsSse(request, body)
  if (path === '/v1/run') {
    if (!hasOnly(body, ['input', 'prompt', 'stream', 'session'])) invalid('Invalid run request')
    return { path, stream, input: text(body.input ?? body.prompt, 'Invalid run input', maxInputChars), ...(body.session !== undefined && { session: text(body.session, 'Invalid run session', 256) }) }
  }
  if (path === '/v1/chat') {
    if (!hasOnly(body, ['thread', 'input', 'prompt', 'stream', 'session'])) invalid('Invalid chat request')
    return {
      path, stream,
      thread: text(body.thread, 'Invalid chat thread', 256),
      input: text(body.input ?? body.prompt, 'Invalid chat input', maxInputChars),
      ...(body.session !== undefined && { session: text(body.session, 'Invalid chat session', 256) }),
    }
  }
  if (path === '/v1/ask') {
    if (!hasOnly(body, ['query', 'question', 'input', 'stream', 'session'])) invalid('Invalid ask request')
    const question = text(body.question ?? body.input, 'Invalid ask question', maxInputChars)
    return {
      path, stream, input: question,
      question,
      query: body.query === undefined ? question : text(body.query, 'Invalid ask query', maxInputChars),
      ...(body.session !== undefined && { session: text(body.session, 'Invalid ask session', 256) }),
    }
  }
  if (!hasOnly(body, ['input', 'prompt', 'query', 'thread', 'stream', 'session'])) invalid('Invalid app request')
  return {
    path, stream,
    input: text(body.input ?? body.prompt, 'Invalid app input', maxInputChars),
    ...(body.query !== undefined && { query: text(body.query, 'Invalid app query', maxInputChars) }),
    ...(body.thread !== undefined && { thread: text(body.thread, 'Invalid app thread', 256) }),
    ...(body.session !== undefined && { session: text(body.session, 'Invalid app session', 256) }),
  }
}

function clone<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    invalid('Invalid handler output')
  }
}

function project(path: EdgePath, result: unknown): Record<string, unknown> {
  if (typeof result === 'string') {
    return path === '/v1/ask' ? { answer: result, citations: [] } : { text: result }
  }
  if (!isObject(result)) invalid('Invalid handler output')
  const output: Record<string, unknown> = {}
  for (const key of ['status', 'text', 'answer', 'citations', 'receipts', 'executedTools', 'modelCalls', 'usage', 'runId', 'approval', 'thread', 'cards', 'data']) {
    if (result[key] !== undefined) output[key] = clone(result[key])
  }
  if (path === '/v1/ask') {
    const answer = output.answer ?? output.text
    if (typeof answer !== 'string') invalid('Invalid ask answer')
    const citations = output.citations ?? []
    if (!Array.isArray(citations)) invalid('Invalid ask citations')
    return { answer, citations }
  }
  if (path === '/v1/run' || path === '/v1/chat') {
    if (typeof output.text !== 'string') invalid('Invalid run output')
    if (output.text.length > 4 * 1024 * 1024) invalid('Output is too large')
    return output
  }
  if (output.status === undefined) output.status = 'completed'
  return output
}

function sessionFor(request: Request, route: ParsedRoute, principal: Principal, options: ResolvedOptions): string {
  if (options.session !== undefined) {
    const value = typeof options.session === 'function' ? options.session(request, principal) : options.session
    return text(value, 'Invalid session', 256)
  }
  if (route.session !== undefined) return route.session
  const header = request.headers.get('x-session')
  if (header && header.trim()) return text(header, 'Invalid session', 256)
  if (options.apiKey === undefined) {
    const bearer = bearerOf(request)
    if (bearer) return bearer
  }
  return principal.user
}

async function executeRoute(
  request: Request,
  route: ParsedRoute,
  principal: Principal,
  signal: AbortSignal,
  options: ResolvedOptions,
): Promise<Record<string, unknown> | Response> {
  const runContext: EdgeRunContext = {
    path: route.path,
    principal,
    who: principal,
    signal,
    request,
    ...(route.query !== undefined && { query: route.query }),
    ...(route.question !== undefined && { question: route.question }),
    ...(route.thread !== undefined && { thread: route.thread }),
  }
  if (options.handler !== undefined) {
    const custom = await options.handler(request, { path: route.path, principal, signal })
    if (custom instanceof Response) return custom
    return project(route.path, custom)
  }
  if (options.app !== undefined) {
    const session = sessionFor(request, route, principal, options)
    runContext.session = session
    const appResult = await options.app.run(session, route.path === '/v1/ask' ? route.question ?? route.input : route.input, {
      signal,
      ...(route.query !== undefined && { query: route.query }),
      ...(route.path === '/v1/chat' && route.thread !== undefined && { thread: route.thread }),
      ...(route.path === '/v1/app' && route.thread !== undefined && { thread: route.thread }),
    })
    return project(route.path, appResult)
  }
  const input = route.path === '/v1/ask' ? route.question ?? route.input : route.input
  if (options.run !== undefined) {
    const result = await options.run(input, runContext)
    return project(route.path, result)
  }
  if (options.agent !== undefined) {
    const result = await options.agent.run(input, principal, signal)
    return project(route.path, result)
  }
  throw new AppError('NOT_CONFIGURED')
}

function publicEvent(event: EdgeEvent): Record<string, unknown> {
  if (!isObject(event) || typeof event.type !== 'string') return { type: 'progress' }
  const output: Record<string, unknown> = { type: event.type }
  for (const key of ['type', 'text', 'citation', 'usage', 'modelCalls', 'result', 'code', 'status', 'name', 'requestId', 'runId']) {
    if (event[key] !== undefined) output[key] = clone(event[key])
  }
  return output
}

function sseHeaders(cors: ResolvedOptions['cors'], request: Request): Record<string, string> {
  return {
    ...corsHeaders(cors, request),
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'x-accel-buffering': 'no',
    'x-content-type-options': 'nosniff',
  }
}

function createStream(
  request: Request,
  route: ParsedRoute,
  principal: Principal,
  options: ResolvedOptions,
): Response {
  const writer = new TextEncoder()
  const headers = sseHeaders(options.cors, request)
  const local = new AbortController()
  let closed = false
  let cancelled = false
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let onRequestAbort: (() => void) | undefined
  let activeIterator: AsyncIterator<EdgeEvent> | undefined
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    local.abort()
  }, options.timeoutMs)

  function cleanup(): void {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    if (heartbeat !== undefined) clearInterval(heartbeat)
    if (onRequestAbort) request.signal.removeEventListener('abort', onRequestAbort)
    if (activeIterator?.return) void Promise.resolve(activeIterator.return()).catch(() => {})
    local.abort()
  }

  async function write(chunk: string, force = false): Promise<void> {
    if (cancelled || !streamController) return
    // Apply bounded backpressure without buffering unbounded model output.
    let guard = 0
    while (!force && !cancelled && streamController.desiredSize !== null && streamController.desiredSize <= 0 && guard++ < 10_000) {
      if (local.signal.aborted) throw new AppError('ABORTED')
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    if (!force && (cancelled || local.signal.aborted)) throw new AppError(timedOut ? 'TIMEOUT' : 'ABORTED')
    try {
      streamController.enqueue(writer.encode(chunk))
    } catch {
      cancelled = true
      throw new AppError('ABORTED')
    }
  }

  async function send(name: string, data: unknown, force = false): Promise<void> {
    await write('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n', force)
  }

  async function sendError(error: unknown): Promise<void> {
    if (cancelled) return
    const mapped = errorResponse(error, {}, {
      timedOut,
      aborted: request.signal.aborted || (error instanceof AppError && error.code === 'ABORTED'),
    })
    try {
      await send('error', mapped.body, true)
    } catch { /* stream already closed */ }
  }

  function streamOf(): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
        onRequestAbort = () => {
          local.abort()
          cancelled = true
          cleanup()
          try { controller.close() } catch { /* already closed */ }
        }
        request.signal.addEventListener('abort', onRequestAbort, { once: true })
        void (async () => {
          try {
            if (request.signal.aborted) throw new AppError('ABORTED')
            await send('status', { status: 'processing' })
            if (options.heartbeatMs > 0) {
              heartbeat = setInterval(() => {
                if (!cancelled && !closed) void send('heartbeat', {}).catch(() => {})
              }, options.heartbeatMs)
            }
            const signal = local.signal
            let finalResult: Record<string, unknown> | undefined
            let streamedText = ''
            let streamedCitations: unknown[] = []
            let sawTextDelta = false
            const consume = async (events: AsyncIterable<EdgeEvent>) => {
              for await (const event of events) {
                if (cancelled || signal.aborted) throw new AppError(timedOut ? 'TIMEOUT' : 'ABORTED')
                const safe = publicEvent(event)
                if (safe.type === 'run.error') {
                  const code = typeof safe.code === 'string' && isDshErrorCode(safe.code) ? safe.code as DshErrorCode : 'RUNTIME_FAILED'
                  await sendError(new AppError(code))
                  return false
                }
                await send('progress', safe)
                if (safe.type === 'text.delta' && typeof safe.text === 'string') { streamedText += safe.text; sawTextDelta = true }
                if (safe.type === 'citation') streamedCitations.push(safe.citation)
                if (safe.type === 'run.finish' && isObject(safe.result)) finalResult = safe.result
              }
              return true
            }
            const session = options.app !== undefined ? sessionFor(request, route, principal, options) : undefined
            const input = route.path === '/v1/ask' ? route.question ?? route.input : route.input
            let ok = true
            if (options.handler !== undefined) {
              const custom = await options.handler(request, { path: route.path, principal, signal })
              if (custom instanceof Response) return
              finalResult = project(route.path, custom)
            } else if (options.app !== undefined && typeof options.app.stream === 'function') {
              activeIterator = options.app.stream(session!, route.path === '/v1/ask' ? route.question ?? route.input : route.input, {
                signal,
                ...(route.query !== undefined && { query: route.query }),
                ...(route.thread !== undefined && { thread: route.thread }),
              })[Symbol.asyncIterator]()
              ok = await consume({ [Symbol.asyncIterator]: () => activeIterator! } as AsyncIterable<EdgeEvent>)
            } else if (options.agent !== undefined && typeof options.agent.stream === 'function') {
              activeIterator = options.agent.stream(input, { who: principal, signal })[Symbol.asyncIterator]()
              ok = await consume({ [Symbol.asyncIterator]: () => activeIterator! } as AsyncIterable<EdgeEvent>)
            } else if (options.run !== undefined || options.agent !== undefined) {
              const result = options.run !== undefined
                ? await options.run(input, {
                  path: route.path, principal, who: principal, signal, request,
                  ...(route.query !== undefined && { query: route.query }),
                  ...(route.question !== undefined && { question: route.question }),
                })
                : await options.agent!.run(input, principal, signal)
              finalResult = project(route.path, result)
            } else if (options.app !== undefined) {
              const result = await options.app.run(session!, route.path === '/v1/ask' ? route.question ?? route.input : route.input, {
                signal,
                ...(route.query !== undefined && { query: route.query }),
                ...(route.thread !== undefined && { thread: route.thread }),
              })
              finalResult = project(route.path, result)
            } else {
              throw new AppError('NOT_CONFIGURED')
            }
            if (!ok || cancelled) return
            if (!finalResult) {
              if (route.path === '/v1/ask') finalResult = project(route.path, { answer: streamedText, citations: streamedCitations })
              else finalResult = project(route.path, { text: streamedText, ...(streamedCitations.length && { citations: streamedCitations }) })
            }
            // A plain run/app/custom result has no progress stream: synthesize a compact delta/citation/usage sequence.
            if (!sawTextDelta) {
              const text = typeof finalResult.text === 'string' ? finalResult.text
                : typeof finalResult.answer === 'string' ? finalResult.answer : ''
              if (text) await send('progress', { type: 'text.delta', text })
              if (Array.isArray(finalResult.citations)) {
                for (const citation of finalResult.citations) await send('progress', { type: 'citation', citation })
              }
              if (finalResult.usage !== undefined || finalResult.modelCalls !== undefined) {
                await send('progress', {
                  type: 'usage',
                  ...(finalResult.usage !== undefined && { usage: finalResult.usage }),
                  ...(finalResult.modelCalls !== undefined && { modelCalls: finalResult.modelCalls }),
                })
              }
            }
            await send('response', finalResult)
          } catch (error) {
            if (cancelled) return
            await sendError(error)
          } finally {
            cleanup()
            try { controller.close() } catch { /* already closed */ }
          }
        })()
      },
      cancel() {
        cancelled = true
        cleanup()
      },
    }, { highWaterMark: 8 })
  }
  return new Response(streamOf(), { status: 200, headers })
}

/**
 * Create a Web Fetch handler for the edge subset.
 * Routes: POST /v1/app, /v1/ask, /v1/chat, /v1/run (JSON or SSE).
 */
export function createEdgeHandler(options: EdgeHandlerOptions = {}): EdgeFetchHandler {
  const resolved = resolveOptions(options)
  return async function handle(request: Request): Promise<Response> {
    const cors = corsHeaders(resolved.cors, request)
    let path: string
    try {
      path = new URL(request.url).pathname
    } catch {
      return jsonResponse(400, errorResponse(new AppError('INVALID_INPUT'), cors).body, cors)
    }
    const allowed = EDGE_PATHS.has(path)
    if (!allowed) {
      const mapped = errorResponse(new AppError('NOT_FOUND'), cors)
      return jsonResponse(mapped.status, mapped.body, mapped.headers)
    }
    if (request.method === 'OPTIONS' && resolved.cors) {
      return new Response(null, { status: 204, headers: { ...cors, 'access-control-max-age': '600' } })
    }
    if (request.method !== 'POST') {
      const mapped = errorResponse(new AppError('METHOD_NOT_ALLOWED'), cors, { allow: resolved.cors ? 'POST, OPTIONS' : 'POST' })
      return jsonResponse(mapped.status, mapped.body, mapped.headers)
    }
    let timedOut = false
    const local = new AbortController()
    const timeout = setTimeout(() => {
      timedOut = true
      local.abort()
    }, resolved.timeoutMs)
    const onRequestAbort = () => local.abort()
    request.signal.addEventListener('abort', onRequestAbort, { once: true })
    try {
      if (request.signal.aborted) throw new AppError('ABORTED')
      const principal = await authenticateRequest(request, resolved)
      if (request.signal.aborted) throw new AppError('ABORTED')
      const contentType = request.headers.get('content-type')
      if (contentType && !/^application\/json(?:\s*;|$)/i.test(contentType.trim()))
        throw new AppError('UNSUPPORTED_MEDIA_TYPE')
      const body = await readBody(request, resolved)
      if (request.signal.aborted) throw new AppError('ABORTED')
      // Parse/validate route fields before deciding SSE vs JSON (invalid stream flag is 400).
      const route = parseRoute(path as EdgePath, body, resolved.maxInputChars, request)
      const stream = route.stream
      if (route.path === '/v1/app' && !resolved.app && !resolved.run && !resolved.agent && !resolved.handler)
        throw new AppError('NOT_CONFIGURED')
      if (stream) {
        if (request.signal.aborted) throw new AppError('ABORTED')
        return createStream(request, route, principal, resolved)
      }
      const stop = new Promise<never>((_, reject) => {
        if (local.signal.aborted) reject(new AppError('ABORTED'))
        else local.signal.addEventListener('abort', () => reject(new AppError('ABORTED')), { once: true })
      })
      const result = await Promise.race([executeRoute(request, route, principal, local.signal, resolved), stop])
      if (request.signal.aborted) throw new AppError('ABORTED')
      if (result instanceof Response) return withCors(result, resolved.cors, request)
      return jsonResponse(200, result, cors)
    } catch (error) {
      const mapped = errorResponse(error, cors, { timedOut, aborted: request.signal.aborted || (error instanceof AppError && error.code === 'ABORTED') })
      return jsonResponse(mapped.status, mapped.body, mapped.headers)
    } finally {
      clearTimeout(timeout)
      request.signal.removeEventListener('abort', onRequestAbort)
    }
  }
}

export const createFetchHandler = createEdgeHandler
export const createServerlessHandler = createEdgeHandler
export const createVercelEdgeHandler = createEdgeHandler
export const createCloudflareWorker = createEdgeHandler
export const createDenoHandler = createEdgeHandler
export const createBunHandler = createEdgeHandler
export default createEdgeHandler
