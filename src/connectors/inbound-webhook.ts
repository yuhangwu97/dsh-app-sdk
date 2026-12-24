/**
 * Inbound webhook receiver: HMAC-SHA256 signature over "<timestamp>.<rawBody>",
 * timestamp tolerance/replay window, timing-safe comparison, event-id dedupe,
 * strict body/header limits, optional host authentication, and an event handler
 * callback. Node http handler + direct handle() + loopback listen helper; no DSH
 * and no real network in tests.
 *
 * Signature format: `x-webhook-signature: sha256=<hex>` over
 * `<x-webhook-timestamp>.<rawBody>` where the timestamp is Unix seconds.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'

export interface InboundWebhookEvent {
  id: string
  type?: string
  /** Parsed JSON payload. Never audited or logged by this helper. */
  payload: unknown
  headers: Record<string, string>
  receivedAt: string
  tenant: string
  principal?: Principal
}

export interface InboundWebhookDedupeStore {
  has(key: string): boolean | Promise<boolean>
  add(key: string, expiresAt: number): void | Promise<void>
  remove?(key: string): void | Promise<void>
}

export interface InboundWebhookOptions {
  path?: string
  /** HMAC secret (at least 8 chars) or a callback resolved per request. Never logged/errored. */
  secret: string | (() => string | Promise<string>)
  headerNames?: { signature?: string; timestamp?: string; eventId?: string; eventType?: string }
  /** Maximum absolute clock skew for a signed timestamp; default 300 s. */
  toleranceMs?: number
  maxBodyBytes?: number
  now?: () => number
  onEvent: (event: InboundWebhookEvent, context: { signal?: AbortSignal }) => unknown | Promise<unknown>
  dedupe?: InboundWebhookDedupeStore
  dedupeTtlMs?: number
  maxDedupeEntries?: number
  authenticate?: (req: IncomingMessage) => Principal | null | Promise<Principal | null>
  tenant?: string
}

export interface WebhookHttpRequest {
  method?: string
  headers?: Record<string, string | string[] | undefined>
  body: Buffer | string
  url?: string
}

export interface InboundWebhookResult {
  status: number
  body: Record<string, unknown>
}

export interface InboundWebhookListenResult {
  server: Server
  port: number
  url: string
  close(): Promise<void>
}

export interface InboundWebhook {
  readonly path: string
  handle(request: WebhookHttpRequest, req?: IncomingMessage): Promise<InboundWebhookResult>
  handler(req: IncomingMessage, res: ServerResponse): Promise<void>
  listen(port?: number, host?: string): Promise<InboundWebhookListenResult>
}

const DEFAULT_PATH = '/webhooks'
const DEFAULT_TOLERANCE = 300_000
const DEFAULT_MAX_BODY = 64 * 1024
const DEFAULT_DEDUPE_TTL = 24 * 60 * 60 * 1000
const DEFAULT_MAX_DEDUPE = 10_000
const HEX = /^[0-9a-f]{64}$/i

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Webhook configuration')
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const lowered = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lowered) continue
    if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined
    return typeof value === 'string' ? value : undefined
  }
  return undefined
}

function isJsonContentType(value: string | undefined): boolean {
  return typeof value === 'string' && /^application\/json\b/i.test(value)
}

/** Process-local dedupe store with TTL and a bounded entry count. */
export function createMemoryWebhookDedupeStore(options: { ttlMs?: number; maxEntries?: number; now?: () => number } = {}): InboundWebhookDedupeStore {
  const ttlMs = options.ttlMs ?? DEFAULT_DEDUPE_TTL
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_DEDUPE
  const nowFn = options.now ?? Date.now
  const entries = new Map<string, number>()
  function prune(): void {
    const now = nowFn()
    for (const [key, expiresAt] of entries) if (expiresAt <= now) entries.delete(key)
    while (entries.size > maxEntries) {
      const first = entries.keys().next().value
      if (first === undefined) break
      entries.delete(first)
    }
  }
  return {
    has(key) {
      prune()
      const expiresAt = entries.get(key)
      if (expiresAt === undefined) return false
      if (expiresAt <= nowFn()) {
        entries.delete(key)
        return false
      }
      return true
    },
    add(key, expiresAt) {
      prune()
      entries.set(key, expiresAt)
      while (entries.size > maxEntries) {
        const first = entries.keys().next().value
        if (first === undefined) break
        entries.delete(first)
      }
    },
    remove(key) {
      entries.delete(key)
    },
  }
}

export function createInboundWebhook(options: InboundWebhookOptions): InboundWebhook {
  if (!isPlain(options)) invalid()
  const allowed = new Set([
    'path', 'secret', 'headerNames', 'toleranceMs', 'maxBodyBytes', 'now', 'onEvent', 'dedupe', 'dedupeTtlMs',
    'maxDedupeEntries', 'authenticate', 'tenant',
  ])
  if (Object.keys(options).some((key) => !allowed.has(key))) invalid()
  if (typeof options.onEvent !== 'function') invalid()
  if (typeof options.secret !== 'string' && typeof options.secret !== 'function') invalid()
  if (typeof options.secret === 'string' && (options.secret.length < 8 || options.secret.length > 4096)) invalid()
  if (options.authenticate !== undefined && typeof options.authenticate !== 'function') invalid()
  if (options.tenant !== undefined && (typeof options.tenant !== 'string' || !options.tenant.trim() || options.tenant.length > 256)) invalid()
  const path = options.path ?? DEFAULT_PATH
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 256 || /[\s\u0000-\u001f\u007f]/.test(path)) invalid()
  const toleranceMs = options.toleranceMs === undefined ? DEFAULT_TOLERANCE : options.toleranceMs
  if (!Number.isInteger(toleranceMs) || toleranceMs < 0 || toleranceMs > 24 * 60 * 60 * 1000) invalid()
  const maxBodyBytes = options.maxBodyBytes === undefined ? DEFAULT_MAX_BODY : options.maxBodyBytes
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 256 || maxBodyBytes > 1024 * 1024) invalid()
  const dedupeTtlMs = options.dedupeTtlMs === undefined ? DEFAULT_DEDUPE_TTL : options.dedupeTtlMs
  if (!Number.isInteger(dedupeTtlMs) || dedupeTtlMs < 1 || dedupeTtlMs > 30 * 24 * 60 * 60 * 1000) invalid()
  const maxDedupeEntries = options.maxDedupeEntries === undefined ? DEFAULT_MAX_DEDUPE : options.maxDedupeEntries
  if (!Number.isInteger(maxDedupeEntries) || maxDedupeEntries < 1 || maxDedupeEntries > 1_000_000) invalid()
  if (options.now !== undefined && typeof options.now !== 'function') invalid()
  if (options.dedupe !== undefined && (!isPlain(options.dedupe) || typeof options.dedupe.has !== 'function' || typeof options.dedupe.add !== 'function')) invalid()
  if (options.headerNames !== undefined) {
    if (!isPlain(options.headerNames) || Object.keys(options.headerNames).some((key) => !['signature', 'timestamp', 'eventId', 'eventType'].includes(key))) invalid()
    for (const value of Object.values(options.headerNames)) if (typeof value !== 'string' || !value.trim() || value.length > 128) invalid()
  }
  const names = {
    signature: options.headerNames?.signature ?? 'x-webhook-signature',
    timestamp: options.headerNames?.timestamp ?? 'x-webhook-timestamp',
    eventId: options.headerNames?.eventId ?? 'x-webhook-id',
    eventType: options.headerNames?.eventType ?? 'x-webhook-type',
  }
  const nowFn = options.now ?? Date.now
  const dedupe = options.dedupe ?? createMemoryWebhookDedupeStore({ ttlMs: dedupeTtlMs, maxEntries: maxDedupeEntries, now: nowFn })

  function clock(): number {
    const value = nowFn()
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new AppError('RUNTIME_FAILED', 'Invalid webhook clock')
    return value
  }

  async function resolveSecret(): Promise<string> {
    let secret: unknown
    try {
      secret = typeof options.secret === 'function' ? await options.secret() : options.secret
    } catch {
      secret = undefined
    }
    if (typeof secret !== 'string' || secret.length < 8 || secret.length > 4096)
      throw new AppError('UNAUTHORIZED', 'Webhook secret')
    return secret
  }

  async function authenticate(req: IncomingMessage | undefined): Promise<Principal> {
    if (!options.authenticate) {
      const principal = identity({ tenant: options.tenant ?? 'local', user: 'local' })
      if (options.tenant !== undefined && principal.tenant !== options.tenant) throw new AppError('DENIED')
      return principal
    }
    if (!req) throw new AppError('UNAUTHORIZED')
    let candidate: Principal | null
    try {
      candidate = await options.authenticate(req)
    } catch {
      candidate = null
    }
    if (!candidate) throw new AppError('UNAUTHORIZED')
    let principal: Principal
    try {
      principal = identity(candidate)
    } catch {
      throw new AppError('UNAUTHORIZED')
    }
    if (options.tenant !== undefined && principal.tenant !== options.tenant) throw new AppError('DENIED')
    return principal
  }

  async function result(status: number, body: Record<string, unknown>): Promise<InboundWebhookResult> {
    return { status, body }
  }

  async function handle(request: WebhookHttpRequest, req?: IncomingMessage): Promise<InboundWebhookResult> {
    try {
      if (!isPlain(request)) invalid()
      const method = (request.method ?? 'POST').toUpperCase()
      if (method !== 'POST') return result(405, { error: 'METHOD_NOT_ALLOWED' })
      if (request.url !== undefined) {
        let pathname: string
        try {
          pathname = new URL(request.url, 'http://localhost').pathname
        } catch {
          return result(404, { error: 'NOT_FOUND' })
        }
        if (pathname !== path) return result(404, { error: 'NOT_FOUND' })
      }
      const headers = isPlain(request.headers) ? request.headers : {}
      if (!isJsonContentType(headerValue(headers, 'content-type'))) return result(415, { error: 'UNSUPPORTED_MEDIA_TYPE' })
      const raw = typeof request.body === 'string' ? Buffer.from(request.body, 'utf8') : request.body
      if (!Buffer.isBuffer(raw)) return result(400, { error: 'INVALID_INPUT' })
      if (raw.length > maxBodyBytes) return result(413, { error: 'BODY_TOO_LARGE' })
      const principal = await authenticate(req)
      const timestampText = headerValue(headers, names.timestamp)
      const signatureText = headerValue(headers, names.signature)
      if (!timestampText || !/^\d{1,12}$/.test(timestampText) || !signatureText) return result(401, { error: 'UNAUTHORIZED' })
      const timestamp = Number(timestampText)
      const received = clock()
      if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || Math.abs(received - timestamp * 1000) > toleranceMs)
        return result(401, { error: 'UNAUTHORIZED' })
      const expectedSignature = signatureText.startsWith('sha256=') ? signatureText.slice(7) : ''
      if (!HEX.test(expectedSignature)) return result(401, { error: 'UNAUTHORIZED' })
      let secret: string
      try {
        secret = await resolveSecret()
      } catch {
        return result(401, { error: 'UNAUTHORIZED' })
      }
      const expected = createHmac('sha256', secret).update(timestampText + '.').update(raw).digest()
      const provided = Buffer.from(expectedSignature, 'hex')
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return result(401, { error: 'UNAUTHORIZED' })
      let payload: unknown
      try {
        payload = JSON.parse(raw.toString('utf8'))
      } catch {
        return result(400, { error: 'INVALID_INPUT' })
      }
      let eventId = headerValue(headers, names.eventId)
      if (eventId === undefined && isPlain(payload) && typeof payload.id === 'string') eventId = payload.id
      if (eventId === undefined && isPlain(payload) && typeof payload.eventId === 'string') eventId = payload.eventId
      if (typeof eventId !== 'string' || !eventId.trim() || eventId.length > 128 || /[\u0000-\u001f\u007f]/.test(eventId))
        return result(400, { error: 'INVALID_INPUT' })
      let eventType = headerValue(headers, names.eventType)
      if (eventType === undefined && isPlain(payload)) {
        if (typeof payload.type === 'string') eventType = payload.type
        else if (typeof payload.event === 'string') eventType = payload.event
      }
      if (eventType !== undefined && (typeof eventType !== 'string' || !eventType.trim() || eventType.length > 128 || /[\u0000-\u001f\u007f]/.test(eventType)))
        return result(400, { error: 'INVALID_INPUT' })
      const key = principal.tenant + ':' + eventId
      let seen = false
      try {
        seen = (await dedupe.has(key)) === true
      } catch {
        return result(500, { error: 'TOOL_FAILED' })
      }
      if (seen) return result(200, { ok: true, duplicate: true })
      const expiresAt = received + dedupeTtlMs
      try {
        await dedupe.add(key, expiresAt)
      } catch {
        return result(500, { error: 'TOOL_FAILED' })
      }
      const event: InboundWebhookEvent = {
        id: eventId,
        ...(eventType !== undefined && { type: eventType }),
        payload,
        headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), Array.isArray(value) ? (value[0] ?? '') : (value ?? '')])),
        receivedAt: new Date(received).toISOString(),
        tenant: principal.tenant,
        principal,
      }
      try {
        await options.onEvent(event, {})
      } catch (error) {
        try {
          await dedupe.remove?.(key)
        } catch {
          /* dedupe cleanup is best-effort */
        }
        const code = error instanceof AppError ? error.code : 'TOOL_FAILED'
        const status = code === 'INVALID_INPUT' ? 400 : code === 'DENIED' ? 403 : code === 'NOT_FOUND' ? 404 : code === 'BODY_TOO_LARGE' ? 413 : 500
        return result(status, { error: code })
      }
      return result(200, { ok: true, duplicate: false })
    } catch (error) {
      if (error instanceof AppError) {
        const status = error.code === 'UNAUTHORIZED' ? 401 : error.code === 'DENIED' ? 403 : error.code === 'INVALID_INPUT' ? 400 : 500
        return result(status, { error: error.code })
      }
      return result(500, { error: 'RUNTIME_FAILED' })
    }
  }

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const chunks: Buffer[] = []
      let size = 0
      let tooLarge = false
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > maxBodyBytes) {
          tooLarge = true
          req.resume()
          break
        }
        chunks.push(buffer)
      }
      if (tooLarge) {
        const body = JSON.stringify({ error: 'BODY_TOO_LARGE' })
        res.writeHead(413, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' })
        res.end(body)
        return
      }
      const headers: Record<string, string | string[] | undefined> = {}
      for (const [key, value] of Object.entries(req.headers)) headers[key] = value
      const outcome = await handle({
        method: req.method,
        headers,
        body: Buffer.concat(chunks),
        ...(req.url !== undefined && { url: req.url }),
      }, req)
      const body = JSON.stringify(outcome.body)
      if (res.writableEnded) return
      res.writeHead(outcome.status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
      })
      res.end(body)
    } catch {
      if (!res.writableEnded) {
        const body = JSON.stringify({ error: 'RUNTIME_FAILED' })
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
        res.end(body)
      }
    }
  }

  return {
    path,
    handle,
    handler,
    listen(port = 0, host = '127.0.0.1'): Promise<InboundWebhookListenResult> {
      return new Promise((resolvePromise, reject) => {
        const server = createServer((req, res) => { void handler(req, res) })
        server.once('error', reject)
        server.listen(port, host, () => {
          const address = server.address()
          if (!address || typeof address === 'string') {
            server.close()
            reject(new AppError('RUNTIME_FAILED', 'Webhook listen'))
            return
          }
          resolvePromise({
            server,
            port: address.port,
            url: 'http://' + host + ':' + address.port + path,
            close: async () => {
              server.closeAllConnections?.()
              await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
            },
          })
        })
      })
    },
  }
}
