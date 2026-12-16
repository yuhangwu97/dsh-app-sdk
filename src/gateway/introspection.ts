import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type {
  GatewayOperation,
  OAuthSubject,
  OperationAuthenticator,
  PrincipalResolver,
} from '../contracts/gateway.js'
import { identity } from '../contracts/principal.js'
import { readResponse } from '../runtime/response-json.js'

export interface IntrospectionOptions {
  endpoint: string
  issuer: string
  audience: string
  clientId: string
  clientSecret: string
  /** Every listed scope is required. Operations with no policy are denied. */
  scopes: Partial<Record<GatewayOperation, readonly string[]>>
  /** Resolve an active membership in the host directory. Never trust a caller's tenant ID. */
  resolvePrincipal: PrincipalResolver
  timeoutMs?: number
}

const name = z
  .string()
  .min(1)
  .max(1024)
  .refine((s) => s.trim() === s && !/[\p{Cc}\p{Cf}\p{Surrogate}]/u.test(s))
const scope = z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]+$/)
const operations = z.enum(['run', 'team', 'chat', 'ask', 'search', 'sync'])
const settings = z.strictObject({
  endpoint: name.regex(/^https?:\/\/[^\\\s?#]+$/),
  issuer: name,
  audience: name,
  clientId: name,
  clientSecret: name,
  timeoutMs: z.int().positive().max(60000).default(3000),
  scopes: z.partialRecord(operations, z.array(scope).min(1)).refine((s) => Object.keys(s).length > 0),
  resolvePrincipal: z.custom<PrincipalResolver>((v) => typeof v === 'function'),
})
const claims = z.object({
  active: z.literal(true),
  token_type: z.string().regex(/^Bearer$/i),
  cnf: z.undefined().optional(),
  iss: name,
  sub: name,
  client_id: name,
  aud: z.union([name, z.array(name).min(1)]),
  exp: z.int().positive(),
  nbf: z.int().nonnegative().optional(),
  scope: z
    .string()
    .max(8192)
    .transform((s) => s.split(' '))
    .pipe(z.array(scope).max(512)),
})

function configure(input: IntrospectionOptions) {
  try {
    const config = settings.parse(input)
    const url = new URL(config.endpoint)
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (url.username || url.password || (url.protocol !== 'https:' && !local)) throw Error()
    return config
  } catch {
    throw new AppError('INVALID_INPUT', 'Invalid introspection configuration')
  }
}

// OAuth client_secret_basic encodes each component before joining them with a colon.
const form = (value: string) => new URLSearchParams({ v: value }).toString().slice(2)

/** Strict RFC 7662 profile for Bearer access tokens. No token cache or discovery. */
export function oauthIntrospection(input: IntrospectionOptions): OperationAuthenticator<string> {
  const { endpoint, issuer, audience, clientId, clientSecret, scopes, timeoutMs, resolvePrincipal } =
    configure(input)
  const authorization =
    'Basic ' + Buffer.from(form(clientId) + ':' + form(clientSecret)).toString('base64')
  return async (token, operation, external) => {
    const required = Object.hasOwn(scopes, operation) && scopes[operation]
    if (
      !required ||
      typeof token !== 'string' ||
      token.length > 8192 ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(token)
    )
      return null
    const deadline = AbortSignal.timeout(timeoutMs)
    const signal = external ? AbortSignal.any([external, deadline]) : deadline
    let onAbort: (() => void) | undefined
    try {
      signal.throwIfAborted()
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { authorization, accept: 'application/json' },
        body: new URLSearchParams({ token, token_type_hint: 'access_token' }),
        redirect: 'error',
        signal,
      })
      if (response.status !== 200) {
        await response.body?.cancel()
        return null
      }
      const data = claims.parse(await readResponse(response, 65536))
      const now = Date.now() / 1000
      if (
        data.iss !== issuer ||
        ![data.aud].flat().includes(audience) ||
        data.exp <= now ||
        (data.nbf !== undefined && data.nbf > now) ||
        !required.every((item) => data.scope.includes(item))
      )
        return null

      const subject: OAuthSubject = Object.freeze({
        issuer,
        subject: data.sub,
        clientId: data.client_id,
      })
      signal.throwIfAborted()
      const stopped = new Promise<null>((resolve) => {
        onAbort = () => resolve(null)
        signal.addEventListener('abort', onAbort, { once: true })
      })
      const principal = await Promise.race([resolvePrincipal(subject, signal), stopped])
      if (!principal || signal.aborted || data.exp <= Date.now() / 1000) return null
      return identity(principal)
    } catch {
      // Never include a token, an upstream body or directory errors in the response.
      return null
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
  }
}
