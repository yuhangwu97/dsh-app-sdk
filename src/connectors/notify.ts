/**
 * Host-owned outbound notifications: signed generic webhooks and Feishu bots.
 *
 * This module has no model tools, no DSH dependency and no third-party packages.
 * Secrets come only from host configuration or the documented environment
 * variables (`NOTIFY_WEBHOOK_URL`, `NOTIFY_WEBHOOK_SECRET`, `FEISHU_WEBHOOK_URL`,
 * `FEISHU_WEBHOOK_SECRET`). They are never stored in events, returned results
 * or error messages, and outbound URLs are never echoed back.
 *
 * Generic webhook signing:
 *   timestamp = unix seconds (string)
 *   signature = "sha256=" + hex(HMAC-SHA256(secret, timestamp + "." + rawBody))
 *   headers: x-dsh-timestamp, x-dsh-signature, x-dsh-event-id
 *
 * Feishu custom-bot signing follows the Feishu document:
 *   timestamp = unix seconds (string)
 *   sign = base64(HMAC-SHA256(key = timestamp + "\n" + secret, message = ""))
 *   body: timestamp, sign
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { AppError } from '../contracts/errors.js'

const MAX_TEXT_BYTES = 4 * 1024
const MAX_EVENT_BYTES = 16 * 1024
const MAX_DATA_BYTES = 8 * 1024
const MAX_SUBJECT_CHARS = 256
const MAX_TENANT_CHARS = 128
const MAX_URL_CHARS = 2048
const MAX_NAME_CHARS = 64
const MAX_SECRET_CHARS = 8192
const MAX_HEADER_VALUE = 4096
const MAX_HEADERS = 16
const MAX_ALLOW_HOSTS = 64
const MAX_CHANNELS = 16
const MAX_RESPONSE_BYTES = 64 * 1024
const DEFAULT_TIMEOUT_MS = 10_000
const MAX_TIMEOUT_MS = 60_000
const DEFAULT_RETRIES = 0
const MAX_RETRIES = 3
const DEFAULT_CONCURRENCY = 4
const MAX_CONCURRENCY = 16
const DEFAULT_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000
const MAX_SIGNATURE_TOLERANCE_MS = 24 * 60 * 60 * 1000
const FEISHU_HOST = 'open.feishu.cn'
const FEISHU_PATH = /^\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{1,128}$/

/** Environment variables read once when a channel is configured. */
export const NOTIFY_ENV_NAMES = Object.freeze({
  webhookUrl: 'NOTIFY_WEBHOOK_URL',
  webhookSecret: 'NOTIFY_WEBHOOK_SECRET',
  feishuWebhookUrl: 'FEISHU_WEBHOOK_URL',
  feishuSecret: 'FEISHU_WEBHOOK_SECRET',
} as const)

/** Built-in event types. Hosts may still send other lowercase dotted types. */
export const NOTIFY_EVENT_TYPES = Object.freeze([
  'approval.pending',
  'question.pending',
  'run.completed',
  'run.failed',
  'capability.installed',
  'system',
] as const)

export type NotifyEventType = (typeof NOTIFY_EVENT_TYPES)[number] | (string & {})

export interface NotifyEvent {
  /** Optional stable id. A deterministic content id is generated when omitted. */
  id?: string
  type: NotifyEventType
  tenant: string
  app?: string
  subject: string
  /** Bounded plain text or Feishu markdown, up to 4 KiB UTF-8. */
  text: string
  /** Optional http(s) link shown to recipients. */
  url?: string
  /** Optional ISO-8601 timestamp. Defaults to the send time. */
  at?: string
  /** Optional bounded JSON object carrying host-provided details. */
  data?: Record<string, unknown>
}

/** Event fields accepted by `notificationEvents` builders (the builder sets `type`). */
export type NotifyEventDraft = Omit<NotifyEvent, 'type'>

export type NotifyChannelKind = 'webhook' | 'feishu'

export interface WebhookChannelConfig {
  kind: 'webhook'
  /** Label used in results; defaults to "webhook-<index>" (or "webhook" for one channel). */
  name?: string
  /** Destination URL. Defaults to the `NOTIFY_WEBHOOK_URL` environment variable. */
  url?: string
  /** HMAC-SHA256 secret. Defaults to the `NOTIFY_WEBHOOK_SECRET` environment variable. */
  secret?: string
  /** Allow loopback, private, link-local and metadata targets. Defaults to false. */
  allowPrivate?: boolean
  /** Extra outbound headers. Signature, timestamp and HTTP framing headers are reserved. */
  headers?: Record<string, string>
}

export interface FeishuChannelConfig {
  kind: 'feishu'
  /** Label used in results; defaults to "feishu-<index>" (or "feishu" for one channel). */
  name?: string
  /** Feishu custom-bot webhook URL. Defaults to the `FEISHU_WEBHOOK_URL` environment variable. */
  webhookUrl?: string
  /** Feishu custom-bot signing secret. Defaults to the `FEISHU_WEBHOOK_SECRET` environment variable. */
  secret?: string
  /** Complete POST URL override for tests or a self-hosted proxy. */
  endpoint?: string
  /** Allow loopback, private, link-local and metadata targets for `endpoint`. Defaults to false. */
  allowPrivate?: boolean
  /** Message format. Defaults to "card". */
  format?: 'text' | 'card'
}

export type NotifyChannelConfig = WebhookChannelConfig | FeishuChannelConfig

export interface NotifierOptions {
  channels: readonly NotifyChannelConfig[]
  /** Per-attempt timeout in milliseconds (1-60000). Defaults to 10000. */
  timeoutMs?: number
  /** Additional attempts after the first for network errors, timeouts, 429 and 5xx (0-3). Defaults to 0. */
  retries?: number
  /** Maximum channels in flight (1-16). Defaults to 4. */
  concurrency?: number
  /** When set, events for another tenant are rejected with DENIED. */
  tenant?: string
  /** Optional exact outbound host allowlist (lowercase hostnames). Does not bypass the private-address block. */
  allowHosts?: readonly string[]
  /** Default for channels that omit `allowPrivate`. Defaults to false. */
  allowPrivate?: boolean
}

export interface NotifySendOptions {
  signal?: AbortSignal
}

export interface NotifyChannelResult {
  channel: string
  kind: NotifyChannelKind
  ok: boolean
  /** HTTP status when a response was received. */
  status?: number
  /** Fixed AppError code when the channel failed. */
  error?: string
  /** Number of HTTP attempts made for this channel. */
  attempts: number
}

export interface NotifyResult {
  id: string
  ok: boolean
  event: NotifyEvent
  results: NotifyChannelResult[]
}

export interface Notifier {
  readonly channels: readonly { name: string; kind: NotifyChannelKind }[]
  send(event: NotifyEvent, options?: NotifySendOptions): Promise<NotifyResult>
}

export interface NotifyChannel {
  readonly name: string
  readonly kind: NotifyChannelKind
  send(event: NotifyEvent, options?: NotifySendOptions): Promise<NotifyChannelResult>
}

type NotifyCode = 'INVALID_INPUT' | 'DENIED' | 'NOT_CONFIGURED'

function fail(code: NotifyCode, detail: string): never {
  throw new AppError(code, detail)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return value instanceof AbortSignal
}

function jsonSafe(value: unknown, depth = 0): boolean {
  if (depth > 16) return false
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) return false
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i) || !jsonSafe(value[i], depth + 1)) return false
    }
    return true
  }
  if (!isPlainObject(value)) return false
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key)) return false
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return false
    if (!jsonSafe(descriptor.value, depth + 1)) return false
  }
  return true
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string')
    return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (isPlainObject(value)) {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
  }
  return 'null'
}

const eventKeys = new Set(['id', 'type', 'tenant', 'app', 'subject', 'text', 'url', 'at', 'data'])
const eventIdPattern = /^[A-Za-z0-9._:-]{1,128}$/
const typePattern = /^[a-z][a-z0-9._-]{0,63}$/
const controlPattern = /[\u0000-\u001f\u007f]/

function eventError(): never {
  return fail('INVALID_INPUT', 'Invalid notification event')
}

function eventText(value: unknown, maxChars: number, singleLine: boolean): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > maxChars ||
    value.includes('\u0000') ||
    (singleLine && controlPattern.test(value))
  ) eventError()
  return value
}

/** Validate, bound and copy one event. Always returns a concrete id and `at`. */
export function normalizeNotifyEvent(input: NotifyEvent): NotifyEvent {
  if (!isPlainObject(input)) eventError()
  const raw = input as unknown as Record<string, unknown>
  for (const key of Object.keys(raw)) if (!eventKeys.has(key)) eventError()
  const type = raw.type
  if (typeof type !== 'string' || !typePattern.test(type)) eventError()
  const tenant = eventText(raw.tenant, MAX_TENANT_CHARS, true)
  const app = raw.app === undefined ? undefined : eventText(raw.app, MAX_TENANT_CHARS, true)
  const subject = eventText(raw.subject, MAX_SUBJECT_CHARS, true)
  if (
    typeof raw.text !== 'string' ||
    !raw.text.trim() ||
    raw.text.includes('\u0000') ||
    Buffer.byteLength(raw.text) > MAX_TEXT_BYTES
  ) eventError()
  const text = raw.text
  let url: string | undefined
  if (raw.url !== undefined) {
    if (
      typeof raw.url !== 'string' ||
      !raw.url.trim() ||
      raw.url.length > MAX_URL_CHARS ||
      /[\s\u0000-\u001f\u007f]/.test(raw.url)
    ) eventError()
    let parsed: URL
    try {
      parsed = new URL(raw.url)
    } catch {
      return eventError()
    }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password)
      eventError()
    url = raw.url
  }
  let at: string | undefined
  if (raw.at !== undefined) {
    if (
      typeof raw.at !== 'string' ||
      !raw.at.trim() ||
      raw.at.length > 64 ||
      controlPattern.test(raw.at) ||
      !Number.isFinite(Date.parse(raw.at))
    ) eventError()
    at = raw.at
  }
  let data: Record<string, unknown> | undefined
  if (raw.data !== undefined) {
    if (!isPlainObject(raw.data) || !jsonSafe(raw.data)) eventError()
    const encoded = JSON.stringify(raw.data)
    if (Buffer.byteLength(encoded) > MAX_DATA_BYTES) eventError()
    data = JSON.parse(encoded) as Record<string, unknown>
  }
  let id: string | undefined
  if (raw.id !== undefined) {
    if (typeof raw.id !== 'string' || !eventIdPattern.test(raw.id)) eventError()
    id = raw.id
  }
  const base: NotifyEvent = {
    type,
    tenant,
    ...(app !== undefined && { app }),
    subject,
    text,
    ...(url !== undefined && { url }),
    ...(data !== undefined && { data }),
  }
  const resolvedId =
    id ??
    'ntf_' +
      createHash('sha256')
        .update(
          canonicalJson({
            type,
            tenant,
            app: app ?? null,
            subject,
            text,
            url: url ?? null,
            data: data ?? null,
          }),
        )
        .digest('hex')
        .slice(0, 32)
  const resolvedAt = at ?? new Date().toISOString()
  const event: NotifyEvent = { ...base, id: resolvedId, at: resolvedAt }
  if (Buffer.byteLength(JSON.stringify({ id: resolvedId, event })) > MAX_EVENT_BYTES) eventError()
  return event
}

/** Return the stable id for an event: its explicit id, or a deterministic content id. */
export function notificationId(event: NotifyEvent): string {
  return normalizeNotifyEvent(event).id as string
}

function buildEvent(type: NotifyEventType, draft: NotifyEventDraft): NotifyEvent {
  if (!isPlainObject(draft)) eventError()
  return normalizeNotifyEvent({ ...(draft as NotifyEvent), type })
}

/** Typed builders for the built-in notification events. */
export const notificationEvents = Object.freeze({
  approvalPending: (event: NotifyEventDraft): NotifyEvent => buildEvent('approval.pending', event),
  questionPending: (event: NotifyEventDraft): NotifyEvent => buildEvent('question.pending', event),
  runCompleted: (event: NotifyEventDraft): NotifyEvent => buildEvent('run.completed', event),
  runFailed: (event: NotifyEventDraft): NotifyEvent => buildEvent('run.failed', event),
  capabilityInstalled: (event: NotifyEventDraft): NotifyEvent => buildEvent('capability.installed', event),
  system: (event: NotifyEventDraft): NotifyEvent => buildEvent('system', event),
})

// ---------------------------------------------------------------------------
// Signature helpers
// ---------------------------------------------------------------------------

function signWebhook(secret: string, timestamp: string, rawBody: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(timestamp + '.' + rawBody, 'utf8').digest('hex')
}

function feishuSign(secret: string, timestamp: string): string {
  return createHmac('sha256', timestamp + '\n' + secret).update('').digest('base64')
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  if (!isPlainObject(headers) && (typeof headers !== 'object' || headers === null)) return undefined
  const record = headers as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() !== name) continue
    const value = record[key]
    if (typeof value === 'string') return value
    if (Array.isArray(value) && value.length === 1 && typeof value[0] === 'string') return value[0]
    return undefined
  }
  return undefined
}

function verifyOptions(options: unknown): { now: number; toleranceMs: number } {
  const fallback = { now: Date.now(), toleranceMs: DEFAULT_SIGNATURE_TOLERANCE_MS }
  if (options === undefined) return fallback
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid signature verification options')
  for (const key of Object.keys(options)) {
    if (key !== 'now' && key !== 'toleranceMs') fail('INVALID_INPUT', 'Invalid signature verification options')
  }
  const now = options.now === undefined ? fallback.now : options.now
  const toleranceMs = options.toleranceMs === undefined ? fallback.toleranceMs : options.toleranceMs
  if (typeof now !== 'number' || !Number.isFinite(now) || now < 0)
    fail('INVALID_INPUT', 'Invalid signature verification options')
  if (
    typeof toleranceMs !== 'number' ||
    !Number.isInteger(toleranceMs) ||
    toleranceMs < 0 ||
    toleranceMs > MAX_SIGNATURE_TOLERANCE_MS
  ) fail('INVALID_INPUT', 'Invalid signature verification options')
  return { now, toleranceMs }
}

/**
 * Verify a generic webhook `x-dsh-timestamp` / `x-dsh-signature` pair with a
 * constant-time comparison. Returns false for missing, malformed, expired or
 * tampered headers and bodies. Never throws for untrusted header input.
 */
export function verifyNotifySignature(
  headers: unknown,
  rawBody: string | Uint8Array,
  secret: string,
  options?: { now?: number; toleranceMs?: number },
): boolean {
  if (typeof secret !== 'string' || !secret.trim() || secret.length > MAX_SECRET_CHARS)
    fail('INVALID_INPUT', 'Invalid notification secret')
  if (typeof rawBody !== 'string' && !(rawBody instanceof Uint8Array))
    fail('INVALID_INPUT', 'Invalid notification body')
  const { now, toleranceMs } = verifyOptions(options)
  const timestamp = headerValue(headers, 'x-dsh-timestamp')
  const signature = headerValue(headers, 'x-dsh-signature')
  if (timestamp === undefined || signature === undefined) return false
  if (!/^\d{1,12}$/.test(timestamp)) return false
  const seconds = Number(timestamp)
  if (!Number.isSafeInteger(seconds) || Math.abs(now - seconds * 1000) > toleranceMs) return false
  if (!/^sha256=[0-9a-f]{64}$/.test(signature)) return false
  const hmac = createHmac('sha256', secret).update(timestamp + '.')
  if (typeof rawBody === 'string') hmac.update(rawBody, 'utf8')
  else hmac.update(rawBody)
  const expected = hmac.digest()
  const actual = Buffer.from(signature.slice('sha256='.length), 'hex')
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

// ---------------------------------------------------------------------------
// Outbound URL and SSRF guards
// ---------------------------------------------------------------------------

function readEnv(name: string): string | undefined {
  const value = process.env[name]
  return typeof value === 'string' && value.trim() ? value : undefined
}

function resolveSecret(explicit: unknown, envName: string): string | undefined {
  if (explicit !== undefined) {
    if (typeof explicit !== 'string' || !explicit.trim() || explicit.length > MAX_SECRET_CHARS)
      fail('INVALID_INPUT', 'Invalid notification secret')
    return explicit
  }
  return readEnv(envName)
}

const blockedHostNames = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'metadata.azure.internal',
  'metadata.platformequinix.com',
  'metadata.tencentyun.com',
])

function ipv4Parts(address: string): number[] | undefined {
  const parts = address.split('.')
  if (parts.length !== 4) return undefined
  const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN))
  return numbers.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? numbers : undefined
}

function blockedIpv4(parts: readonly number[]): boolean {
  const [a, b, c] = parts
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  )
}

function ipv6Bytes(address: string): number[] | undefined {
  const lower = address.toLowerCase()
  if (!lower.includes(':')) return undefined
  const halves = lower.split('::')
  if (halves.length > 2) return undefined
  const parse = (part: string): number[] | undefined => {
    if (part === '') return []
    const bytes: number[] = []
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return undefined
      const value = parseInt(group, 16)
      bytes.push((value >> 8) & 0xff, value & 0xff)
    }
    return bytes
  }
  const left = parse(halves[0] ?? '')
  const right = halves.length === 2 ? parse(halves[1] ?? '') : undefined
  if (!left) return undefined
  if (halves.length === 1) return left.length === 16 ? left : undefined
  if (!right || left.length + right.length > 16) return undefined
  return [...left, ...new Array<number>(16 - left.length - right.length).fill(0), ...right]
}

function blockedIpv6Bytes(bytes: readonly number[]): boolean {
  if (bytes.length !== 16) return true
  if (bytes.every((b) => b === 0)) return true
  if (bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1) return true
  if ((bytes[0] & 0xfe) === 0xfc) return true
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0) return true
  if (bytes[0] === 0xff) return true
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff)
    return blockedIpv4(bytes.slice(12, 16))
  if (bytes.slice(0, 12).every((b) => b === 0)) return blockedIpv4(bytes.slice(12, 16))
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true
  return false
}

function blockedHost(host: string): boolean {
  if (blockedHostNames.has(host)) return true
  if (
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) return true
  const family = isIP(host)
  if (family === 4) {
    const parts = ipv4Parts(host)
    return parts === undefined || blockedIpv4(parts)
  }
  if (family === 6) {
    const bytes = ipv6Bytes(host)
    return bytes === undefined || blockedIpv6Bytes(bytes)
  }
  return !host.includes('.')
}

interface Target {
  url: string
  host: string
  allowPrivate: boolean
}

function validateOutboundUrl(
  value: unknown,
  allowPrivate: boolean,
  allowHosts: readonly string[],
): Target {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_URL_CHARS ||
    /[\s\u0000-\u001f\u007f]/.test(value)
  ) fail('INVALID_INPUT', 'Invalid notification URL')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    fail('INVALID_INPUT', 'Invalid notification URL')
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    url.hash
  ) fail('INVALID_INPUT', 'Invalid notification URL')
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host) fail('INVALID_INPUT', 'Invalid notification URL')
  if (allowHosts.length && !allowHosts.includes(host))
    fail('DENIED', 'Notification host is not allowed')
  if (!allowPrivate && blockedHost(host))
    fail('DENIED', 'Private notification host is blocked')
  return { url: url.href, host, allowPrivate }
}

function validateFeishuUrl(value: unknown, allowHosts: readonly string[]): Target {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_URL_CHARS ||
    /[\s\u0000-\u001f\u007f]/.test(value)
  ) fail('INVALID_INPUT', 'Invalid Feishu webhook URL')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    fail('INVALID_INPUT', 'Invalid Feishu webhook URL')
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    url.hostname.toLowerCase() !== FEISHU_HOST ||
    !FEISHU_PATH.test(url.pathname)
  ) fail('INVALID_INPUT', 'Invalid Feishu webhook URL')
  if (allowHosts.length && !allowHosts.includes(FEISHU_HOST))
    fail('DENIED', 'Notification host is not allowed')
  return { url: url.href, host: FEISHU_HOST, allowPrivate: false }
}

/** Resolve a hostname at send time and reject private answers. Literal IPs were checked already. */
async function checkResolvedTarget(
  target: Target,
  callerSignal?: AbortSignal,
): Promise<'DENIED' | 'TOOL_FAILED' | 'ABORTED' | undefined> {
  if (target.allowPrivate || isIP(target.host) !== 0) return undefined
  if (blockedHost(target.host)) return 'DENIED'
  if (callerSignal?.aborted) return 'ABORTED'
  let addresses: { address: string }[]
  try {
    addresses = await lookup(target.host, { all: true })
  } catch {
    return callerSignal?.aborted ? 'ABORTED' : 'TOOL_FAILED'
  }
  if (!addresses.length) return 'DENIED'
  for (const entry of addresses) {
    const address = String(entry.address).toLowerCase()
    const family = isIP(address)
    if (family === 4) {
      const parts = ipv4Parts(address)
      if (parts === undefined || blockedIpv4(parts)) return 'DENIED'
    } else if (family === 6) {
      const bytes = ipv6Bytes(address)
      if (bytes === undefined || blockedIpv6Bytes(bytes)) return 'DENIED'
    } else return 'DENIED'
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Channel attempts
// ---------------------------------------------------------------------------

interface AttemptOutcome {
  ok: boolean
  status?: number
  code?: string
  retryable?: boolean
}

async function drain(response: Response, maxBytes: number): Promise<void> {
  const body = response.body
  if (!body) return
  const reader = body.getReader()
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      if (!value) continue
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => {})
        return
      }
    }
  } catch {
    await reader.cancel().catch(() => {})
  }
}

interface BoundedRead {
  bytes: Uint8Array
  overflow: boolean
  aborted: boolean
  failed: boolean
}

async function readBounded(response: Response, signal: AbortSignal, maxBytes: number): Promise<BoundedRead> {
  const body = response.body
  if (!body) return { bytes: new Uint8Array(0), overflow: false, aborted: false, failed: false }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return { bytes: Buffer.concat(chunks), overflow: false, aborted: false, failed: false }
      if (!value) continue
      if (signal.aborted) {
        await reader.cancel().catch(() => {})
        return { bytes: new Uint8Array(0), overflow: false, aborted: true, failed: false }
      }
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => {})
        return { bytes: new Uint8Array(0), overflow: true, aborted: false, failed: false }
      }
      chunks.push(value)
    }
  } catch {
    if (signal.aborted) return { bytes: new Uint8Array(0), overflow: false, aborted: true, failed: false }
    return { bytes: new Uint8Array(0), overflow: false, aborted: false, failed: true }
  }
}

function transportFailure(
  callerSignal: AbortSignal | undefined,
  timeout: AbortSignal,
  status?: number,
): AttemptOutcome {
  if (callerSignal?.aborted) return { ok: false, status, code: 'ABORTED', retryable: false }
  if (timeout.aborted) return { ok: false, status, code: 'ABORTED', retryable: true }
  return { ok: false, status, code: 'TOOL_FAILED', retryable: true }
}

async function attemptWebhook(
  target: Target,
  secret: string | undefined,
  customHeaders: ReadonlyMap<string, string>,
  event: NotifyEvent,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<AttemptOutcome> {
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const rawBody = JSON.stringify({ id: event.id, event })
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  }
  for (const [key, value] of customHeaders) headers[key] = value
  headers['x-dsh-event-id'] = event.id as string
  if (secret !== undefined) {
    headers['x-dsh-timestamp'] = timestamp
    headers['x-dsh-signature'] = signWebhook(secret, timestamp, rawBody)
  }
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), timeoutMs)
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout.signal]) : timeout.signal
  try {
    let response: Response
    try {
      response = await fetch(target.url, {
        method: 'POST',
        headers,
        body: rawBody,
        signal,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
      })
    } catch {
      return transportFailure(callerSignal, timeout.signal)
    }
    const status = response.status
    if (status >= 200 && status < 300) {
      // 2xx accepts delivery; drain at most 64 KiB so a noisy receiver cannot buffer without bound.
      await drain(response, MAX_RESPONSE_BYTES)
      return { ok: true, status }
    }
    await response.body?.cancel().catch(() => {})
    if (callerSignal?.aborted) return { ok: false, status, code: 'ABORTED', retryable: false }
    if (status === 429 || status >= 500) {
      return { ok: false, status, code: 'TOOL_FAILED', retryable: true }
    }
    return { ok: false, status, code: 'TOOL_FAILED', retryable: false }
  } finally {
    clearTimeout(timer)
  }
}

function feishuPayload(event: NotifyEvent, format: 'text' | 'card'): Record<string, unknown> {
  if (format === 'text') {
    return {
      msg_type: 'text',
      content: { text: event.subject + '\n' + event.text },
    }
  }
  const elements: Record<string, unknown>[] = [
    { tag: 'div', text: { tag: 'lark_md', content: event.text } },
  ]
  if (event.url !== undefined) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: 'Open' },
          type: 'primary',
          url: event.url,
        },
      ],
    })
  }
  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: [event.type, event.tenant, ...(event.app === undefined ? [] : [event.app]), event.id as string].join(' · '),
      },
    ],
  })
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: { title: { tag: 'plain_text', content: event.subject }, template: 'blue' },
      elements,
    },
  }
}

async function attemptFeishu(
  target: Target,
  secret: string | undefined,
  format: 'text' | 'card',
  event: NotifyEvent,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<AttemptOutcome> {
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const payload = feishuPayload(event, format)
  if (secret !== undefined) {
    payload.timestamp = timestamp
    payload.sign = feishuSign(secret, timestamp)
  }
  const rawBody = JSON.stringify(payload)
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), timeoutMs)
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout.signal]) : timeout.signal
  try {
    let response: Response
    try {
      response = await fetch(target.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: rawBody,
        signal,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
      })
    } catch {
      return transportFailure(callerSignal, timeout.signal)
    }
    const status = response.status
    if (status < 200 || status >= 300) {
      await response.body?.cancel().catch(() => {})
      if (callerSignal?.aborted) return { ok: false, status, code: 'ABORTED', retryable: false }
      if (status === 429 || status >= 500) {
        return { ok: false, status, code: 'TOOL_FAILED', retryable: true }
      }
      return { ok: false, status, code: 'TOOL_FAILED', retryable: false }
    }
    const read = await readBounded(response, signal, MAX_RESPONSE_BYTES)
    if (read.aborted) return transportFailure(callerSignal, timeout.signal, status)
    if (read.failed || read.overflow) return { ok: false, status, code: 'TOOL_FAILED', retryable: false }
    if (read.bytes.byteLength > 0) {
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)
      } catch {
        return { ok: false, status, code: 'TOOL_FAILED', retryable: false }
      }
      if (text.trim()) {
        let data: unknown
        try {
          data = JSON.parse(text)
        } catch {
          return { ok: false, status, code: 'TOOL_FAILED', retryable: false }
        }
        if (!isPlainObject(data)) return { ok: false, status, code: 'TOOL_FAILED', retryable: false }
        if (data.code !== undefined && data.code !== 0)
          return { ok: false, status, code: 'TOOL_FAILED', retryable: false }
        if (data.StatusCode !== undefined && data.StatusCode !== 0)
          return { ok: false, status, code: 'TOOL_FAILED', retryable: false }
      }
    }
    return { ok: true, status }
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------------------
// Channel compilation and notifier
// ---------------------------------------------------------------------------

const webhookKeys = new Set(['kind', 'name', 'url', 'secret', 'allowPrivate', 'headers'])
const feishuKeys = new Set(['kind', 'name', 'webhookUrl', 'secret', 'endpoint', 'allowPrivate', 'format'])
const forbiddenHeaders = new Set([
  'content-type',
  'content-length',
  'host',
  'connection',
  'transfer-encoding',
  'cookie',
  'x-dsh-timestamp',
  'x-dsh-signature',
  'x-dsh-event-id',
])

interface CompileDefaults {
  timeoutMs: number
  retries: number
  allowPrivate: boolean
  allowHosts: readonly string[]
}

interface CompiledChannel {
  name: string
  kind: NotifyChannelKind
  target: Target
  timeoutMs: number
  retries: number
  attempt(event: NotifyEvent, callerSignal?: AbortSignal): Promise<AttemptOutcome>
}

function validateCustomHeaders(value: unknown): ReadonlyMap<string, string> {
  if (value === undefined) return new Map()
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid notification headers')
  const names = Object.keys(value)
  if (names.length > MAX_HEADERS) fail('INVALID_INPUT', 'Invalid notification headers')
  const headers = new Map<string, string>()
  for (const name of names) {
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/.test(name))
      fail('INVALID_INPUT', 'Invalid notification headers')
    const lower = name.toLowerCase()
    if (forbiddenHeaders.has(lower) || headers.has(lower))
      fail('INVALID_INPUT', 'Invalid notification headers')
    const headerValue = value[name]
    if (
      typeof headerValue !== 'string' ||
      headerValue.length > MAX_HEADER_VALUE ||
      /[\r\n\u0000]/.test(headerValue)
    ) fail('INVALID_INPUT', 'Invalid notification headers')
    headers.set(lower, headerValue)
  }
  return headers
}

function compileChannel(value: unknown, fallbackName: string, defaults: CompileDefaults): CompiledChannel {
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid notification channel')
  const kind = value.kind
  if (kind !== 'webhook' && kind !== 'feishu') fail('INVALID_INPUT', 'Invalid notification channel')
  const allowed = kind === 'webhook' ? webhookKeys : feishuKeys
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', 'Invalid notification channel')
  }
  let name: string
  if (value.name === undefined) name = fallbackName
  else if (
    typeof value.name === 'string' &&
    value.name.length <= MAX_NAME_CHARS &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.name)
  ) name = value.name
  else return fail('INVALID_INPUT', 'Invalid notification channel')
  const allowPrivate = value.allowPrivate === undefined ? defaults.allowPrivate : value.allowPrivate
  if (typeof allowPrivate !== 'boolean') fail('INVALID_INPUT', 'Invalid notification channel')
  if (kind === 'webhook') {
    const secret = resolveSecret(value.secret, NOTIFY_ENV_NAMES.webhookSecret)
    const headers = validateCustomHeaders(value.headers)
    const rawUrl = value.url !== undefined ? value.url : readEnv(NOTIFY_ENV_NAMES.webhookUrl)
    if (rawUrl === undefined) fail('NOT_CONFIGURED', 'Notification webhook URL is not configured')
    const target = validateOutboundUrl(rawUrl, allowPrivate, defaults.allowHosts)
    return {
      name,
      kind,
      target,
      timeoutMs: defaults.timeoutMs,
      retries: defaults.retries,
      attempt: (event, signal) =>
        attemptWebhook(target, secret, headers, event, defaults.timeoutMs, signal),
    }
  }
  const format = value.format === undefined ? 'card' : value.format
  if (format !== 'text' && format !== 'card') fail('INVALID_INPUT', 'Invalid Feishu notification format')
  const secret = resolveSecret(value.secret, NOTIFY_ENV_NAMES.feishuSecret)
  let target: Target
  if (value.endpoint !== undefined) {
    target = validateOutboundUrl(value.endpoint, allowPrivate, defaults.allowHosts)
  } else {
    const rawUrl = value.webhookUrl !== undefined ? value.webhookUrl : readEnv(NOTIFY_ENV_NAMES.feishuWebhookUrl)
    if (rawUrl === undefined) fail('NOT_CONFIGURED', 'Notification Feishu webhook URL is not configured')
    target = validateFeishuUrl(rawUrl, defaults.allowHosts)
  }
  return {
    name,
    kind,
    target,
    timeoutMs: defaults.timeoutMs,
    retries: defaults.retries,
    attempt: (event, signal) => attemptFeishu(target, secret, format, event, defaults.timeoutMs, signal),
  }
}

function validateAllowHosts(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_ALLOW_HOSTS)
    fail('INVALID_INPUT', 'Invalid notification allowHosts')
  const hosts: string[] = []
  for (const entry of value) {
    if (
      typeof entry !== 'string' ||
      !entry.trim() ||
      entry.length > 253 ||
      /[\s/*\u0000-\u001f\u007f]/.test(entry)
    ) fail('INVALID_INPUT', 'Invalid notification allowHosts')
    const host = entry.toLowerCase().replace(/^\[|\]$/g, '')
    if (!host || hosts.includes(host)) fail('INVALID_INPUT', 'Invalid notification allowHosts')
    hosts.push(host)
  }
  return hosts
}

function validateCommon(input: Record<string, unknown>) {
  const timeoutMs = input.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : input.timeoutMs
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) fail('INVALID_INPUT', 'Invalid notification timeout')
  const retries = input.retries === undefined ? DEFAULT_RETRIES : input.retries
  if (typeof retries !== 'number' || !Number.isInteger(retries) || retries < 0 || retries > MAX_RETRIES)
    fail('INVALID_INPUT', 'Invalid notification retries')
  const allowHosts = validateAllowHosts(input.allowHosts)
  const allowPrivate = input.allowPrivate === undefined ? false : input.allowPrivate
  if (typeof allowPrivate !== 'boolean') fail('INVALID_INPUT', 'Invalid notification allowPrivate')
  let tenant: string | undefined
  if (input.tenant !== undefined) {
    if (
      typeof input.tenant !== 'string' ||
      !input.tenant.trim() ||
      input.tenant.length > MAX_TENANT_CHARS ||
      controlPattern.test(input.tenant)
    ) fail('INVALID_INPUT', 'Invalid notification tenant')
    tenant = input.tenant
  }
  return { timeoutMs, retries, allowHosts, allowPrivate, tenant }
}

function sendSignal(options: unknown): AbortSignal | undefined {
  if (options === undefined) return undefined
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid notification send options')
  for (const key of Object.keys(options)) {
    if (key !== 'signal') fail('INVALID_INPUT', 'Invalid notification send options')
  }
  const signal = options.signal
  if (signal === undefined) return undefined
  if (!isAbortSignal(signal)) fail('INVALID_INPUT', 'Invalid notification signal')
  return signal
}

async function deliverChannel(
  channel: CompiledChannel,
  event: NotifyEvent,
  callerSignal?: AbortSignal,
): Promise<NotifyChannelResult> {
  const base = { channel: channel.name, kind: channel.kind }
  if (callerSignal?.aborted) return { ...base, ok: false, attempts: 0, error: 'ABORTED' }
  const blocked = await checkResolvedTarget(channel.target, callerSignal)
  if (blocked !== undefined) return { ...base, ok: false, attempts: 0, error: blocked }
  let attempts = 0
  let outcome: AttemptOutcome = { ok: false, code: 'TOOL_FAILED', retryable: false }
  for (let attempt = 0; attempt <= channel.retries; attempt++) {
    if (callerSignal?.aborted) {
      outcome = { ok: false, code: 'ABORTED', retryable: false }
      break
    }
    attempts++
    try {
      outcome = await channel.attempt(event, callerSignal)
    } catch (error) {
      outcome = {
        ok: false,
        code: error instanceof AppError ? error.code : 'TOOL_FAILED',
        retryable: false,
      }
    }
    if (outcome.ok || !outcome.retryable || callerSignal?.aborted || attempt === channel.retries) break
  }
  return {
    ...base,
    ok: outcome.ok,
    attempts,
    ...(outcome.status !== undefined && { status: outcome.status }),
    ...(outcome.ok ? {} : { error: outcome.code ?? 'TOOL_FAILED' }),
  }
}

async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      results[index] = await run(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

function resolveEvent(
  event: NotifyEvent,
  tenant: string | undefined,
  signal: AbortSignal | undefined,
): NotifyEvent {
  const normalized = normalizeNotifyEvent(event)
  if (tenant !== undefined && normalized.tenant !== tenant)
    fail('DENIED', 'Notification tenant is not allowed')
  if (signal?.aborted) throw new AppError('ABORTED')
  return normalized
}

/** Create a multi-channel notifier. Configuration errors throw AppError at construction. */
export function createNotifier(options: NotifierOptions): Notifier {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid notification options')
  const allowed = new Set([
    'channels',
    'timeoutMs',
    'retries',
    'concurrency',
    'tenant',
    'allowHosts',
    'allowPrivate',
  ])
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', 'Invalid notification options')
  }
  const common = validateCommon(options as unknown as Record<string, unknown>)
  const concurrency = options.concurrency === undefined ? DEFAULT_CONCURRENCY : options.concurrency
  if (
    typeof concurrency !== 'number' ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > MAX_CONCURRENCY
  ) fail('INVALID_INPUT', 'Invalid notification concurrency')
  const channels = options.channels
  if (!Array.isArray(channels) || channels.length < 1 || channels.length > MAX_CHANNELS)
    fail('INVALID_INPUT', 'Invalid notification channels')
  const compiled: CompiledChannel[] = []
  const names = new Set<string>()
  for (const [index, channel] of channels.entries()) {
    const kind = isPlainObject(channel) && (channel.kind === 'webhook' || channel.kind === 'feishu')
      ? channel.kind
      : 'webhook'
    const entry = compileChannel(channel, kind + '-' + (index + 1), common)
    if (names.has(entry.name)) fail('INVALID_INPUT', 'Duplicate notification channel')
    names.add(entry.name)
    compiled.push(entry)
  }
  return {
    channels: Object.freeze(compiled.map(({ name, kind }) => Object.freeze({ name, kind }))),
    async send(event: NotifyEvent, sendOptions?: NotifySendOptions): Promise<NotifyResult> {
      const signal = sendSignal(sendOptions)
      const normalized = resolveEvent(event, common.tenant, signal)
      const results = await mapPool(compiled, concurrency, (channel) =>
        deliverChannel(channel, normalized, signal),
      )
      return {
        id: normalized.id as string,
        ok: results.every((result) => result.ok),
        event: normalized,
        results,
      }
    },
  }
}

/** Build a single-channel sender. Configuration errors throw AppError at construction. */
export function notifyChannel(
  channel: NotifyChannelConfig,
  options: Omit<NotifierOptions, 'channels' | 'concurrency'> = {},
): NotifyChannel {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid notification options')
  const allowed = new Set(['timeoutMs', 'retries', 'tenant', 'allowHosts', 'allowPrivate'])
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', 'Invalid notification options')
  }
  const common = validateCommon(options as unknown as Record<string, unknown>)
  const kind = isPlainObject(channel) && (channel.kind === 'webhook' || channel.kind === 'feishu')
    ? channel.kind
    : 'webhook'
  const compiled = compileChannel(channel, kind, common)
  return {
    name: compiled.name,
    kind: compiled.kind,
    async send(event: NotifyEvent, sendOptions?: NotifySendOptions): Promise<NotifyChannelResult> {
      const signal = sendSignal(sendOptions)
      const normalized = resolveEvent(event, common.tenant, signal)
      return deliverChannel(compiled, normalized, signal)
    },
  }
}

/** One-shot convenience: create a notifier from `options` and send one event. */
export async function notify(
  event: NotifyEvent,
  options: NotifierOptions & NotifySendOptions,
): Promise<NotifyResult> {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid notification options')
  const { signal, ...rest } = options as NotifierOptions & NotifySendOptions
  if (signal !== undefined && !isAbortSignal(signal))
    fail('INVALID_INPUT', 'Invalid notification signal')
  const notifier = createNotifier(rest)
  return notifier.send(event, signal === undefined ? undefined : { signal })
}
