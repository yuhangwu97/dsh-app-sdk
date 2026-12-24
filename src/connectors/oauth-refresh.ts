/**
 * OAuth 2.0 refresh-token provider for connectors: caches the access token,
 * refreshes before expiry (skew), single-flights concurrent refreshes, retries one
 * 401/invalid_grant, persists through an injectable store, and never exposes tokens
 * in errors or logs. Uses an injectable fetch and clock; no DSH or network in tests.
 */
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'

export interface OAuthTokenState {
  accessToken: string
  refreshToken: string
  tokenType: string
  expiresAt: number
  refreshTokenExpiresAt?: number
  scope?: string
}

export interface OAuthTokenStore {
  load(): Promise<OAuthTokenState | null>
  save(state: OAuthTokenState): Promise<void>
}

export interface OAuthTokenProviderOptions {
  tokenEndpoint: string
  clientId: string
  clientSecret?: string
  refreshToken: string
  accessToken?: string
  expiresAt?: number
  refreshTokenExpiresAt?: number
  scope?: string
  fetch?: typeof fetch
  allowRemote?: boolean
  now?: () => number
  /** Refresh when the access token expires within this skew window; default 60 s. */
  skewMs?: number
  timeoutMs?: number
  maxResponseBytes?: number
  /** Refresh attempts on 401/invalid_grant; default 2 (initial + one retry). */
  maxRefreshAttempts?: number
  store?: OAuthTokenStore
  /** Host callback after a successful refresh/save; receives a copy of the state. */
  onToken?: (state: OAuthTokenState) => void | Promise<void>
}

export interface OAuthTokenProvider {
  /** HttpConnectorPolicy-compatible bearer token callback. */
  token(principal: Principal, signal?: AbortSignal): Promise<string>
  getToken(signal?: AbortSignal): Promise<OAuthTokenState>
  refresh(signal?: AbortSignal): Promise<OAuthTokenState>
  invalidate(): void
  state(): OAuthTokenState | null
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'OAuth configuration')
}

function validateEndpoint(value: unknown, allowRemote: boolean): string {
  if (typeof value !== 'string' || !/^https?:\/\/[^\\\s@?#]+$/.test(value)) invalid()
  let url: URL
  try {
    url = new URL(value)
  } catch {
    invalid()
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') invalid()
  if (url.username || url.password || url.hash) invalid()
  if (!allowRemote && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) invalid()
  return url.href
}

function tokenValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\s\r\n\u0000]/.test(value)) invalid()
  return value
}

function validateState(value: unknown): OAuthTokenState {
  if (!isPlain(value)) throw new AppError('INVALID_OUTPUT', 'OAuth store state')
  const accessToken = typeof value.accessToken === 'string' && value.accessToken && value.accessToken.length <= 4096 ? value.accessToken : ''
  const refreshToken = typeof value.refreshToken === 'string' && value.refreshToken && value.refreshToken.length <= 4096 ? value.refreshToken : ''
  if (!accessToken || !refreshToken) throw new AppError('INVALID_OUTPUT', 'OAuth store state')
  if (typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt) || value.expiresAt < 0) invalid()
  const tokenType = typeof value.tokenType === 'string' && value.tokenType ? value.tokenType : 'Bearer'
  const state: OAuthTokenState = { accessToken, refreshToken, tokenType, expiresAt: value.expiresAt }
  if (typeof value.refreshTokenExpiresAt === 'number' && Number.isFinite(value.refreshTokenExpiresAt) && value.refreshTokenExpiresAt >= 0)
    state.refreshTokenExpiresAt = value.refreshTokenExpiresAt
  if (typeof value.scope === 'string' && value.scope) state.scope = value.scope
  return state
}

/** Process-local token store; hosts may inject a durable store with { load, save }. */
export function createMemoryOAuthTokenStore(initial?: OAuthTokenState | null): OAuthTokenStore {
  let state: OAuthTokenState | null = initial ? { ...initial } : null
  return {
    async load() {
      return state === null ? null : { ...state }
    },
    async save(next) {
      state = { ...next }
    },
  }
}

export async function createOAuthTokenProvider(options: OAuthTokenProviderOptions): Promise<OAuthTokenProvider> {
  if (!isPlain(options)) invalid()
  const allowed = new Set([
    'tokenEndpoint', 'clientId', 'clientSecret', 'refreshToken', 'accessToken', 'expiresAt', 'refreshTokenExpiresAt',
    'scope', 'fetch', 'allowRemote', 'now', 'skewMs', 'timeoutMs', 'maxResponseBytes', 'maxRefreshAttempts', 'store', 'onToken',
  ])
  if (Object.keys(options).some((key) => !allowed.has(key))) invalid()
  const tokenEndpoint = validateEndpoint(options.tokenEndpoint, options.allowRemote === true)
  if (typeof options.clientId !== 'string' || !options.clientId.trim() || options.clientId.length > 256) invalid()
  if (options.clientSecret !== undefined && (typeof options.clientSecret !== 'string' || !options.clientSecret || options.clientSecret.length > 4096)) invalid()
  const refreshToken = tokenValue(options.refreshToken, 'refreshToken')
  if (options.fetch !== undefined && typeof options.fetch !== 'function') invalid()
  if (options.now !== undefined && typeof options.now !== 'function') invalid()
  if (options.store !== undefined && (!isPlain(options.store) || typeof options.store.load !== 'function' || typeof options.store.save !== 'function')) invalid()
  if (options.onToken !== undefined && typeof options.onToken !== 'function') invalid()
  if (options.allowRemote !== undefined && typeof options.allowRemote !== 'boolean') invalid()
  const skewMs = options.skewMs === undefined ? 60_000 : options.skewMs
  if (!Number.isInteger(skewMs) || skewMs < 0 || skewMs > 600_000) invalid()
  const timeoutMs = options.timeoutMs === undefined ? 5000 : options.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) invalid()
  const maxResponseBytes = options.maxResponseBytes === undefined ? 64 * 1024 : options.maxResponseBytes
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > 1024 * 1024) invalid()
  const maxRefreshAttempts = options.maxRefreshAttempts === undefined ? 2 : options.maxRefreshAttempts
  if (!Number.isInteger(maxRefreshAttempts) || maxRefreshAttempts < 1 || maxRefreshAttempts > 5) invalid()
  if (options.scope !== undefined && (typeof options.scope !== 'string' || !options.scope.trim() || options.scope.length > 1024)) invalid()
  const fetchImpl = options.fetch ?? fetch
  const nowFn = options.now ?? Date.now
  const store = options.store ?? createMemoryOAuthTokenStore()

  function clock(): number {
    const value = nowFn()
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new AppError('RUNTIME_FAILED', 'Invalid OAuth clock')
    return value
  }

  let current: OAuthTokenState
  const loaded = await store.load().catch(() => { throw new AppError('INVALID_OUTPUT', 'OAuth store unavailable') })
  if (loaded !== null) {
    current = validateState(loaded)
  } else {
    const accessToken = options.accessToken === undefined || options.accessToken === '' ? '' : tokenValue(options.accessToken, 'accessToken')
    const expiresAt = options.expiresAt
    if (expiresAt !== undefined && (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt < 0)) invalid()
    current = {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresAt: expiresAt ?? 0,
      ...(options.refreshTokenExpiresAt !== undefined && { refreshTokenExpiresAt: options.refreshTokenExpiresAt }),
      ...(options.scope !== undefined && { scope: options.scope }),
    }
  }
  let refreshing: Promise<OAuthTokenState> | null = null

  function fresh(state: OAuthTokenState, now: number): boolean {
    return state.accessToken.length > 0 && state.expiresAt > now + skewMs
  }

  async function persist(state: OAuthTokenState): Promise<void> {
    try {
      await store.save({ ...state })
    } catch {
      throw new AppError('INVALID_OUTPUT', 'OAuth store unavailable')
    }
    if (options.onToken) {
      try {
        await options.onToken({ ...state })
      } catch {
        /* host callback is best-effort and never fails the refresh */
      }
    }
  }

  async function refreshOnce(signal?: AbortSignal): Promise<OAuthTokenState> {
    const started = clock()
    if (current.refreshTokenExpiresAt !== undefined && started >= current.refreshTokenExpiresAt - skewMs)
      throw new AppError('DENIED', 'OAuth refresh token expired')
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: current.refreshToken,
      client_id: options.clientId,
      ...(options.scope !== undefined && { scope: options.scope }),
    })
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    }
    if (options.clientSecret !== undefined) {
      headers.authorization = 'Basic ' + Buffer.from(options.clientId + ':' + options.clientSecret).toString('base64')
      body.set('client_secret', options.clientSecret)
    }
    for (let attempt = 1; attempt <= maxRefreshAttempts; attempt++) {
      if (signal?.aborted) throw new AppError('ABORTED')
      const deadline = new AbortController()
      const timer = setTimeout(() => deadline.abort(), timeoutMs)
      const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
      let response: Response
      try {
        response = await fetchImpl(tokenEndpoint, {
          method: 'POST',
          headers,
          body: body.toString(),
          signal: combined,
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
        })
      } catch (error) {
        clearTimeout(timer)
        if (signal?.aborted || deadline.signal.aborted) throw new AppError('ABORTED')
        throw new AppError('TOOL_FAILED', 'OAuth refresh')
      } finally {
        clearTimeout(timer)
      }
      let text = ''
      try {
        text = await response.text()
      } catch {
        text = ''
      }
      if (Buffer.byteLength(text, 'utf8') > maxResponseBytes) throw new AppError('INVALID_OUTPUT', 'OAuth refresh')
      let payload: Record<string, unknown> | undefined
      try {
        const parsed: unknown = JSON.parse(text)
        if (isPlain(parsed)) payload = parsed
      } catch {
        payload = undefined
      }
      const oauthError = payload && typeof payload.error === 'string' ? payload.error : undefined
      const retryable = response.status === 401 || oauthError === 'invalid_grant' || oauthError === 'invalid_token'
      if (retryable && attempt < maxRefreshAttempts) continue
      if (retryable) throw new AppError('DENIED', 'OAuth refresh rejected')
      if (!response.ok) throw new AppError('TOOL_FAILED', 'OAuth refresh')
      if (!payload) throw new AppError('INVALID_OUTPUT', 'OAuth refresh')
      if (oauthError) throw new AppError(oauthError === 'invalid_grant' || oauthError === 'invalid_token' ? 'DENIED' : 'TOOL_FAILED', 'OAuth refresh')
      if (typeof payload.access_token !== 'string' || !payload.access_token || payload.access_token.length > 4096 || /[\s\r\n]/.test(payload.access_token))
        throw new AppError('INVALID_OUTPUT', 'OAuth refresh')
      const expiresIn = payload.expires_in === undefined ? 3600 : payload.expires_in
      if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 365 * 24 * 3600)
        throw new AppError('INVALID_OUTPUT', 'OAuth refresh')
      const nextRefresh = typeof payload.refresh_token === 'string' && payload.refresh_token && payload.refresh_token.length <= 4096
        ? payload.refresh_token
        : current.refreshToken
      const next: OAuthTokenState = {
        accessToken: payload.access_token,
        refreshToken: nextRefresh,
        tokenType: typeof payload.token_type === 'string' && payload.token_type ? payload.token_type.slice(0, 64) : 'Bearer',
        expiresAt: clock() + Math.floor(expiresIn * 1000),
        ...(current.refreshTokenExpiresAt !== undefined && { refreshTokenExpiresAt: current.refreshTokenExpiresAt }),
        ...(typeof payload.scope === 'string' && payload.scope ? { scope: payload.scope.slice(0, 1024) } : current.scope !== undefined ? { scope: current.scope } : {}),
      }
      current = next
      await persist(next)
      return next
    }
    throw new AppError('DENIED', 'OAuth refresh rejected')
  }

  function refresh(signal?: AbortSignal): Promise<OAuthTokenState> {
    if (refreshing) return refreshing
    const promise = refreshOnce(signal).finally(() => { if (refreshing === promise) refreshing = null })
    refreshing = promise
    return promise
  }

  async function getToken(signal?: AbortSignal): Promise<OAuthTokenState> {
    if (signal?.aborted) throw new AppError('ABORTED')
    if (fresh(current, clock())) return { ...current }
    return refresh(signal)
  }

  return {
    async token(_principal, signal) {
      const state = await getToken(signal)
      return state.accessToken
    },
    async getToken(signal) {
      return { ...(await getToken(signal)) }
    },
    async refresh(signal) {
      return { ...(await refresh(signal)) }
    },
    invalidate() {
      current = { ...current, accessToken: '', expiresAt: 0 }
    },
    state() {
      return { ...current }
    },
  }
}
