import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, RequestListener } from 'node:http'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { organizationLookup, type OrganizationProvider } from '@yuhangwu97/dsh-app-sdk/internal/governance/organization.js'
import { readResponse } from '@yuhangwu97/dsh-app-sdk/internal/runtime/response-json.js'
import { loginBucket, loginLifetime, loginPerSource, sharedSessions, type Login, type Session, type SharedSsoOptions } from './shared-sso.js'

export type { SharedSsoOptions } from './shared-sso.js'

const text = z.string().min(1).max(1024).refine(s => s.trim() === s && !/[\p{C}]/u.test(s))
const https = text.refine(value => {
  const url = URL.parse(value)
  return url?.protocol === 'https:' && !url.username && !url.password && !/[\\\s?#]/.test(value)
})
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const client = z.strictObject({
  origin: https.refine(value => URL.parse(value)?.origin === value),
  clientId: text,
  clientSecret: text,
  resolveUser: z.custom<OrganizationProvider['resolveUser']>(fn => typeof fn === 'function'),
})
const settings = z.strictObject({
  tenant: id,
  issuer: https,
  authorizationEndpoint: https,
  tokenEndpoint: https,
  jwksUri: https,
  tokenAuth: z.enum(['client_secret_basic', 'client_secret_post']).default('client_secret_basic'),
  sessionSeconds: z.int().min(60).max(3600).default(900),
  console: client,
  app: client,
}).refine(o => o.console.clientId !== o.app.clientId &&
  URL.parse(o.console.origin)?.hostname !== URL.parse(o.app.origin)?.hostname)

export type EnterpriseSsoOptions = z.input<typeof settings>
type Settings = z.output<typeof settings>
type SessionAuth = (token: string, signal: AbortSignal) => Promise<Principal | null>
export interface EnterpriseSso {
  authenticate: SessionAuth
  authenticateApp: SessionAuth
  wrapConsole: (handler: RequestListener) => RequestListener
  wrapApp: (handler: RequestListener) => RequestListener
  /** Revoke this member's active local sessions on both origins. Does not disable their IdP account. */
  revokeUser: (user: string) => number
}

const opaque = () => randomBytes(32).toString('base64url')
const form = (value: string) => new URLSearchParams({ v: value }).toString().slice(2)
const loginCookie = '__Host-dsh-login'
const sessionCookie = '__Host-dsh-session'
const cookie = (name: string, value: string, seconds: number) =>
  name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds

function readCookie(req: IncomingMessage, name: string) {
  const cookies = req.headers.cookie?.split(';').map(part => part.trim())
    .filter(part => part.startsWith(name + '='))
  return cookies?.length === 1 ? cookies[0].slice(name.length + 1) : ''
}

function prune(records: Map<string, { expires: number }>) {
  const now = Date.now()
  for (const [key, record] of records) if (record.expires <= now) records.delete(key)
}

/** Peer address only: forwarded headers are client input and are never trusted here. */
function sourceOf(req: IncomingMessage) {
  const remote = req.socket?.remoteAddress ?? ''
  return remote.startsWith('::ffff:') ? remote.slice(7) : remote || 'unknown'
}

async function redeem(
  config: Settings, endpoint: Settings['console'], keys: ReturnType<typeof createRemoteJWKSet>,
  login: Login, code: string, signal: AbortSignal,
) {
  const { clientId, clientSecret, origin } = endpoint
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code, redirect_uri: origin + '/sso/callback', code_verifier: login.verifier,
  })
  const headers = new Headers({ accept: 'application/json' })
  if (config.tokenAuth === 'client_secret_post') {
    body.set('client_id', clientId)
    body.set('client_secret', clientSecret)
  } else {
    headers.set('authorization', 'Basic ' + Buffer.from(form(clientId) + ':' + form(clientSecret)).toString('base64'))
  }
  const response = await fetch(config.tokenEndpoint, { method: 'POST', redirect: 'error', signal, body, headers })
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new AppError('DENIED')
  }
  // The host never needs an IdP access token or refresh token.
  const tokens = z.object({ id_token: z.string().min(1), error: z.undefined().optional() }).parse(await readResponse(response, 65536))
  const { payload } = await jwtVerify(tokens.id_token, keys, {
    issuer: config.issuer, audience: clientId, algorithms: ['RS256', 'ES256'],
    requiredClaims: ['sub', 'nonce', 'iat', 'exp'], maxTokenAge: 300,
  })
  // A second audience would make a token reusable at another service. Accept only this client.
  if (payload.nonce !== login.nonce || (payload.azp !== undefined && payload.azp !== clientId) ||
      (Array.isArray(payload.aud) && payload.aud.length !== 1) ||
      typeof payload.sub !== 'string' || !Number.isSafeInteger(payload.exp))
    throw new AppError('DENIED')
  return { subject: payload.sub, expires: Math.min(payload.exp! * 1000, Date.now() + config.sessionSeconds * 1000) }
}

function service(
  config: Settings, purpose: 'console' | 'app', keys: ReturnType<typeof createRemoteJWKSet>,
  shared?: ReturnType<typeof sharedSessions>,
) {
  const db = shared?.service(purpose)
  const endpoint = config[purpose]
  const { origin, clientId, resolveUser } = endpoint
  const { issuer, tenant } = config
  const host = new URL(origin).host
  const lookup = organizationLookup(tenant, [{ issuer, clientId, resolveUser }])
  const sessions = new Map<string, Session>()
  const logins = new Map<string, Login>()
  // A CSRF header has no standalone authentication power, even for direct calls to authenticate().
  const request = new AsyncLocalStorage<string>()

  async function member(subject: string, signal: AbortSignal) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)])
    if (deadline.aborted) return null
    return Promise.race([
      lookup({ issuer, subject, clientId }, deadline),
      new Promise<null>(resolve => deadline.addEventListener('abort', () => resolve(null), { once: true })),
    ])
  }
  const get = (key: string) => db ? db.get(key) : sessions.get(key)
  const discard = (key: string) => db ? db.discard(key) : sessions.delete(key)
  async function current(key: string, signal: AbortSignal, token?: string) {
    const session = await get(key)
    if (!session || session.expires <= Date.now() || signal.aborted ||
        (token !== undefined && token !== session.csrf)) return null
    const who = await member(session.subject, signal)
    if (signal.aborted) return null
    if (who?.user !== session.user || session.expires <= Date.now()) {
      await discard(key)
      return null
    }
    // A second replica may have revoked the session during the directory lookup.
    const latest = await get(key)
    if (latest?.csrf !== session.csrf || latest.expires <= Date.now() || signal.aborted) return null
    return { who, csrf: session.csrf }
  }
  const authenticate: SessionAuth = async (token, signal) => {
    const key = request.getStore()
    if (!key || !token) return null
    return (await current(key, signal, token))?.who ?? null
  }
  function revoke(user: string) {
    let revoked = 0
    for (const [key, row] of sessions) if (row.user === user && sessions.delete(key)) revoked++
    return revoked
  }

  const wrap = (handler: RequestListener): RequestListener => async (req, res) => {
    const path = req.url ?? ''
    const key = readCookie(req, sessionCookie)
    const info = path === '/api/info' && req.method === 'GET'
    const callback = path.startsWith('/sso/callback?') && req.method === 'GET'
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const deny = (status = 403) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end('{"code":"DENIED"}')
    }
    if (req.headersDistinct.host?.length !== 1 || req.headers.host !== host) return deny()
    // Only a browser returning from the pinned IdP may enter from a different site.
    const site = req.headers['sec-fetch-site']
    const same = (!site || site === 'same-origin') && (!req.headersDistinct.origin ||
      (req.headersDistinct.origin.length === 1 && req.headers.origin === origin))
    if (!info && !path.startsWith('/sso/')) {
      const bound = same && req.headersDistinct.authorization?.length === 1 &&
        (req.method === 'GET' || req.headers.origin === origin)
      return request.run(bound ? key : '', () => handler(req, res))
    }

    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (!callback && !same) return deny()
    const deadline = AbortSignal.timeout(15000)
    try {
      if (info) {
        const active = await current(key, deadline)
        const sso = active ? { ...active.who, csrf: active.csrf } : {}
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        return void res.end(JSON.stringify({ demo: false, sso }))
      }
      if (path === '/sso/logout' && req.method === 'POST') {
        const session = await get(key)
        if (req.headers.origin !== origin || req.headersDistinct.authorization?.length !== 1 ||
            !session || req.headers.authorization !== 'Bearer ' + session.csrf) return deny(401)
        await discard(key)
        res.writeHead(204, { 'Set-Cookie': cookie(sessionCookie, '', 0) })
        return void res.end()
      }
      const browser = readCookie(req, loginCookie)
      if (callback) {
        const params = new URL(path, origin).searchParams
        const states = params.getAll('state')
        if (states.length !== 1) return deny()
        // Consume atomically before redemption, including rejected or cancelled sign-ins.
        const tx = db ? await db.consume(browser, states[0]) : logins.get(browser)
        if (!tx || tx.expires <= Date.now() || states[0] !== tx.state) return deny()
        if (!db) logins.delete(browser)
        res.setHeader('Set-Cookie', cookie(loginCookie, '', 0))
        const code = params.get('code')
        if (!code || code.length > 4096 || params.has('error') || params.getAll('code').length !== 1 ||
            (params.has('iss') && (params.getAll('iss').length !== 1 || params.get('iss') !== issuer)))
          throw new AppError('DENIED')
        const identity = await redeem(config, endpoint, keys, tx, code, deadline)
        const who = await member(identity.subject, deadline)
        if (!who || !id.safeParse(who.user).success || deadline.aborted || res.destroyed ||
            identity.expires - Date.now() < 1000)
          throw new AppError('DENIED')
        const session = { ...identity, user: who.user, csrf: 'dsh_sso_' + opaque() }
        const fresh = db ? await db.issue(key, opaque(), session, tx) : opaque()
        const seconds = Math.floor((identity.expires - Date.now()) / 1000)
        if (db && (deadline.aborted || seconds < 1 || res.destroyed)) {
          await db.discard(fresh)
          throw new AppError('DENIED')
        }
        if (!db) {
          prune(sessions)
          sessions.delete(key)
          if (sessions.size >= 4096) throw new AppError('TENANT_BUSY')
          sessions.set(fresh, session)
        }
        res.setHeader('Set-Cookie', [cookie(loginCookie, '', 0), cookie(sessionCookie, fresh, seconds)])
        // Start a same-origin navigation so a cross-site redirect chain cannot reach console APIs.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        return void res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
          '<meta http-equiv="refresh" content="0;url=' + tx.destination + '"><title>登录成功</title>' +
          '<a href="' + tx.destination + '">继续访问</a></html>')
      }
      const login = path.match(/^\/sso\/login\?app=([a-zA-Z0-9_-]{1,64})(&lookup=(?:expense|order|record|single|http|listp?f?i?))?$/)
      const app = login?.[1]
      if (req.method !== 'GET' || (site !== 'same-origin' && req.headers.origin !== origin) ||
          (purpose === 'console' ? path !== '/sso/login' : !app)) return deny()
      const source = sourceOf(req)
      const sourceId = createHash('sha256').update('dsh-sso-source\0' + source).digest('hex')
      // The bucket prefix lets the shared store find a login by its cookie without
      // knowing the source address that created it (callbacks may come via a new path).
      const handle = loginBucket(source) + opaque()
      const tx = {
        state: opaque(), nonce: opaque(), verifier: opaque(), expires: Date.now() + loginLifetime,
        destination: app ? '/apps/' + app + '?tenant=' + tenant + (login?.[2] ?? '') : '/',
        source: sourceId,
      }
      if (db) await db.begin(browser, handle, tx, source)
      else {
        prune(logins)
        if (browser) logins.delete(browser)
        // Bound one source's pending sign-ins, then make room globally by evicting
        // the oldest pending login instead of denying other users capacity.
        let sameSource = 0
        for (const row of logins.values()) if (row.source === sourceId) sameSource++
        while (sameSource >= loginPerSource) {
          const oldest = [...logins].find(([, row]) => row.source === sourceId)?.[0]
          if (oldest === undefined) break
          logins.delete(oldest)
          sameSource--
        }
        while (logins.size >= 1024) {
          const oldest = logins.keys().next().value
          if (oldest === undefined) break
          logins.delete(oldest)
        }
        logins.set(handle, tx)
      }
      const url = new URL(config.authorizationEndpoint)
      url.search = new URLSearchParams({
        client_id: clientId, response_type: 'code', scope: 'openid', redirect_uri: origin + '/sso/callback',
        state: tx.state, nonce: tx.nonce, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(tx.verifier).digest('base64url'),
      }).toString()
      res.writeHead(302, { Location: url.href, 'Set-Cookie': cookie(loginCookie, handle, loginLifetime / 1000) })
      res.end()
    } catch (error) {
      if (res.headersSent || res.destroyed) return
      if (error instanceof AppError && error.code === 'TENANT_BUSY') return deny(429)
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('企业登录未完成。请返回应用重新登录，或联系管理员核对成员绑定和身份服务配置。')
    }
  }
  return { wrap, authenticate, revoke }
}

function configure(input: EnterpriseSsoOptions) {
  const parsed = settings.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid enterprise SSO configuration')
  return parsed.data
}

function bridge(config: Settings, shared?: ReturnType<typeof sharedSessions>) {
  const keys = createRemoteJWKSet(new URL(config.jwksUri))
  const admin = service(config, 'console', keys, shared)
  const app = service(config, 'app', keys, shared)
  return {
    handlers: {
      authenticate: admin.authenticate, authenticateApp: app.authenticate,
      wrapConsole: admin.wrap, wrapApp: app.wrap,
    },
    revokeLocal: (user: string) => admin.revoke(user) + app.revoke(user),
  }
}

/** Single-process, single-tenant OIDC bridge. Each origin owns its own cookie and session table. */
export function createEnterpriseSso(input: EnterpriseSsoOptions): EnterpriseSso {
  const { handlers, revokeLocal } = bridge(configure(input))
  return Object.freeze({
    ...handlers,
    revokeUser(user: string) {
      if (!id.safeParse(user).success) throw new AppError('INVALID_INPUT')
      return revokeLocal(user)
    },
  })
}

export type SharedEnterpriseSso = Omit<EnterpriseSso, 'revokeUser'> & {
  revokeUser: (user: string) => Promise<number>
}

/** Replicas must share the same tenant, OIDC bindings, encryption key and atomic checkpoint store. */
export function createSharedEnterpriseSso(input: EnterpriseSsoOptions, options: SharedSsoOptions): SharedEnterpriseSso {
  const config = configure(input)
  const shared = sharedSessions(config.tenant, [
    config.issuer, config.authorizationEndpoint, config.tokenEndpoint, config.jwksUri,
    config.console.clientId, config.console.origin, config.app.clientId, config.app.origin, config.sessionSeconds,
  ], options)
  const { handlers } = bridge(config, shared)
  return Object.freeze({
    ...handlers,
    async revokeUser(user: string) {
      if (!id.safeParse(user).success) throw new AppError('INVALID_INPUT')
      return shared.revokeUser(user)
    },
  })
}
