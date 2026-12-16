import { createHash } from 'node:crypto'
import { AppError } from '../contracts/errors.js'
import type { GatewayEvent, GatewayOperation, GatewayStatus } from '../contracts/gateway.js'
import type { RunStatus, RunTrace, TokenRates, TraceSink } from '../contracts/trace.js'
import { estimateTokenCost } from './cost.js'

const VALID_ROLES = new Set<RunTrace['role']>(['agent', 'supervisor', 'specialist'])
const VALID_RUN_STATUSES = new Set<RunStatus>(['succeeded', 'failed', 'cancelled'])
const VALID_OP_KINDS = new Set<RunTrace['operations'][number]['kind']>(['model', 'tool'])
const VALID_GATEWAY_OPS = new Set<GatewayOperation>(['run', 'team', 'chat', 'search', 'ask', 'sync'])
const VALID_GATEWAY_STATUSES = new Set<GatewayStatus>([
  'succeeded',
  'denied',
  'throttled',
  'cancelled',
  'failed',
])
const SAFE_IDENT = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/
const PROM_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/
const HEADER_NAME = /^[a-zA-Z0-9-]+$/
const CONTROL_CHARS = /[\p{Cc}\p{Cf}\p{Surrogate}]/u
const RESERVED_PROM_LABELS = new Set(['operation', 'status', 'role', 'type', 'le'])
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const DEFAULT_DURATION_BUCKETS = Object.freeze([
  5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000,
])
const SCOPE_NAME = '@yuhangwu97/dsh-app-sdk'

export interface OtlpAnyValue {
  stringValue?: string
  intValue?: string
  doubleValue?: number
  boolValue?: boolean
}

export interface OtlpKeyValue {
  key: string
  value: OtlpAnyValue
}

export interface OtlpStatus {
  /** 0 = UNSET, 1 = OK, 2 = ERROR */
  code: 0 | 1 | 2
  message?: string
}

export interface OtlpSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  /** 1 = INTERNAL, 2 = SERVER, 3 = CLIENT */
  kind: 1 | 2 | 3
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes: OtlpKeyValue[]
  status: OtlpStatus
}

export interface OtlpResourceSpans {
  resource: {
    attributes: OtlpKeyValue[]
  }
  scopeSpans: {
    scope: {
      name: string
      version?: string
    }
    spans: OtlpSpan[]
  }[]
}

export interface OtlpExportTraceServiceRequest {
  resourceSpans: OtlpResourceSpans[]
}

export interface OtelTraceSinkOptions {
  /** Service name attached as `service.name`. Defaults to `'dsh-app-sdk'`. */
  serviceName?: string
  /** Optional `service.version` resource attribute. */
  serviceVersion?: string
  /** Optional `deployment.environment` resource attribute. */
  environment?: string
  /** Optional static scalar resource attributes. */
  resourceAttributes?: Readonly<Record<string, string | number | boolean>>
  /** Optional token rates used to attach `dsh.usage.estimated_cost`. */
  rates?: TokenRates
  /** Pluggable callback receiving OTLP/JSON v1 `ExportTraceServiceRequest` payloads. */
  export?: (payload: OtlpExportTraceServiceRequest) => void | Promise<void>
  /** Optional HTTP OTLP/JSON traces endpoint (HTTPS or loopback HTTP only). */
  endpoint?: string
  /** Optional HTTP headers sent with OTLP requests (e.g., Authorization). */
  headers?: Readonly<Record<string, string>>
  /** Maximum spans held in memory before dropping new traces. Defaults to 1000. */
  maxQueueSize?: number
  /** Maximum spans sent per export batch. Defaults to 64 for HTTP endpoints, 1 for callbacks. */
  maxBatchSize?: number
  /** Periodic flush interval in ms. Defaults to 5000 for HTTP endpoints, 0 (disabled) for callbacks. */
  flushIntervalMs?: number
  /** HTTP request timeout in ms. Defaults to 5000. */
  timeoutMs?: number
  /** Optional error observer for export failures. Never throws into agent runs. */
  onError?: (error: unknown) => void
  /** Optional clock returning epoch ms (defaults to `Date.now`). */
  now?: () => number
}

export type OtelTraceSink = TraceSink & {
  /** Flush all currently buffered spans to configured exporter(s). */
  flush(): Promise<void>
  /** Stop periodic flushing and perform a final flush. */
  shutdown(): Promise<void>
  /** Number of spans currently buffered in the bounded queue. */
  readonly pending: number
  /** Number of spans dropped because the bounded queue was full or sink was shut down. */
  readonly dropped: number
}

function isPlainObject(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function assertSafeString(value: unknown, label: string, maxLen: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLen ||
    value.trim() !== value ||
    CONTROL_CHARS.test(value)
  )
    throw new AppError('INVALID_INPUT', `Invalid ${label}`)
  return value
}

function assertPositiveInt(value: unknown, label: string, max: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max)
    throw new AppError('INVALID_INPUT', `Invalid ${label}`)
  return value as number
}

function assertNonNegativeInt(value: unknown, label: string, max: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > max)
    throw new AppError('INVALID_INPUT', `Invalid ${label}`)
  return value as number
}

function validateOtlpEndpoint(raw: unknown): string {
  const endpoint = assertSafeString(raw, 'OTLP endpoint', 2048)
  if (/\s/.test(endpoint)) throw new AppError('INVALID_INPUT', 'Invalid OTLP endpoint')
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    throw new AppError('INVALID_INPUT', 'Invalid OTLP endpoint')
  }
  const isLoopback = LOOPBACK_HOSTS.has(url.hostname)
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback))
  ) {
    throw new AppError('INVALID_INPUT', 'OTLP endpoint must use HTTPS or loopback HTTP')
  }
  return url.toString()
}

function validateHeaders(raw: unknown): Record<string, string> {
  if (!isPlainObject(raw)) throw new AppError('INVALID_INPUT', 'Invalid OTLP headers')
  const out: Record<string, string> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (
      !HEADER_NAME.test(key) ||
      typeof val !== 'string' ||
      val.length > 8192 ||
      /[\r\n\0]/.test(val)
    )
      throw new AppError('INVALID_INPUT', 'Invalid OTLP header')
    out[key] = val
  }
  return out
}

function scalarToOtlpValue(value: string | number | boolean): OtlpAnyValue {
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { boolValue: value }
  if (Number.isSafeInteger(value)) return { intValue: String(value) }
  return { doubleValue: value }
}

function toHexId(input: string, length: 16 | 32): string {
  const stripped = input.replace(/-/g, '').toLowerCase()
  if (stripped.length === length && /^[0-9a-f]+$/.test(stripped) && !/^0+$/.test(stripped))
    return stripped
  const digest = createHash('sha256').update(input, 'utf8').digest('hex').slice(0, length)
  return /^0+$/.test(digest) ? '1'.padStart(length, '0') : digest
}

function deriveChildSpanId(parentHex: string, index: number, kind: string): string {
  return createHash('sha256')
    .update(`${parentHex}:${index}:${kind}`, 'utf8')
    .digest('hex')
    .slice(0, 16)
}

function otlpStatus(status: RunStatus): OtlpStatus {
  if (status === 'succeeded') return { code: 1 }
  return { code: 2, message: status }
}

function msToNanos(ms: number): bigint {
  if (!Number.isFinite(ms) || ms <= 0) return 0n
  return BigInt(Math.round(ms * 1_000_000))
}

function validateRunTrace(trace: RunTrace): void {
  if (!trace || typeof trace !== 'object') throw new AppError('INVALID_INPUT', 'Invalid trace')
  if (typeof trace.traceId !== 'string' || !trace.traceId.trim())
    throw new AppError('INVALID_INPUT', 'Invalid traceId')
  if (typeof trace.spanId !== 'string' || !trace.spanId.trim())
    throw new AppError('INVALID_INPUT', 'Invalid spanId')
  if (
    trace.parentSpanId !== undefined &&
    (typeof trace.parentSpanId !== 'string' || !trace.parentSpanId.trim())
  )
    throw new AppError('INVALID_INPUT', 'Invalid parentSpanId')
  if (!VALID_ROLES.has(trace.role)) throw new AppError('INVALID_INPUT', 'Invalid trace role')
  if (!VALID_RUN_STATUSES.has(trace.status))
    throw new AppError('INVALID_INPUT', 'Invalid trace status')
  if (!Number.isFinite(trace.durationMs) || trace.durationMs < 0)
    throw new AppError('INVALID_INPUT', 'Invalid trace durationMs')
  if (!Number.isSafeInteger(trace.modelCalls) || trace.modelCalls < 0)
    throw new AppError('INVALID_INPUT', 'Invalid trace modelCalls')
  if (trace.usage !== null) {
    const u = trace.usage
    if (
      !u ||
      typeof u !== 'object' ||
      !Number.isSafeInteger(u.inputTokens) ||
      u.inputTokens < 0 ||
      !Number.isSafeInteger(u.outputTokens) ||
      u.outputTokens < 0 ||
      !Number.isSafeInteger(u.totalTokens) ||
      u.totalTokens < 0 ||
      (u.cacheReadTokens !== null &&
        (!Number.isSafeInteger(u.cacheReadTokens) || u.cacheReadTokens < 0))
    )
      throw new AppError('INVALID_INPUT', 'Invalid trace usage')
  }
  if (!Array.isArray(trace.operations))
    throw new AppError('INVALID_INPUT', 'Invalid trace operations')
  for (const op of trace.operations) {
    if (
      !op ||
      typeof op !== 'object' ||
      !VALID_OP_KINDS.has(op.kind) ||
      !VALID_RUN_STATUSES.has(op.status) ||
      !Number.isFinite(op.offsetMs) ||
      op.offsetMs < 0 ||
      !Number.isFinite(op.durationMs) ||
      op.durationMs < 0
    )
      throw new AppError('INVALID_INPUT', 'Invalid trace operation')
  }
}

function buildResourceAttributes(options: OtelTraceSinkOptions): OtlpKeyValue[] {
  const serviceName =
    options.serviceName !== undefined
      ? assertSafeString(options.serviceName, 'serviceName', 256)
      : 'dsh-app-sdk'
  const attrs: OtlpKeyValue[] = [{ key: 'service.name', value: { stringValue: serviceName } }]
  if (options.serviceVersion !== undefined) {
    attrs.push({
      key: 'service.version',
      value: { stringValue: assertSafeString(options.serviceVersion, 'serviceVersion', 128) },
    })
  }
  if (options.environment !== undefined) {
    attrs.push({
      key: 'deployment.environment',
      value: { stringValue: assertSafeString(options.environment, 'environment', 128) },
    })
  }
  if (options.resourceAttributes !== undefined) {
    if (!isPlainObject(options.resourceAttributes))
      throw new AppError('INVALID_INPUT', 'Invalid resourceAttributes')
    for (const [key, value] of Object.entries(options.resourceAttributes)) {
      const safeKey = assertSafeString(key, 'resource attribute key', 128)
      if (
        typeof value === 'string' &&
        (value.length > 512 || CONTROL_CHARS.test(value))
      )
        throw new AppError('INVALID_INPUT', 'Invalid resource attribute value')
      if (typeof value === 'number' && !Number.isFinite(value))
        throw new AppError('INVALID_INPUT', 'Invalid resource attribute value')
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
        throw new AppError('INVALID_INPUT', 'Invalid resource attribute value')
      attrs.push({ key: safeKey, value: scalarToOtlpValue(value) })
    }
  }
  return attrs
}

function convertTraceToSpans(
  trace: RunTrace,
  nowMs: number,
  rates: TokenRates | undefined,
): OtlpSpan[] {
  validateRunTrace(trace)
  const otlpTraceId = toHexId(trace.traceId, 32)
  const otlpSpanId = toHexId(trace.spanId, 16)
  const otlpParentSpanId =
    trace.parentSpanId !== undefined ? toHexId(trace.parentSpanId, 16) : undefined

  const endNs = BigInt(Math.max(0, Math.round(nowMs))) * 1_000_000n
  const durationNs = msToNanos(trace.durationMs)
  const startNs = endNs >= durationNs ? endNs - durationNs : 0n

  const safeSpecialist =
    trace.role === 'specialist' &&
    typeof trace.specialist === 'string' &&
    SAFE_IDENT.test(trace.specialist)
      ? trace.specialist
      : undefined

  const rootAttributes: OtlpKeyValue[] = [
    { key: 'dsh.role', value: { stringValue: trace.role } },
    { key: 'dsh.status', value: { stringValue: trace.status } },
    ...(safeSpecialist
      ? [{ key: 'dsh.specialist', value: { stringValue: safeSpecialist } }]
      : []),
    { key: 'dsh.duration_ms', value: { doubleValue: trace.durationMs } },
    { key: 'dsh.model_calls', value: { intValue: String(trace.modelCalls) } },
  ]

  if (trace.usage) {
    rootAttributes.push(
      { key: 'gen_ai.usage.input_tokens', value: { intValue: String(trace.usage.inputTokens) } },
      { key: 'gen_ai.usage.output_tokens', value: { intValue: String(trace.usage.outputTokens) } },
      { key: 'dsh.usage.total_tokens', value: { intValue: String(trace.usage.totalTokens) } },
    )
    if (trace.usage.cacheReadTokens !== null) {
      rootAttributes.push({
        key: 'gen_ai.usage.cache_read_input_tokens',
        value: { intValue: String(trace.usage.cacheReadTokens) },
      })
    }
    if (rates) {
      try {
        const estimated = estimateTokenCost(trace.usage, rates)
        if (estimated !== null) {
          rootAttributes.push({
            key: 'dsh.usage.estimated_cost',
            value: { doubleValue: estimated },
          })
        }
      } catch {
        // Never drop a trace span because optional cost estimation rejected inconsistent usage.
      }
    }
  }

  const rootSpan: OtlpSpan = {
    traceId: otlpTraceId,
    spanId: otlpSpanId,
    ...(otlpParentSpanId ? { parentSpanId: otlpParentSpanId } : {}),
    name: safeSpecialist ? `dsh.specialist.${safeSpecialist}` : `dsh.${trace.role}`,
    kind: 1,
    startTimeUnixNano: startNs.toString(),
    endTimeUnixNano: endNs.toString(),
    attributes: rootAttributes,
    status: otlpStatus(trace.status),
  }

  const spans: OtlpSpan[] = [rootSpan]
  for (let i = 0; i < trace.operations.length; i++) {
    const op = trace.operations[i]
    const safeTool =
      op.kind === 'tool' && typeof op.tool === 'string' && SAFE_IDENT.test(op.tool)
        ? op.tool
        : undefined
    const opStartNs = startNs + msToNanos(op.offsetMs)
    const opEndNs = opStartNs + msToNanos(op.durationMs)
    const opAttrs: OtlpKeyValue[] = [
      { key: 'dsh.operation.kind', value: { stringValue: op.kind } },
      { key: 'dsh.operation.status', value: { stringValue: op.status } },
      ...(safeTool ? [{ key: 'dsh.operation.tool', value: { stringValue: safeTool } }] : []),
      { key: 'dsh.operation.offset_ms', value: { doubleValue: op.offsetMs } },
      { key: 'dsh.operation.duration_ms', value: { doubleValue: op.durationMs } },
    ]
    spans.push({
      traceId: otlpTraceId,
      spanId: deriveChildSpanId(otlpSpanId, i, op.kind),
      parentSpanId: otlpSpanId,
      name:
        op.kind === 'model'
          ? 'dsh.op.model'
          : safeTool
            ? `dsh.op.tool.${safeTool}`
            : 'dsh.op.tool',
      kind: op.kind === 'model' ? 3 : 1,
      startTimeUnixNano: opStartNs.toString(),
      endTimeUnixNano: opEndNs.toString(),
      attributes: opAttrs,
      status: otlpStatus(op.status),
    })
  }
  return spans
}

/**
 * Zero-dependency OpenTelemetry OTLP/JSON v1 `TraceSink`.
 * Converts `RunTrace` + nested `operations` into PII-free OTLP `ExportTraceServiceRequest`
 * payloads and delivers them to a callback and/or a batched HTTPS/loopback OTLP endpoint.
 */
export function createOtelTraceSink(options: OtelTraceSinkOptions): OtelTraceSink {
  if (!isPlainObject(options))
    throw new AppError('INVALID_INPUT', 'Invalid OpenTelemetry sink configuration')
  const exportFn = options.export
  if (exportFn !== undefined && typeof exportFn !== 'function')
    throw new AppError('INVALID_INPUT', 'Invalid export callback')
  const endpoint =
    options.endpoint !== undefined ? validateOtlpEndpoint(options.endpoint) : undefined
  if (!exportFn && !endpoint)
    throw new AppError('INVALID_INPUT', 'Configure export callback or OTLP endpoint')
  const headers = options.headers !== undefined ? validateHeaders(options.headers) : undefined
  if (options.onError !== undefined && typeof options.onError !== 'function')
    throw new AppError('INVALID_INPUT', 'Invalid onError callback')
  if (options.now !== undefined && typeof options.now !== 'function')
    throw new AppError('INVALID_INPUT', 'Invalid clock callback')
  if (options.rates !== undefined) estimateTokenCost(null, options.rates)

  const resourceAttributes = buildResourceAttributes(options)
  const scopeVersion =
    options.serviceVersion !== undefined
      ? assertSafeString(options.serviceVersion, 'serviceVersion', 128)
      : undefined
  const maxQueueSize =
    options.maxQueueSize !== undefined
      ? assertPositiveInt(options.maxQueueSize, 'maxQueueSize', 100_000)
      : 1_000
  const maxBatchSize =
    options.maxBatchSize !== undefined
      ? assertPositiveInt(options.maxBatchSize, 'maxBatchSize', maxQueueSize)
      : Math.min(64, maxQueueSize)
  const flushIntervalMs =
    options.flushIntervalMs !== undefined
      ? assertNonNegativeInt(options.flushIntervalMs, 'flushIntervalMs', 300_000)
      : endpoint
        ? 5_000
        : 0
  const immediateCallbackMode =
    !endpoint && options.maxBatchSize === undefined && flushIntervalMs === 0
  const timeoutMs =
    options.timeoutMs !== undefined
      ? assertPositiveInt(options.timeoutMs, 'timeoutMs', 60_000)
      : 5_000
  const now = options.now ?? Date.now
  const onError = options.onError
  const rates = options.rates ? { ...options.rates } : undefined

  const queue: OtlpSpan[] = []
  let droppedCount = 0
  let closed = false
  let timer: NodeJS.Timeout | undefined
  let activeFlush: Promise<void> | null = null

  function reportError(error: unknown) {
    if (!onError) return
    try {
      onError(error)
    } catch {
      // Error observers must never disrupt telemetry or agent execution.
    }
  }

  function makePayload(spans: OtlpSpan[]): OtlpExportTraceServiceRequest {
    return {
      resourceSpans: [
        {
          resource: { attributes: resourceAttributes },
          scopeSpans: [
            {
              scope: scopeVersion ? { name: SCOPE_NAME, version: scopeVersion } : { name: SCOPE_NAME },
              spans,
            },
          ],
        },
      ],
    }
  }

  async function deliver(payload: OtlpExportTraceServiceRequest) {
    if (exportFn) {
      try {
        await exportFn(payload)
      } catch (error) {
        reportError(error)
      }
    }
    if (endpoint) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            ...headers,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payload),
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        })
        await response.body?.cancel().catch(() => {})
        if (!response.ok) {
          reportError(new AppError('RUNTIME_FAILED', `OTLP export failed (${response.status})`))
        }
      } catch (error) {
        reportError(error)
      }
    }
  }

  function stopTimer() {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }

  function ensureTimer() {
    if (closed || flushIntervalMs <= 0 || timer !== undefined) return
    timer = setInterval(() => {
      if (queue.length === 0) {
        stopTimer()
        return
      }
      void flush()
    }, flushIntervalMs)
    timer.unref()
  }

  async function drainQueue() {
    while (queue.length > 0) {
      const batch = queue.splice(0, maxBatchSize)
      await deliver(makePayload(batch))
    }
    if (queue.length === 0) stopTimer()
  }

  function flush(): Promise<void> {
    if (activeFlush) {
      activeFlush = activeFlush.then(() => (queue.length > 0 ? drainQueue() : undefined))
      return activeFlush
    }
    if (queue.length === 0) return Promise.resolve()
    const run = drainQueue().finally(() => {
      if (activeFlush === run) activeFlush = null
    })
    activeFlush = run
    return run
  }

  const sink = ((trace: RunTrace): void => {
    let spans: OtlpSpan[]
    try {
      spans = convertTraceToSpans(trace, now(), rates)
    } catch (error) {
      reportError(error)
      return
    }
    if (closed || queue.length + spans.length > maxQueueSize) {
      droppedCount += spans.length
      return
    }
    queue.push(...spans)
    if (immediateCallbackMode || queue.length >= maxBatchSize) {
      void flush()
    } else {
      ensureTimer()
    }
  }) as OtelTraceSink

  Object.defineProperties(sink, {
    flush: { value: flush, enumerable: true },
    shutdown: {
      value: async () => {
        closed = true
        stopTimer()
        await flush()
      },
      enumerable: true,
    },
    pending: { get: () => queue.length, enumerable: true },
    dropped: { get: () => droppedCount, enumerable: true },
  })

  return Object.freeze(sink)
}

export interface PrometheusCollectorOptions {
  /** Upper bounds in milliseconds for `dsh_gateway_request_duration_ms`. */
  durationBuckets?: readonly number[]
  /** Static labels attached to every exported series (e.g. `{ service: 'api' }`). */
  defaultLabels?: Readonly<Record<string, string>>
  /** Metric name prefix. Defaults to `'dsh'`. */
  prefix?: string
}

export interface PrometheusCollector {
  recordGatewayEvent(event: GatewayEvent): void
  recordTrace(trace: RunTrace): void
  render(): string
  reset(): void
}

function escapePromLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"')
}

function formatLabels(pairs: readonly [string, string][]): string {
  if (pairs.length === 0) return ''
  return '{' + pairs.map(([k, v]) => `${k}="${escapePromLabel(v)}"`).join(',') + '}'
}

interface HistogramEntry {
  buckets: number[]
  sum: number
  count: number
}

/**
 * Lightweight zero-dependency in-memory Prometheus metrics collector.
 * Produces valid Prometheus text exposition format (version 0.0.4) for
 * gateway request counts/latencies and agent token/model-call counters.
 */
export function createPrometheusCollector(
  options: PrometheusCollectorOptions = {},
): PrometheusCollector {
  if (!isPlainObject(options))
    throw new AppError('INVALID_INPUT', 'Invalid Prometheus collector options')

  const prefix = options.prefix !== undefined ? options.prefix : 'dsh'
  if (typeof prefix !== 'string' || !PROM_NAME.test(prefix) || prefix.length > 64)
    throw new AppError('INVALID_INPUT', 'Invalid metric prefix')

  const buckets = options.durationBuckets
    ? [...options.durationBuckets]
    : [...DEFAULT_DURATION_BUCKETS]
  if (buckets.length === 0 || buckets.length > 64)
    throw new AppError('INVALID_INPUT', 'Invalid durationBuckets')
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i]
    if (!Number.isFinite(b) || b <= 0 || (i > 0 && b <= buckets[i - 1]))
      throw new AppError('INVALID_INPUT', 'durationBuckets must be strictly ascending positive numbers')
  }

  const baseLabels: [string, string][] = []
  if (options.defaultLabels !== undefined) {
    if (!isPlainObject(options.defaultLabels))
      throw new AppError('INVALID_INPUT', 'Invalid defaultLabels')
    for (const [k, v] of Object.entries(options.defaultLabels)) {
      if (
        !PROM_NAME.test(k) ||
        k.length > 64 ||
        RESERVED_PROM_LABELS.has(k) ||
        typeof v !== 'string' ||
        v.length > 256
      )
        throw new AppError('INVALID_INPUT', `Invalid default label: ${k}`)
      baseLabels.push([k, v])
    }
    baseLabels.sort(([a], [b]) => a.localeCompare(b))
  }

  const gatewayRequests = new Map<string, { op: GatewayOperation; status: GatewayStatus; value: number }>()
  const gatewayDurations = new Map<GatewayOperation, HistogramEntry>()
  const agentTokens = new Map<
    string,
    { role: RunTrace['role']; type: 'input' | 'output' | 'cache_read'; value: number }
  >()
  const agentModelCalls = new Map<
    string,
    { role: RunTrace['role']; status: RunStatus; value: number }
  >()

  function recordGatewayEvent(event: GatewayEvent): void {
    if (
      !event ||
      typeof event !== 'object' ||
      !VALID_GATEWAY_OPS.has(event.operation) ||
      !VALID_GATEWAY_STATUSES.has(event.status) ||
      !Number.isFinite(event.durationMs) ||
      event.durationMs < 0
    )
      throw new AppError('INVALID_INPUT', 'Invalid gateway event')

    const reqKey = `${event.operation}\0${event.status}`
    const existing = gatewayRequests.get(reqKey)
    if (existing) existing.value += 1
    else gatewayRequests.set(reqKey, { op: event.operation, status: event.status, value: 1 })

    let hist = gatewayDurations.get(event.operation)
    if (!hist) {
      hist = { buckets: new Array<number>(buckets.length).fill(0), sum: 0, count: 0 }
      gatewayDurations.set(event.operation, hist)
    }
    for (let i = 0; i < buckets.length; i++) {
      if (event.durationMs <= buckets[i]) hist.buckets[i] += 1
    }
    hist.sum += event.durationMs
    hist.count += 1
  }

  function addTokens(
    role: RunTrace['role'],
    type: 'input' | 'output' | 'cache_read',
    amount: number,
  ) {
    const key = `${role}\0${type}`
    const existing = agentTokens.get(key)
    if (existing) existing.value += amount
    else agentTokens.set(key, { role, type, value: amount })
  }

  function recordTrace(trace: RunTrace): void {
    if (
      !trace ||
      typeof trace !== 'object' ||
      !VALID_ROLES.has(trace.role) ||
      !VALID_RUN_STATUSES.has(trace.status) ||
      !Number.isSafeInteger(trace.modelCalls) ||
      trace.modelCalls < 0
    )
      throw new AppError('INVALID_INPUT', 'Invalid trace')

    if (trace.usage !== null) {
      const u = trace.usage
      if (
        !u ||
        typeof u !== 'object' ||
        !Number.isSafeInteger(u.inputTokens) ||
        u.inputTokens < 0 ||
        !Number.isSafeInteger(u.outputTokens) ||
        u.outputTokens < 0 ||
        !Number.isSafeInteger(u.totalTokens) ||
        u.totalTokens < 0 ||
        (u.cacheReadTokens !== null &&
          (!Number.isSafeInteger(u.cacheReadTokens) || u.cacheReadTokens < 0))
      )
        throw new AppError('INVALID_INPUT', 'Invalid trace usage')
      addTokens(trace.role, 'input', u.inputTokens)
      addTokens(trace.role, 'output', u.outputTokens)
      if (u.cacheReadTokens !== null) addTokens(trace.role, 'cache_read', u.cacheReadTokens)
    }

    const callKey = `${trace.role}\0${trace.status}`
    const existing = agentModelCalls.get(callKey)
    if (existing) existing.value += trace.modelCalls
    else agentModelCalls.set(callKey, { role: trace.role, status: trace.status, value: trace.modelCalls })
  }

  function render(): string {
    const lines: string[] = []
    const reqMetric = `${prefix}_gateway_requests_total`
    const durMetric = `${prefix}_gateway_request_duration_ms`
    const tokMetric = `${prefix}_agent_tokens_total`
    const callsMetric = `${prefix}_agent_model_calls_total`

    lines.push(
      `# HELP ${reqMetric} Total number of gateway requests by operation and status.`,
      `# TYPE ${reqMetric} counter`,
    )
    for (const key of [...gatewayRequests.keys()].sort()) {
      const entry = gatewayRequests.get(key)!
      const labels: [string, string][] = [
        ...baseLabels,
        ['operation', entry.op],
        ['status', entry.status],
      ]
      lines.push(`${reqMetric}${formatLabels(labels)} ${entry.value}`)
    }

    lines.push(
      `# HELP ${durMetric} Gateway request duration in milliseconds.`,
      `# TYPE ${durMetric} histogram`,
    )
    for (const op of [...gatewayDurations.keys()].sort()) {
      const hist = gatewayDurations.get(op)!
      const opLabels: [string, string][] = [...baseLabels, ['operation', op]]
      for (let i = 0; i < buckets.length; i++) {
        lines.push(
          `${durMetric}_bucket${formatLabels([...opLabels, ['le', String(buckets[i])]])} ${hist.buckets[i]}`,
        )
      }
      lines.push(
        `${durMetric}_bucket${formatLabels([...opLabels, ['le', '+Inf']])} ${hist.count}`,
        `${durMetric}_sum${formatLabels(opLabels)} ${hist.sum}`,
        `${durMetric}_count${formatLabels(opLabels)} ${hist.count}`,
      )
    }

    lines.push(
      `# HELP ${tokMetric} Total number of model tokens consumed by agent runs.`,
      `# TYPE ${tokMetric} counter`,
    )
    for (const key of [...agentTokens.keys()].sort()) {
      const entry = agentTokens.get(key)!
      const labels: [string, string][] = [
        ...baseLabels,
        ['role', entry.role],
        ['type', entry.type],
      ]
      lines.push(`${tokMetric}${formatLabels(labels)} ${entry.value}`)
    }

    lines.push(
      `# HELP ${callsMetric} Total number of model calls executed by agent runs.`,
      `# TYPE ${callsMetric} counter`,
    )
    for (const key of [...agentModelCalls.keys()].sort()) {
      const entry = agentModelCalls.get(key)!
      const labels: [string, string][] = [
        ...baseLabels,
        ['role', entry.role],
        ['status', entry.status],
      ]
      lines.push(`${callsMetric}${formatLabels(labels)} ${entry.value}`)
    }

    return lines.join('\n') + '\n'
  }

  function reset(): void {
    gatewayRequests.clear()
    gatewayDurations.clear()
    agentTokens.clear()
    agentModelCalls.clear()
  }

  return Object.freeze({
    recordGatewayEvent,
    recordTrace,
    render,
    reset,
  })
}
