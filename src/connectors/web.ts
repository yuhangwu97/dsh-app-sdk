import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { tool } from '../runtime/tool.js'

// ---------------------------------------------------------------------------
// Public contracts
// ---------------------------------------------------------------------------

/** Output format for `web_fetch`: plain converted text or Markdown-ish text. */
export type WebFormat = 'text' | 'markdown'
export type WebToolName = 'web_search' | 'web_fetch'
export type WebSearchProviderId = 'duckduckgo' | 'brave' | 'tavily' | 'exa' | 'serper' | 'custom'
export type WebFetchImpl = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
export type WebLookupAddress = { address: string; family: number }
export type WebLookupImpl = (hostname: string) => Promise<WebLookupAddress[]>

export interface WebSearchInput {
  query: string
  /** 1..10; default 5. */
  count?: number
}

export interface WebFetchInput {
  url: string
  format?: WebFormat
  /** Bounded output characters; default 20_000, hard cap 60_000. */
  maxChars?: number
}

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
}

export interface WebSearchResponse {
  query: string
  results: WebSearchResult[]
}

export interface WebFetchResponse {
  url: string
  title: string
  text: string
  format: WebFormat
  truncated: boolean
  links: string[]
}

/**
 * Host authorization hook. Runs before any provider request or network access; a `false`
 * result, an exception or any non-`true` value fails closed with `DENIED`.
 */
export type WebAuthorizer = (
  principal: Principal,
  input: WebSearchInput | WebFetchInput,
  tool: WebToolName,
) => boolean | Promise<boolean>

export interface WebSearchOptions {
  /** Default `duckduckgo` (keyless HTML). Also `brave`, `tavily`, `exa`, `serper` or `custom`. */
  provider?: WebSearchProviderId | (Omit<WebSearchOptions, 'provider'> & { type?: WebSearchProviderId })
  /** Override the provider endpoint. Host configuration only; never model input. */
  endpoint?: string
  /** Host-owned API key. Prefer `apiKeyEnv` so the key stays in the environment. */
  apiKey?: string
  /** Environment variable holding the API key. Built-ins default to BRAVE_SEARCH_API_KEY (or BRAVE_API_KEY), TAVILY_API_KEY, EXA_API_KEY, SERPER_API_KEY. */
  apiKeyEnv?: string
  /** Extra host request headers (no Host/Content-Length/Connection/Cookie headers). */
  headers?: Record<string, string>
  /** `custom` provider only: HTTP method, default `GET`. */
  method?: 'GET' | 'POST'
  /** `custom` provider only: query parameter name, default `q`. */
  queryParam?: string
  /** `custom` provider only: count parameter name, default `count`. */
  countParam?: string
  /** `custom` provider only: dot path to the results array, e.g. `data.items`; default root array or `results`. */
  resultsPath?: string
  /** `custom` provider only: dot paths for result fields (defaults: `title`, `url`/`link`, `snippet`/`description`/`content`). */
  titlePath?: string
  urlPath?: string
  snippetPath?: string
  /** `custom` provider only: map raw JSON to an array of results instead of path extraction. */
  map?: (data: unknown) => unknown
  /** Per-request timeout; default 15_000 ms, max 60_000 ms. */
  timeoutMs?: number
  /** Search response byte cap; default 1 MiB, max 4 MiB. */
  maxBytes?: number
  /** Transport injection for embedding/tests. Default global `fetch`. */
  fetchImpl?: WebFetchImpl
  authorize?: WebAuthorizer
  /** Tool name override; default `web_search`. */
  name?: string
  description?: string
}

export interface WebFetchOptions {
  /**
   * Host allowlist. Plain entries match the exact host (`docs.example.org`); a leading
   * `.` or `*.` matches that domain and its subdomains (`.example.org`). An empty or
   * omitted list imposes no host allowlist restriction.
   */
  allow?: string[]
  /** Host denylist with the same matching rules; deny always wins over allow. */
  deny?: string[]
  /** Explicit opt-in to fetch loopback/private/link-local/metadata addresses (tests only). */
  allowPrivate?: boolean
  /** Per-request timeout; default 20_000 ms, max 60_000 ms. */
  timeoutMs?: number
  /** Response byte cap; default 4 MiB, max 4 MiB. */
  maxBytes?: number
  /** Allowed content types (lowercase); default HTML/plain/Markdown/JSON/XML/CSV. */
  contentTypes?: string[]
  /** Minimal request User-Agent; no cookies or credentials are ever sent. */
  userAgent?: string
  fetchImpl?: WebFetchImpl
  lookupImpl?: WebLookupImpl
  authorize?: WebAuthorizer
  /** Tool name override; default `web_fetch`. */
  name?: string
  description?: string
}

export interface WebToolsOptions {
  search?: WebSearchOptions
  fetch?: WebFetchOptions
  /** Shared authorization hook; a tool-specific hook is combined with it (both must allow). */
  authorize?: WebAuthorizer
}

export interface WebCallContext {
  principal?: Principal
  signal?: AbortSignal
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const WEB_SEARCH_ENDPOINTS = {
  duckduckgo: 'https://html.duckduckgo.com/html/',
  brave: 'https://api.search.brave.com/res/v1/web/search',
  tavily: 'https://api.tavily.com/search',
  exa: 'https://api.exa.ai/search',
  serper: 'https://google.serper.dev/search',
} as const

/** Default environment variables for host-owned search keys. */
export const WEB_SEARCH_KEY_ENV: Record<Exclude<WebSearchProviderId, 'duckduckgo' | 'custom'>, readonly string[]> = {
  brave: ['BRAVE_SEARCH_API_KEY', 'BRAVE_API_KEY'],
  tavily: ['TAVILY_API_KEY'],
  exa: ['EXA_API_KEY'],
  serper: ['SERPER_API_KEY'],
}

export const WEB_MAX_RESULTS = 10
export const WEB_QUERY_MAX_CHARS = 500
export const WEB_URL_MAX_CHARS = 2048
export const WEB_DEFAULT_TIMEOUT_MS = 20_000
export const WEB_DEFAULT_SEARCH_TIMEOUT_MS = 15_000
export const WEB_DEFAULT_MAX_CHARS = 20_000
export const WEB_MAX_CHARS_CAP = 60_000
export const WEB_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
export const WEB_DEFAULT_SEARCH_BYTES = 1024 * 1024
export const WEB_OUTPUT_MAX_BYTES = 63_000
export const WEB_MAX_LINKS = 10
export const WEB_LINK_MAX_CHARS = 1024
export const WEB_DEFAULT_USER_AGENT = 'dsh-app-sdk-web/0.12 (+https://github.com/yuhangwu97/dsh-app-sdk)'
export const WEB_DEFAULT_CONTENT_TYPES = [
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
  'text/csv',
] as const

const LOCAL_PRINCIPAL: Principal = Object.freeze({ tenant: 'local', user: 'local' })
const TRUNCATION_MARKER = '\n\n[truncated]'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

function invalid(detail = 'Invalid web request'): never {
  throw new AppError('INVALID_INPUT', detail)
}
function denied(detail = 'Web request is not allowed'): never {
  throw new AppError('DENIED', detail)
}
function failed(detail = 'Web request failed'): never {
  throw new AppError('TOOL_FAILED', detail)
}
function badOutput(detail = 'Invalid web response'): never {
  throw new AppError('INVALID_OUTPUT', detail)
}
function aborted(): never {
  throw new AppError('ABORTED', 'Web request was aborted')
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return typeof AbortSignal !== 'undefined' && value instanceof AbortSignal
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new AppError('ABORTED', 'Web request was aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new AppError('ABORTED', 'Web request was aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error('Web request failed'))
      },
    )
  })
}

/** Run `run` with a combined caller + timeout signal; any timeout or caller abort is ABORTED. */
async function withDeadline<T>(
  timeoutMs: number,
  caller: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (caller?.aborted) aborted()
  const timer = new AbortController()
  const signal = caller ? AbortSignal.any([caller, timer.signal]) : timer.signal
  const handle = setTimeout(() => timer.abort(), timeoutMs)
  try {
    return await run(signal)
  } catch (error) {
    if (signal.aborted) aborted()
    throw error
  } finally {
    clearTimeout(handle)
  }
}

function validateTimeout(value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 60_000)
    invalid('Invalid web timeout')
  return value as number
}

function validateMaxBytes(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > max)
    invalid('Invalid web byte limit')
  return value as number
}

function validateName(value: unknown, fallback: string): string {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(value))
    invalid('Invalid web tool name')
  return value
}

function validateDescription(value: unknown, fallback: string): string {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || value.trim() === '' || value.length > 2048)
    invalid('Invalid web tool description')
  return value
}

function validateAuthorizer(value: unknown): WebAuthorizer | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'function') invalid('Invalid web authorizer')
  return value as WebAuthorizer
}

function validateFetchImpl(value: unknown): WebFetchImpl | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'function') invalid('Invalid web transport')
  return value as WebFetchImpl
}

function normalizeHeaders(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  if (!isPlainRecord(value)) invalid('Invalid web request headers')
  const keys = Object.keys(value)
  if (keys.length > 32) invalid('Invalid web request headers')
  const forbidden = new Set([
    'host', 'content-length', 'connection', 'transfer-encoding', 'upgrade',
    'cookie', 'set-cookie', 'proxy-authorization', 'proxy-authenticate', 'te',
  ])
  const headers: Record<string, string> = {}
  for (const key of keys) {
    const lower = key.toLowerCase()
    const entry = value[key]
    if (
      !/^[A-Za-z0-9-]{1,64}$/.test(key) ||
      forbidden.has(lower) ||
      typeof entry !== 'string' ||
      entry.length > 2048 ||
      /[\r\n\0]/.test(entry)
    )
      invalid('Invalid web request headers')
    headers[lower] = entry
  }
  return headers
}

function validateEndpoint(value: unknown, fallback: string | undefined): string {
  const raw = value === undefined ? fallback : value
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > WEB_URL_MAX_CHARS)
    invalid('Invalid web endpoint')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    invalid('Invalid web endpoint')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') invalid('Invalid web endpoint')
  if (url.username || url.password) invalid('Invalid web endpoint')
  return url.href
}

function appendParams(endpoint: string, params: Record<string, string>): string {
  const url = new URL(endpoint)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url.href
}

// ---------------------------------------------------------------------------
// URL policy (fetch): scheme, credentials, host allow/deny and SSRF private ranges
// ---------------------------------------------------------------------------

const HOST_PATTERN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/

interface HostPattern {
  host: string
  suffix: boolean
}

function normalizeHostPattern(value: unknown, label: string): HostPattern {
  if (typeof value !== 'string') invalid('Invalid ' + label + ' host pattern')
  let text = value.trim().toLowerCase()
  let suffix = false
  if (text.startsWith('*.')) {
    text = text.slice(2)
    suffix = true
  } else if (text.startsWith('.')) {
    text = text.slice(1)
    suffix = true
  }
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  if (text.endsWith('.')) text = text.slice(0, -1)
  if (text.length === 0 || text.length > 253) invalid('Invalid ' + label + ' host pattern')
  if (isIP(text) === 0 && !HOST_PATTERN.test(text)) invalid('Invalid ' + label + ' host pattern')
  return { host: text, suffix }
}

function validateHostList(value: unknown, label: string): HostPattern[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 128) invalid('Invalid ' + label + ' host pattern')
  return value.map((entry) => normalizeHostPattern(entry, label))
}

function hostMatches(host: string, pattern: HostPattern): boolean {
  return pattern.suffix ? host === pattern.host || host.endsWith('.' + pattern.host) : host === pattern.host
}

function hostOf(url: URL): string {
  let host = url.hostname.toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (host.endsWith('.')) host = host.slice(0, -1)
  return host
}

function parseFetchUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || raw.length > WEB_URL_MAX_CHARS) invalid('Invalid web URL')
  const value = raw.trim()
  if (value.length === 0 || /[\u0000-\u001f\u007f]/.test(value)) invalid('Invalid web URL')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    invalid('Invalid web URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') denied('Web URL is not allowed')
  if (url.username || url.password) denied('Web URL credentials are not allowed')
  return url
}

function isPrivateIPv4(parts: readonly number[]): boolean {
  const [a, b, c] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 192 && b === 0 && c === 2) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

/** Parse an IPv6 literal (with optional brackets, zone or embedded IPv4) into 8 hextets. */
function parseIPv6(address: string): number[] | null {
  let value = address.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  const zone = value.indexOf('%')
  if (zone !== -1) value = value.slice(0, zone)
  if (!value.includes(':')) return null
  const expand = (parts: string[]): number[] | null => {
    const out: number[] = []
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      if (part === '') return null
      if (part.includes('.')) {
        if (i !== parts.length - 1) return null
        const octets = part.split('.').map(Number)
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
          return null
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null
        out.push(Number.parseInt(part, 16))
      }
    }
    return out
  }
  if (value.includes('::')) {
    const [head, tail] = value.split('::')
    if (value.indexOf('::') !== value.lastIndexOf('::')) return null
    const left = expand(head === '' ? [] : head.split(':'))
    const right = expand(tail === '' ? [] : tail.split(':'))
    if (!left || !right) return null
    const fill = 8 - left.length - right.length
    if (fill < 0) return null
    return [...left, ...Array.from({ length: fill }, () => 0), ...right]
  }
  const parts = expand(value.split(':'))
  return parts && parts.length === 8 ? parts : null
}

function isPrivateIPv6(hextets: readonly number[]): boolean {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets
  if (hextets.every((value) => value === 0)) return true
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 === 1)
    return true
  // IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96) and NAT64 (64:ff9b::/96).
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && (h5 === 0xffff || h5 === 0))
    return isPrivateIPv4([h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff])
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0)
    return isPrivateIPv4([h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff])
  if ((h0 & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((h0 & 0xffc0) === 0xfe80) return true // fe80::/10 link local
  if ((h0 & 0xffc0) === 0xfec0) return true // fec0::/10 site local
  if ((h0 & 0xff00) === 0xff00) return true // ff00::/8 multicast
  if (h0 === 0x2001 && h1 === 0x0db8) return true // 2001:db8::/32 documentation
  return false
}

/** True for loopback, private, link-local, metadata, CGNAT, multicast, reserved and unspecified addresses. */
export function isPrivateAddress(address: string): boolean {
  let value = address.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  const zone = value.indexOf('%')
  if (zone !== -1) value = value.slice(0, zone)
  const family = isIP(value)
  if (family === 4) return isPrivateIPv4(value.split('.').map(Number))
  if (family === 6) {
    const parsed = parseIPv6(value)
    return parsed ? isPrivateIPv6(parsed) : true
  }
  // Not an IP address: only callers with resolved/literal addresses reach this; fail closed.
  return true
}

// ---------------------------------------------------------------------------
// HTML conversion, entities, links and titles
// ---------------------------------------------------------------------------

const ENTITY_NAMES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ',
  hellip: '...', mdash: '-', ndash: '-', lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"',
  copy: '(c)', reg: '(R)', trade: 'TM', middot: '-', bull: '-', times: 'x', divide: '/',
  deg: 'deg', euro: 'EUR', pound: 'GBP', yen: 'JPY', cent: 'c', sect: 'S', para: 'P',
  laquo: '"', raquo: '"', shy: '', zwj: '', zwnj: '',
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10)
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
        return match
      try {
        return String.fromCodePoint(code)
      } catch {
        return match
      }
    }
    return Object.hasOwn(ENTITY_NAMES, body) ? ENTITY_NAMES[body] : match
  })
}

function cleanInline(text: string): string {
  return decodeEntities(text.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value
  if (max <= 3) return value.slice(0, max)
  return value.slice(0, max - 3).trimEnd() + '...'
}

function attribute(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`, 'i')
  const match = re.exec(attrs)
  if (!match) return undefined
  return match[1] ?? match[2] ?? match[3]
}

function extractTitle(html: string): string {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  return match ? clip(cleanInline(match[1]), 300) : ''
}

function anchorHref(attrs: string, baseUrl: URL): string | undefined {
  const href = attribute(attrs, 'href')
  if (!href) return undefined
  let resolved: URL
  try {
    resolved = new URL(decodeEntities(href.trim()), baseUrl)
  } catch {
    return undefined
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined
  if (resolved.username || resolved.password) return undefined
  return clip(resolved.href, WEB_LINK_MAX_CHARS)
}

function extractLinks(html: string, baseUrl: URL): string[] {
  const links: string[] = []
  const seen = new Set<string>()
  const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = anchor.exec(html)) !== null) {
    const href = anchorHref(match[1], baseUrl)
    if (!href || seen.has(href)) continue
    seen.add(href)
    links.push(href)
    if (links.length >= WEB_MAX_LINKS) break
  }
  return links
}

function normalizeText(text: string): string {
  let value = text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
  value = value.replace(/[ \t\f\v]+/g, ' ')
  value = value
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
  value = value.replace(/\n{3,}/g, '\n\n')
  return value.trim()
}

function htmlToMarkdown(html: string, baseUrl: URL): string {
  let text = html.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(
    /<\/(?:p|div|section|article|header|footer|main|aside|table|tr|ul|ol|li|blockquote|pre|figure|figcaption)\s*>/gi,
    '\n',
  )
  text = text.replace(
    /<(?:p|div|section|article|header|footer|main|aside|table|tr|ul|ol|blockquote|pre|figure|figcaption)\b[^>]*>/gi,
    '\n',
  )
  text = text.replace(/<h([1-6])\b[^>]*>/gi, (_match, level: string) => '\n' + '#'.repeat(Number(level)) + ' ')
  text = text.replace(/<\/h[1-6]\s*>/gi, '\n')
  text = text.replace(/<li\b[^>]*>/gi, '\n- ')
  text = text.replace(/<\/li\s*>/gi, '\n')
  text = text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_match, attrs: string, label: string) => {
    const href = anchorHref(attrs, baseUrl)
    const value = cleanInline(label)
    if (!href) return value
    if (!value) return href
    return value === href ? href : '[' + value + '](' + href + ')'
  })
  text = text.replace(/<\/?(?:strong|b)\b[^>]*>/gi, '**')
  text = text.replace(/<\/?(?:em|i)\b[^>]*>/gi, '*')
  text = text.replace(/<\/?(?:code|kbd|samp)\b[^>]*>/gi, '`')
  text = text.replace(/<[^>]*>/g, ' ')
  return normalizeText(decodeEntities(text))
}

function htmlToTextOnly(html: string, baseUrl: URL): string {
  let text = html.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(
    /<\/(?:p|div|section|article|header|footer|main|aside|table|tr|ul|ol|li|blockquote|pre|figure|figcaption|h[1-6])\s*>/gi,
    '\n',
  )
  text = text.replace(
    /<(?:p|div|section|article|header|footer|main|aside|table|tr|ul|ol|blockquote|pre|figure|figcaption|h[1-6])\b[^>]*>/gi,
    '\n',
  )
  text = text.replace(/<li\b[^>]*>/gi, '\n- ')
  text = text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_match, attrs: string, label: string) => {
    const href = anchorHref(attrs, baseUrl)
    const value = cleanInline(label)
    if (!href) return value
    return value ? value + ' (' + href + ')' : href
  })
  text = text.replace(/<[^>]*>/g, ' ')
  return normalizeText(decodeEntities(text))
}

function convertHtml(html: string, format: WebFormat, baseUrl: URL): {
  title: string
  text: string
  links: string[]
} {
  const title = extractTitle(html)
  let content = html
  const body = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html)
  if (body) content = body[1]
  else content = content.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, ' ')
  content = content.replace(/<!--[\s\S]*?-->/g, ' ')
  content = content.replace(
    /<(script|style|noscript|template|svg|iframe|object|embed|canvas|video|audio)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    ' ',
  )
  content = content.replace(
    /<(script|style|noscript|template|svg|iframe|object|embed|canvas|video|audio)\b[^>]*\/>/gi,
    ' ',
  )
  const links = extractLinks(content, baseUrl)
  const text = format === 'markdown' ? htmlToMarkdown(content, baseUrl) : htmlToTextOnly(content, baseUrl)
  return { title, text, links }
}

// ---------------------------------------------------------------------------
// Shared network helpers
// ---------------------------------------------------------------------------

function decodeUtf8(bytes: Uint8Array, detail: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return badOutput(detail)
  }
}

async function readBody(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
  tooLarge: string,
  networkFailure: string,
): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal)
      if (done) break
      if (value) {
        size += value.byteLength
        if (size > maxBytes) {
          await reader.cancel().catch(() => {})
          badOutput(tooLarge)
        }
        chunks.push(value)
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    if (error instanceof AppError) throw error
    if (signal.aborted) aborted()
    return failed(networkFailure)
  }
  return Buffer.concat(chunks)
}

// ---------------------------------------------------------------------------
// Search providers
// ---------------------------------------------------------------------------

const searchInputSchema = z.object({
  query: z.string().min(1).max(WEB_QUERY_MAX_CHARS),
  count: z.int().min(1).max(WEB_MAX_RESULTS).optional(),
})

const searchOutputSchema = z.object({
  query: z.string(),
  results: z.array(z.object({
    title: z.string(),
    url: z.string(),
    snippet: z.string(),
  })),
})

function parseSearchInput(raw: unknown): WebSearchInput {
  const parsed = searchInputSchema.strict().safeParse(raw)
  if (!parsed.success) invalid('Invalid web search input')
  const query = parsed.data.query.trim()
  if (query.length === 0) invalid('Invalid web search input')
  return { query, ...(parsed.data.count !== undefined ? { count: parsed.data.count } : {}) }
}

function validateKeyName(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value))
    invalid('Invalid web search provider key')
  return value
}

function validateApiKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(value))
    invalid('Invalid web search provider key')
  return value
}

function validatePath(value: unknown, label: string, allowEmpty = false): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') invalid('Invalid ' + label)
  if (value === '' && allowEmpty) return ''
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(value))
    invalid('Invalid ' + label)
  return value
}

function validateParamName(value: unknown, fallback: string): string {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(value))
    invalid('Invalid web search parameter name')
  return value
}

interface ResolvedSearch {
  provider: WebSearchProviderId
  endpoint: string
  apiKey?: string
  apiKeyEnv?: string
  headers: Record<string, string>
  method: 'GET' | 'POST'
  queryParam: string
  countParam: string
  resultsPath?: string
  titlePath?: string
  urlPath?: string
  snippetPath?: string
  map?: (data: unknown) => unknown
  timeoutMs: number
  maxBytes: number
  fetchImpl?: WebFetchImpl
  authorize?: WebAuthorizer
  name: string
  description: string
}

function resolveSearchOptions(raw: WebSearchOptions | undefined): ResolvedSearch {
  if (raw !== undefined && !isPlainRecord(raw)) invalid('Invalid web search options')
  let options: Record<string, unknown> = raw ? { ...raw } : {}
  const providerValue = options.provider
  let provider: WebSearchProviderId = 'duckduckgo'
  if (providerValue !== undefined) {
    if (isPlainRecord(providerValue)) {
      const nested = providerValue
      const name = nested.type ?? nested.provider
      const { type: _type, provider: _provider, ...rest } = nested
      options = { ...rest, ...options, provider: name }
    } else if (typeof providerValue === 'string') {
      provider = providerValue as WebSearchProviderId
    } else invalid('Invalid web search provider')
  }
  if (providerValue !== undefined && isPlainRecord(providerValue)) {
    const name = providerValue.type ?? providerValue.provider
    if (typeof name !== 'string') invalid('Invalid web search provider')
    provider = name as WebSearchProviderId
  }
  if (provider !== 'duckduckgo' && provider !== 'brave' && provider !== 'tavily' &&
      provider !== 'exa' && provider !== 'serper' && provider !== 'custom')
    invalid('Unsupported web search provider')
  const defaultEndpoint =
    provider === 'custom' ? undefined : WEB_SEARCH_ENDPOINTS[provider]
  const endpoint = validateEndpoint(options.endpoint, defaultEndpoint)
  const apiKey = options.apiKey === undefined ? undefined : validateApiKey(options.apiKey)
  const apiKeyEnv = options.apiKeyEnv === undefined ? undefined : validateKeyName(options.apiKeyEnv)
  const method = options.method === undefined ? 'GET' : options.method
  if (method !== 'GET' && method !== 'POST') invalid('Invalid web search method')
  const map = options.map
  if (map !== undefined && typeof map !== 'function') invalid('Invalid web search mapper')
  const timeoutMs = validateTimeout(options.timeoutMs, WEB_DEFAULT_SEARCH_TIMEOUT_MS)
  const maxBytes = validateMaxBytes(options.maxBytes, WEB_DEFAULT_SEARCH_BYTES, WEB_MAX_RESPONSE_BYTES)
  return {
    provider,
    endpoint,
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}),
    headers: normalizeHeaders(options.headers),
    method,
    queryParam: validateParamName(options.queryParam, 'q'),
    countParam: validateParamName(options.countParam, 'count'),
    ...(validatePath(options.resultsPath, 'web search results path', true) !== undefined
      ? { resultsPath: validatePath(options.resultsPath, 'web search results path', true) }
      : {}),
    ...(validatePath(options.titlePath, 'web search title path') !== undefined
      ? { titlePath: validatePath(options.titlePath, 'web search title path') }
      : {}),
    ...(validatePath(options.urlPath, 'web search URL path') !== undefined
      ? { urlPath: validatePath(options.urlPath, 'web search URL path') }
      : {}),
    ...(validatePath(options.snippetPath, 'web search snippet path') !== undefined
      ? { snippetPath: validatePath(options.snippetPath, 'web search snippet path') }
      : {}),
    ...(map !== undefined ? { map: map as (data: unknown) => unknown } : {}),
    timeoutMs,
    maxBytes,
    ...(validateFetchImpl(options.fetchImpl) !== undefined ? { fetchImpl: validateFetchImpl(options.fetchImpl) } : {}),
    ...(validateAuthorizer(options.authorize) !== undefined ? { authorize: validateAuthorizer(options.authorize) } : {}),
    name: validateName(options.name, 'web_search'),
    description: validateDescription(
      options.description,
      'Search the public web and return bounded results with title, URL and snippet.',
    ),
  }
}

function envKey(name: string): string | undefined {
  const value = process.env[name]
  if (value === undefined) return undefined
  if (!/^[\x21-\x7e]{1,8192}$/.test(value)) invalid('Invalid web search provider key')
  return value
}

function resolveSearchKey(options: ResolvedSearch): string | undefined {
  if (options.apiKey !== undefined) return options.apiKey
  // DuckDuckGo is keyless and custom endpoints may be keyless; a built-in adapter or an
  // explicit `apiKeyEnv` needs a key and fails closed with NOT_CONFIGURED when it is absent.
  if (options.apiKeyEnv !== undefined) {
    const value = envKey(options.apiKeyEnv)
    if (value !== undefined) return value
    throw new AppError('NOT_CONFIGURED', 'Web search provider is not configured')
  }
  const provider = options.provider
  if (provider === 'duckduckgo' || provider === 'custom') return undefined
  for (const name of WEB_SEARCH_KEY_ENV[provider]) {
    const value = envKey(name)
    if (value !== undefined) return value
  }
  throw new AppError('NOT_CONFIGURED', 'Web search provider is not configured')
}

function getPath(value: unknown, path: string): unknown {
  if (path === '') return value
  let current: unknown = value
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(key)) return undefined
      current = current[Number(key)]
    } else {
      current = (current as Record<string, unknown>)[key]
    }
  }
  return current
}

function stringField(record: Record<string, unknown>, paths: readonly string[]): string {
  for (const path of paths) {
    const value = getPath(record, path)
    if (typeof value === 'string' && value.trim() !== '') return value
    if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim() !== '') return value[0]
  }
  return ''
}

function resultUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > WEB_URL_MAX_CHARS) return undefined
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username || url.password) return undefined
  return url.href
}

interface ResultFieldPaths {
  title: readonly string[]
  url: readonly string[]
  snippet: readonly string[]
}

function collectResults(raw: unknown, paths: ResultFieldPaths, count: number): WebSearchResult[] {
  if (!Array.isArray(raw)) return badOutput('Invalid web search response')
  const results: WebSearchResult[] = []
  for (const entry of raw) {
    if (results.length >= count) break
    if (!isPlainRecord(entry)) continue
    const url = resultUrl(stringField(entry, paths.url))
    if (!url) continue
    results.push({
      title: clip(cleanInline(stringField(entry, paths.title)), 300),
      url,
      snippet: clip(cleanInline(stringField(entry, paths.snippet)), 500),
    })
  }
  return results
}

function parseDuckDuckGoHref(raw: string): string | undefined {
  const value = decodeEntities(raw.trim())
  let url: URL
  try {
    url = new URL(value, 'https://duckduckgo.com')
  } catch {
    return undefined
  }
  // DuckDuckGo wraps outbound results in /l/?uddg=<encoded target>; decode and validate it.
  if (url.searchParams.has('uddg') && (url.pathname === '/l/' || url.pathname === '/l')) {
    const target = url.searchParams.get('uddg')
    if (!target) return undefined
    try {
      url = new URL(target)
    } catch {
      return undefined
    }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username || url.password) return undefined
  if (url.href.length > WEB_URL_MAX_CHARS) return undefined
  return url.href
}

function parseDuckDuckGoHtml(html: string): WebSearchResult[] {
  // Every result anchor is a pairing boundary, including ones whose URL is later rejected, so a
  // skipped result's snippet never attaches to the previous result.
  const all: Array<{ start: number; end: number; url?: string; title: string }> = []
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = anchorRe.exec(html)) !== null) {
    const attrs = match[1]
    const classes = attribute(attrs, 'class') ?? ''
    if (!/\bresult__a\b/.test(classes)) continue
    const href = attribute(attrs, 'href')
    const url = href ? parseDuckDuckGoHref(href) : undefined
    all.push({
      start: match.index,
      end: anchorRe.lastIndex,
      ...(url !== undefined ? { url } : {}),
      title: clip(cleanInline(match[2]), 300),
    })
  }
  const snippets: Array<{ start: number; text: string }> = []
  // Scan opening tags rather than whole elements: a wrapper element around results must not
  // consume (and hide) the nested snippet tags.
  const tagRe = /<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g
  while ((match = tagRe.exec(html)) !== null) {
    const tag = match[1].toLowerCase()
    const attrs = match[2]
    if (attrs.endsWith('/')) continue
    const classes = attribute(attrs, 'class') ?? ''
    if (!/\bresult__snippet\b/.test(classes)) continue
    const closeRe = new RegExp('<\/' + tag + '\\s*>', 'gi')
    closeRe.lastIndex = tagRe.lastIndex
    const close = closeRe.exec(html)
    const content = html.slice(tagRe.lastIndex, close ? close.index : html.length)
    snippets.push({ start: match.index, text: clip(cleanInline(content), 500) })
  }
  const results: WebSearchResult[] = []
  for (let index = 0; index < all.length; index++) {
    const anchor = all[index]
    if (!anchor.url) continue
    const limit = all[index + 1]?.start ?? html.length
    const snippet = snippets.find((entry) => entry.start >= anchor.end && entry.start < limit)
    results.push({ title: anchor.title, url: anchor.url, snippet: snippet?.text ?? '' })
  }
  return results
}

function parseJson(value: string, detail: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    badOutput(detail)
  }
}

function extractJsonProviderResults(
  data: unknown,
  spec: {
    resultsPath?: string
    title: readonly string[]
    url: readonly string[]
    snippet: readonly string[]
    map?: (data: unknown) => unknown
  },
  count: number,
): WebSearchResult[] {
  if (spec.map) {
    let mapped: unknown
    try {
      mapped = spec.map(data)
    } catch {
      badOutput('Invalid web search response')
    }
    return collectResults(mapped, { title: spec.title, url: spec.url, snippet: spec.snippet }, count)
  }
  let raw: unknown
  if (spec.resultsPath === undefined || spec.resultsPath === '') {
    raw = Array.isArray(data)
      ? data
      : isPlainRecord(data) && Object.hasOwn(data, 'results')
        ? data.results
        : undefined
  } else {
    raw = getPath(data, spec.resultsPath)
  }
  return collectResults(raw, { title: spec.title, url: spec.url, snippet: spec.snippet }, count)
}

interface ProviderRequest {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}

function buildSearchRequest(
  options: ResolvedSearch,
  query: string,
  count: number,
  key: string | undefined,
): ProviderRequest {
  const ua = WEB_DEFAULT_USER_AGENT
  switch (options.provider) {
    case 'duckduckgo':
      return {
        url: appendParams(options.endpoint, { q: query }),
        method: 'GET',
        headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': ua, ...options.headers },
      }
    case 'custom': {
      const headers: Record<string, string> = {
        accept: 'application/json',
        'user-agent': ua,
        ...(key !== undefined ? { authorization: 'Bearer ' + key } : {}),
        ...options.headers,
      }
      if (options.method === 'POST') {
        headers['content-type'] = headers['content-type'] ?? 'application/json'
        return {
          url: options.endpoint,
          method: 'POST',
          headers,
          body: JSON.stringify({ [options.queryParam]: query, [options.countParam]: count }),
        }
      }
      return {
        url: appendParams(options.endpoint, {
          [options.queryParam]: query,
          [options.countParam]: String(count),
        }),
        method: 'GET',
        headers,
      }
    }
    case 'brave':
      return {
        url: appendParams(options.endpoint, { q: query, count: String(count) }),
        method: 'GET',
        headers: {
          accept: 'application/json',
          'x-subscription-token': key ?? '',
          'user-agent': ua,
          ...options.headers,
        },
      }
    case 'tavily':
      return {
        url: options.endpoint,
        method: 'POST',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer ' + (key ?? ''),
          'content-type': 'application/json',
          'user-agent': ua,
          ...options.headers,
        },
        body: JSON.stringify({ query, max_results: count }),
      }
    case 'exa':
      return {
        url: options.endpoint,
        method: 'POST',
        headers: {
          accept: 'application/json',
          'x-api-key': key ?? '',
          'content-type': 'application/json',
          'user-agent': ua,
          ...options.headers,
        },
        body: JSON.stringify({ query, numResults: count }),
      }
    case 'serper':
      return {
        url: options.endpoint,
        method: 'POST',
        headers: {
          accept: 'application/json',
          'x-api-key': key ?? '',
          'content-type': 'application/json',
          'user-agent': ua,
          ...options.headers,
        },
        body: JSON.stringify({ q: query, num: count }),
      }
  }
}

function parseSearchResponse(options: ResolvedSearch, text: string, count: number): WebSearchResult[] {
  switch (options.provider) {
    case 'duckduckgo':
      return parseDuckDuckGoHtml(text).slice(0, count)
    case 'custom':
      return extractJsonProviderResults(
        parseJson(text, 'Invalid web search response'),
        {
          ...(options.resultsPath !== undefined ? { resultsPath: options.resultsPath } : {}),
          title: options.titlePath !== undefined ? [options.titlePath, 'title'] : ['title'],
          url: options.urlPath !== undefined ? [options.urlPath, 'url', 'link'] : ['url', 'link'],
          snippet:
            options.snippetPath !== undefined
              ? [options.snippetPath, 'snippet']
              : ['snippet', 'description', 'content'],
          ...(options.map !== undefined ? { map: options.map } : {}),
        },
        count,
      )
    case 'brave':
      return extractJsonProviderResults(
        parseJson(text, 'Invalid web search response'),
        { resultsPath: 'web.results', title: ['title'], url: ['url'], snippet: ['description'] },
        count,
      )
    case 'tavily':
      return extractJsonProviderResults(
        parseJson(text, 'Invalid web search response'),
        { resultsPath: 'results', title: ['title'], url: ['url'], snippet: ['content'] },
        count,
      )
    case 'exa':
      return extractJsonProviderResults(
        parseJson(text, 'Invalid web search response'),
        { resultsPath: 'results', title: ['title'], url: ['url'], snippet: ['text', 'summary', 'highlights'] },
        count,
      )
    case 'serper':
      return extractJsonProviderResults(
        parseJson(text, 'Invalid web search response'),
        { resultsPath: 'organic', title: ['title'], url: ['link'], snippet: ['snippet'] },
        count,
      )
  }
}

async function runSearch(
  input: WebSearchInput,
  options: ResolvedSearch,
  context: WebCallContext = {},
): Promise<WebSearchResponse> {
  // The query is also validated here so the tool path rejects blank or oversized queries with a
  // fixed INVALID_INPUT even when the caller bypasses the zod parse (direct helper).
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (query.length === 0 || query.length > WEB_QUERY_MAX_CHARS) invalid('Invalid web search input')
  const count = input.count ?? 5
  if (!Number.isInteger(count) || count < 1 || count > WEB_MAX_RESULTS) invalid('Invalid web search input')
  const key = resolveSearchKey(options)
  const request = buildSearchRequest(options, query, count, key)
  const fetchImpl = options.fetchImpl ?? fetch
  const text = await withDeadline(options.timeoutMs, context.signal, async (signal) => {
    let reply: Response
    try {
      reply = await abortable(
        fetchImpl(request.url, {
          method: request.method,
          redirect: 'manual',
          signal,
          headers: request.headers,
          ...(request.body !== undefined ? { body: request.body } : {}),
        }),
        signal,
      )
    } catch (error) {
      if (error instanceof AppError) throw error
      if (signal.aborted) aborted()
      return failed('Web search failed')
    }
    if (signal.aborted) aborted()
    if (reply.status < 200 || reply.status >= 300) {
      await reply.body?.cancel().catch(() => {})
      return failed('Web search failed')
    }
    const bytes = await readBody(reply, options.maxBytes, signal, 'Web search response is too large', 'Web search failed')
    if (signal.aborted) aborted()
    return decodeUtf8(bytes, 'Invalid web search response')
  })
  const results = parseSearchResponse(options, text, count)
  return { query, results: results.slice(0, count) }
}

// ---------------------------------------------------------------------------
// Fetch execution
// ---------------------------------------------------------------------------

const fetchInputSchema = z.object({
  url: z.string().min(1).max(WEB_URL_MAX_CHARS),
  format: z.enum(['text', 'markdown']).optional(),
  maxChars: z.int().min(1).max(WEB_MAX_CHARS_CAP).optional(),
})

const fetchOutputSchema = z.object({
  url: z.string(),
  title: z.string(),
  text: z.string(),
  format: z.enum(['text', 'markdown']),
  truncated: z.boolean(),
  links: z.array(z.string()),
})

function parseFetchInput(raw: unknown): WebFetchInput {
  const parsed = fetchInputSchema.strict().safeParse(raw)
  if (!parsed.success) invalid('Invalid web fetch input')
  return {
    url: parsed.data.url,
    ...(parsed.data.format !== undefined ? { format: parsed.data.format } : {}),
    ...(parsed.data.maxChars !== undefined ? { maxChars: parsed.data.maxChars } : {}),
  }
}

interface ResolvedFetch {
  allow: HostPattern[]
  deny: HostPattern[]
  allowPrivate: boolean
  timeoutMs: number
  maxBytes: number
  contentTypes: string[]
  userAgent: string
  fetchImpl?: WebFetchImpl
  lookupImpl: WebLookupImpl
  authorize?: WebAuthorizer
  name: string
  description: string
}

function defaultLookup(hostname: string): Promise<WebLookupAddress[]> {
  return lookup(hostname, { all: true, verbatim: true }).then((entries) =>
    entries.map((entry) => ({ address: entry.address, family: entry.family })),
  )
}

function resolveFetchOptions(raw: WebFetchOptions | undefined): ResolvedFetch {
  if (raw !== undefined && !isPlainRecord(raw)) invalid('Invalid web fetch options')
  const options = raw ?? {}
  const allow = validateHostList(options.allow, 'allow')
  const deny = validateHostList(options.deny, 'deny')
  if (options.allowPrivate !== undefined && typeof options.allowPrivate !== 'boolean')
    invalid('Invalid web private-address option')
  let contentTypes: string[]
  if (options.contentTypes === undefined) {
    contentTypes = [...WEB_DEFAULT_CONTENT_TYPES]
  } else {
    if (!Array.isArray(options.contentTypes) || options.contentTypes.length === 0 || options.contentTypes.length > 32)
      invalid('Invalid web content types')
    contentTypes = options.contentTypes.map((entry) => {
      if (typeof entry !== 'string' || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(entry))
        invalid('Invalid web content types')
      return entry.toLowerCase()
    })
  }
  const userAgent =
    options.userAgent === undefined
      ? WEB_DEFAULT_USER_AGENT
      : typeof options.userAgent === 'string' &&
          options.userAgent.trim() !== '' &&
          options.userAgent.length <= 256 &&
          !/[\r\n\0]/.test(options.userAgent)
        ? options.userAgent
        : invalid('Invalid web user agent')
  const lookupImpl = options.lookupImpl
  if (lookupImpl !== undefined && typeof lookupImpl !== 'function') invalid('Invalid web DNS resolver')
  const fetchImpl = validateFetchImpl(options.fetchImpl)
  return {
    allow,
    deny,
    allowPrivate: options.allowPrivate === true,
    timeoutMs: validateTimeout(options.timeoutMs, WEB_DEFAULT_TIMEOUT_MS),
    maxBytes: validateMaxBytes(options.maxBytes, WEB_MAX_RESPONSE_BYTES, WEB_MAX_RESPONSE_BYTES),
    contentTypes,
    userAgent,
    ...(fetchImpl !== undefined ? { fetchImpl } : {}),
    lookupImpl: (lookupImpl as WebLookupImpl | undefined) ?? defaultLookup,
    ...(validateAuthorizer(options.authorize) !== undefined ? { authorize: validateAuthorizer(options.authorize) } : {}),
    name: validateName(options.name, 'web_fetch'),
    description: validateDescription(
      options.description,
      'Fetch one public http(s) URL and return its bounded title, converted text, and links. Loopback/private addresses, redirects, credentials and unsupported content types are rejected.',
    ),
  }
}

async function assertPublicHost(url: URL, options: ResolvedFetch): Promise<void> {
  if (options.allowPrivate) return
  const host = hostOf(url)
  if (isIP(host) !== 0) {
    if (isPrivateAddress(host)) denied('Web address is not allowed')
    return
  }
  let addresses: string[]
  try {
    addresses = (await options.lookupImpl(host)).map((entry) => entry.address)
  } catch {
    // The default transport fails closed; an injected host transport is trusted to resolve.
    if (!options.fetchImpl) return failed('Web fetch failed')
    return
  }
  if (addresses.length === 0) {
    if (!options.fetchImpl) return failed('Web fetch failed')
    return
  }
  for (const address of addresses) {
    if (isPrivateAddress(address)) denied('Web address is not allowed')
  }
}

function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false }
  if (maxChars <= TRUNCATION_MARKER.length) return { text: text.slice(0, maxChars), truncated: true }
  return {
    text: text.slice(0, maxChars - TRUNCATION_MARKER.length).trimEnd() + TRUNCATION_MARKER,
    truncated: true,
  }
}

/** Keep the encoded output safely below the tool runtime's 64 KiB output limit. */
function fitFetchOutput(output: WebFetchResponse): WebFetchResponse {
  const fits = (text: string, truncated: boolean) =>
    Buffer.byteLength(JSON.stringify({ ...output, text, truncated })) <= WEB_OUTPUT_MAX_BYTES
  if (fits(output.text, output.truncated)) return output
  // Reserve room for the explicit marker so a fitted output is still visibly truncated.
  let low = 0
  let high = output.text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(output.text.slice(0, middle) + TRUNCATION_MARKER, true)) low = middle
    else high = middle - 1
  }
  if (low > 0) return { ...output, text: output.text.slice(0, low) + TRUNCATION_MARKER, truncated: true }
  // Degenerate budget: emit only the largest fitting prefix.
  let prefixLow = 0
  let prefixHigh = output.text.length
  while (prefixLow < prefixHigh) {
    const middle = Math.ceil((prefixLow + prefixHigh) / 2)
    if (fits(output.text.slice(0, middle), true)) prefixLow = middle
    else prefixHigh = middle - 1
  }
  return { ...output, text: output.text.slice(0, prefixLow), truncated: true }
}

async function runFetch(
  input: WebFetchInput,
  options: ResolvedFetch,
  context: WebCallContext = {},
): Promise<WebFetchResponse> {
  const format: WebFormat = input.format ?? 'text'
  const maxChars = input.maxChars ?? WEB_DEFAULT_MAX_CHARS
  const url = parseFetchUrl(input.url)
  const host = hostOf(url)
  if (options.deny.some((pattern) => hostMatches(host, pattern))) denied('Web host is not allowed')
  if (options.allow.length > 0 && !options.allow.some((pattern) => hostMatches(host, pattern)))
    denied('Web host is not allowed')
  await assertPublicHost(url, options)
  const fetchImpl = options.fetchImpl ?? fetch
  const accepted = options.contentTypes.join(', ')
  const response = await withDeadline(options.timeoutMs, context.signal, async (signal) => {
    let reply: Response
    try {
      reply = await abortable(
        fetchImpl(url.href, {
          method: 'GET',
          redirect: 'manual',
          signal,
          headers: { accept: accepted, 'user-agent': options.userAgent },
        }),
        signal,
      )
    } catch (error) {
      if (error instanceof AppError) throw error
      if (signal.aborted) aborted()
      return failed('Web fetch failed')
    }
    if (signal.aborted) aborted()
    // Redirects are never followed: a redirect could leave the host allowlist or reach a private target.
    if (reply.status >= 300 && reply.status < 400) {
      await reply.body?.cancel().catch(() => {})
      return denied('Web redirects are not allowed')
    }
    if (reply.status < 200 || reply.status >= 300) {
      await reply.body?.cancel().catch(() => {})
      return failed('Web fetch failed')
    }
    const contentType = (reply.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!options.contentTypes.includes(contentType)) {
      await reply.body?.cancel().catch(() => {})
      return badOutput('Unsupported web content type')
    }
    const declared = Number(reply.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      await reply.body?.cancel().catch(() => {})
      return badOutput('Web response is too large')
    }
    const bytes = await readBody(reply, options.maxBytes, signal, 'Web response is too large', 'Web fetch failed')
    if (signal.aborted) aborted()
    const raw = decodeUtf8(bytes, 'Invalid web content')
    let title = ''
    let text: string
    let links: string[] = []
    if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
      const converted = convertHtml(raw, format, url)
      title = converted.title
      text = converted.text
      links = converted.links
    } else {
      text = raw.replace(/\r\n?/g, '\n').trim()
    }
    const limited = truncateText(text, maxChars)
    return fitFetchOutput({
      url: url.href,
      title,
      text: limited.text,
      format,
      truncated: limited.truncated,
      links,
    })
  })
  return response
}

// ---------------------------------------------------------------------------
// Tool factories and programmatic helpers
// ---------------------------------------------------------------------------

function authorizerCheck(
  authorize: WebAuthorizer | undefined,
  principal: Principal,
  input: WebSearchInput | WebFetchInput,
  tool: WebToolName,
): Promise<boolean> {
  if (!authorize) return Promise.resolve(true)
  return Promise.resolve()
    .then(() => authorize(principal, input, tool))
    .then((allowed) => allowed === true)
    .catch(() => false)
}

/**
 * Map aborted signals and unexpected transport failures to fixed AppError codes. `tool()`
 * rethrows the signal's abort reason, which is not an AppError when a caller aborts directly.
 */
function guardWebTool(business: BusinessTool): BusinessTool {
  return {
    ...business,
    async invoke(args, context) {
      try {
        return await business.invoke(args, context)
      } catch (error) {
        if (context.signal?.aborted) throw new AppError('ABORTED', 'Web request was aborted')
        if (error instanceof AppError) throw error
        if (error instanceof Error && error.name === 'AbortError')
          throw new AppError('ABORTED', 'Web request was aborted')
        throw new AppError('TOOL_FAILED', 'Web request failed')
      }
    },
  }
}

/**
 * Host-owned read-only web search tool (`web_search`). Default provider is keyless
 * DuckDuckGo HTML; Brave/Tavily/Exa/Serper/custom JSON providers are host-configured.
 * The model only supplies `query` and `count`; provider keys and endpoints never come from input.
 */
export function webSearch(options: WebSearchOptions = {}): BusinessTool {
  const resolved = resolveSearchOptions(options)
  return guardWebTool(tool({
    name: resolved.name,
    description: resolved.description,
    input: searchInputSchema,
    output: searchOutputSchema,
    authorize: (principal, data) =>
      authorizerCheck(resolved.authorize, principal, data, 'web_search'),
    async execute(data, context) {
      const response = await runSearch(data, resolved, {
        principal: context.principal,
        signal: context.signal,
      })
      // Re-check the host allowlist and access after the provider call before returning.
      if (!(await authorizerCheck(resolved.authorize, context.principal, data, 'web_search')))
        denied('Web search is not allowed')
      await context.checkAccess?.()
      context.signal.throwIfAborted()
      return response
    },
  }))
}

/**
 * Host-owned read-only web fetch tool (`web_fetch`). Fetches one public http(s) URL with
 * no redirects, no cookies/credentials, an allow/deny host policy, private/link-local/
 * metadata address blocking (literal and DNS-resolved), a content-type allowlist, a 4 MiB
 * response cap, a timeout, and bounded HTML-to-text/Markdown output.
 */
export function webFetch(options: WebFetchOptions = {}): BusinessTool {
  const resolved = resolveFetchOptions(options)
  return guardWebTool(tool({
    name: resolved.name,
    description: resolved.description,
    input: fetchInputSchema,
    output: fetchOutputSchema,
    authorize: (principal, data) =>
      authorizerCheck(resolved.authorize, principal, data, 'web_fetch'),
    async execute(data, context) {
      const response = await runFetch(data, resolved, {
        principal: context.principal,
        signal: context.signal,
      })
      if (!(await authorizerCheck(resolved.authorize, context.principal, data, 'web_fetch')))
        denied('Web fetch is not allowed')
      await context.checkAccess?.()
      context.signal.throwIfAborted()
      return response
    },
  }))
}

/** Build both native web tools (`web_search`, `web_fetch`) with optional shared authorization. */
export function webTools(options: WebToolsOptions = {}): BusinessTool[] {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) invalid('Invalid web options')
  assertPlainOption(options.search, 'Invalid web options')
  assertPlainOption(options.fetch, 'Invalid web options')
  const shared = validateAuthorizer(options.authorize)
  const compose = (own: WebAuthorizer | undefined): WebAuthorizer | undefined => {
    if (!shared) return own
    if (!own) return shared
    return async (principal, input, tool) => {
      if (!(await authorizerCheck(shared, principal, input, tool))) return false
      return authorizerCheck(own, principal, input, tool)
    }
  }
  const searchOwn = validateAuthorizer(options.search?.authorize)
  const searchAuthorize = compose(searchOwn)
  const search = webSearch({
    ...(options.search ?? {}),
    ...(searchAuthorize !== undefined ? { authorize: searchAuthorize } : {}),
  })
  const fetchOwn = validateAuthorizer(options.fetch?.authorize)
  const fetchAuthorize = compose(fetchOwn)
  const fetch = webFetch({
    ...(options.fetch ?? {}),
    ...(fetchAuthorize !== undefined ? { authorize: fetchAuthorize } : {}),
  })
  return [search, fetch]
}

function assertPlainOption(value: unknown, detail: string): void {
  if (value !== undefined && !isPlainRecord(value)) invalid(detail)
}

/**
 * Programmatic web search (same validation, authorization, bounds and error mapping as the
 * `web_search` tool). Returns structured results; the tool wrapper JSON-encodes this shape.
 */
export async function searchWeb(
  input: WebSearchInput | string,
  options: WebSearchOptions = {},
  context: WebCallContext = {},
): Promise<WebSearchResponse> {
  if (context === null || typeof context !== 'object' || Array.isArray(context))
    invalid('Invalid web call context')
  if (context.signal !== undefined && !isAbortSignal(context.signal)) invalid('Invalid web call context')
  const resolved = resolveSearchOptions(options)
  const parsed = parseSearchInput(typeof input === 'string' ? { query: input } : input)
  const principal = context.principal ?? LOCAL_PRINCIPAL
  if (!(await authorizerCheck(resolved.authorize, principal, parsed, 'web_search')))
    denied('Web search is not allowed')
  const response = await runSearch(parsed, resolved, context)
  if (context.signal?.aborted) aborted()
  if (!(await authorizerCheck(resolved.authorize, principal, parsed, 'web_search')))
    denied('Web search is not allowed')
  return response
}

/**
 * Programmatic web fetch (same validation, authorization, URL/SSRF policy, bounds and error
 * mapping as the `web_fetch` tool). Returns the structured bounded result.
 */
export async function fetchWeb(
  input: WebFetchInput | string,
  options: WebFetchOptions = {},
  context: WebCallContext = {},
): Promise<WebFetchResponse> {
  if (context === null || typeof context !== 'object' || Array.isArray(context))
    invalid('Invalid web call context')
  if (context.signal !== undefined && !isAbortSignal(context.signal)) invalid('Invalid web call context')
  const resolved = resolveFetchOptions(options)
  const parsed = parseFetchInput(typeof input === 'string' ? { url: input } : input)
  const principal = context.principal ?? LOCAL_PRINCIPAL
  if (!(await authorizerCheck(resolved.authorize, principal, parsed, 'web_fetch')))
    denied('Web fetch is not allowed')
  const response = await runFetch(parsed, resolved, { ...context, principal })
  if (context.signal?.aborted) aborted()
  if (!(await authorizerCheck(resolved.authorize, principal, parsed, 'web_fetch')))
    denied('Web fetch is not allowed')
  return response
}
