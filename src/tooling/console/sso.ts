import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, RequestListener } from 'node:http'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import type { Principal } from '../../contracts/principal.js'
import { organizationLookup, type OrganizationProvider } from '../../governance/organization.js'
import { readResponse } from '../../runtime/response-json.js'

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
type Login = { state: string; nonce: string; verifier: string; expires: number; destination: string }
type Session = { subject: string; user: string; csrf: string; expires: number }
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

function service(config: Settings, purpose: 'console' | 'app', keys: ReturnType<typeof createRemoteJWKSet>) {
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
  async function current(key: string, signal: AbortSignal) {
    const session = sessions.get(key)
    if (!session || session.expires <= Date.now() || signal.aborted) return null
    const who = await member(session.subject, signal)
    if (signal.aborted) return null
    if (session !== sessions.get(key) || who?.user !== session.user || session.expires <= Date.now()) {
      sessions.delete(key)
      return null
    }
    return who
  }
  const authenticate: SessionAuth = async (token, signal) => {
    const key = request.getStore()
    if (!key || !token || sessions.get(key)?.csrf !== token) return null
    return current(key, signal)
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
        const who = await current(key, deadline)
        const sso = who ? { ...who, csrf: sessions.get(key)?.csrf } : {}
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        return void res.end(JSON.stringify({ demo: false, sso }))
      }
      if (path === '/sso/logout' && req.method === 'POST') {
        const session = sessions.get(key)
        if (req.headers.origin !== origin || req.headersDistinct.authorization?.length !== 1 ||
            !session || req.headers.authorization !== 'Bearer ' + session.csrf) return deny(401)
        sessions.delete(key)
        res.writeHead(204, { 'Set-Cookie': cookie(sessionCookie, '', 0) })
        return void res.end()
      }
      const browser = readCookie(req, loginCookie)
      if (callback) {
        const tx = logins.get(browser)
        const params = new URL(path, origin).searchParams
        if (!tx || tx.expires <= Date.now() || params.getAll('state').length !== 1 ||
            params.get('state') !== tx.state) return deny()
        // Consume before any network request, including rejected or cancelled sign-ins.
        logins.delete(browser)
        res.setHeader('Set-Cookie', cookie(loginCookie, '', 0))
        const code = params.get('code')
        if (!code || code.length > 4096 || params.has('error') || params.getAll('code').length !== 1 ||
            (params.has('iss') && (params.getAll('iss').length !== 1 || params.get('iss') !== issuer)))
          throw new AppError('DENIED')
        const identity = await redeem(config, endpoint, keys, tx, code, deadline)
        const who = await member(identity.subject, deadline)
        const seconds = Math.floor((identity.expires - Date.now()) / 1000)
        if (!who || !id.safeParse(who.user).success || deadline.aborted || seconds < 1 || res.destroyed)
          throw new AppError('DENIED')
        prune(sessions)
        sessions.delete(key)
        if (sessions.size >= 4096) throw new AppError('TENANT_BUSY')
        const fresh = opaque()
        sessions.set(fresh, { ...identity, user: who.user, csrf: 'dsh_sso_' + opaque() })
        res.setHeader('Set-Cookie', [cookie(loginCookie, '', 0), cookie(sessionCookie, fresh, seconds)])
        // Start a same-origin navigation so a cross-site redirect chain cannot reach console APIs.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        return void res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
          '<meta http-equiv="refresh" content="0;url=' + tx.destination + '"><title>登录成功</title>' +
          '<a href="' + tx.destination + '">继续访问</a></html>')
      }
      const app = path.match(/^\/sso\/login\?app=([a-zA-Z0-9_-]{1,64})$/)?.[1]
      if (req.method !== 'GET' || (site !== 'same-origin' && req.headers.origin !== origin) ||
          (purpose === 'console' ? path !== '/sso/login' : !app)) return deny()
      prune(logins)
      logins.delete(browser)
      if (logins.size >= 1024) return deny(429)
      const handle = opaque()
      const tx = {
        state: opaque(), nonce: opaque(), verifier: opaque(), expires: Date.now() + 300000,
        destination: app ? '/apps/' + app + '?tenant=' + tenant : '/',
      }
      logins.set(handle, tx)
      const url = new URL(config.authorizationEndpoint)
      url.search = new URLSearchParams({
        client_id: clientId, response_type: 'code', scope: 'openid', redirect_uri: origin + '/sso/callback',
        state: tx.state, nonce: tx.nonce, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(tx.verifier).digest('base64url'),
      }).toString()
      res.writeHead(302, { Location: url.href, 'Set-Cookie': cookie(loginCookie, handle, 300) })
      res.end()
    } catch {
      if (res.headersSent || res.destroyed) return
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('企业登录未完成。请返回应用重新登录，或联系管理员核对成员绑定和身份服务配置。')
    }
  }
  return { wrap, authenticate, revoke }
}

/** Single-process, single-tenant OIDC bridge. Each origin owns its own cookie and session table. */
export function createEnterpriseSso(input: EnterpriseSsoOptions): EnterpriseSso {
  const parsed = settings.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid enterprise SSO configuration')
  const config = parsed.data
  const keys = createRemoteJWKSet(new URL(config.jwksUri))
  const admin = service(config, 'console', keys)
  const app = service(config, 'app', keys)
  return Object.freeze({
    authenticate: admin.authenticate, authenticateApp: app.authenticate,
    wrapConsole: admin.wrap, wrapApp: app.wrap,
    revokeUser(user: string) {
      if (!id.safeParse(user).success) throw new AppError('INVALID_INPUT')
      return admin.revoke(user) + app.revoke(user)
    },
  })
}
