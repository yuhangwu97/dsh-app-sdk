import { createHash, createHmac, randomUUID } from 'node:crypto'
import * as oauth from 'oauth4webapi'
import { z } from 'zod'
import { endpoint, idInput, invalid, segment } from '@yuhangwu97/dsh-app-sdk/internal/connectors/base.js'
import { bounded } from '@yuhangwu97/dsh-app-sdk/internal/connectors/openapi.js'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { readResponse } from '@yuhangwu97/dsh-app-sdk/internal/runtime/response-json.js'

// Only public metadata goes into a plan. Resolve the actual secret for each operation.
const scope = z.string().max(1024).refine(value =>
  value.split(' ').every(part => /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(part)))
const fixedPath = (path: string) => path.startsWith('/') && path.slice(1).split('/').every(part => segment.test(part))
const absoluteEndpoint = (value: string) => {
  const url = URL.parse(value)
  return !!url && url.protocol === 'https:' && url.origin + url.pathname === value &&
    url.hostname !== 'example.invalid' && fixedPath(url.pathname)
}

/** A separate identity server is trusted for one API origin and one exact token endpoint. */
export const oauthRoutes = z.array(z.strictObject({
  origin: z.string().max(2048).refine(s => s.startsWith('https://') && URL.parse(s)?.origin === s),
  endpoint: z.string().max(1024).refine(absoluteEndpoint),
})).max(64)
export type OAuthRoute = z.infer<typeof oauthRoutes>[number]

export const connectorProfile = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('oauth2'), clientId: z.string().regex(/^[!-~]{1,256}$/),
    path: z.string().max(1024).refine(path => fixedPath(path) || absoluteEndpoint(path)),
    mode: z.enum(['basic', 'post']), scope: scope.optional(),
  }),
  z.strictObject({
    kind: z.literal('basic'), username: z.string().regex(/^[!-~]{1,128}$/).refine(s => !s.includes(':')),
  }),
  z.strictObject({ kind: z.literal('hmac'), keyId: idInput }),
])
export type ConnectorProfile = z.infer<typeof connectorProfile>
type OAuthProfile = Extract<ConnectorProfile, { kind: 'oauth2' }>
type Source = {
  routes?: readonly OAuthRoute[]
  tenant: string; id: string; revision: string; baseURL: string; profile: ConnectorProfile; token: string
}
type RequestParts = { method: string; url: URL; headers: Headers; body?: string; signal: AbortSignal }

export function checkProfileSecret(profile: ConnectorProfile, token: string) {
  if (typeof token !== 'string' || !/^[!-~]{1,8192}$/.test(token) ||
      (profile.kind === 'hmac' && token.length < 32)) invalid()
}

function denied(): never { throw new AppError('DENIED') }
function malformed(): never { throw new AppError('INVALID_OUTPUT') }

// OAuth client_credentials has no user session or refresh flow. Keep only a bounded,
// in-process lease on the Bearer token, never a provider response or a refresh token.
type Grant = { access: string; renewAt?: number; timer?: NodeJS.Timeout }
type Flight = { controller: AbortController; pending: Promise<Grant>; users: number }
const tokens = new Map<string, Grant>()
const flights = new Map<string, Flight>()
const deadline = 5000

function evict(key: string, grant = tokens.get(key)) {
  // A delayed 401 from the previous token must not evict a newer grant.
  if (grant && tokens.get(key) === grant) {
    clearTimeout(grant.timer)
    tokens.delete(key)
  }
}

export function checkIssuer(base: string, config: ConnectorProfile | undefined, routes: readonly OAuthRoute[]) {
  if (config?.kind !== 'oauth2' || config.path.startsWith('/')) return
  const origin = new URL(base).origin
  if (!routes.some(r => r.origin === origin && r.endpoint === config.path)) denied()
}

async function obtain(origin: string, profile: OAuthProfile, secret: string, signal: AbortSignal): Promise<Grant> {
  const started = Date.now()
  const target = profile.path.startsWith('/') ? origin + profile.path : profile.path
  const server = { issuer: new URL(target).origin, token_endpoint: target }
  const client = { client_id: profile.clientId }
  const authenticate = profile.mode === 'basic' ? oauth.ClientSecretBasic(secret) : oauth.ClientSecretPost(secret)
  const params = new URLSearchParams()
  if (profile.scope) params.set('scope', profile.scope)
  const response = await oauth.clientCredentialsGrantRequest(server, client, authenticate, params, {
    signal,
    [oauth.customFetch](url, init) {
      if (url !== server.token_endpoint) denied()
      return fetch(url, { ...init, redirect: 'error', credentials: 'omit', cache: 'no-store' })
    },
  })
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {})
    if ([400, 401, 403, 404].includes(response.status)) denied()
    throw new AppError('TOOL_FAILED')
  }
  // Bound both declared and streamed bytes before letting the OAuth processor parse JSON.
  const payload = await readResponse(response, 65536)
  const duration = (payload as { expires_in?: unknown } | null)?.expires_in
  if (duration !== undefined && typeof duration !== 'number' &&
      !(typeof duration === 'string' && /^[1-9]\d*$/.test(duration))) malformed()
  const grant = await oauth.processClientCredentialsResponse(server, client, Response.json(payload))
    .catch(malformed)
  const { access_token: access, token_type: type, expires_in: seconds } = grant
  if (type !== 'bearer' || access.length > 8192 || !/^[A-Za-z0-9._~+/-]+=*$/.test(access)) malformed()
  if (profile.scope && grant.scope !== undefined) {
    const expected = new Set(profile.scope.split(' '))
    const actual = new Set(grant.scope.split(' '))
    if (actual.size !== expected.size || [...actual].some(s => !expected.has(s))) denied()
  }
  if (seconds === undefined) return { access }
  if (!Number.isSafeInteger(seconds) || seconds < 1) malformed()
  const ttl = Math.min(seconds, 3600) * 1000
  const renewAt = started + ttl - Math.min(30000, ttl / 10)
  if (renewAt <= Date.now()) denied()
  return { access, renewAt }
}

async function acquire(key: string, signal: AbortSignal, request: (signal: AbortSignal) => Promise<Grant>) {
  const cached = tokens.get(key)
  if (cached?.renewAt && cached.renewAt > Date.now()) return cached
  evict(key)
  let flight = flights.get(key)
  if (!flight) {
    if (flights.size >= 64) throw new AppError('TENANT_BUSY')
    const controller = new AbortController()
    const pending = bounded(controller.signal, deadline, request).then(grant => {
      if (grant.renewAt && !controller.signal.aborted) {
        const oldest = tokens.size >= 256 && tokens.keys().next().value
        if (oldest) evict(oldest)
        tokens.set(key, grant)
        grant.timer = setTimeout(() => evict(key, grant), grant.renewAt - Date.now()).unref()
      }
      return grant
    }).finally(() => {
      if (flights.get(key)?.controller === controller) flights.delete(key)
    })
    flight = { controller, pending, users: 0 }
    flights.set(key, flight)
  }
  // Cancelling one caller does not cancel an exchange still needed by another caller.
  flight.users++
  try {
    return await bounded(signal, deadline, () => flight.pending)
  } finally {
    if (--flight.users === 0 && flights.get(key) === flight) {
      flights.delete(key)
      flight.controller.abort()
    }
  }
}

// RFC 9421 fixed profile: sign the final URI, method and every explicitly set
// header, including the RFC 9530 digest of the exact UTF-8 bytes sent on the wire.
function sign({ method, url, headers, body }: RequestParts, keyId: string, secret: string) {
  const digest = createHash('sha256').update(body ?? '').digest('base64')
  headers.set('content-digest', 'sha-256=:' + digest + ':')
  const fields = [['@method', method], ['@target-uri', url.href], ...headers.entries()]
  const names = fields.map(([name]) => '"' + name + '"').join(' ')
  const now = Math.floor(Date.now() / 1000)
  const params = '(' + names + ');created=' + now + ';expires=' + (now + 60) +
    ';nonce="' + randomUUID() + '";keyid="' + keyId + '";alg="hmac-sha256"'
  const base = fields.map(([name, value]) => '"' + name + '": ' + value)
  base.push('"@signature-params": ' + params)
  const signature = createHmac('sha256', secret).update(base.join('\n')).digest('base64')
  headers.set('signature-input', 'sig1=' + params)
  headers.set('signature', 'sig1=:' + signature + ':')
}

/** Add credentials only to the owned destination. A 401 invalidates, never replays a request. */
export function httpAuthorization({ tenant, id, revision, baseURL, profile, token, routes = [] }: Source) {
  const parsed = connectorProfile.safeParse(profile)
  const base = endpoint(baseURL)
  if (!parsed.success || !base.startsWith('https://') || !tenant || !id || !revision) invalid()
  const config = parsed.data
  const origin = new URL(base).origin
  checkProfileSecret(config, token)
  checkIssuer(base, config, routes)
  const key = createHash('sha256').update(JSON.stringify([tenant, id, revision, base, config, token])).digest('hex')
  return async (request: RequestParts): Promise<() => void> => {
    const { url, headers, signal } = request
    if (signal.aborted) throw new AppError('ABORTED')
    if (url.origin !== origin || url.username || url.password || url.hash) denied()
    if (config.kind === 'oauth2') {
      const grant = await acquire(key, signal, timeout => obtain(origin, config, token, timeout))
      if (signal.aborted) throw new AppError('ABORTED')
      headers.set('authorization', 'Bearer ' + grant.access)
      return () => evict(key, grant)
    }
    if (config.kind === 'basic') {
      headers.set('authorization', 'Basic ' + Buffer.from(config.username + ':' + token).toString('base64'))
    } else {
      sign(request, config.keyId, token)
    }
    return () => {}
  }
}
