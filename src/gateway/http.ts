import { once } from 'node:events'
import type { AppOptions, AppOutcome, ProgressEvent } from './app-events.js'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import { z } from 'zod'
import { AppError, DshError, isDshErrorCode, type DshErrorCode } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import { syncInput } from '../knowledge/ingestion.js'
import { SyncConflictError, type SyncReport } from '../knowledge/sync.js'
import { parseModelCostJson } from './model-cost-json.js'
import {
  formatResumableSseEvent,
  lastEventIdOf,
  type ResumableSseEvent,
  type ResumableSseHub,
} from './openai.js'
import type { createTenantGateway } from './tenant.js'

type TenantGateway = ReturnType<typeof createTenantGateway<string>>
// A custom gateway may return only the public fields, with no SDK telemetry.
type PublicRun = Omit<Awaited<ReturnType<TenantGateway['run']>>, 'trace'>
type Gateway = Pick<TenantGateway, 'search' | 'ask'> & {
  sync?: TenantGateway['sync']
  run(...args: Parameters<TenantGateway['run']>): Promise<PublicRun>
  chat?(...args: Parameters<TenantGateway['chat']>): Promise<PublicRun>
  team?(...args: Parameters<TenantGateway['team']>): Promise<PublicRun>
}

export interface HealthCheckOptions {
  /** Liveness probe for `GET /healthz`. Defaults to healthy when `healthChecks` is enabled. */
  live?: () => boolean | Promise<boolean>
  /** Readiness probe for `GET /readyz`. Defaults to ready when `healthChecks` is enabled. */
  ready?: () => boolean | Promise<boolean>
  /** Maximum probe execution time in milliseconds. Defaults to 5000 ms. */
  timeoutMs?: number
}

export interface HttpOptions {
  maxBodyBytes?: number
  timeoutMs?: number
  heartbeatMs?: number
  /** Opt-in operational probes exposing `GET /healthz` and `GET /readyz`. Disabled by default. */
  healthChecks?: HealthCheckOptions
  /** Opt-in Prometheus exposition callback exposing `GET /metrics`. Disabled by default. */
  metrics?: () => string | Promise<string>
  /** Optional Bearer token required for `GET /metrics` (verified using timing-safe comparison). */
  metricsToken?: string
}

const duration = z.int().positive().max(2_147_483_647)
const bearerTokenPattern = /^[a-zA-Z0-9._~+/-]+=*$/
const safeRequestIdPattern = /^[a-zA-Z0-9._:/-]{1,128}$/
const safeStreamIdPattern = /^[^\u0000-\u001f\u007f]{1,256}$/
const probeFn = z.custom<() => boolean | Promise<boolean>>((v) => typeof v === 'function')
const metricsFn = z.custom<() => string | Promise<string>>((v) => typeof v === 'function')
const healthChecksSchema = z.strictObject({
  live: probeFn.optional(),
  ready: probeFn.optional(),
  timeoutMs: duration.optional(),
})
const settings = z.strictObject({
  maxBodyBytes: z.int().positive().default(65_536),
  timeoutMs: duration.default(60_000),
  heartbeatMs: duration.default(15_000),
  healthChecks: healthChecksSchema.optional(),
  metrics: metricsFn.optional(),
  metricsToken: z.string().min(1).max(8192).regex(bearerTokenPattern).optional(),
})

const text = z.string().regex(/\S/)
const request = z.discriminatedUnion('path', [
  z.object({ path: z.literal('/v1/sync'), body: syncInput }),
  z.object({ path: z.literal('/v1/run'), body: z.strictObject({ input: text }) }),
  z.object({
    path: z.literal('/v1/chat'),
    body: z.strictObject({ thread: text.max(256), input: text }),
  }),
  z.object({ path: z.literal('/v1/team'), body: z.strictObject({ input: text }) }),
  z.object({
    path: z.literal('/v1/search'),
    body: z.strictObject({ query: text, limit: z.int().min(1).max(50).default(5) }),
  }),
  z.object({ path: z.literal('/v1/ask'), body: z.strictObject({ query: text, question: text }) }),
])
const application = z.object({
  path: z.literal('/v1/app'),
  body: z.strictObject({ input: text, query: text.optional(), thread: text.max(256).optional() }),
})
type Application = (
  session: string, input: string, options: AppOptions,
  emit?: (event: ProgressEvent) => Promise<void>,
  withCards?: boolean,
) => Promise<AppOutcome>
const paths = new Set<string>(request.options.map((route) => route.shape.path.value))

// Project only public fields, including nested citations and usage.
const citation = z.object({ id: text, revision: text })
const passage = citation.extend({ text })
const answer = z.object({ answer: text, citations: z.array(citation).min(1) })
const count = z.int().nonnegative()
const syncResult = z.object({
  id: text,
  status: z.enum(['created', 'updated', 'unchanged', 'removed']),
  revision: text.optional(),
})
const syncReport = z.object({
  dryRun: z.boolean(),
  created: count,
  updated: count,
  unchanged: count,
  removed: count,
  results: z.array(syncResult).min(1).max(100),
})
const tools = z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/))
const runResult = z.object({
  text,
  receipts: tools,
  executedTools: tools,
  modelCalls: z.int().positive(),
  usage: z
    .object({
      inputTokens: count,
      outputTokens: count,
      totalTokens: count,
      cacheReadTokens: count.nullable(),
    })
    .nullable(),
})

function output(schema: z.ZodType, value: unknown) {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new AppError('INVALID_OUTPUT')
  return parsed.data
}

function completed(result: { runtimeStatus: string }) {
  if (result?.runtimeStatus !== 'completed') throw new AppError('INVALID_OUTPUT')
  return output(runResult, result)
}

async function dispatch(
  gateway: Gateway,
  session: string,
  input: z.output<typeof request>,
  signal: AbortSignal,
) {
  switch (input.path) {
    case '/v1/sync':
      if (!gateway.sync) throw new AppError('NOT_CONFIGURED')
      try {
        return output(syncReport, await gateway.sync(session, input.body, signal))
      } catch (error) {
        if (!input.body.reportPartial || !(error instanceof SyncConflictError)) throw error
        if (error.completed === undefined) throw new HttpError(409, 'REVISION_CONFLICT')
        const { changes } = input.body
        const prefix = z
          .array(syncResult)
          .max(changes.length - 1)
          .safeParse(error.completed)
        if (!prefix.success || prefix.data.some((row, i) => row.id !== changes[i].id))
          throw new AppError('INVALID_OUTPUT')
        throw new HttpError(409, 'REVISION_CONFLICT', prefix.data)
      }
    case '/v1/run':
      return completed(await gateway.run(session, input.body.input, signal))
    case '/v1/chat':
      if (!gateway.chat) throw new AppError('NOT_CONFIGURED')
      return completed(await gateway.chat(session, input.body.thread, input.body.input, signal))
    case '/v1/team':
      if (!gateway.team) throw new AppError('NOT_CONFIGURED')
      return completed(await gateway.team(session, input.body.input, signal))
    case '/v1/search': {
      const { query, limit } = input.body
      return output(
        z.array(passage).max(limit),
        await gateway.search(session, query, limit, signal),
      )
    }
    case '/v1/ask':
      return output(
        answer,
        await gateway.ask(session, input.body.query, input.body.question, signal),
      )
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: DshErrorCode,
    readonly completed?: SyncReport['results'],
    readonly allow?: string,
  ) {
    super(code)
  }
}

function publicError(error: unknown) {
  if (error instanceof HttpError) return error
  // Only unified codes may cross the HTTP boundary. Unknown codes and plain
  // errors fold into RUNTIME_FAILED so host details cannot leak.
  if (error instanceof DshError && isDshErrorCode(error.code))
    return new HttpError(error.status, error.code)
  return new HttpError(500, 'RUNTIME_FAILED')
}

function extractBearerToken(req: IncomingMessage): string | null {
  const auth = req.headersDistinct.authorization
  const token = auth?.length === 1 ? /^Bearer +([a-zA-Z0-9._~+/-]+=*)$/i.exec(auth[0])?.[1] : null
  return token ?? null
}

function resolveRequestId(req: IncomingMessage): string {
  const header = req.headersDistinct['x-request-id']
  if (header?.length === 1 && safeRequestIdPattern.test(header[0])) return header[0]
  return randomUUID()
}

function tokenDigest(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

async function runHealthProbe(
  check: (() => boolean | Promise<boolean>) | undefined,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  if (!check) return true
  if (signal.aborted) return false
  let timer: NodeJS.Timeout | undefined
  try {
    const probe = Promise.resolve().then(() => check())
    // Suppress late rejections if the probe loses the timeout race.
    probe.catch(() => {})
    const deadline = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs)
      signal.addEventListener('abort', () => resolve(false), { once: true })
    })
    return (await Promise.race([probe, deadline])) === true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

async function readBody(
  req: IncomingMessage,
  max: number,
  signal: AbortSignal,
  allowedPaths: ReadonlySet<string>,
) {
  if (!allowedPaths.has(req.url ?? '')) throw new HttpError(404, 'NOT_FOUND')
  if (req.method !== 'POST') throw new HttpError(405, 'METHOD_NOT_ALLOWED', undefined, 'POST')
  const headers = req.headersDistinct
  const token = extractBearerToken(req)
  if (!token) throw new HttpError(401, 'UNAUTHORIZED')
  const type = headers['content-type']
  if (
    type?.length !== 1 ||
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type[0]) ||
    (req.headers['content-encoding'] ?? 'identity').toLowerCase() !== 'identity'
  )
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE')
  if (Number(req.headers['content-length']) > max) throw new HttpError(413, 'BODY_TOO_LARGE')

  const chunks: Buffer[] = []
  let size = 0
  // Preserve the socket for the 413 response even with a chunked upload.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    signal.throwIfAborted()
    size += chunk.length
    if (size > max) throw new HttpError(413, 'BODY_TOO_LARGE')
    chunks.push(chunk)
  }
  let body: unknown
  try {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    body = req.url === '/v1/model-costs' ? parseModelCostJson(source) : JSON.parse(source)
  } catch {
    throw new AppError('INVALID_INPUT')
  }
  if (req.url === '/v1/model-costs' && size > 8192) {
    const op = (body as { op?: unknown } | null)?.op
    if (op !== 'import' && op !== 'batch' && op !== 'resolve') throw new HttpError(413, 'BODY_TOO_LARGE')
  }
  return { token, body }
}

async function readRequest(req: IncomingMessage, max: number, signal: AbortSignal, allowedPaths: ReadonlySet<string>) {
  const { token, body } = await readBody(req, max, signal, allowedPaths)
  const schema = req.url === '/v1/app' ? application : request
  const result = schema.safeParse({ path: req.url, body })
  if (!result.success) throw new AppError('INVALID_INPUT')
  return { token, input: result.data }
}

function wantsEvents(accept = '') {
  return accept
    .toLowerCase()
    .split(',')
    .some((item) => {
      const [type, ...params] = item.split(';')
      return (
        type.trim() === 'text/event-stream' &&
        !params.some((p) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(p))
      )
    })
}

function event(name: string, data: unknown) {
  return 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n'
}

export interface AppResumableSseConfig {
  hub: ResumableSseHub
  authenticate: (session: string, signal?: AbortSignal) => Promise<Principal>
}

function parseStreamIdValue(value: string): string {
  if (!value.trim() || !safeStreamIdPattern.test(value)) throw new HttpError(400, 'INVALID_INPUT')
  return value
}

function parseHeaderStreamId(req: IncomingMessage): string | undefined {
  const header = req.headersDistinct['x-dsh-stream-id']
  if (header === undefined) return undefined
  if (header.length !== 1) throw new HttpError(400, 'INVALID_INPUT')
  return parseStreamIdValue(header[0])
}

function parseLastEventId(req: IncomingMessage): string | undefined {
  const raw = req.headersDistinct['last-event-id']
  if (raw === undefined) return undefined
  if (raw.length !== 1) throw new HttpError(400, 'INVALID_INPUT')
  const id = lastEventIdOf(req)
  if (id === undefined) throw new HttpError(400, 'INVALID_INPUT')
  return id
}

function parseResumableAppGet(url: string): { matched: boolean; streamFromQuery?: string } {
  if (url === '/v1/app') return { matched: true }
  if (!url.startsWith('/v1/app?')) return { matched: false }
  const params = new URLSearchParams(url.slice('/v1/app?'.length))
  let streamFromQuery: string | undefined
  for (const [key, value] of params.entries()) {
    if (key !== 'stream' || streamFromQuery !== undefined) throw new HttpError(400, 'INVALID_INPUT')
    streamFromQuery = parseStreamIdValue(value)
  }
  return { matched: true, streamFromQuery }
}

function isTerminalSseEvent(ev: ResumableSseEvent): boolean {
  return ev.event === 'response' || ev.event === 'error'
}

async function streamResumedAppEvents(
  res: ServerResponse,
  hub: ResumableSseHub,
  tenant: string,
  streamId: string,
  lastEventId: string | undefined,
  heartbeatMs: number,
  signal: AbortSignal,
): Promise<void> {
  let replaying = true
  let finished = false
  const pendingLive: ResumableSseEvent[] = []
  let writeChain = Promise.resolve()
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  let heartbeat: NodeJS.Timeout | undefined

  const finish = () => {
    if (finished) return
    finished = true
    resumed.unsubscribe()
    clearInterval(heartbeat)
    if (!res.destroyed && !res.writableEnded) res.end()
    resolveDone()
  }

  const enqueueWrite = (chunk: string, terminal: boolean) => {
    writeChain = writeChain
      .then(async () => {
        if (finished || res.destroyed || res.writableEnded || signal.aborted) return
        if (!res.write(chunk)) await once(res, 'drain', { signal })
        if (terminal) finish()
      })
      .catch(() => {
        finish()
      })
  }

  const resumed = hub.resume(tenant, streamId, lastEventId, (liveEvent) => {
    if (finished) return
    if (replaying) {
      pendingLive.push(liveEvent)
      return
    }
    enqueueWrite(formatResumableSseEvent(liveEvent), isTerminalSseEvent(liveEvent))
  })

  const onAbort = () => {
    if (finished) return
    finished = true
    resumed.unsubscribe()
    clearInterval(heartbeat)
    if (!res.destroyed && !res.writableEnded) {
      const { code, completed } = publicError(signal.reason)
      res.end(event('error', { error: { code, completed } }))
    }
    resolveDone()
  }
  signal.addEventListener('abort', onAbort, { once: true })

  try {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
      'X-DSH-Stream-Id': streamId,
    })
    heartbeat = setInterval(() => {
      if (!finished && !res.destroyed && !res.writableEnded && !res.writableNeedDrain) {
        res.write(event('heartbeat', {}))
      }
    }, heartbeatMs)
    if (resumed.reset) {
      enqueueWrite(
        event('reset', {
          reason: 'last_event_id_not_found',
          ...(lastEventId !== undefined && { lastEventId }),
        }),
        false,
      )
    }
    for (const ev of resumed.events) {
      enqueueWrite(formatResumableSseEvent(ev), isTerminalSseEvent(ev))
    }
    replaying = false
    while (pendingLive.length > 0) {
      const ev = pendingLive.shift()!
      enqueueWrite(formatResumableSseEvent(ev), isTerminalSseEvent(ev))
    }
    await done
  } finally {
    signal.removeEventListener('abort', onAbort)
    resumed.unsubscribe()
    clearInterval(heartbeat)
  }
}

/** Node HTTP listener. The gateway owns authentication and all resource permissions. */
export function createHttpHandler(gateway: Gateway, options: HttpOptions = {}): RequestListener {
  return createListener(gateway, options, paths)
}

/** Internal listener for a single app operation. */
export function createAppHttpHandler(
  gateway: Gateway,
  path: '/v1/run' | '/v1/ask' | '/v1/chat',
  timeoutMs?: number,
): RequestListener {
  return createListener(gateway, { timeoutMs }, new Set([path]))
}

export function composedHttpHandler(
  gateway: Gateway,
  run: Application,
  timeoutMs?: number,
  resumableSse?: AppResumableSseConfig,
) {
  return createListener(gateway, { timeoutMs }, new Set(['/v1/app']), run, undefined, resumableSse)
}

type TaskAction = (session: string, body: unknown, signal: AbortSignal, cards: boolean) => Promise<unknown>

/** Mounted explicitly by the host. This route never exposes worker resume or approvals. */
export function taskHttpHandler(action: TaskAction): RequestListener {
  return createListener(undefined, { maxBodyBytes: 70_000 }, new Set(['/v1/tasks']), undefined, action)
}

export function inboxHttpHandler(action: TaskAction): RequestListener {
  return createListener(undefined, { maxBodyBytes: 12_000 }, new Set(['/v1/inbox']), undefined, action)
}

/** Dedicated accounting listener. Authentication and policy belong to the host. */
export function modelCostHttpHandler(action: TaskAction): RequestListener {
  return createListener(undefined, { maxBodyBytes: 512 * 1024 }, new Set(['/v1/model-costs']), undefined, action)
}

export function conversationHttpHandler(action: TaskAction): RequestListener {
  return createListener(undefined, { maxBodyBytes: 512 * 1024 }, new Set(['/v1/conversations']), undefined, action)
}

function createListener(
  gateway: Gateway | undefined,
  options: HttpOptions,
  allowedPaths: ReadonlySet<string>,
  run?: Application,
  task?: TaskAction,
  resumableSse?: AppResumableSseConfig,
): RequestListener {
  const parsed = settings.safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'HTTP limits')
  const { maxBodyBytes, timeoutMs, heartbeatMs, healthChecks, metrics, metricsToken } = parsed.data
  if (metricsToken !== undefined && !metrics)
    throw new AppError('INVALID_INPUT', 'metricsToken requires metrics')
  const expectedMetricsDigest = metricsToken !== undefined ? tokenDigest(metricsToken) : undefined
  const probeTimeoutMs = Math.min(timeoutMs, healthChecks?.timeoutMs ?? 5_000)

  return async (req, res) => {
    const requestId = resolveRequestId(req)
    res.setHeader('Cache-Control', 'no-store, no-transform')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Vary', 'Accept, Authorization')
    res.setHeader('X-Request-Id', requestId)
    const isAppUrl = Boolean(run && (req.url === '/v1/app' || (resumableSse && req.url?.startsWith('/v1/app?'))))
    if (isAppUrl) {
      res.setHeader('X-DSH-App-Version', '1')
      res.setHeader(
        'Vary',
        resumableSse
          ? 'Accept, Authorization, X-DSH-App-Cards, Last-Event-ID, X-DSH-Stream-Id'
          : 'Accept, Authorization, X-DSH-App-Cards',
      )
    }
    const controller = new AbortController()
    const { signal } = controller
    const disconnect = () => controller.abort()
    req.once('error', disconnect)
    res.once('error', disconnect)
    res.once('close', disconnect)
    const timeout = setTimeout(() => controller.abort(new HttpError(504, 'TIMEOUT')), timeoutMs)
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    let heartbeat: NodeJS.Timeout | undefined
    let activeResumable: { hub: ResumableSseHub; tenant: string; streamId: string } | undefined

    async function execute() {
      const url = req.url ?? ''
      if (healthChecks && (url === '/healthz' || url === '/readyz')) {
        if (req.method !== 'GET') throw new HttpError(405, 'METHOD_NOT_ALLOWED', undefined, 'GET')
        const isLive = url === '/healthz'
        const ok = await runHealthProbe(
          isLive ? healthChecks.live : healthChecks.ready,
          probeTimeoutMs,
          signal,
        )
        const status = ok ? 200 : 503
        const body = isLive
          ? { status: ok ? 'ok' : 'unhealthy' }
          : { status: ok ? 'ready' : 'not_ready' }
        return { kind: 'json' as const, status, body }
      }
      if (metrics && url === '/metrics') {
        if (req.method !== 'GET') throw new HttpError(405, 'METHOD_NOT_ALLOWED', undefined, 'GET')
        if (expectedMetricsDigest) {
          const token = extractBearerToken(req)
          if (!token) throw new HttpError(401, 'UNAUTHORIZED')
          if (!timingSafeEqual(tokenDigest(token), expectedMetricsDigest))
            throw new HttpError(403, 'DENIED')
        }
        const text = await metrics()
        if (typeof text !== 'string') throw new AppError('INVALID_OUTPUT')
        return { kind: 'metrics' as const, status: 200, body: text }
      }

      if (resumableSse && run && allowedPaths.has('/v1/app')) {
        const getMatch = parseResumableAppGet(url)
        if (getMatch.matched && req.method !== 'POST') {
          if (req.method !== 'GET')
            throw new HttpError(405, 'METHOD_NOT_ALLOWED', undefined, 'GET, POST')
          const token = extractBearerToken(req)
          if (!token) throw new HttpError(401, 'UNAUTHORIZED')
          const requested = req.headers['x-dsh-app-version']
          if (requested !== undefined && requested !== '1')
            throw new HttpError(400, 'INVALID_INPUT')
          if (!wantsEvents(req.headers.accept))
            throw new HttpError(400, 'INVALID_INPUT')
          const headerStreamId = parseHeaderStreamId(req)
          if (
            getMatch.streamFromQuery !== undefined &&
            headerStreamId !== undefined &&
            getMatch.streamFromQuery !== headerStreamId
          )
            throw new HttpError(400, 'INVALID_INPUT')
          const streamId = getMatch.streamFromQuery ?? headerStreamId
          if (!streamId) throw new HttpError(400, 'INVALID_INPUT')
          const lastEventId = parseLastEventId(req)
          const principal = await resumableSse.authenticate(token, signal)
          signal.throwIfAborted()
          await streamResumedAppEvents(
            res,
            resumableSse.hub,
            principal.tenant,
            streamId,
            lastEventId,
            heartbeatMs,
            signal,
          )
          return { kind: 'resumed' as const }
        }
      }

      if (task) {
        const { token, body } = await readBody(req, maxBodyBytes, signal, allowedPaths)
        signal.throwIfAborted()
        return { kind: 'json' as const, status: 200, body: await task(token, body, signal, req.headers['x-dsh-app-cards'] === '1') }
      }
      if (!gateway) throw new AppError('NOT_CONFIGURED')
      const { token, input } = await readRequest(req, maxBodyBytes, signal, allowedPaths)
      signal.throwIfAborted()
      const requested = req.headers['x-dsh-app-version']
      if (input.path === '/v1/app' && requested !== undefined && requested !== '1')
        throw new HttpError(400, 'INVALID_INPUT')
      const sseRequested = wantsEvents(req.headers.accept)
      if (input.path === '/v1/app' && sseRequested && resumableSse) {
        if (!run) throw new AppError('NOT_CONFIGURED')
        const headerStreamId = parseHeaderStreamId(req)
        const lastEventId = parseLastEventId(req)
        const streamId = headerStreamId ?? input.body.thread ?? requestId
        const principal = await resumableSse.authenticate(token, signal)
        signal.throwIfAborted()
        if (lastEventId !== undefined) {
          await streamResumedAppEvents(
            res,
            resumableSse.hub,
            principal.tenant,
            streamId,
            lastEventId,
            heartbeatMs,
            signal,
          )
          return { kind: 'resumed' as const }
        }
        activeResumable = { hub: resumableSse.hub, tenant: principal.tenant, streamId }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'X-Accel-Buffering': 'no',
          'X-DSH-Stream-Id': streamId,
        })
        const statusEvent = resumableSse.hub.publish(principal.tenant, streamId, {
          event: 'status',
          data: JSON.stringify({ status: 'processing' }),
        })
        res.write(formatResumableSseEvent(statusEvent))
        heartbeat = setInterval(() => {
          if (!res.writableNeedDrain) res.write(event('heartbeat', {}))
        }, heartbeatMs)
        const { input: prompt, ...runOptions } = input.body
        const emit = async (part: ProgressEvent) => {
          signal.throwIfAborted()
          const published = resumableSse.hub.publish(principal.tenant, streamId, {
            event: 'progress',
            data: JSON.stringify(part),
          })
          if (!res.write(formatResumableSseEvent(published))) await once(res, 'drain', { signal })
        }
        const withCards = req.headers['x-dsh-app-cards'] === '1'
        const body = await run(token, prompt, { ...runOptions, signal }, emit, withCards)
        return { kind: 'json' as const, status: 200, body }
      }
      if (sseRequested) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'X-Accel-Buffering': 'no',
        })
        res.write(event('status', { status: 'processing' }))
        heartbeat = setInterval(() => {
          if (!res.writableNeedDrain) res.write(event('heartbeat', {}))
        }, heartbeatMs)
      }
      if (input.path === '/v1/app') {
        if (!run) throw new AppError('NOT_CONFIGURED')
        const { input: prompt, ...options } = input.body
        const emit = async (part: ProgressEvent) => {
          signal.throwIfAborted()
          if (!res.write(event('progress', part))) await once(res, 'drain', { signal })
        }
        const withCards = req.headers['x-dsh-app-cards'] === '1'
        const body = await run(token, prompt, { ...options, signal }, heartbeat ? emit : undefined, withCards)
        return { kind: 'json' as const, status: 200, body }
      }
      const data = await dispatch(gateway, token, input, signal)
      return { kind: 'json' as const, status: 200, body: data }
    }

    try {
      // Return on deadline even if a host callback ignores cancellation.
      const result = await Promise.race([execute(), cancelled])
      if (result.kind === 'resumed') return
      if (activeResumable) {
        const published = activeResumable.hub.publish(activeResumable.tenant, activeResumable.streamId, {
          event: 'response',
          data: JSON.stringify(result.body),
        })
        if (!res.destroyed && !res.writableEnded) res.end(formatResumableSseEvent(published))
      } else if (heartbeat) res.end(event('response', result.body))
      else if (result.kind === 'metrics')
        res
          .writeHead(result.status, {
            'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
          })
          .end(result.body)
      else
        res
          .writeHead(result.status, { 'Content-Type': 'application/json; charset=utf-8' })
          .end(JSON.stringify(result.body))
    } catch (error) {
      const { status, code, completed, allow } = publicError(error)
      const payload = { error: { code, completed } }
      if (activeResumable) {
        const published = activeResumable.hub.publish(activeResumable.tenant, activeResumable.streamId, {
          event: 'error',
          data: JSON.stringify(payload),
        })
        if (!res.destroyed && !res.writableEnded) res.end(formatResumableSseEvent(published))
        return
      }
      if (res.destroyed || res.writableEnded) return
      if (heartbeat) res.end(event('error', payload))
      else {
        if (!req.complete) res.setHeader('Connection', 'close')
        if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer')
        if (status === 405) res.setHeader('Allow', allow ?? 'POST')
        res
          .writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
          .end(JSON.stringify(payload))
      }
    } finally {
      clearTimeout(timeout)
      clearInterval(heartbeat)
      res.removeListener('close', disconnect)
    }
  }
}
