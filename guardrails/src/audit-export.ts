import { GuardrailError } from './errors.js'
import { fail, isPlainObject } from './internal.js'
import type { AuditEvent, AuditEventType } from './kernel.js'

/** Allowlisted audit fields; arguments, output, summaries, secrets and unknown keys are never exported. */
export const AUDIT_EXPORT_FIELDS = [
  'type', 'at', 'tenant', 'user', 'tool', 'requestId', 'key', 'decision', 'status', 'code', 'readOnly', 'replayed',
] as const
const AUDIT_TYPES = new Set<AuditEventType>(['invoke', 'deny', 'approval', 'execute', 'receipt', 'reconcile'])
const STRING_FIELDS = { tenant: 256, user: 256, tool: 128, requestId: 256, key: 256, decision: 64, status: 64, code: 128 } as const
const BOOLEAN_FIELDS = ['readOnly', 'replayed'] as const
const MAX_REDACT = 64
const MAX_REDACT_KEY = 64
const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const MAX_RETENTION_MS = 365 * 24 * 60 * 60 * 1000
const DEFAULT_MAX_EVENTS = 1000
const MAX_EVENTS = 10_000
const MAX_BODY_EVENTS = 500
const DEFAULT_TIMEOUT_MS = 10_000
const MAX_TIMEOUT_MS = 60_000
const REDACTED = '[REDACTED]'

export interface AuditExportFilter {
  tenant?: string
  tool?: string
  action?: AuditEventType
  /** Inclusive ISO timestamp lower bound. */
  since?: string
  /** Inclusive ISO timestamp upper bound. */
  until?: string
}

export interface AuditExporterOptions {
  /** Tenant scope: only events for this tenant are accepted/exported. */
  tenant?: string
  /** Retention window in milliseconds; older events are pruned. Default 30 days. */
  retentionMs?: number
  now?: () => number
  /** Allowlisted field names whose values are replaced with `[REDACTED]` (e.g. ['user']). */
  redactKeys?: readonly string[]
  /** Bounded in-memory buffer; oldest events are dropped first. Default 1000. */
  maxEvents?: number
}

export interface AuditExporter {
  /** Sanitize/redact a copy, enforce tenant scope, prune retention, append to the bounded buffer. */
  append(event: AuditEvent): AuditEvent
  /** Filtered sanitized copies; prunes retention first. */
  events(filter?: AuditExportFilter): AuditEvent[]
  /** JSON array of filtered events (no args/output/secrets). */
  exportJson(filter?: AuditExportFilter): string
  /** RFC 4180 CSV with formula-injection neutralization of filtered events. */
  exportCsv(filter?: AuditExportFilter): string
  /** Remove events older than retentionMs; returns the removed count. */
  prune(): number
}

function bounded(value: unknown, max: number, detail: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    fail('INVALID_INPUT', detail)
  return value
}

function redactKeysOf(value: unknown): readonly string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_REDACT) fail('INVALID_INPUT', 'Invalid audit redactKeys')
  return value.map((key) => bounded(key, MAX_REDACT_KEY, 'Invalid audit redactKeys'))
}

function timestampOf(value: unknown, detail: string): number {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isSafeInteger(ms)) fail('INVALID_INPUT', detail)
  return ms
}

/**
 * Copy only allowlisted audit fields and redact configured field names. Extra keys
 * (including args, output, prompts, secrets, unknown fields) are dropped, never
 * serialized; the input event is not mutated. A missing `at` is not filled here:
 * exported events always carry an ISO timestamp; `append` supplies one if absent.
 */
export function sanitizeAuditEvent(event: unknown, redactKeys: readonly string[] = []): AuditEvent {
  if (!isPlainObject(event)) fail('INVALID_INPUT', 'Invalid audit event')
  if (typeof event.type !== 'string' || !AUDIT_TYPES.has(event.type as AuditEventType))
    fail('INVALID_INPUT', 'Invalid audit event')
  if (event.at !== undefined && (typeof event.at !== 'string' || !Number.isSafeInteger(Date.parse(event.at))))
    fail('INVALID_INPUT', 'Invalid audit event')
  const clean: Record<string, unknown> = { type: event.type }
  if (event.at !== undefined) clean.at = event.at
  for (const [field, max] of Object.entries(STRING_FIELDS)) {
    if (event[field] === undefined) continue
    clean[field] = bounded(event[field], max, 'Invalid audit event')
  }
  for (const field of BOOLEAN_FIELDS) {
    if (event[field] === undefined) continue
    if (typeof event[field] !== 'boolean') fail('INVALID_INPUT', 'Invalid audit event')
    clean[field] = event[field]
  }
  for (const key of redactKeys) {
    if (Object.hasOwn(clean, key)) clean[key] = REDACTED
  }
  return clean as unknown as AuditEvent
}

function filterOf(value: unknown): AuditExportFilter {
  if (value === undefined) return {}
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid audit export filter')
  for (const key of Object.keys(value)) {
    if (!['tenant', 'tool', 'action', 'since', 'until'].includes(key)) fail('INVALID_INPUT', 'Invalid audit export filter')
  }
  const out: AuditExportFilter = {}
  if (value.tenant !== undefined) out.tenant = bounded(value.tenant, 256, 'Invalid audit export filter')
  if (value.tool !== undefined) out.tool = bounded(value.tool, 128, 'Invalid audit export filter')
  if (value.action !== undefined) {
    if (typeof value.action !== 'string' || !AUDIT_TYPES.has(value.action as AuditEventType))
      fail('INVALID_INPUT', 'Invalid audit export filter')
    out.action = value.action as AuditEventType
  }
  if (value.since !== undefined) {
    timestampOf(value.since, 'Invalid audit export filter')
    out.since = value.since as string
  }
  if (value.until !== undefined) {
    timestampOf(value.until, 'Invalid audit export filter')
    out.until = value.until as string
  }
  if (out.since !== undefined && out.until !== undefined && Date.parse(out.since) > Date.parse(out.until))
    fail('INVALID_INPUT', 'Invalid audit export filter')
  return out
}

function csvCell(value: unknown): string {
  if (value === undefined || value === null) return ''
  let text = typeof value === 'string' ? value : String(value)
  // Neutralize spreadsheet formula prefixes, then apply RFC 4180 quoting.
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text
  if (/[",\r\n]/.test(text)) return '"' + text.replaceAll('"', '""') + '"'
  return text
}

/**
 * Bounded in-memory audit exporter with tenant filtering, allowlist sanitization,
 * field redaction and retention pruning. Export JSON/CSV contains no raw arguments,
 * output, approval summaries, tokens or unknown event fields. It is not a WORM
 * archive and has no durable storage; hosts should ship exported batches to their
 * SIEM/log archive and own durable retention if required.
 */
export function createAuditExporter(options: AuditExporterOptions = {}): AuditExporter {
  const rawOptions: unknown = options
  if (!isPlainObject(rawOptions)) fail('INVALID_INPUT', 'Invalid audit exporter options')
  for (const key of Object.keys(rawOptions)) {
    if (!['tenant', 'retentionMs', 'now', 'redactKeys', 'maxEvents'].includes(key))
      fail('INVALID_INPUT', 'Invalid audit exporter options')
  }
  const tenant = options.tenant === undefined ? undefined : bounded(options.tenant, 256, 'Invalid audit exporter tenant')
  const now = options.now ?? Date.now
  if (typeof now !== 'function') fail('INVALID_INPUT', 'Invalid audit exporter clock')
  const retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS
  if (!Number.isSafeInteger(retentionMs) || retentionMs < 1 || retentionMs > MAX_RETENTION_MS)
    fail('INVALID_INPUT', 'Invalid audit exporter retentionMs')
  const maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > MAX_EVENTS)
    fail('INVALID_INPUT', 'Invalid audit exporter maxEvents')
  const redactKeys = redactKeysOf(options.redactKeys)
  const buffer: AuditEvent[] = []

  function pruneNow(at: number): number {
    let removed = 0
    while (buffer.length > 0 && at - Date.parse(buffer[0]!.at) > retentionMs) {
      buffer.shift()
      removed++
    }
    return removed
  }
  function filtered(filterInput?: AuditExportFilter): AuditEvent[] {
    const filter = filterOf(filterInput)
    pruneNow(now())
    const since = filter.since === undefined ? undefined : Date.parse(filter.since)
    const until = filter.until === undefined ? undefined : Date.parse(filter.until)
    return buffer
      .filter((event) =>
        (filter.tenant === undefined || event.tenant === filter.tenant) &&
        (filter.tool === undefined || event.tool === filter.tool) &&
        (filter.action === undefined || event.type === filter.action) &&
        (since === undefined || Date.parse(event.at) >= since) &&
        (until === undefined || Date.parse(event.at) <= until))
      .map((event) => structuredClone(event))
  }
  return {
    append(input) {
      const clean = sanitizeAuditEvent(input, redactKeys) as AuditEvent
      if (clean.at === undefined) clean.at = new Date(now()).toISOString()
      if (tenant !== undefined && clean.tenant !== tenant) throw new GuardrailError('DENIED')
      pruneNow(now())
      buffer.push(clean)
      while (buffer.length > maxEvents) buffer.shift()
      return structuredClone(clean)
    },
    events(filter) {
      return filtered(filter)
    },
    exportJson(filter) {
      return JSON.stringify(filtered(filter), null, 2) + '\n'
    },
    exportCsv(filter) {
      const header = AUDIT_EXPORT_FIELDS.join(',')
      const rows = filtered(filter).map((event) =>
        AUDIT_EXPORT_FIELDS.map((field) => csvCell((event as unknown as Record<string, unknown>)[field])).join(','))
      return [header, ...rows].join('\n') + '\n'
    },
    prune() {
      return pruneNow(now())
    },
  }
}

// --- Structural SIEM adapters (injectable fetch; no network in tests) -------

export interface SiemDelivery {
  adapter: 'splunk' | 'elastic' | 'teams'
  delivered: number
  status: number
}

interface SiemBaseOptions {
  /** Endpoint base URL (Splunk HEC base, Elastic base, or Teams webhook URL). */
  url: string
  /** Injectable fetch for tests/hosts; defaults to globalThis.fetch. */
  fetch?: typeof fetch
  timeoutMs?: number
  redactKeys?: readonly string[]
}

function baseOptions(options: unknown, allowed: readonly string[]): {
  url: string; doFetch: typeof fetch; timeoutMs: number; redactKeys: readonly string[]
} {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid SIEM adapter options')
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key) && !['url', 'fetch', 'timeoutMs', 'redactKeys'].includes(key))
      fail('INVALID_INPUT', 'Invalid SIEM adapter options')
  }
  let parsed: URL
  try {
    parsed = new URL(String(options.url))
  } catch {
    fail('INVALID_INPUT', 'Invalid SIEM adapter URL')
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password)
    fail('INVALID_INPUT', 'Invalid SIEM adapter URL')
  const doFetch = (options.fetch ?? globalThis.fetch) as typeof fetch
  if (typeof doFetch !== 'function') fail('INVALID_INPUT', 'Invalid SIEM adapter fetch')
  const timeoutValue = options.timeoutMs
  if (timeoutValue !== undefined && (typeof timeoutValue !== 'number' || !Number.isSafeInteger(timeoutValue) || timeoutValue < 1 || timeoutValue > MAX_TIMEOUT_MS))
    fail('INVALID_INPUT', 'Invalid SIEM adapter timeout')
  const timeoutMs: number = timeoutValue === undefined ? DEFAULT_TIMEOUT_MS : (timeoutValue as number)
  return {
    url: parsed.href.replace(/\/+$/, ''),
    doFetch,
    timeoutMs: timeoutMs as number,
    redactKeys: redactKeysOf(options.redactKeys),
  }
}

function eventBatch(events: unknown): AuditEvent[] {
  if (!Array.isArray(events) || events.length > MAX_BODY_EVENTS)
    fail('INVALID_INPUT', 'Invalid audit event batch')
  return events as AuditEvent[]
}

function sanitizedBatch(events: unknown, redactKeys: readonly string[]): AuditEvent[] {
  return eventBatch(events).map((event) => sanitizeAuditEvent(event, redactKeys))
}

function delivery(adapter: SiemDelivery['adapter'], delivered: number, status: number): SiemDelivery {
  return { adapter, delivered, status }
}

function headerOf(value: unknown, detail: string, max = 4096): string {
  return bounded(value, max, detail)
}

function smokeFetch(doFetch: typeof fetch, url: string, init: RequestInit, detail: string): Promise<Response> {
  return doFetch(url, init).catch(() => {
    throw new GuardrailError('RUNTIME_FAILED', detail)
  })
}

/** Splunk HTTP Event Collector adapter (structural; token is only sent in the Authorization header). */
export function createSplunkHecAdapter(options: {
  url: string
  token?: string
  fetch?: typeof fetch
  timeoutMs?: number
  redactKeys?: readonly string[]
  source?: string
  sourcetype?: string
  index?: string
}): { send(events: readonly AuditEvent[]): Promise<SiemDelivery> } {
  const base = baseOptions(options, ['token', 'source', 'sourcetype', 'index'])
  const token = options.token === undefined ? undefined : headerOf(options.token, 'Invalid Splunk token')
  const source = options.source === undefined ? undefined : headerOf(options.source, 'Invalid Splunk source', 256)
  const sourcetype = options.sourcetype === undefined ? undefined : headerOf(options.sourcetype, 'Invalid Splunk sourcetype', 256)
  const index = options.index === undefined ? undefined : headerOf(options.index, 'Invalid Splunk index', 128)
  return {
    async send(events) {
      const batch = sanitizedBatch(events, base.redactKeys)
      if (batch.length === 0) return delivery('splunk', 0, 200)
      const body = batch.map((event) => JSON.stringify({
        time: Math.floor(Date.parse(event.at) / 1000),
        ...(source !== undefined && { source }),
        ...(sourcetype !== undefined && { sourcetype }),
        ...(index !== undefined && { index }),
        event,
      })).join('\n') + '\n'
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (token !== undefined) headers.authorization = 'Splunk ' + token
      let response: Response
      try {
        response = await smokeFetch(base.doFetch, base.url + '/services/collector/event', {
          method: 'POST', headers, body, signal: AbortSignal.timeout(base.timeoutMs),
        }, 'Splunk HEC delivery failed')
      } catch (error) {
        if (error instanceof GuardrailError) throw error
        throw new GuardrailError('RUNTIME_FAILED', 'Splunk HEC delivery failed')
      }
      if (!response.ok) throw new GuardrailError('RUNTIME_FAILED', 'Splunk HEC delivery failed')
      return delivery('splunk', batch.length, response.status)
    },
  }
}

/** Elasticsearch Bulk API adapter (NDJSON; apiKey is only sent in the Authorization header). */
export function createElasticBulkAdapter(options: {
  url: string
  apiKey?: string
  fetch?: typeof fetch
  timeoutMs?: number
  redactKeys?: readonly string[]
  index?: string
}): { send(events: readonly AuditEvent[]): Promise<SiemDelivery> } {
  const base = baseOptions(options, ['apiKey', 'index'])
  const apiKey = options.apiKey === undefined ? undefined : headerOf(options.apiKey, 'Invalid Elastic apiKey')
  const index = options.index === undefined ? 'dsh-guardrail-audit' : headerOf(options.index, 'Invalid Elastic index', 128)
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(index)) fail('INVALID_INPUT', 'Invalid Elastic index')
  return {
    async send(events) {
      const batch = sanitizedBatch(events, base.redactKeys)
      if (batch.length === 0) return delivery('elastic', 0, 200)
      const body = batch.map((event) => JSON.stringify({ index: { _index: index } }) + '\n' + JSON.stringify(event) + '\n').join('')
      const headers: Record<string, string> = { 'content-type': 'application/x-ndjson' }
      if (apiKey !== undefined) headers.authorization = 'ApiKey ' + apiKey
      let response: Response
      try {
        response = await smokeFetch(base.doFetch, base.url + '/_bulk', {
          method: 'POST', headers, body, signal: AbortSignal.timeout(base.timeoutMs),
        }, 'Elastic bulk delivery failed')
      } catch (error) {
        if (error instanceof GuardrailError) throw error
        throw new GuardrailError('RUNTIME_FAILED', 'Elastic bulk delivery failed')
      }
      if (!response.ok) throw new GuardrailError('RUNTIME_FAILED', 'Elastic bulk delivery failed')
      let result: unknown = null
      try {
        result = typeof response.json === 'function' ? await response.json() : null
      } catch {
        throw new GuardrailError('RUNTIME_FAILED', 'Elastic bulk delivery failed')
      }
      if (isPlainObject(result) && result.errors === true)
        throw new GuardrailError('RUNTIME_FAILED', 'Elastic bulk delivery failed')
      return delivery('elastic', batch.length, response.status)
    },
  }
}

/** Microsoft Teams incoming-webhook adapter (structural MessageCard payload). */
export function createTeamsWebhookAdapter(options: {
  url: string
  fetch?: typeof fetch
  timeoutMs?: number
  redactKeys?: readonly string[]
  title?: string
}): { send(events: readonly AuditEvent[]): Promise<SiemDelivery> } {
  const base = baseOptions(options, ['title'])
  const title = options.title === undefined ? 'DSH guardrail audit' : headerOf(options.title, 'Invalid Teams title', 128)
  return {
    async send(events) {
      const batch = sanitizedBatch(events, base.redactKeys)
      if (batch.length === 0) return delivery('teams', 0, 200)
      if (batch.length > 50) fail('INVALID_INPUT', 'Too many audit events for Teams webhook')
      const lines = batch.map((event) =>
        AUDIT_EXPORT_FIELDS
          .filter((field) => (event as unknown as Record<string, unknown>)[field] !== undefined)
          .map((field) => `${field}=${String((event as unknown as Record<string, unknown>)[field])}`)
          .join(' '))
      const payload = {
        '@type': 'MessageCard',
        '@context': 'http://schema.org/extensions',
        summary: `${title} (${batch.length} events)`,
        title,
        sections: [{ activityTitle: title, text: lines.join('\n') }],
      }
      let response: Response
      try {
        response = await smokeFetch(base.doFetch, base.url, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload), signal: AbortSignal.timeout(base.timeoutMs),
        }, 'Teams webhook delivery failed')
      } catch (error) {
        if (error instanceof GuardrailError) throw error
        throw new GuardrailError('RUNTIME_FAILED', 'Teams webhook delivery failed')
      }
      if (!response.ok) throw new GuardrailError('RUNTIME_FAILED', 'Teams webhook delivery failed')
      return delivery('teams', batch.length, response.status)
    },
  }
}
