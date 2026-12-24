/**
 * HTTP sidecar / OpenAPI write-guardrail gateway.
 *
 * A self-contained `node:http` adapter over the guardrail kernel or the MCP approval
 * proxy. It exposes the guarded write flow as strict JSON endpoints:
 *
 *   POST /v1/authorize       guardrail.call (reads execute; writes request approval)
 *   POST /v1/approve         reviewer decides a pending request (approve executes once)
 *   POST /v1/execute         guardrail.call; writes stay approval-gated, never raw execute
 *   GET  /v1/receipts/:key   tenant-scoped receipt lookup (requires the shared receipt store)
 *   POST /v1/reconcile       read-only reconcile by requestId, or receipt lookup by key
 *   GET  /v1/audit           tenant-scoped, bounded audit events (no args/output/secrets)
 *
 * Security defaults: authentication is required; without an `authenticate` callback or
 * bearer-token configuration every request fails closed with `NOT_CONFIGURED`. The
 * gateway is not an identity provider: token validation, TLS termination, OAuth and
 * durable rate limiting belong to the surrounding deployment. It never logs request
 * bodies, arguments, outputs, headers or tokens.
 */
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import {
  GUARDRAIL_ERROR_DEFAULTS,
  GuardrailError,
  isGuardrailErrorCode,
  type GuardrailErrorCode,
} from './errors.js'
import {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MAX_TOOL_NAME,
  isPlainObject,
  validateIdempotencyKey,
  type MaybePromise,
} from './internal.js'
import { identity, type GuardrailPrincipal } from './principal.js'
import type {
  ApprovalView,
  AuditEvent,
  AuditSink,
  GuardrailCallResult,
  GuardrailDecision,
  GuardrailDecisionResult,
  GuardrailReconcileResult,
  GuardrailResumeResult,
  WriteGuardrail,
} from './kernel.js'
import type { Receipt, ReceiptStore } from './stores.js'

export type GuardrailHttpDecideResult = GuardrailDecisionResult
export type GuardrailHttpCallResult = GuardrailCallResult
export type GuardrailHttpReconcileResult = GuardrailReconcileResult
export type GuardrailHttpResumeResult = GuardrailResumeResult

/**
 * Structural adapter surface accepted by the gateway. Both `WriteGuardrail` and the
 * MCP approval proxy satisfy it; the gateway does not import `./mcp.js`, so the root
 * entry stays MCP/framework-free.
 */
export interface GuardrailHttpAdapter {
  call(
    principal: GuardrailPrincipal,
    toolName: string,
    input: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<GuardrailCallResult>
  decide(
    principal: GuardrailPrincipal,
    requestId: string,
    decision: GuardrailDecision,
    options?: { signal?: AbortSignal },
  ): Promise<GuardrailDecisionResult>
  reconcile(
    principal: GuardrailPrincipal,
    requestId: string,
    options?: { signal?: AbortSignal },
  ): Promise<GuardrailReconcileResult>
  resume(
    principal: GuardrailPrincipal,
    requestId: string,
    options?: { signal?: AbortSignal },
  ): Promise<GuardrailResumeResult>
  auditEvents(): AuditEvent[]
  approvals(): readonly unknown[]
  describeTools?(): readonly { name: string; readOnly: boolean; destructive: boolean; description?: string }[]
}

export interface GuardrailHttpAuthContext {
  requestId: string
  method: string
  path: string
  headers: IncomingMessage['headers']
}

/** Resolve the authenticated principal from request metadata. Return null/undefined to deny (401). */
export type GuardrailHttpAuthenticate = (
  context: GuardrailHttpAuthContext,
) => MaybePromise<GuardrailPrincipal | null | undefined>

/** Validate a Bearer token. Return null/undefined for an unknown token (401). */
export type GuardrailHttpBearerValidator = (
  token: string,
  context: GuardrailHttpAuthContext,
) => MaybePromise<GuardrailPrincipal | null | undefined>

export interface GuardrailHttpRateLimit {
  /** Maximum requests per principal per window. */
  max: number
  /** Fixed window in milliseconds. */
  windowMs: number
}

export interface GuardrailHttpGatewayOptions {
  /** Guardrail kernel instance. Provide exactly one of `guardrail` or `mcp`. */
  guardrail?: WriteGuardrail
  /** MCP approval proxy (or another structurally compatible adapter). */
  mcp?: GuardrailHttpAdapter
  /** Full authentication callback; takes precedence over bearer options. */
  authenticate?: GuardrailHttpAuthenticate
  /** Injectable Bearer token validator. */
  validateBearerToken?: GuardrailHttpBearerValidator
  /** Static token → principal map (compared with a constant-time equality check). */
  bearerTokens?: Readonly<Record<string, GuardrailPrincipal>>
  /** If set, only principals with this tenant may use the gateway. */
  tenant?: string
  /** Maximum request body bytes (default 64 KiB, 256..1 MiB). */
  maxBodyBytes?: number
  /** Per-request operation deadline in ms (default 15 s, 100..60 s). */
  timeoutMs?: number
  /** Per-principal fixed-window rate limit; `false` disables it (default 120/min). */
  rateLimit?: GuardrailHttpRateLimit | false
  /** Best-effort gateway-level audit sink (transport/auth/rate-limit denials only). */
  audit?: AuditSink
  /**
   * The receipt store used by the guardrail/MCP proxy. Required for
   * `GET /v1/receipts/:key`; without it the route fails closed with `NOT_CONFIGURED`.
   */
  receiptStore?: ReceiptStore
  /** Maximum audit events retained and returned by `GET /v1/audit` (default 200). */
  maxAuditEvents?: number
}

export interface GuardrailHttpRoute {
  readonly method: 'GET' | 'POST'
  readonly path: string
  readonly description: string
}

export interface GuardrailHttpListenResult {
  readonly port: number
  readonly host: string
  readonly url: string
}

export interface GuardrailHttpGateway {
  /** Node request handler; usable directly or through `listen()`. */
  handler(req: IncomingMessage, res: ServerResponse): Promise<void>
  /** Listen on loopback by default. Port 0 picks a free ephemeral port. */
  listen(port?: number, host?: string): Promise<GuardrailHttpListenResult>
  /** Close the HTTP server (and the MCP proxy when one was supplied). Idempotent. */
  close(): Promise<void>
  readonly routes: readonly GuardrailHttpRoute[]
}

const ROUTES: readonly GuardrailHttpRoute[] = Object.freeze([
  Object.freeze({ method: 'POST' as const, path: '/v1/authorize', description: 'Authorize a read or file a write approval request' }),
  Object.freeze({ method: 'POST' as const, path: '/v1/approve', description: 'Reviewer approves or rejects a pending request; approval executes once' }),
  Object.freeze({ method: 'POST' as const, path: '/v1/execute', description: 'Run a tool through the guardrail; writes stay approval-gated' }),
  Object.freeze({ method: 'GET' as const, path: '/v1/receipts/:key', description: 'Tenant-scoped receipt lookup by hashed receipt key' }),
  Object.freeze({ method: 'POST' as const, path: '/v1/reconcile', description: 'Read-only reconcile by requestId, or receipt lookup by key' }),
  Object.freeze({ method: 'GET' as const, path: '/v1/audit', description: 'Tenant-scoped, bounded audit events without args/output/secrets' }),
])

const DEFAULT_MAX_BODY_BYTES = 64 * 1024
const MAX_BODY_BYTES_LIMIT = 1024 * 1024
const DEFAULT_MAX_AUDIT_EVENTS = 200
const MAX_AUDIT_EVENTS_LIMIT = 1000

function invalid(detail: string): never {
  throw new GuardrailError('INVALID_INPUT', detail)
}

function isNonEmptyString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value)
}

function validateTenant(value: unknown): string {
  if (!isNonEmptyString(value, 256)) invalid('Invalid gateway tenant')
  return value
}

function validateRateLimit(value: unknown): GuardrailHttpRateLimit | false {
  if (value === false) return false
  if (value === undefined) return { max: 120, windowMs: 60_000 }
  if (!isPlainObject(value) || Object.keys(value).some((key) => key !== 'max' && key !== 'windowMs'))
    invalid('Invalid rate limit')
  const max = value.max
  const windowMs = value.windowMs
  if (!Number.isInteger(max) || (max as number) < 1 || (max as number) > 10_000) invalid('Invalid rate limit')
  if (!Number.isInteger(windowMs) || (windowMs as number) < 100 || (windowMs as number) > 3_600_000) invalid('Invalid rate limit')
  return { max: max as number, windowMs: windowMs as number }
}

function validateAuthOptions(options: GuardrailHttpGatewayOptions): void {
  if (options.authenticate !== undefined && typeof options.authenticate !== 'function') invalid('Invalid authenticate callback')
  if (options.validateBearerToken !== undefined && typeof options.validateBearerToken !== 'function')
    invalid('Invalid bearer token validator')
  if (options.bearerTokens !== undefined) {
    if (!isPlainObject(options.bearerTokens) || Object.keys(options.bearerTokens).length > 1000) invalid('Invalid bearer tokens')
    for (const [token, principal] of Object.entries(options.bearerTokens)) {
      if (typeof token !== 'string' || token.length < 1 || token.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(token))
        invalid('Invalid bearer token')
      identity(principal)
    }
  }
}

function validateAdapter(value: GuardrailHttpGatewayOptions['guardrail'] | GuardrailHttpGatewayOptions['mcp']): GuardrailHttpAdapter {
  if (!isPlainObject(value)) invalid('Invalid guardrail adapter')
  for (const name of ['call', 'decide', 'reconcile', 'resume', 'auditEvents', 'approvals'] as const) {
    if (typeof (value as unknown as Record<string, unknown>)[name] !== 'function') invalid('Invalid guardrail adapter')
  }
  return value as GuardrailHttpAdapter
}

function tokenEquals(expected: string, provided: string): boolean {
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(provided, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

function parseBearer(header: IncomingMessage['headers']['authorization']): string | undefined {
  if (typeof header !== 'string') return undefined
  const match = /^Bearer[ \t]+([^\s]+)$/i.exec(header.trim())
  if (!match) return undefined
  const token = match[1]
  return token.length >= 1 && token.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(token) ? token : undefined
}

function contentTypeIsJson(header: IncomingMessage['headers']['content-type']): boolean {
  if (typeof header !== 'string') return false
  const parts = header.split(';').map((part) => part.trim())
  if (parts[0]?.toLowerCase() !== 'application/json') return false
  for (const part of parts.slice(1)) {
    if (!part) continue
    const [name, ...rest] = part.split('=')
    if (name.trim().toLowerCase() !== 'charset') return false
    const charset = rest.join('=').trim().replace(/^"|"$/g, '').toLowerCase()
    if (charset !== 'utf-8') return false
  }
  return true
}

function contentEncodingIsIdentity(header: IncomingMessage['headers']['content-encoding']): boolean {
  if (header === undefined) return true
  if (typeof header !== 'string') return false
  const value = header.trim().toLowerCase()
  return value === '' || value === 'identity'
}

function declaredContentLength(req: IncomingMessage): number | undefined {
  const header = req.headers['content-length']
  if (header === undefined) return undefined
  if (typeof header !== 'string' || !/^(?:0|[1-9]\d{0,9})$/.test(header.trim())) invalid('Invalid content length')
  return Number(header.trim())
}

function readBody(req: IncomingMessage, maxBodyBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false
    let total = 0
    const chunks: Buffer[] = []
    const finish = (error: GuardrailError | null, body?: Buffer): void => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(body ?? Buffer.alloc(0))
    }
    let declared: number | undefined
    try {
      declared = declaredContentLength(req)
    } catch (error) {
      req.resume()
      finish(error instanceof GuardrailError ? error : new GuardrailError('INVALID_INPUT', 'Invalid content length'))
      return
    }
    if (declared !== undefined && declared > maxBodyBytes) {
      req.resume()
      finish(new GuardrailError('BODY_TOO_LARGE'))
      return
    }
    req.on('data', (chunk: Buffer) => {
      if (settled) return
      total += chunk.length
      if (total > maxBodyBytes) {
        req.resume()
        finish(new GuardrailError('BODY_TOO_LARGE'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => finish(null, Buffer.concat(chunks)))
    req.on('aborted', () => finish(new GuardrailError('ABORTED')))
    req.on('error', () => finish(new GuardrailError('ABORTED')))
  })
}

function parseJsonBody(buffer: Buffer): Record<string, unknown> {
  if (buffer.length === 0) invalid('Missing JSON body')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    invalid('Invalid JSON body')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    invalid('Invalid JSON body')
  }
  if (!isPlainObject(parsed)) invalid('JSON body must be an object')
  return parsed
}

function onlyKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) invalid('Unknown request field')
  }
}

function bodyPrincipal(body: Record<string, unknown>, authenticated: GuardrailPrincipal): GuardrailPrincipal {
  if (body.principal === undefined) return authenticated
  const claimed = identity(body.principal)
  if (claimed.tenant !== authenticated.tenant || claimed.user !== authenticated.user) {
    throw new GuardrailError('DENIED', 'Body principal does not match the authenticated principal')
  }
  return authenticated
}

function requiredTool(body: Record<string, unknown>): string {
  if (!isNonEmptyString(body.tool, MAX_TOOL_NAME)) invalid('Invalid tool name')
  return body.tool
}

function argsObject(body: Record<string, unknown>): Record<string, unknown> {
  if (body.args === undefined) return {}
  if (!isPlainObject(body.args)) invalid('Invalid tool arguments')
  return body.args
}

function requiredRequestId(body: Record<string, unknown>): string {
  if (!isNonEmptyString(body.requestId, 256)) invalid('Invalid requestId')
  return body.requestId
}

function requiredDecision(body: Record<string, unknown>): GuardrailDecision {
  if (body.decision !== 'approve' && body.decision !== 'reject') invalid('Invalid approval decision')
  return body.decision
}

function validReceiptKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,256}$/.test(value)) invalid('Invalid receipt key')
  return value
}

interface ResolvedError {
  code: GuardrailErrorCode
  status: number
  retryable: boolean
  hint: string
  detail?: string
}

function resolveError(error: unknown): ResolvedError {
  if (error instanceof GuardrailError && isGuardrailErrorCode(error.code)) {
    const code = error.code
    const defaults = GUARDRAIL_ERROR_DEFAULTS[code]
    return {
      code,
      status: defaults.status,
      retryable: defaults.retryable,
      hint: defaults.hint,
      ...(typeof error.detail === 'string' && error.detail.trim() ? { detail: error.detail.slice(0, 200) } : {}),
    }
  }
  const defaults = GUARDRAIL_ERROR_DEFAULTS.RUNTIME_FAILED
  return { code: 'RUNTIME_FAILED', status: defaults.status, retryable: defaults.retryable, hint: defaults.hint }
}

function requestPath(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? '/', 'http://guardrail.local').pathname
  } catch {
    return ''
  }
}

function auditCopy(event: AuditEvent): AuditEvent {
  return { ...event }
}

/** Create the HTTP sidecar gateway. */
export function createGuardrailHttpGateway(options: GuardrailHttpGatewayOptions): GuardrailHttpGateway {
  const rawOptions: unknown = options
  if (!isPlainObject(rawOptions)) invalid('Invalid gateway options')
  const allowed = new Set([
    'guardrail', 'mcp', 'authenticate', 'validateBearerToken', 'bearerTokens', 'tenant',
    'maxBodyBytes', 'timeoutMs', 'rateLimit', 'audit', 'receiptStore', 'maxAuditEvents',
  ])
  for (const key of Object.keys(rawOptions)) {
    if (!allowed.has(key)) invalid('Invalid gateway options')
  }
  if ((options.guardrail === undefined) === (options.mcp === undefined)) invalid('Provide exactly one of guardrail or mcp')
  const adapter = validateAdapter(options.guardrail ?? options.mcp)
  const mcpOwned = options.mcp !== undefined
  validateAuthOptions(options)
  const tenant = options.tenant === undefined ? undefined : validateTenant(options.tenant)
  const maxBodyBytes = options.maxBodyBytes === undefined ? DEFAULT_MAX_BODY_BYTES : options.maxBodyBytes
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 256 || maxBodyBytes > MAX_BODY_BYTES_LIMIT)
    invalid('Invalid body limit')
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > MAX_TIMEOUT_MS) invalid('Invalid timeout')
  const rateLimit = validateRateLimit(options.rateLimit)
  const maxAuditEvents = options.maxAuditEvents === undefined ? DEFAULT_MAX_AUDIT_EVENTS : options.maxAuditEvents
  if (!Number.isInteger(maxAuditEvents) || maxAuditEvents < 1 || maxAuditEvents > MAX_AUDIT_EVENTS_LIMIT)
    invalid('Invalid audit limit')
  if (options.audit !== undefined && typeof options.audit !== 'function') invalid('Invalid audit sink')
  if (options.receiptStore !== undefined) {
    if (
      !isPlainObject(options.receiptStore) ||
      typeof options.receiptStore.read !== 'function' ||
      typeof options.receiptStore.compareAndSwap !== 'function'
    )
      invalid('Invalid receipt store')
  }
  const bearerEntries = options.bearerTokens === undefined ? [] : Object.entries(options.bearerTokens)
  const receiptStore = options.receiptStore
  const gatewayEvents: AuditEvent[] = []
  const rateWindows = new Map<string, { start: number; count: number }>()
  let server: Server | undefined
  let closing: Promise<void> | undefined

  function recordGateway(event: Omit<AuditEvent, 'at'>): void {
    const clean: AuditEvent = {
      ...event,
      at: new Date().toISOString(),
      ...(typeof event.tenant === 'string' && { tenant: event.tenant }),
      ...(typeof event.user === 'string' && { user: event.user }),
      ...(typeof event.tool === 'string' && { tool: event.tool }),
      ...(typeof event.requestId === 'string' && { requestId: event.requestId }),
      ...(typeof event.key === 'string' && { key: event.key }),
      ...(typeof event.decision === 'string' && { decision: event.decision }),
      ...(typeof event.status === 'string' && { status: event.status }),
      ...(typeof event.code === 'string' && { code: event.code }),
      ...(typeof event.readOnly === 'boolean' && { readOnly: event.readOnly }),
      ...(typeof event.replayed === 'boolean' && { replayed: event.replayed }),
    }
    gatewayEvents.push(clean)
    if (gatewayEvents.length > maxAuditEvents) gatewayEvents.shift()
    if (options.audit) {
      try {
        void Promise.resolve(options.audit(auditCopy(clean))).catch(() => {})
      } catch {
        /* audit is best-effort and never changes an outcome */
      }
    }
  }

  function deny(principal: GuardrailPrincipal | undefined, requestId: string, code: GuardrailErrorCode, tool?: string): void {
    recordGateway({
      type: 'deny',
      ...(principal && { tenant: principal.tenant, user: principal.user }),
      ...(tool && { tool }),
      requestId,
      code,
    })
  }

  async function authenticate(req: IncomingMessage, context: GuardrailHttpAuthContext): Promise<GuardrailPrincipal> {
    try {
      let value: GuardrailPrincipal | null | undefined
      if (options.authenticate) {
        value = await options.authenticate(context)
      } else if (options.validateBearerToken) {
        const token = parseBearer(req.headers.authorization)
        if (token === undefined) throw new GuardrailError('UNAUTHORIZED')
        value = await options.validateBearerToken(token, context)
      } else if (bearerEntries.length > 0) {
        const token = parseBearer(req.headers.authorization)
        if (token === undefined) throw new GuardrailError('UNAUTHORIZED')
        for (const [expected, principal] of bearerEntries) {
          if (tokenEquals(expected, token)) {
            value = principal
            break
          }
        }
        if (value === undefined) value = null
      } else {
        throw new GuardrailError('NOT_CONFIGURED', 'HTTP gateway authentication is not configured')
      }
      if (value === null || value === undefined) throw new GuardrailError('UNAUTHORIZED')
      const principal = identity(value)
      if (tenant !== undefined && principal.tenant !== tenant) throw new GuardrailError('DENIED')
      return principal
    } catch (error) {
      if (error instanceof GuardrailError) throw error
      throw new GuardrailError('UNAUTHORIZED')
    }
  }

  function checkRateLimit(principal: GuardrailPrincipal, requestId: string): void {
    if (rateLimit === false) return
    const now = Date.now()
    if (rateWindows.size > 1000) {
      for (const [key, entry] of rateWindows) {
        if (now - entry.start >= rateLimit.windowMs) rateWindows.delete(key)
      }
    }
    const key = principal.tenant + '\u0000' + principal.user
    const entry = rateWindows.get(key)
    if (!entry || now - entry.start >= rateLimit.windowMs) {
      rateWindows.set(key, { start: now, count: 1 })
      return
    }
    if (entry.count >= rateLimit.max) {
      deny(principal, requestId, 'QUOTA_EXCEEDED')
      throw new GuardrailError('QUOTA_EXCEEDED', 'Rate limit exceeded')
    }
    entry.count += 1
  }

  function sendJson(
    res: ServerResponse,
    status: number,
    body: unknown,
    requestId: string,
    extraHeaders: Record<string, string> = {},
  ): void {
    if (res.headersSent || res.writableEnded) return
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(Buffer.byteLength(payload, 'utf8')),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-request-id': requestId,
      ...extraHeaders,
    })
    res.end(payload)
  }

  function sendError(res: ServerResponse, error: unknown, requestId: string, principal?: GuardrailPrincipal): void {
    const resolved = resolveError(error)
    if (res.headersSent || res.writableEnded) {
      if (!res.writableEnded) res.destroy()
      return
    }
    if (principal) deny(principal, requestId, resolved.code)
    sendJson(
      res,
      resolved.status,
      {
        requestId,
        error: {
          code: resolved.code,
          ...(resolved.detail ? { detail: resolved.detail } : {}),
          hint: resolved.hint,
          retryable: resolved.retryable,
        },
      },
      requestId,
      resolved.status === 429 ? { 'retry-after': '1' } : resolved.status === 413 || resolved.status >= 500 ? { connection: 'close' } : {},
    )
  }

  async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new GuardrailError('TIMEOUT'))
      }, timeoutMs)
      timer.unref?.()
    })
    try {
      return await Promise.race([run(controller.signal), deadline])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function noRequestBody(req: IncomingMessage): void {
    const length = req.headers['content-length']
    if (length !== undefined && length !== '0') invalid('This route does not accept a request body')
    if (req.headers['transfer-encoding'] !== undefined) invalid('This route does not accept a request body')
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = globalThis.crypto?.randomUUID?.() ?? `req-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const method = (req.method ?? '').toUpperCase()
    const path = requestPath(req)
    let principal: GuardrailPrincipal | undefined
    try {
      // Route resolution first: unknown paths are 404, documented paths with a wrong
      // method are 405. No request data is read before authentication succeeds.
      const receiptMatch = /^\/v1\/receipts\/([^/]+)$/.exec(path)
      const route:
        | { kind: 'authorize' | 'approve' | 'execute' | 'reconcile' | 'audit' | 'receipt'; method: 'GET' | 'POST'; key?: string }
        | undefined =
        path === '/v1/authorize'
          ? { kind: 'authorize', method: 'POST' }
          : path === '/v1/approve'
            ? { kind: 'approve', method: 'POST' }
            : path === '/v1/execute'
              ? { kind: 'execute', method: 'POST' }
              : path === '/v1/reconcile'
                ? { kind: 'reconcile', method: 'POST' }
                : path === '/v1/audit'
                  ? { kind: 'audit', method: 'GET' }
                  : receiptMatch
                    ? { kind: 'receipt', method: 'GET', key: receiptMatch[1] }
                    : undefined
      if (!route) {
        deny(undefined, requestId, 'NOT_FOUND')
        sendError(res, new GuardrailError('NOT_FOUND', 'Unknown endpoint'), requestId)
        return
      }
      if (method !== route.method) {
        deny(undefined, requestId, 'METHOD_NOT_ALLOWED')
        sendError(res, new GuardrailError('METHOD_NOT_ALLOWED', 'Use the documented method for this endpoint'), requestId)
        return
      }
      principal = await authenticate(req, { requestId, method, path, headers: req.headers })
      checkRateLimit(principal, requestId)

      if (route.kind === 'audit') {
        noRequestBody(req)
        const limitParam = new URL(req.url ?? '/', 'http://guardrail.local').searchParams.get('limit')
        let limit = Math.min(100, maxAuditEvents)
        if (limitParam !== null) {
          if (!/^[1-9]\d{0,3}$/.test(limitParam)) invalid('Invalid audit limit')
          limit = Math.min(Number(limitParam), maxAuditEvents)
        }
        const events = [...adapter.auditEvents().map(auditCopy), ...gatewayEvents.map(auditCopy)]
          .filter((event) => event.tenant === principal!.tenant)
          .sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0))
          .slice(-limit)
        sendJson(res, 200, { requestId, events, count: events.length, bounded: true }, requestId)
        return
      }

      if (route.kind === 'receipt') {
        noRequestBody(req)
        if (!receiptStore) {
          throw new GuardrailError('NOT_CONFIGURED', 'Receipt reads require the receiptStore used by the guardrail')
        }
        let key: string
        try {
          key = validReceiptKey(decodeURIComponent(route.key ?? ''))
        } catch (error) {
          if (error instanceof GuardrailError) throw error
          invalid('Invalid receipt key')
        }
        const receipt = await receiptStore.read(key)
        if (!receipt || receipt.tenant !== principal.tenant) throw new GuardrailError('NOT_FOUND', 'Receipt not found')
        sendJson(res, 200, { requestId, receipt }, requestId)
        return
      }

      // POST routes: strict application/json, bounded body, strict fields.
      if (!contentEncodingIsIdentity(req.headers['content-encoding'])) throw new GuardrailError('UNSUPPORTED_MEDIA_TYPE')
      if (!contentTypeIsJson(req.headers['content-type'])) throw new GuardrailError('UNSUPPORTED_MEDIA_TYPE')
      const rawBody = await readBody(req, maxBodyBytes)
      const body = parseJsonBody(rawBody)

      if (route.kind === 'authorize') {
        onlyKeys(body, ['principal', 'tool', 'args'])
        principal = bodyPrincipal(body, principal)
        const tool = requiredTool(body)
        const args = argsObject(body)
        const result = await withTimeout((signal) => adapter.call(principal!, tool, args, { signal }))
        sendJson(res, 200, { requestId, result }, requestId)
        return
      }
      if (route.kind === 'approve') {
        onlyKeys(body, ['principal', 'requestId', 'decision'])
        principal = bodyPrincipal(body, principal)
        const approvalRequestId = requiredRequestId(body)
        const decision = requiredDecision(body)
        const result = await withTimeout((signal) => adapter.decide(principal!, approvalRequestId, decision, { signal }))
        sendJson(res, 200, { requestId, result }, requestId)
        return
      }
      if (route.kind === 'execute') {
        onlyKeys(body, ['principal', 'tool', 'args', 'idempotencyKey'])
        principal = bodyPrincipal(body, principal)
        const tool = requiredTool(body)
        let args = argsObject(body)
        if (body.idempotencyKey !== undefined) {
          const key = validateIdempotencyKey(body.idempotencyKey)
          if (args.idempotencyKey !== undefined && args.idempotencyKey !== key)
            invalid('idempotencyKey does not match args.idempotencyKey')
          if (args.idempotencyKey === undefined) args = { ...args, idempotencyKey: key }
        }
        const result = await withTimeout((signal) => adapter.call(principal!, tool, args, { signal }))
        sendJson(res, 200, { requestId, result }, requestId)
        return
      }
      // reconcile
      onlyKeys(body, ['principal', 'requestId', 'key'])
      principal = bodyPrincipal(body, principal)
      if (body.requestId !== undefined) {
        const approvalRequestId = requiredRequestId(body)
        const result = await withTimeout((signal) => adapter.reconcile(principal!, approvalRequestId, { signal }))
        sendJson(res, 200, { requestId, result }, requestId)
        return
      }
      if (body.key === undefined) invalid('Provide requestId or key')
      if (!receiptStore) throw new GuardrailError('NOT_CONFIGURED', 'Receipt reads require the receiptStore used by the guardrail')
      const receiptKey = validReceiptKey(body.key)
      const receipt = await receiptStore.read(receiptKey)
      if (!receipt || receipt.tenant !== principal.tenant) throw new GuardrailError('NOT_FOUND', 'Receipt not found')
      const result: GuardrailHttpReconcileResult | { status: 'completed' | 'failed' | 'pending'; receipt: Receipt; output?: unknown; needsReconcile?: true } =
        receipt.status === 'completed'
          ? { status: 'completed', receipt, output: receipt.output }
          : receipt.status === 'failed'
            ? { status: 'failed', receipt }
            : { status: 'pending', receipt, needsReconcile: true }
      sendJson(res, 200, { requestId, result }, requestId)
    } catch (error) {
      const resolved = resolveError(error)
      if (resolved.code === 'BODY_TOO_LARGE') req.resume()
      if (principal) deny(principal, requestId, resolved.code)
      sendError(res, error, requestId, principal)
    }
  }

  async function close(): Promise<void> {
    if (closing) return closing
    closing = (async () => {
      const current = server
      server = undefined
      if (current) {
        await new Promise<void>((resolve) => {
          current.close(() => resolve())
          current.closeAllConnections?.()
        })
      }
      if (mcpOwned) {
        try {
          await (adapter as GuardrailHttpAdapter & { close?: () => Promise<void> }).close?.()
        } catch {
          /* close is best-effort */
        }
      }
    })()
    return closing
  }

  return {
    handler: handle,
    async listen(port = 0, host = '127.0.0.1') {
      if (server) invalid('Gateway is already listening')
      if (!Number.isInteger(port) || port < 0 || port > 65_535) invalid('Invalid port')
      if (!isNonEmptyString(host, 255) || /\s/.test(host)) invalid('Invalid host')
      const next = createServer((req, res) => {
        void handle(req, res)
      })
      next.requestTimeout = Math.max(timeoutMs * 2, 1000)
      server = next
      try {
        await new Promise<void>((resolve, reject) => {
          next.once('error', reject)
          next.listen(port, host, () => {
            next.off('error', reject)
            resolve()
          })
        })
      } catch {
        server = undefined
        await new Promise<void>((resolve) => next.close(() => resolve())).catch(() => {})
        throw new GuardrailError('RUNTIME_FAILED', 'HTTP gateway failed to listen')
      }
      const address = next.address()
      if (!address || typeof address === 'string') {
        await close()
        throw new GuardrailError('RUNTIME_FAILED', 'HTTP gateway has no address')
      }
      const actualHost = address.address
      const urlHost = actualHost.includes(':') ? `[${actualHost}]` : actualHost
      return { port: address.port, host: actualHost, url: `http://${urlHost}:${address.port}` }
    },
    close,
    routes: ROUTES,
  } satisfies GuardrailHttpGateway
}
