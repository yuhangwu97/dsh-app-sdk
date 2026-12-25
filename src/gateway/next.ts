import { renderApprovalCard, renderArtifact, renderArtifacts, renderCitations, renderToolCall, type ApprovalCardProps, type ArtifactModel, type CitationInput, type ToolCallCardProps } from './ui-kit.js'

export interface NextProxyOptions {
  /** Upstream gateway base URL, for example `https://api.example.com`. */
  upstream: string
  /** Path proxied through the Next route handler; default `/v1/app`. */
  path?: string
  /** Bearer token (string or async provider); only sent in the Authorization header. */
  token?: string | (() => string | Promise<string>)
  /** Extra safe request headers (never include cookies/authorization here). */
  headers?: Readonly<Record<string, string>>
  fetch?: typeof fetch
  timeoutMs?: number
}

const TOKEN = /^[^\u0000-\u001f\u007f]{1,2048}$/
const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,63}$/
const HEADER_VALUE = /^[^\u0000-\u001f\u007f]{1,2048}$/

/**
 * Next.js App Router route handler that proxies a request to `/v1/app` (or `path`)
 * and streams the upstream SSE response back unchanged. Preserves `Last-Event-ID`
 * for resumable streams, sets `Accept: text/event-stream`, and forwards a Bearer
 * token only in the Authorization header. The token/URL never appear in error
 * bodies. Works in Node and edge runtimes (uses Web Request/Response/fetch; inject
 * `fetch` for tests). No cookies are forwarded by default; add explicit safe headers
 * with `headers` when needed.
 *
 * ```ts
 * // app/api/dsh/route.ts
 * import { createNextProxyHandler } from '@yuhangwu97/dsh-app-sdk/client'
 * export const POST = createNextProxyHandler({ upstream: process.env.DSH_API!, token: () => getToken() })
 * ```
 */
export function createNextProxyHandler(options: NextProxyOptions): (request: Request) => Promise<Response> {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Invalid Next proxy options')
  const path = options.path ?? '/v1/app'
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 256 || /[\u0000-\u001f\u007f]/.test(path))
    throw new TypeError('Invalid Next proxy options')
  let base: URL
  try { base = new URL(options.upstream) } catch { throw new TypeError('Invalid Next proxy options') }
  if ((base.protocol !== 'https:' && base.protocol !== 'http:') || base.username || base.password)
    throw new TypeError('Invalid Next proxy options')
  const token = options.token
  if (token !== undefined && typeof token !== 'string' && typeof token !== 'function')
    throw new TypeError('Invalid Next proxy options')
  if (typeof token === 'string' && !TOKEN.test(token)) throw new TypeError('Invalid Next proxy options')
  const extraHeaders = options.headers ?? {}
  if (typeof extraHeaders !== 'object' || Array.isArray(extraHeaders)) throw new TypeError('Invalid Next proxy options')
  for (const [name, value] of Object.entries(extraHeaders)) {
    if (!HEADER_NAME.test(name) || /^(authorization|cookie|set-cookie|host|connection|content-length|transfer-encoding)$/i.test(name) || !HEADER_VALUE.test(value))
      throw new TypeError('Invalid Next proxy options')
  }
  const doFetch = (options.fetch ?? globalThis.fetch) as typeof fetch
  if (typeof doFetch !== 'function') throw new TypeError('Invalid Next proxy options')
  const timeoutMs = options.timeoutMs ?? 30_000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw new TypeError('Invalid Next proxy options')
  const url = base.href.replace(/\/+$/, '') + path

  return async (request: Request): Promise<Response> => {
    if (!request || typeof request !== 'object' || typeof request.method !== 'string' || typeof request.headers?.get !== 'function')
      return new Response(JSON.stringify({ error: { message: 'Invalid request', type: 'invalid_request_error', code: 'invalid_request' } }), { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } })
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ error: { message: 'Method not allowed', type: 'invalid_request_error', code: 'method_not_allowed' } }), {
        status: 405, headers: { 'content-type': 'application/json; charset=utf-8', allow: 'POST' },
      })
    }
    const headers: Record<string, string> = { accept: 'text/event-stream', ...extraHeaders }
    const contentType = request.headers.get('content-type')
    if (contentType) headers['content-type'] = contentType
    const lastEventId = request.headers.get('last-event-id')
    if (lastEventId && /^[A-Za-z0-9_.:-]{1,128}$/.test(lastEventId)) headers['last-event-id'] = lastEventId
    try {
      let resolved: string | undefined
      if (typeof token === 'function') resolved = await token()
      else resolved = token
      if (resolved !== undefined) {
        if (typeof resolved !== 'string' || !TOKEN.test(resolved)) throw new TypeError('Invalid Next proxy token')
        headers.authorization = 'Bearer ' + resolved
      }
      const body = await request.text()
      const signal = typeof AbortSignal.any === 'function' ? AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
      let upstream: Response
      try {
        upstream = await doFetch(url, { method: 'POST', headers, body, signal })
      } catch {
        return new Response(JSON.stringify({ error: { message: 'Upstream unavailable', type: 'server_error', code: 'upstream_unavailable' } }), {
          status: 502, headers: { 'content-type': 'application/json; charset=utf-8' },
        })
      }
      const outHeaders = new Headers()
      for (const name of ['content-type', 'cache-control', 'x-accel-buffering']) {
        const value = upstream.headers?.get?.(name)
        if (value) outHeaders.set(name, value)
      }
      return new Response(upstream.body, { status: upstream.status, headers: outHeaders })
    } catch {
      return new Response(JSON.stringify({ error: { message: 'Upstream unavailable', type: 'server_error', code: 'upstream_unavailable' } }), {
        status: 502, headers: { 'content-type': 'application/json; charset=utf-8' },
      })
    }
  }
}

interface ReactServerRuntime<Node> {
  createElement: (tag: string, attrs: Record<string, unknown>, ...children: (string | NoInfer<Node>)[]) => Node
}

/**
 * RSC-safe (no hooks, no DOM, no event handler wiring) display components for
 * Next.js Server Components. Render approvals in read-only/display states, tool
 * calls, citations and artifacts. Interactive approve/reject or streaming must use
 * the client components/hooks from `createReactUi`/`createReactStreamingChat` in a
 * `'use client'` module and pass results back to the server.
 */
export function createReactServerUi<Node>(React: ReactServerRuntime<Node>) {
  const h = React.createElement
  return {
    ApprovalCard(props: ApprovalCardProps) { return renderApprovalCard(h, { ...props, onApprove: undefined, onReject: undefined }) },
    ToolCallCard(props: ToolCallCardProps) { return renderToolCall(h, props) },
    Citations(props: { citations: readonly CitationInput[]; title?: string; nonce?: string }) { return renderCitations(h, props) },
    Artifact(props: ArtifactModel) { return renderArtifact(h, props) },
    Artifacts(props: { artifacts: readonly ArtifactModel[]; title?: string; nonce?: string }) { return renderArtifacts(h, props) },
  }
}
