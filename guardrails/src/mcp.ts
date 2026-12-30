/**
 * MCP approval proxy: wrap one MCP server behind the write guardrail kernel.
 *
 * Production hardening in this entry: HTTP/SSE transport with static headers,
 * per-request headerProvider, Bearer oauth token provider, SSRF blocking for
 * loopback/private/link-local/metadata targets unless allowPrivate, redirect
 * rejection or revalidated follow, per-request timeout, fixed error mapping,
 * per-tenant/tool fixed-window + concurrency rate limiting, and an optional
 * best-effort approval notification hook. Existing stdio behavior is unchanged.
 *
 * It is a client-side wrapper, not a transparent MCP proxy server.
 */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { classifyToolFlags, validateToolPolicy, type ToolPolicy } from './classification.js'
import { GuardrailError, type GuardrailErrorCode } from './errors.js'
import {
  byteLength,
  cloneJson,
  DEFAULT_TIMEOUT_MS,
  defaultIdempotencyKey,
  fail,
  isPlainObject,
  MAX_OUTPUT_BYTES_LIMIT,
  MAX_TIMEOUT_MS,
  MAX_TOOL_DESCRIPTION,
  MAX_TOOL_PAGES,
  MAX_TOOL_NAME,
  MAX_TOOLS,
  normalizeLimits,
  type MaybePromise,
} from './internal.js'
import {
  createWriteGuardrail,
  type ApprovalView,
  type AuditEvent,
  type AuditSink,
  type GuardrailApprovalPolicy,
  type GuardrailCallOptions,
  type GuardrailCallResult,
  type GuardrailDecision,
  type GuardrailDecisionResult,
  type GuardrailPrincipal,
  type GuardrailReconcileResult,
  type GuardrailResumeResult,
  type GuardrailTool,
  type ReconcileResult,
  type ReceiptStore,
} from './kernel.js'
import { identity } from './principal.js'
import { summarizeArgs } from './summary.js'

export type { ApprovalView, AuditEvent, GuardrailCallResult, GuardrailDecisionResult, GuardrailReconcileResult, GuardrailResumeResult } from './kernel.js'
export type { GuardrailPrincipal } from './principal.js'
export { summarizeArgs }

export interface McpStdioTransportInput {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
}

export interface McpHttpTransportInput {
  url: string
  /** Static headers sent on every request; header injection and reserved names are rejected. */
  headers?: Record<string, string>
  /** Per-request dynamic headers (for example short-lived credentials); validated per request. */
  headerProvider?: () => Record<string, string> | Promise<Record<string, string>>
  /** Simple Bearer token provider; called before every request; never logged/audited/errored. */
  oauth?: { token: () => string | Promise<string> }
  /** Allow loopback/private/link-local targets (explicit opt-in; default false). */
  allowPrivate?: boolean
  /** 'error' (default) rejects redirects; 'follow' revalidates each target and strips credentials cross-origin. */
  redirect?: 'error' | 'follow'
  /** Per-request HTTP timeout override (100..60000 ms). */
  timeoutMs?: number
  /** Injectable fetch (tests/advanced); defaults to global fetch. Headers/OAuth/redirect checks still apply. */
  fetch?: typeof fetch
}

export type McpTransportInput = McpStdioTransportInput | McpHttpTransportInput

export interface McpRateLimitOptions {
  /** Fixed-window requests per minute per tenant/tool; default 60. */
  requestsPerMinute?: number
  /** In-flight calls per tenant/tool; default 4. */
  concurrency?: number
  /** Maximum distinct tenants tracked; default 100. */
  maxTenants?: number
  /** Injectable clock (ms) for tests; default Date.now. */
  now?: () => number
}

export interface McpReconcileRequest {
  requestId: string
  tool: string
  args: Record<string, unknown>
  key: string
  idempotencyKey: string
}

export interface McpToolDescriptor {
  name: string
  description: string
  annotations?: Record<string, unknown>
}

export interface McpClassifiedTool {
  name: string
  description?: string
  annotations?: Record<string, unknown>
  classification: 'read' | 'write'
  reason: string
}

export interface McpApprovalProxyOptions {
  transport: McpTransportInput
  /** If set, only principals with this tenant are allowed. */
  tenant?: string
  /** Host authorization for a tool call; false or a throw denies with DENIED. */
  authorize: (principal: GuardrailPrincipal, tool: string, args: Record<string, unknown>) => MaybePromise<boolean>
  /** Optional host predicate ANDed with the kernel rule (same tenant, reviewer !== owner). */
  reviewer?: (principal: GuardrailPrincipal, request: ApprovalView) => MaybePromise<boolean>
  /** Optional reviewer summary callback; defaults to the bounded, secret-key-redacted excerpt. */
  summarize?: (tool: string, args: Record<string, unknown>, principal: GuardrailPrincipal) => MaybePromise<string>
  /** Business idempotency key callback; defaults to the demo args.idempotencyKey / order:<orderId> policy. */
  idempotencyKey?: (tool: string, args: Record<string, unknown>, principal: GuardrailPrincipal) => MaybePromise<string>
  /** Read-only reconcile callback; defaults to null (unknown stays pending). */
  reconcile?: (principal: GuardrailPrincipal, request: McpReconcileRequest) => MaybePromise<ReconcileResult<unknown>>
  readTools?: readonly string[]
  writeTools?: readonly string[]
  receiptStore?: ReceiptStore
  audit?: AuditSink
  maxOutputBytes?: number
  maxArgsBytes?: number
  timeoutMs?: number
  /** Best-effort notification hook for a newly created approval request; receives the safe view (no raw args). */
  onApproval?: (view: ApprovalView) => void | Promise<void>
  /** Per-tenant/tool fixed-window + concurrency rate limiting/backpressure; over limit throws TENANT_BUSY. */
  rateLimit?: McpRateLimitOptions
}

export interface McpApprovalProxy {
  listTools(): Promise<McpClassifiedTool[]>
  readonly tools: McpClassifiedTool[]
  call(principal: GuardrailPrincipal, tool: string, args: unknown, options?: GuardrailCallOptions): Promise<GuardrailCallResult>
  decide(
    principal: GuardrailPrincipal,
    requestId: string,
    decision: GuardrailDecision,
    options?: GuardrailCallOptions,
  ): Promise<GuardrailDecisionResult>
  reconcile(principal: GuardrailPrincipal, requestId: string, options?: GuardrailCallOptions): Promise<GuardrailReconcileResult>
  resume(principal: GuardrailPrincipal, requestId: string, options?: GuardrailCallOptions): Promise<GuardrailResumeResult>
  auditEvents(): AuditEvent[]
  approvals(): ApprovalView[]
  close(): Promise<void>
}

/** Conservative MCP classification. Unknown or contradictory annotations mean write. */
export function classifyMcpTool(tool: unknown, policy: ToolPolicy = {}): McpClassifiedTool {
  if (!isPlainObject(tool) || typeof tool.name !== 'string' || !tool.name.trim() || tool.name.length > MAX_TOOL_NAME)
    fail('INVALID_INPUT', 'Invalid MCP tool descriptor')
  if (tool.annotations !== undefined && !isPlainObject(tool.annotations))
    fail('INVALID_INPUT', 'Invalid MCP tool annotations')
  const annotations = (tool.annotations ?? {}) as Record<string, unknown>
  const { readTools, writeTools } = validateToolPolicy(policy)
  if (writeTools.includes(tool.name)) return { name: tool.name, classification: 'write', reason: 'host writeTools policy' }
  if (readTools.includes(tool.name)) return { name: tool.name, classification: 'read', reason: 'host readTools policy' }
  if (annotations.readOnlyHint === true && annotations.destructiveHint !== true)
    return { name: tool.name, classification: 'read', reason: 'MCP readOnlyHint' }
  if (annotations.readOnlyHint === true && annotations.destructiveHint === true)
    return { name: tool.name, classification: 'write', reason: 'contradictory MCP annotations treated as write' }
  if (annotations.readOnlyHint === false || annotations.destructiveHint === true)
    return { name: tool.name, classification: 'write', reason: 'MCP annotations' }
  return { name: tool.name, classification: 'write', reason: 'unknown annotations treated as write' }
}

// ---------------------------------------------------------------------------
// Header / URL / SSRF / redirect hardening
// ---------------------------------------------------------------------------

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const RESERVED_HEADERS = new Set([
  'host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer',
  'proxy-authorization', 'proxy-connection', 'keep-alive', 'mcp-session-id', 'mcp-protocol-version',
  'mcp-method', 'mcp-name', 'dpop',
])
const MAX_HEADERS = 64
const MAX_HEADER_VALUE = 4096
const MAX_HEADER_BYTES = 16 * 1024
const REDIRECT_LIMIT = 5
const METADATA_HOSTS = new Set([
  'metadata', 'metadata.google.internal', 'metadata.azure.com', 'metadata.tencentyun.com',
  'metadata.aliyuncs.com', 'metadata.aliyun.com', 'instance-data', 'instance-data.ec2.internal',
])

function isPrivateIPv4(octets: number[]): boolean {
  const [a, b] = octets
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if (a >= 224) return true // multicast/reserved
  return false
}

function isPrivateIPv6(address: string): boolean {
  const value = address.toLowerCase().split('%')[0]
  if (value === '::' || value === '::1') return true
  if (value.startsWith('fe8') || value.startsWith('fe9') || value.startsWith('fea') || value.startsWith('feb')) return true
  if (value.startsWith('fc') || value.startsWith('fd')) return true
  if (value.startsWith('ff')) return true
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value)
  if (mapped) return isPrivateIPv4(mapped[1].split('.').map(Number))
  return false
}

/** Static SSRF predicate for an IP literal or metadata/localhost hostname. */
export function isBlockedMcpHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (METADATA_HOSTS.has(host) || host.startsWith('metadata.')) return true
  if (isIP(host) === 4) return isPrivateIPv4(host.split('.').map(Number))
  if (isIP(host) === 6) return isPrivateIPv6(host)
  return false
}

async function resolveBlockedHost(hostname: string): Promise<boolean> {
  if (isBlockedMcpHost(hostname)) return true
  if (isIP(hostname) !== 0) return false
  let addresses: { address: string }[]
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true })
  } catch {
    throw new GuardrailError('NOT_CONFIGURED', 'MCP host unavailable')
  }
  return addresses.some((entry) => isBlockedMcpHost(entry.address))
}

function validateHeaderRecord(value: unknown, label: string, oauthConfigured: boolean): Record<string, string> {
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid ' + label)
  const keys = Object.keys(value)
  if (keys.length > MAX_HEADERS) fail('INVALID_INPUT', 'Invalid ' + label)
  const result: Record<string, string> = {}
  let total = 0
  for (const name of keys) {
    if (name.length > 128 || !HEADER_NAME.test(name)) fail('INVALID_INPUT', 'Invalid ' + label)
    const lower = name.toLowerCase()
    if (RESERVED_HEADERS.has(lower)) fail('INVALID_INPUT', 'Invalid ' + label)
    if (oauthConfigured && lower === 'authorization') fail('INVALID_INPUT', 'Invalid ' + label)
    const valueText = value[name]
    if (typeof valueText !== 'string' || valueText.length > MAX_HEADER_VALUE || /[\r\n\u0000]/.test(valueText))
      fail('INVALID_INPUT', 'Invalid ' + label)
    total += name.length + valueText.length
    if (total > MAX_HEADER_BYTES) fail('INVALID_INPUT', 'Invalid ' + label)
    result[name] = valueText
  }
  return result
}

function validateOAuthToken(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\r\n\u0000\u0001-\u001f\u007f]/.test(value))
    throw new GuardrailError('NOT_CONFIGURED', 'OAuth token unavailable')
  return value
}

function parseHttpUrl(value: unknown, code: GuardrailErrorCode = 'INVALID_INPUT'): URL {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value))
    fail(code, 'Invalid MCP URL')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    fail(code, 'Invalid MCP URL')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.hash)
    fail(code, 'Invalid MCP URL')
  return url
}

interface ValidatedHttpTransport {
  url: string
  headers: Record<string, string>
  headerProvider?: () => Record<string, string> | Promise<Record<string, string>>
  oauth?: { token: () => string | Promise<string> }
  allowPrivate: boolean
  redirect: 'error' | 'follow'
  timeoutMs?: number
  fetch?: typeof fetch
}

type ValidatedTransport = { command: string; args: string[]; cwd?: string; env?: Record<string, string> } | ValidatedHttpTransport

function validateMcpTransport(value: unknown): ValidatedTransport {
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid MCP transport')
  if (value.command !== undefined) {
    const allowed = new Set(['command', 'args', 'cwd', 'env'])
    if (Object.keys(value).some((key) => !allowed.has(key))) fail('INVALID_INPUT', 'Invalid MCP transport')
    if (typeof value.command !== 'string' || !value.command.trim() || value.command.length > 1024 || /[\u0000-\u001f\u007f]/.test(value.command))
      fail('INVALID_INPUT', 'Invalid MCP transport')
    if (value.args !== undefined) {
      if (!Array.isArray(value.args) || value.args.length > 128) fail('INVALID_INPUT', 'Invalid MCP transport')
      for (const arg of value.args) {
        if (typeof arg !== 'string' || !arg.trim() || arg.length > 4096 || /[\u0000-\u001f\u007f]/.test(arg))
          fail('INVALID_INPUT', 'Invalid MCP transport')
      }
    }
    if (value.cwd !== undefined) {
      if (typeof value.cwd !== 'string' || !value.cwd.trim() || value.cwd.length > 4096 || value.cwd.includes('\u0000'))
        fail('INVALID_INPUT', 'Invalid MCP transport')
    }
    if (value.env !== undefined) {
      if (!isPlainObject(value.env) || Object.keys(value.env).length > 64) fail('INVALID_INPUT', 'Invalid MCP transport')
      for (const [key, envValue] of Object.entries(value.env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || typeof envValue !== 'string' || envValue.length > 4096 || envValue.includes('\u0000'))
          fail('INVALID_INPUT', 'Invalid MCP transport')
      }
    }
    return {
      command: value.command,
      args: [...((value.args as string[] | undefined) ?? [])],
      ...(value.cwd !== undefined && { cwd: value.cwd as string }),
      ...(value.env !== undefined && { env: value.env as Record<string, string> }),
    }
  }
  const allowed = new Set(['url', 'headers', 'headerProvider', 'oauth', 'allowPrivate', 'redirect', 'timeoutMs', 'fetch'])
  if (Object.keys(value).some((key) => !allowed.has(key))) fail('INVALID_INPUT', 'Invalid MCP transport')
  const url = parseHttpUrl(value.url)
  const allowPrivate = value.allowPrivate === undefined ? false : value.allowPrivate
  if (typeof allowPrivate !== 'boolean') fail('INVALID_INPUT', 'Invalid MCP transport')
  if (!allowPrivate && isBlockedMcpHost(url.hostname)) fail('INVALID_INPUT', 'MCP private target blocked')
  if (value.headerProvider !== undefined && typeof value.headerProvider !== 'function')
    fail('INVALID_INPUT', 'Invalid MCP transport')
  if (value.oauth !== undefined) {
    if (!isPlainObject(value.oauth) || typeof value.oauth.token !== 'function' || Object.keys(value.oauth).some((key) => key !== 'token'))
      fail('INVALID_INPUT', 'Invalid MCP transport')
  }
  const oauthConfigured = value.oauth !== undefined
  const headers = value.headers === undefined ? {} : validateHeaderRecord(value.headers, 'MCP headers', oauthConfigured)
  const redirectMode = value.redirect === undefined ? 'error' : value.redirect
  if (redirectMode !== 'error' && redirectMode !== 'follow') fail('INVALID_INPUT', 'Invalid MCP transport')
  if (value.timeoutMs !== undefined && (!Number.isInteger(value.timeoutMs) || (value.timeoutMs as number) < 100 || (value.timeoutMs as number) > MAX_TIMEOUT_MS))
    fail('INVALID_INPUT', 'Invalid MCP transport')
  if (value.fetch !== undefined && typeof value.fetch !== 'function') fail('INVALID_INPUT', 'Invalid MCP transport')
  return {
    url: url.href,
    headers,
    ...(value.headerProvider !== undefined && { headerProvider: value.headerProvider as () => Record<string, string> | Promise<Record<string, string>> }),
    ...(value.oauth !== undefined && { oauth: value.oauth as { token: () => string | Promise<string> } }),
    allowPrivate,
    redirect: redirectMode,
    ...(value.timeoutMs !== undefined && { timeoutMs: value.timeoutMs as number }),
    ...(value.fetch !== undefined && { fetch: value.fetch as typeof fetch }),
  }
}

/**
 * Build the hardened fetch used by the Streamable HTTP transport. It validates the
 * target/redirects (SSRF), rejects redirects by default or follows them with
 * revalidation, injects headerProvider headers per request, maps 401/403/429 to
 * fixed codes and enforces a per-request timeout. Header/token values never appear
 * in errors.
 */
function createHardenedFetch(transport: ValidatedHttpTransport): typeof fetch {
  const baseFetch = transport.fetch ?? fetch
  const headerProvider = transport.headerProvider
  const oauth = transport.oauth
  const timeoutMs = transport.timeoutMs ?? DEFAULT_TIMEOUT_MS
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const firstUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let currentUrl = parseHttpUrl(firstUrl, 'DENIED')
    let currentInit: RequestInit = { ...(init ?? {}) }
    let headers = new Headers(currentInit.headers ?? undefined)
    let currentOrigin = currentUrl.origin
    let sameOrigin = true
    for (let hop = 0; hop <= REDIRECT_LIMIT; hop++) {
      if (transport.allowPrivate === false) {
        if (isBlockedMcpHost(currentUrl.hostname) || (await resolveBlockedHost(currentUrl.hostname)))
          throw new GuardrailError('DENIED', 'MCP target blocked')
      }
      if (sameOrigin && headerProvider) {
        let extra: unknown
        try {
          extra = await headerProvider()
        } catch {
          throw new GuardrailError('NOT_CONFIGURED', 'MCP headers unavailable')
        }
        const validated = validateHeaderRecord(extra, 'MCP headerProvider headers', oauth !== undefined)
        for (const [name, value] of Object.entries(validated)) headers.set(name, value)
      }
      if (sameOrigin && oauth) {
        let token: unknown
        try {
          token = await oauth.token()
        } catch {
          throw new GuardrailError('NOT_CONFIGURED', 'OAuth token unavailable')
        }
        headers.set('authorization', 'Bearer ' + validateOAuthToken(token))
      }
      const headerNames: string[] = []
      headers.forEach((_value, name) => { headerNames.push(name) })
      for (const name of headerNames) {
        if (RESERVED_HEADERS.has(name.toLowerCase()) && name.toLowerCase() !== 'mcp-session-id' && name.toLowerCase() !== 'mcp-protocol-version')
          headers.delete(name)
      }
      const deadline = new AbortController()
      const timer = setTimeout(() => deadline.abort(), timeoutMs)
      const signal = currentInit.signal ? AbortSignal.any([currentInit.signal, deadline.signal]) : deadline.signal
      let response: Response
      try {
        response = await baseFetch(currentUrl.href, {
          ...currentInit,
          headers,
          redirect: 'manual',
          signal,
        })
      } catch (error) {
        clearTimeout(timer)
        if (currentInit.signal?.aborted || deadline.signal.aborted) throw new GuardrailError('ABORTED')
        if (error instanceof GuardrailError) throw error
        throw new GuardrailError('TOOL_FAILED')
      } finally {
        clearTimeout(timer)
      }
      if (response.status === 401 || response.status === 403) throw new GuardrailError('DENIED')
      if (response.status === 429) throw new GuardrailError('TENANT_BUSY')
      if (response.status >= 300 && response.status < 400) {
        if (transport.redirect === 'error') {
          await response.body?.cancel?.().catch(() => {})
          throw new GuardrailError('DENIED', 'MCP redirect blocked')
        }
        const location = response.headers.get('location')
        await response.body?.cancel?.().catch(() => {})
        if (!location) throw new GuardrailError('DENIED', 'MCP redirect invalid')
        let nextUrl: URL
        try {
          nextUrl = new URL(location, currentUrl)
        } catch {
          throw new GuardrailError('DENIED', 'MCP redirect invalid')
        }
        if ((nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') || nextUrl.username || nextUrl.password || nextUrl.hash)
          throw new GuardrailError('DENIED', 'MCP redirect invalid')
        if (transport.allowPrivate === false && (isBlockedMcpHost(nextUrl.hostname) || (await resolveBlockedHost(nextUrl.hostname))))
          throw new GuardrailError('DENIED', 'MCP redirect blocked')
        if (nextUrl.origin !== currentOrigin) {
          sameOrigin = false
          for (const name of ['authorization', 'cookie', 'proxy-authorization', 'mcp-session-id']) headers.delete(name)
        }
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && (currentInit.method ?? 'GET').toUpperCase() === 'POST')) {
          currentInit = { ...currentInit, method: 'GET', body: undefined }
          headers.delete('content-type')
          headers.delete('content-length')
        }
        currentUrl = nextUrl
        currentOrigin = nextUrl.origin
        continue
      }
      return response
    }
    throw new GuardrailError('DENIED', 'MCP redirect limit exceeded')
  }) as typeof fetch
}

async function connectMcp(transport: ValidatedTransport, timeoutMs: number): Promise<{ client: Client; effectiveTimeoutMs: number }> {
  const client = new Client({ name: 'dsh-app-guardrails', version: '0.15.0-dev.1' })
  const effectiveTimeoutMs = 'command' in transport ? timeoutMs : (transport.timeoutMs ?? timeoutMs)
  const mcpTransport =
    'command' in transport
      ? new StdioClientTransport({
          command: transport.command,
          args: transport.args,
          ...(transport.cwd !== undefined && { cwd: transport.cwd }),
          ...(transport.env !== undefined && { env: transport.env }),
          stderr: 'ignore',
          maxBufferSize: 4 * 1024 * 1024,
        })
      : new StreamableHTTPClientTransport(new URL(transport.url), {
          requestInit: {
            headers: transport.headers,
            redirect: 'manual',
          },
          fetch: createHardenedFetch(transport),
          ...(transport.oauth && {
            authProvider: {
              token: async () => validateOAuthToken(await transport.oauth!.token()),
            },
          }),
        })
  try {
    await client.connect(mcpTransport, { timeout: effectiveTimeoutMs })
  } catch (error) {
    await client.close().catch(() => {})
    if (error instanceof GuardrailError) {
      if (error.code === 'DENIED' || error.code === 'TENANT_BUSY' || error.code === 'ABORTED' || error.code === 'INVALID_INPUT')
        throw error
      throw new GuardrailError('NOT_CONFIGURED', 'MCP server unavailable')
    }
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
      throw new GuardrailError('ABORTED')
    throw new GuardrailError('NOT_CONFIGURED', 'MCP server unavailable')
  }
  return { client, effectiveTimeoutMs }
}

async function listAllTools(client: Client, timeoutMs: number): Promise<McpToolDescriptor[]> {
  const tools: McpToolDescriptor[] = []
  const seen = new Set<string>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    let result
    try {
      result = await client.listTools(cursor === undefined ? undefined : { cursor }, { timeout: timeoutMs })
    } catch (error) {
      if (error instanceof GuardrailError) {
        if (error.code === 'DENIED' || error.code === 'TENANT_BUSY' || error.code === 'ABORTED' || error.code === 'INVALID_INPUT')
          throw error
        throw new GuardrailError('NOT_CONFIGURED', 'MCP server did not list tools')
      }
      if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
        throw new GuardrailError('ABORTED')
      throw new GuardrailError('NOT_CONFIGURED', 'MCP server did not list tools')
    }
    const rows = result?.tools
    if (!Array.isArray(rows) || rows.length > MAX_TOOLS - tools.length)
      throw new GuardrailError('INVALID_OUTPUT', 'MCP tool list')
    for (const row of rows) {
      if (!isPlainObject(row) || typeof row.name !== 'string' || !row.name.trim() || row.name.length > MAX_TOOL_NAME || seen.has(row.name))
        throw new GuardrailError('INVALID_OUTPUT', 'MCP tool list')
      seen.add(row.name)
      tools.push({
        name: row.name,
        description:
          typeof row.description === 'string' && row.description.trim()
            ? row.description.trim().slice(0, MAX_TOOL_DESCRIPTION)
            : '',
        ...(isPlainObject(row.annotations) && { annotations: cloneJson(row.annotations, 'INVALID_OUTPUT', 'MCP annotations') }),
      })
    }
    const next = result?.nextCursor
    if (typeof next !== 'string' || !next) return tools
    if (cursors.has(next)) throw new GuardrailError('INVALID_OUTPUT', 'MCP tool list did not advance')
    cursors.add(next)
    cursor = next
  }
  throw new GuardrailError('INVALID_OUTPUT', 'MCP tool list is too large')
}

interface ExtractedMcpOutput {
  failed: boolean
  output: string
}

function extractMcpOutput(result: unknown, maxBytes: number): ExtractedMcpOutput {
  if (!isPlainObject(result)) fail('INVALID_OUTPUT', 'MCP result')
  if (result.isError === true) return { failed: true, output: '' }
  if (result.isError !== undefined && result.isError !== false) fail('INVALID_OUTPUT', 'MCP result')
  let text = ''
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (!isPlainObject(block)) fail('INVALID_OUTPUT', 'MCP result')
      if (block.type === 'text') {
        if (typeof block.text !== 'string') fail('INVALID_OUTPUT', 'MCP result')
        text += block.text
      }
    }
  }
  if (!text && result.structuredContent !== undefined) {
    try {
      text = JSON.stringify(result.structuredContent)
    } catch {
      fail('INVALID_OUTPUT', 'MCP result')
    }
  }
  if (typeof text !== 'string') fail('INVALID_OUTPUT', 'MCP result')
  if (byteLength(text) > maxBytes) fail('INVALID_OUTPUT', 'MCP output exceeds limit')
  return { failed: false, output: text }
}

function validateRateLimit(value: unknown): {
  requestsPerMinute: number
  concurrency: number
  maxTenants: number
  now: () => number
} {
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid rateLimit')
  const allowed = new Set(['requestsPerMinute', 'concurrency', 'maxTenants', 'now'])
  if (Object.keys(value).some((key) => !allowed.has(key))) fail('INVALID_INPUT', 'Invalid rateLimit')
  const requestsPerMinute = value.requestsPerMinute === undefined ? 60 : value.requestsPerMinute
  if (!Number.isInteger(requestsPerMinute) || (requestsPerMinute as number) < 1 || (requestsPerMinute as number) > 100_000)
    fail('INVALID_INPUT', 'Invalid rateLimit')
  const concurrency = value.concurrency === undefined ? 4 : value.concurrency
  if (!Number.isInteger(concurrency) || (concurrency as number) < 1 || (concurrency as number) > 1_000)
    fail('INVALID_INPUT', 'Invalid rateLimit')
  const maxTenants = value.maxTenants === undefined ? 100 : value.maxTenants
  if (!Number.isInteger(maxTenants) || (maxTenants as number) < 1 || (maxTenants as number) > 10_000)
    fail('INVALID_INPUT', 'Invalid rateLimit')
  if (value.now !== undefined && typeof value.now !== 'function') fail('INVALID_INPUT', 'Invalid rateLimit')
  return {
    requestsPerMinute: requestsPerMinute as number,
    concurrency: concurrency as number,
    maxTenants: maxTenants as number,
    now: (value.now as (() => number) | undefined) ?? Date.now,
  }
}

/**
 * Connect to one MCP server and expose a guardrailed tool surface.
 * The caller must close() the proxy.
 */
export async function createMcpApprovalProxy(options: McpApprovalProxyOptions): Promise<McpApprovalProxy> {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid approval proxy options')
  const allowed = new Set([
    'transport', 'tenant', 'authorize', 'reviewer', 'summarize', 'idempotencyKey', 'reconcile',
    'readTools', 'writeTools', 'receiptStore', 'audit', 'maxOutputBytes', 'maxArgsBytes', 'timeoutMs',
    'onApproval', 'rateLimit',
  ])
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', 'Invalid approval proxy options')
  }
  if (typeof options.authorize !== 'function') fail('INVALID_INPUT', 'An authorize callback is required')
  for (const field of ['reviewer', 'summarize', 'idempotencyKey', 'reconcile', 'audit', 'onApproval'] as const) {
    if (options[field] !== undefined && typeof options[field] !== 'function')
      fail('INVALID_INPUT', 'Invalid approval proxy ' + field)
  }
  if (options.tenant !== undefined && (typeof options.tenant !== 'string' || !options.tenant.trim() || options.tenant.length > 256 || /[\u0000-\u001f\u007f]/.test(options.tenant)))
    fail('INVALID_INPUT', 'Invalid proxy tenant')
  const policy = validateToolPolicy({ readTools: options.readTools, writeTools: options.writeTools })
  const limits = normalizeLimits({ maxOutputBytes: options.maxOutputBytes, maxArgsBytes: options.maxArgsBytes })
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > MAX_TIMEOUT_MS)
    fail('INVALID_INPUT', 'Invalid proxy timeout')
  if (limits.maxOutputBytes > MAX_OUTPUT_BYTES_LIMIT) fail('INVALID_INPUT', 'Invalid output limit')
  if (
    options.receiptStore !== undefined &&
    (!isPlainObject(options.receiptStore) ||
      typeof options.receiptStore.read !== 'function' ||
      typeof options.receiptStore.compareAndSwap !== 'function')
  )
    fail('INVALID_INPUT', 'Invalid receipt store')
  const rateLimit = options.rateLimit === undefined ? undefined : validateRateLimit(options.rateLimit)
  const transport = validateMcpTransport(options.transport)
  const { client, effectiveTimeoutMs } = await connectMcp(transport, timeoutMs)
  let toolList: McpToolDescriptor[]
  try {
    toolList = await listAllTools(client, effectiveTimeoutMs)
  } catch (error) {
    await client.close().catch(() => {})
    throw error
  }
  const classified = toolList.map((tool) => classifyMcpTool(tool, policy))
  const presentation = classified.map((item, index) => ({
    ...toolList[index],
    classification: item.classification,
    reason: item.reason,
  }))

  async function callMcp(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new GuardrailError('ABORTED')
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), effectiveTimeoutMs)
    const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
    try {
      return await client.callTool({ name, arguments: args }, { timeout: effectiveTimeoutMs, signal: combined })
    } catch (error) {
      if (signal?.aborted || deadline.signal.aborted) throw new GuardrailError('ABORTED')
      if (error instanceof GuardrailError) {
        if (error.code === 'DENIED' || error.code === 'TENANT_BUSY' || error.code === 'ABORTED' || error.code === 'INVALID_INPUT' || error.code === 'NOT_CONFIGURED')
          throw error
        throw new GuardrailError('TOOL_FAILED')
      }
      throw new GuardrailError('TOOL_FAILED')
    } finally {
      clearTimeout(timer)
    }
  }

  const kernelTools: GuardrailTool[] = toolList.map((tool, index) => {
    const readOnly = classified[index].classification === 'read'
    const destructive = tool.annotations?.destructiveHint === true
    const execute: GuardrailTool['execute'] = async (input, context) => {
      const args = input as Record<string, unknown>
      const raw = await callMcp(tool.name, args, context.signal)
      const extracted = extractMcpOutput(raw, limits.maxOutputBytes)
      if (extracted.failed) throw new GuardrailError('TOOL_FAILED', undefined, readOnly ? {} : { knownFailure: true })
      return extracted.output
    }
    const base: GuardrailTool = {
      name: tool.name,
      description: tool.description,
      readOnly,
      destructive,
      authorize: (principal, input) => options.authorize(principal, tool.name, input as Record<string, unknown>),
      execute,
    }
    if (readOnly) return base
    const approval: GuardrailApprovalPolicy = {
      idempotencyKey: options.idempotencyKey
        ? (input, principal) => options.idempotencyKey!(tool.name, input as Record<string, unknown>, principal)
        : (input) => defaultIdempotencyKey(tool.name, input as Record<string, unknown>, undefined) as unknown as string,
      ...(options.reviewer && { reviewer: (principal, view) => options.reviewer!(principal, view) }),
      ...(options.summarize && {
        summary: (input, principal) => options.summarize!(tool.name, input as Record<string, unknown>, principal),
      }),
    }
    return {
      ...base,
      approval,
      ...(options.reconcile && {
        reconcile: (context: Parameters<NonNullable<GuardrailTool['reconcile']>>[0]) =>
          options.reconcile!(context.principal, {
            requestId: context.requestId,
            tool: context.tool,
            args: context.input as Record<string, unknown>,
            key: context.key,
            idempotencyKey: context.idempotencyKey,
          }),
      }),
    }
  })

  const guardrail = createWriteGuardrail({
    tools: kernelTools,
    ...(options.tenant !== undefined && { tenant: options.tenant }),
    ...(options.receiptStore !== undefined && { receiptStore: options.receiptStore }),
    ...(options.audit !== undefined && { audit: options.audit }),
    maxOutputBytes: limits.maxOutputBytes,
    maxArgsBytes: limits.maxArgsBytes,
  })

  // Per-tenant/tool rate limit state: bounded tenant set, fixed 60 s window, active counter.
  const tenants = new Set<string>()
  const buckets = new Map<string, { start: number; count: number; active: number }>()
  function clock(): number {
    if (!rateLimit) return Date.now()
    const value = rateLimit.now()
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
      throw new GuardrailError('RUNTIME_FAILED', 'Invalid rate limit clock')
    return value
  }
  function rateAuditDeny(principal: GuardrailPrincipal, tool: string | undefined): void {
    if (!options.audit) return
    try {
      void Promise.resolve(options.audit({
        type: 'deny',
        at: new Date().toISOString(),
        tenant: principal.tenant,
        user: principal.user,
        ...(typeof tool === 'string' && { tool }),
        code: 'TENANT_BUSY',
      })).catch(() => {})
    } catch {
      /* audit is best-effort */
    }
  }
  function acquireRateLimit(principal: GuardrailPrincipal, tool: string, signal?: AbortSignal): () => void {
    if (!rateLimit) return () => {}
    if (signal?.aborted) throw new GuardrailError('ABORTED')
    if (!tenants.has(principal.tenant)) {
      if (tenants.size >= rateLimit.maxTenants) {
        rateAuditDeny(principal, tool)
        throw new GuardrailError('TENANT_BUSY', 'Rate limit tenant capacity')
      }
      tenants.add(principal.tenant)
    }
    const now = clock()
    const key = principal.tenant + '\u0000' + tool
    let bucket = buckets.get(key)
    if (!bucket || now < bucket.start || now - bucket.start >= 60_000) {
      bucket = { start: now, count: 0, active: bucket?.active ?? 0 }
      buckets.set(key, bucket)
    }
    if (bucket.count >= rateLimit.requestsPerMinute || bucket.active >= rateLimit.concurrency) {
      rateAuditDeny(principal, tool)
      throw new GuardrailError('TENANT_BUSY', 'Rate limit exceeded')
    }
    bucket.count += 1
    bucket.active += 1
    let released = false
    return () => {
      if (released) return
      released = true
      bucket!.active = Math.max(0, bucket!.active - 1)
    }
  }

  let closed = false

  return {
    async listTools() {
      return presentation.map((tool) => ({ ...tool }))
    },
    get tools() {
      return presentation.map((tool) => ({ ...tool }))
    },
    async call(principalInput, tool, args, callOptions) {
      const principal = identity(principalInput)
      const toolName = typeof tool === 'string' ? tool : undefined
      // Rate limits apply to allowed-tenant calls; a mismatched tenant is denied by the kernel (audited there).
      let release: (() => void) | undefined
      if (rateLimit && toolName !== undefined && (options.tenant === undefined || principal.tenant === options.tenant)) {
        const signal = callOptions?.signal
        release = acquireRateLimit(principal, toolName, signal)
      }
      try {
        const result = await guardrail.call(principal, tool, args, callOptions)
        if (result.status === 'pending_approval' && result.reused !== true && options.onApproval) {
          try {
            await options.onApproval(result.approval)
          } catch {
            /* best-effort hook; never fails approval */
          }
        }
        return result
      } finally {
        release?.()
      }
    },
    decide(principal, requestId, decision, callOptions) {
      return guardrail.decide(principal, requestId, decision, callOptions)
    },
    reconcile(principal, requestId, callOptions) {
      return guardrail.reconcile(principal, requestId, callOptions)
    },
    resume(principal, requestId, callOptions) {
      return guardrail.resume(principal, requestId, callOptions)
    },
    auditEvents() {
      return guardrail.auditEvents()
    },
    approvals() {
      return guardrail.approvals()
    },
    async close() {
      if (closed) return
      closed = true
      await client.close().catch(() => {})
    },
  }
}

// Keep the shared classification helper reachable for adapters without importing
// the MCP client into the root or other adapters.
export { classifyToolFlags }
