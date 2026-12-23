import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, RequestListener } from 'node:http'
import { AppError, type Code } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { identity, type Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { EnterpriseConsole } from './console.js'
import { keyPrefix } from './keys.js'
import { z } from 'zod'
import { invocation } from './studio.js'
import { readRequestBody } from './request-body.js'

export interface PublishedAppHttpOptions {
  tenants: readonly EnterpriseConsole[]
  /** Canonical HTTPS origin of the end-user service. Keep it separate from the admin origin. */
  origin: string
  authenticate: (token: string, signal: AbortSignal) => Principal | null | Promise<Principal | null>
  allow: (principal: Principal, app: string, signal: AbortSignal) => boolean | Promise<boolean>
  /** Exact parent origins only. All embedding is disabled by default. */
  embedOrigins?: readonly string[]
  /** Loopback only. Display sample credentials for the local, synthetic tenants. */
  demo?: boolean
}

function checkedOrigin(value: string) {
  try {
    const url = new URL(value)
    if (
      url.origin === value &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) &&
      /^[a-zA-Z0-9.:[\]-]+$/.test(url.host)
    ) return url
  } catch {}
  throw new AppError('INVALID_INPUT')
}

const runBody = invocation.omit({ id: true })
const statuses = new Map<Code, number>([
  ['INVALID_INPUT', 400], ['DENIED', 403], ['REVISION_CONFLICT', 409],
  ['PLUGIN_CAPABILITY_MISSING', 409], ['PLUGIN_CONFLICT', 409], ['QUOTA_EXCEEDED', 409],
  ['INSUFFICIENT_EVIDENCE', 422], ['TENANT_BUSY', 429], ['MODEL_LIMIT', 429],
  ['MODEL_UNAVAILABLE', 502], ['MISSING_RECEIPT', 502], ['TOOL_FAILED', 502], ['INVALID_OUTPUT', 502],
  ['NOT_CONFIGURED', 503], ['RUNTIME_FAILED', 503], ['ABORTED', 504],
])

async function readRaw(req: IncomingMessage, signal?: AbortSignal) {
  let raw: Buffer | null
  try {
    raw = await readRequestBody(req, 65536, signal)
  } catch (error) {
    if (error instanceof AppError && error.code === 'INVALID_INPUT') {
      req.resume()
      return null
    }
    throw error
  }
  if (raw === null) return null
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
  } catch { throw new AppError('INVALID_INPUT') }
}
async function readInput(req: IncomingMessage, signal?: AbortSignal) {
  const raw = await readRaw(req, signal)
  if (raw === null) return null
  try {
    const data = JSON.parse(raw)
    // A direct HTTP client may submit an object without escaping JSON into a string.
    const structured = !!data?.input && typeof data.input === 'object' && !Array.isArray(data.input)
    if (structured) data.input = JSON.stringify(data.input)
    return { structured, command: runBody.parse(data) }
  } catch {
    throw new AppError('INVALID_INPUT')
  }
}

function runResponse(requestId: string, result: Awaited<ReturnType<EnterpriseConsole['runPublished']>>, structured: boolean) {
  const { output, trace, revision, approvalId, checkpoint, citations, businessReceipt } = result
  return {
    requestId, output, revision, approvalId,
    ...(structured && { data: JSON.parse(output) }),
    trace: trace.map(({ id, kind, label }) => ({ id, kind, label })),
    ...(checkpoint && { checkpoint }),
    ...('httpOutcome' in result && { httpOutcome: result.httpOutcome }),
    ...(businessReceipt && { businessReceipt }),
    ...(citations && { citations: citations.map(({ id, revision }) => ({ id, revision })) }),
  }
}

/** Standalone application service. Public HTML contains no configuration or tenant metadata. */
export function createPublishedAppHandler({
  tenants, origin, authenticate, allow, embedOrigins = [], demo = false,
}: PublishedAppHttpOptions): RequestListener {
  const url = checkedOrigin(origin)
  if (
    typeof authenticate !== 'function' || typeof allow !== 'function' ||
    !Array.isArray(tenants) || !tenants.length || !Array.isArray(embedOrigins) ||
    typeof demo !== 'boolean' || (demo && url.hostname !== '127.0.0.1')
  ) throw new AppError('INVALID_INPUT')
  const registry = new Map<string, EnterpriseConsole>()
  for (const admin of tenants) {
    if (
      typeof admin?.tenant !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(admin.tenant) ||
      typeof admin.runPublished !== 'function' || registry.has(admin.tenant)
    ) throw new AppError('INVALID_INPUT')
    registry.set(admin.tenant, admin)
  }
  const parents = embedOrigins.map(item => checkedOrigin(item).origin).join(' ') || "'none'"
  const files = new Map([
    ['/sso.js', ['sso.js', 'text/javascript']],
    ['/published.js', ['published.js', 'text/javascript']],
    ['/published.css', ['published.css', 'text/css']],
  ])
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
      "base-uri 'none'; form-action 'none'; frame-ancestors " + parents)
    const reply = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    const deadline = AbortSignal.timeout(60_000)
    try {
      if (req.headersDistinct.host?.length !== 1 || req.headers.host !== url.host)
        return reply(403, { code: 'DENIED' })
      const path = req.url ?? ''
      // External embedding is restricted by frame-ancestors. Only the empty shell can be framed.
      const page = /^\/apps\/[\w-]{1,64}(?:\?tenant=[\w-]{1,64}(?:&lookup=(?:expense|order|record|single|http|listp?f?i?))?)?$/.test(path)
      const asset = page ? ['published.html', 'text/html'] : files.get(path)
      if (!page) res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      if (req.method === 'GET' && asset) {
        const body = await readFile(new URL('../../console/' + asset[0], import.meta.url))
        res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' })
        return void res.end(body)
      }
      if (
        (req.headersDistinct.origin && (req.headersDistinct.origin.length !== 1 || req.headers.origin !== origin)) ||
        req.headers['sec-fetch-site'] === 'cross-site'
      ) return reply(403, { code: 'DENIED' })
      if (req.method === 'GET' && path === '/api/info') return reply(200, { demo })
      const hook = path.match(/^\/api\/webhooks\/([\w-]{1,64})\/([\w-]{1,64})$/)
      if (req.method === 'POST' && hook) {
        const h = req.headersDistinct
        const admin = registry.get(hook[1])
        if (!admin || h.authorization || h['x-dsh-event']?.length !== 1 ||
            h['x-dsh-time']?.length !== 1 || h['x-dsh-signature']?.length !== 1)
          return reply(403, { code: 'DENIED' })
        if (h['content-type']?.length !== 1 || h['content-encoding'] ||
            h['content-type'][0].split(';')[0].trim().toLowerCase() !== 'application/json')
          return reply(415, { code: 'INVALID_INPUT' })
        const raw = await readRaw(req, deadline)
        if (raw === null) return reply(413, { code: 'INVALID_INPUT' })
        return reply(200, await admin.receiveWebhook(hook[2], {
          'x-dsh-event': h['x-dsh-event'][0], 'x-dsh-time': h['x-dsh-time'][0],
          'x-dsh-signature': h['x-dsh-signature'][0],
        }, raw, allow, deadline))
      }
      const target = path.match(/^\/api\/apps\/([\w-]{1,64})\/(run|form|status)$/)
      const app = target?.[1]
      if (!app || req.method !== 'POST') return reply(404, { code: 'NOT_FOUND' })

      const headers = req.headersDistinct
      const token = headers.authorization?.length === 1
        ? headers.authorization[0].match(/^Bearer ([a-zA-Z0-9._~+/-]+={0,2})$/i)?.[1]
        : undefined
      if (!token || token.length > 8192) return reply(401, { code: 'DENIED' })
      if (headers['content-type']?.length !== 1 || headers['content-encoding'] ||
        headers['content-type'][0].split(';')[0].trim().toLowerCase() !== 'application/json')
        return reply(415, { code: 'INVALID_INPUT' })
      if (Number(req.headers['content-length']) > 65536)
        return reply(413, { code: 'INVALID_INPUT' })
      const inspect = target?.[2] !== 'run'
      let requestId: string | undefined
      if (inspect) {
        const raw = await readRaw(req, deadline)
        if (raw === null) return reply(413, { code: 'INVALID_INPUT' })
        try {
          const data = JSON.parse(raw)
          if (target?.[2] === 'status') requestId = z.strictObject({ requestId: invocation.shape.requestId }).parse(data).requestId
          else z.strictObject({}).parse(data)
        } catch { throw new AppError('INVALID_INPUT') }
      }
      const parsed = inspect ? undefined : await readInput(req, deadline)
      if (parsed === null) return reply(413, { code: 'INVALID_INPUT' })
      const input = parsed?.command
      const structured = parsed?.structured ?? false
      const client = new AbortController()
      res.on('close', () => client.abort())
      const signal = AbortSignal.any([client.signal, deadline])
      // Object input is reserved for independent HTTP actions. Pin the form revision even
      // when a caller omitted it, so a concurrent publish cannot change the selected action.
      async function pinForm(admin: EnterpriseConsole, caller: string | Principal, check: typeof allow) {
        if (!structured || !input) return
        if (input.checkpoint || input.lookupId || !app) throw new AppError('INVALID_INPUT')
        const form = await admin.inspectHttp(caller, app, undefined, check, signal)
        if (!('revision' in form) || !form.revision) throw new AppError('DENIED')
        if ('review' in form && form.review && !input.expectedRevision) throw new AppError('INVALID_INPUT')
        input.expectedRevision ??= form.revision
      }
      const expected = headers['x-console-tenant']
      if (token.startsWith(keyPrefix)) {
        const tenant = token.slice(keyPrefix.length).split('.')[0]
        const admin = registry.get(tenant)
        if (!admin || expected?.length !== 1 || expected[0] !== tenant)
          return reply(403, { code: 'DENIED' })
        if (!input) return reply(200, await admin.inspectHttp(token, app, requestId, allow, signal))
        await pinForm(admin, token, allow)
        const result = await admin.runWithApiKey(token, { id: app, ...input }, allow, signal)
        return reply(200, runResponse(input.requestId, result, structured))
      }
      const resolve = async () => {
        signal.throwIfAborted()
        const value = await authenticate(token, signal)
        signal.throwIfAborted()
        return value && identity(value)
      }
      const who = await resolve()
      if (!who) return reply(401, { code: 'DENIED' })
      const admin = registry.get(who.tenant)
      if (!admin || expected?.length !== 1 || expected[0] !== who.tenant)
        return reply(403, { code: 'DENIED' })
      const authorize = async () => {
        const fresh = await resolve()
        return fresh?.tenant === who.tenant && fresh.user === who.user &&
          (await allow(who, app, signal)) === true
      }
      if (!input) return reply(200, await admin.inspectHttp(who, app, requestId, authorize, signal))
      await pinForm(admin, who, authorize)
      const result = await admin.runPublished(who, { id: app, ...input }, authorize, signal,
        input.checkpoint ? createHash('sha256').update(token).digest('hex') : undefined)
      if (!(await authorize())) return reply(403, { code: 'DENIED' })
      signal.throwIfAborted()
      reply(200, runResponse(input.requestId, result, structured))
    } catch (error) {
      if (res.destroyed || res.headersSent) return
      const code = deadline.aborted ? 'ABORTED'
        : error instanceof AppError && statuses.has(error.code) ? error.code : 'RUNTIME_FAILED'
      if (code === 'ABORTED') res.setHeader('Connection', 'close')
      reply(statuses.get(code) ?? 503, { code })
    }
  }
}
