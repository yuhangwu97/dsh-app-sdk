/**
 * Offline observability helpers: trace viewer/timeline, trace-based time travel
 * (`traceAt`), trace comparison, cost attribution with host pricing, rollups,
 * Markdown/JSON reports and safe structural OTel spans.
 *
 * Everything is pure and offline: no DSH runtime, network, timers or model calls.
 * Rendered output is safe by default: it contains only normalized timing, status,
 * token and host-supplied attribution labels; extra fields on raw traces/events
 * (args, inputs, outputs, payloads) are never copied into reports.
 */
import { AppError } from '../contracts/errors.js'
import type { ModelUsage } from '../contracts/model.js'
import type { RunStatus, RunTrace } from '../contracts/trace.js'

type MaybePromise<T> = T | Promise<T>
type TraceOp = RunTrace['operations'][number]
type Json = Record<string, unknown>

const MAX_TRACES = 1000
const MAX_OPERATIONS_PER_TRACE = 20_000
const MAX_TOTAL_OPERATIONS = 50_000
const DEFAULT_SLOWEST = 5
const DEFAULT_MAX_OPERATIONS = 500

function invalid(detail?: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainRecord(value: unknown): value is Json {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function nonBlank(value: unknown, detail: string): string {
  if (typeof value !== 'string' || !value.trim()) invalid(detail)
  return value
}

function finiteNonNegative(value: unknown, detail: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid(detail)
  return value
}

function nonNegativeInteger(value: unknown, detail: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid(detail)
  return value
}

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function roundTo(value: number, decimals: number | undefined): number {
  if (decimals === undefined) return value
  if (typeof decimals !== 'number' || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 12)
    invalid('Invalid rounding')
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

/** Remove binary floating-point noise from summed costs (keeps up to 12 decimal places). */
function cleanCost(value: number): number {
  return Math.round(value * 1e12) / 1e12
}

function finishCost(value: number, rounding: number | undefined): number {
  return rounding !== undefined ? roundTo(value, rounding) : cleanCost(value)
}

function addCost(left: number, right: number, rounding: number | undefined): number {
  return finishCost(left + right, rounding)
}

// ---------------------------------------------------------------------------
// Trace validation & normalized timeline
// ---------------------------------------------------------------------------

const RUN_STATUSES = new Set<RunStatus>(['succeeded', 'failed', 'cancelled'])
const ROLES = new Set<RunTrace['role']>(['agent', 'supervisor', 'specialist'])

interface SafeUsage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cacheReadTokens: number | null
}

function safeUsage(value: unknown): SafeUsage | null {
  if (!isPlainRecord(value)) return null
  const rawInput = value.inputTokens
  const rawOutput = value.outputTokens
  const rawTotal = value.totalTokens
  const cache = value.cacheReadTokens
  if (typeof rawInput !== 'number' || !Number.isSafeInteger(rawInput) || rawInput < 0) return null
  if (typeof rawOutput !== 'number' || !Number.isSafeInteger(rawOutput) || rawOutput < 0) return null
  if (typeof rawTotal !== 'number' || !Number.isSafeInteger(rawTotal) || rawTotal < 0) return null
  if (rawInput + rawOutput !== rawTotal) return null
  if (cache !== null && cache !== undefined &&
      (typeof cache !== 'number' || !Number.isSafeInteger(cache) || cache < 0 || cache > rawInput))
    return null
  return {
    inputTokens: rawInput, outputTokens: rawOutput, totalTokens: rawTotal,
    cacheReadTokens: cache === undefined ? null : cache as number | null,
  }
}

interface NormalizedOperation {
  index: number
  order: number
  traceId: string
  spanId: string
  parentSpanId?: string
  role: RunTrace['role']
  specialist?: string
  kind: 'model' | 'tool'
  tool?: string
  name: string
  offsetMs: number
  durationMs: number
  endMs: number
  status: RunStatus
  model?: string
  step?: string
  usage?: SafeUsage
  tokens?: number
  cost?: number
}

interface NormalizedTrace {
  traceId: string
  spanId: string
  parentSpanId?: string
  role: RunTrace['role']
  specialist?: string
  status: RunStatus
  durationMs: number
  modelCalls: number
  usage: SafeUsage | null
  model?: string
  step?: string
  operations: RunTrace['operations']
}

function normalizeTrace(raw: unknown, detail = 'Invalid trace'): NormalizedTrace {
  if (!isPlainRecord(raw)) invalid(detail)
  const traceId = nonBlank(raw.traceId, detail)
  const spanId = nonBlank(raw.spanId, detail)
  const role = raw.role as RunTrace['role']
  if (!ROLES.has(role)) invalid(detail)
  const status = raw.status as RunStatus
  if (!RUN_STATUSES.has(status)) invalid(detail)
  const durationMs = finiteNonNegative(raw.durationMs, detail)
  const modelCalls = raw.modelCalls === undefined ? 0 : nonNegativeInteger(raw.modelCalls, detail)
  const operations = raw.operations === undefined ? [] : raw.operations
  if (!Array.isArray(operations)) invalid(detail)
  if (operations.length > MAX_OPERATIONS_PER_TRACE) invalid('Trace has too many operations')
  for (const operation of operations) {
    if (!isPlainRecord(operation)) invalid(detail)
    if (operation.kind !== 'model' && operation.kind !== 'tool') invalid(detail)
    if (operation.kind === 'tool') nonBlank(operation.tool, detail)
    finiteNonNegative(operation.offsetMs, detail)
    finiteNonNegative(operation.durationMs, detail)
    if (!RUN_STATUSES.has(operation.status as RunStatus)) invalid(detail)
  }
  const parentSpanId = raw.parentSpanId === undefined ? undefined : nonBlank(raw.parentSpanId, detail)
  const specialist = raw.specialist === undefined ? undefined : nonBlank(raw.specialist, detail)
  const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model : undefined
  const step = typeof raw.step === 'string' && raw.step.trim() ? raw.step : undefined
  const usage = raw.usage === undefined || raw.usage === null ? null : safeUsage(raw.usage)
  if (raw.usage !== undefined && raw.usage !== null && !usage) invalid(detail)
  return {
    traceId, spanId, ...(parentSpanId !== undefined && { parentSpanId }), role,
    ...(specialist !== undefined && { specialist }), status, durationMs, modelCalls,
    usage, ...(model !== undefined && { model }), ...(step !== undefined && { step }),
    operations: operations as RunTrace['operations'],
  }
}

function normalizeOperation(raw: TraceOp, trace: NormalizedTrace, index: number, order: number): NormalizedOperation {
  const kind = raw.kind
  const tool = kind === 'tool' ? raw.tool : undefined
  const operation: NormalizedOperation = {
    index, order, traceId: trace.traceId, spanId: trace.spanId,
    ...(trace.parentSpanId !== undefined && { parentSpanId: trace.parentSpanId }),
    role: trace.role,
    ...(trace.specialist !== undefined && { specialist: trace.specialist }),
    kind,
    ...(tool !== undefined && { tool }),
    name: kind === 'model' ? 'model' : tool!,
    offsetMs: raw.offsetMs,
    durationMs: raw.durationMs,
    endMs: raw.offsetMs + raw.durationMs,
    status: raw.status,
  }
  const extra = raw as TraceOp & Record<string, unknown>
  const model = typeof extra.model === 'string' && extra.model.trim()
    ? extra.model
    : trace.model
  if (model !== undefined) operation.model = model
  const step = typeof extra.step === 'string' && extra.step.trim() ? extra.step : trace.step
  if (step !== undefined) operation.step = step
  const usage = safeUsage(extra.usage)
  if (usage) {
    operation.usage = usage
    operation.tokens = usage.totalTokens
  } else if (typeof extra.tokens === 'number' && Number.isSafeInteger(extra.tokens) && extra.tokens >= 0) {
    operation.tokens = extra.tokens
  }
  if (typeof extra.cost === 'number' && Number.isFinite(extra.cost)) operation.cost = extra.cost
  return operation
}

function traceList(input: unknown): NormalizedTrace[] {
  let list: unknown[]
  if (isPlainRecord(input) && Array.isArray(input.traces)) list = input.traces
  else if (isPlainRecord(input) && Array.isArray(input.events)) {
    list = input.events.map((entry) => {
      if (isPlainRecord(entry) && isPlainRecord(entry.trace)) return entry.trace
      return entry
    })
  } else if (Array.isArray(input)) list = input
  else list = [input]
  if (list.length > MAX_TRACES) invalid('Too many traces')
  const traces = list.map((entry) => normalizeTrace(entry))
  const total = traces.reduce((sum, trace) => sum + trace.operations.length, 0)
  if (total > MAX_TOTAL_OPERATIONS) invalid('Too many trace operations')
  return traces
}

interface SpanNode {
  traceId: string
  spanId: string
  parentSpanId?: string
  role: RunTrace['role']
  specialist?: string
  status: RunStatus
  durationMs: number
  modelCalls: number
  usage: SafeUsage | null
  model?: string
  step?: string
  operations: NormalizedOperation[]
  depth: number
  children: SpanNode[]
}

interface TraceGap {
  traceId: string
  spanId: string
  startMs: number
  endMs: number
  durationMs: number
}

interface TraceOverlap {
  traceId: string
  spanId: string
  startMs: number
  endMs: number
  durationMs: number
  operations: { index: number; kind: 'model' | 'tool'; name: string; tool?: string; offsetMs: number; durationMs: number }[]
}

interface TraceTotals {
  traces: number
  spans: number
  operations: number
  modelCalls: number
  toolCalls: number
  succeeded: number
  failed: number
  cancelled: number
  errors: number
  failedTraces: number
  cancelledTraces: number
  succeededTraces: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number | null
  usage: SafeUsage | null
  missingUsage: number
  durationMs: number
  totalTraceDurationMs: number
  maxDurationMs: number
  modelDurationMs: number
  toolDurationMs: number
}

interface TraceSummary {
  traces: number
  spans: number
  totals: TraceTotals
  modelCalls: number
  toolCalls: number
  operations: number
  errors: number
  tokens: number
  durationMs: number
  slowest: NormalizedOperation[]
  slowestOperations: NormalizedOperation[]
  gaps: TraceGap[]
  overlaps: TraceOverlap[]
}

interface TraceView {
  traces: NormalizedTrace[]
  spans: SpanNode[]
  operations: NormalizedOperation[]
  timeline: NormalizedOperation[]
  slowest: NormalizedOperation[]
  slowestOperations: NormalizedOperation[]
  gaps: TraceGap[]
  overlaps: TraceOverlap[]
  totals: TraceTotals
  summary: TraceSummary
  truncated: boolean
  maxOperations: number
}

interface TraceViewerOptions {
  slowest?: number
  maxOperations?: number
}

interface TraceViewer extends TraceView {
  view(options?: TraceViewerOptions): TraceView
  summarize(): TraceSummary
  at(atMs: number, traceId?: string): TraceState | TraceState[]
  traceAt(atMs: number, traceId?: string): TraceState | TraceState[]
  format(format?: 'json' | 'markdown' | 'md' | TraceFormatOptions): string
  toJSON(): Json
  toMarkdown(): string
  render(format?: 'json' | 'markdown' | 'md' | TraceFormatOptions): string
}

interface TraceFormatOptions {
  format?: 'json' | 'markdown' | 'md'
  pretty?: boolean
  maxOperations?: number
}

function validateOptions(options: unknown): TraceViewerOptions {
  if (options === undefined) return {}
  if (!isPlainRecord(options)) invalid('Invalid trace viewer options')
  const result: TraceViewerOptions = {}
  const slowest = options.slowest
  if (slowest !== undefined) {
    if (typeof slowest !== 'number' || !Number.isSafeInteger(slowest) || slowest < 0 || slowest > 1000)
      invalid('Invalid trace viewer options')
    result.slowest = slowest
  }
  const maxOperations = options.maxOperations
  if (maxOperations !== undefined) {
    if (typeof maxOperations !== 'number' || !Number.isSafeInteger(maxOperations) || maxOperations < 1 || maxOperations > MAX_OPERATIONS_PER_TRACE)
      invalid('Invalid trace viewer options')
    result.maxOperations = maxOperations
  }
  return result
}

function buildSpans(traces: NormalizedTrace[], operationsByTrace: Map<NormalizedTrace, NormalizedOperation[]>): SpanNode[] {
  const nodes = new Map<string, SpanNode>()
  const bySpanId = new Map<string, SpanNode>()
  for (const trace of traces) {
    const key = trace.traceId + '\u0000' + trace.spanId
    if (nodes.has(key)) continue
    const node: SpanNode = {
      traceId: trace.traceId,
      spanId: trace.spanId,
      ...(trace.parentSpanId !== undefined && { parentSpanId: trace.parentSpanId }),
      role: trace.role,
      ...(trace.specialist !== undefined && { specialist: trace.specialist }),
      status: trace.status,
      durationMs: trace.durationMs,
      modelCalls: trace.modelCalls,
      usage: trace.usage,
      ...(trace.model !== undefined && { model: trace.model }),
      ...(trace.step !== undefined && { step: trace.step }),
      operations: operationsByTrace.get(trace) ?? [],
      depth: 0,
      children: [],
    }
    nodes.set(key, node)
    if (!bySpanId.has(trace.spanId)) bySpanId.set(trace.spanId, node)
  }
  const roots: SpanNode[] = []
  for (const node of nodes.values()) {
    const parent = node.parentSpanId !== undefined ? bySpanId.get(node.parentSpanId) : undefined
    if (parent && parent !== node) parent.children.push(node)
    else roots.push(node)
  }
  const seen = new Set<SpanNode>()
  const mark = (node: SpanNode, depth: number) => {
    if (seen.has(node)) return
    seen.add(node)
    node.depth = depth
    for (const child of node.children) mark(child, depth + 1)
  }
  for (const root of roots) mark(root, 0)
  // Cycles (corrupt traces) become roots rather than disappearing.
  for (const node of nodes.values()) {
    if (!seen.has(node)) {
      roots.push(node)
      mark(node, 0)
    }
  }
  return roots
}

function computeGaps(trace: NormalizedTrace): TraceGap[] {
  const intervals = trace.operations
    .map((operation) => [operation.offsetMs, operation.offsetMs + operation.durationMs] as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const horizon = Math.max(trace.durationMs, intervals.reduce((max, [, end]) => Math.max(max, end), 0))
  if (horizon <= 0) return []
  const gaps: TraceGap[] = []
  let cursor = 0
  for (const [start, end] of intervals) {
    if (start > cursor) gaps.push({ traceId: trace.traceId, spanId: trace.spanId, startMs: cursor, endMs: start, durationMs: start - cursor })
    if (end > cursor) cursor = end
    if (cursor >= horizon) break
  }
  if (cursor < horizon) gaps.push({ traceId: trace.traceId, spanId: trace.spanId, startMs: cursor, endMs: horizon, durationMs: horizon - cursor })
  return gaps.filter((gap) => gap.durationMs > 0)
}

function computeOverlaps(trace: NormalizedTrace, operations: NormalizedOperation[]): TraceOverlap[] {
  const intervals = operations
    .filter((operation) => operation.durationMs > 0)
    .map((operation) => ({
      start: operation.offsetMs, end: operation.offsetMs + operation.durationMs, operation,
    }))
  if (intervals.length < 2) return []
  const points = [...new Set(intervals.flatMap((entry) => [entry.start, entry.end]))].sort((a, b) => a - b)
  const overlaps: TraceOverlap[] = []
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index]
    const end = points[index + 1]
    if (end <= start) continue
    const active = intervals.filter((entry) => entry.start <= start && entry.end >= end)
    if (active.length < 2) continue
    const operationsInSegment = active.map(({ operation }) => ({
      index: operation.index,
      kind: operation.kind,
      name: operation.name,
      ...(operation.tool !== undefined && { tool: operation.tool }),
      offsetMs: operation.offsetMs,
      durationMs: operation.durationMs,
    }))
    const previous = overlaps[overlaps.length - 1]
    if (previous && previous.endMs === start && JSON.stringify(previous.operations) === JSON.stringify(operationsInSegment)) {
      previous.endMs = end
      previous.durationMs = end - previous.startMs
    } else {
      overlaps.push({
        traceId: trace.traceId, spanId: trace.spanId, startMs: start, endMs: end,
        durationMs: end - start, operations: operationsInSegment,
      })
    }
  }
  return overlaps
}

function buildView(input: unknown, inputOptions?: TraceViewerOptions): TraceView {
  const options = validateOptions(inputOptions)
  const traces = traceList(input)
  const operationsByTrace = new Map<NormalizedTrace, NormalizedOperation[]>()
  const allOperations: NormalizedOperation[] = []
  let order = 0
  for (const trace of traces) {
    const ops: NormalizedOperation[] = []
    trace.operations.forEach((raw, index) => {
      const op = normalizeOperation(raw, trace, index, order)
      order += 1
      ops.push(op)
      allOperations.push(op)
    })
    operationsByTrace.set(trace, ops)
  }
  const timeline = [...allOperations].sort((a, b) =>
    a.offsetMs - b.offsetMs || b.durationMs - a.durationMs || a.order - b.order)
  timeline.forEach((operation, index) => { operation.index = index })
  const spans = buildSpans(traces, operationsByTrace)
  const gaps = traces.flatMap((trace) => computeGaps(trace))
  const overlaps = traces.flatMap((trace) =>
    computeOverlaps(trace, operationsByTrace.get(trace) ?? []))
  const limit = options.slowest ?? DEFAULT_SLOWEST
  const sortedByDuration = [...timeline].sort((a, b) =>
    b.durationMs - a.durationMs || a.offsetMs - b.offsetMs || a.order - b.order)
  const slowest = (limit === 0 ? sortedByDuration : sortedByDuration.slice(0, limit)).map((operation, index) => ({ ...operation, rank: index + 1 }))
  const nodeBySpan = new Map<string, SpanNode>()
  const collect = (nodes: SpanNode[]) => {
    for (const node of nodes) {
      nodeBySpan.set(node.spanId, node)
      collect(node.children)
    }
  }
  collect(spans)
  const topLevel = spans
  const totalTraceDurationMs = traces.reduce((sum, trace) => sum + trace.durationMs, 0)
  const rootDurationMs = (topLevel.length ? topLevel : spans).reduce((sum, node) => sum + node.durationMs, 0)
  const maxDurationMs = traces.reduce((max, trace) => Math.max(max, trace.durationMs), 0)
  const usage = aggregateUsage(traces)
  const modelCalls = traces.reduce((sum, trace) => sum + trace.modelCalls, 0)
  const toolCalls = allOperations.filter((operation) => operation.kind === 'tool').length
  const failedOps = allOperations.filter((operation) => operation.status === 'failed').length
  const cancelledOps = allOperations.filter((operation) => operation.status === 'cancelled').length
  const totals: TraceTotals = {
    traces: traces.length,
    spans: traces.length,
    operations: allOperations.length,
    modelCalls,
    toolCalls,
    succeeded: allOperations.filter((operation) => operation.status === 'succeeded').length,
    failed: failedOps,
    cancelled: cancelledOps,
    errors: failedOps + cancelledOps,
    failedTraces: traces.filter((trace) => trace.status === 'failed').length,
    cancelledTraces: traces.filter((trace) => trace.status === 'cancelled').length,
    succeededTraces: traces.filter((trace) => trace.status === 'succeeded').length,
    tokens: usage?.totalTokens ?? 0,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    cacheReadTokens: usage?.cacheReadTokens ?? null,
    usage,
    missingUsage: traces.filter((trace) => trace.usage === null && trace.modelCalls > 0).length,
    durationMs: rootDurationMs,
    totalTraceDurationMs,
    maxDurationMs,
    modelDurationMs: allOperations.filter((operation) => operation.kind === 'model')
      .reduce((sum, operation) => sum + operation.durationMs, 0),
    toolDurationMs: allOperations.filter((operation) => operation.kind === 'tool')
      .reduce((sum, operation) => sum + operation.durationMs, 0),
  }
  const summary: TraceSummary = {
    traces: totals.traces, spans: totals.spans, totals,
    modelCalls: totals.modelCalls, toolCalls: totals.toolCalls, operations: totals.operations,
    errors: totals.errors, tokens: totals.tokens, durationMs: totals.durationMs,
    slowest: slowest as NormalizedOperation[], slowestOperations: slowest as NormalizedOperation[],
    gaps, overlaps,
  }
  const maxOperations = options.maxOperations ?? DEFAULT_MAX_OPERATIONS
  return {
    traces, spans, operations: timeline, timeline,
    slowest: slowest as NormalizedOperation[], slowestOperations: slowest as NormalizedOperation[],
    gaps, overlaps, totals, summary,
    truncated: timeline.length > maxOperations,
    maxOperations,
  } as TraceView
}

function aggregateUsage(traces: readonly NormalizedTrace[]): SafeUsage | null {
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens: number | null = 0
  let any = false
  for (const trace of traces) {
    if (!trace.usage) continue
    any = true
    inputTokens += trace.usage.inputTokens
    outputTokens += trace.usage.outputTokens
    if (trace.usage.cacheReadTokens === null) cacheReadTokens = null
    else if (cacheReadTokens !== null) cacheReadTokens += trace.usage.cacheReadTokens
  }
  if (!any) return null
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cacheReadTokens }
}

// ---------------------------------------------------------------------------
// Time travel: traceAt / replay
// ---------------------------------------------------------------------------

interface TraceOperationState {
  index: number
  kind: 'model' | 'tool'
  name: string
  tool?: string
  offsetMs: number
  durationMs: number
  endMs: number
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  outcome: RunStatus
  started: boolean
  finished: boolean
  progress: number
}

interface TraceState {
  traceId: string
  spanId: string
  at: number
  status: RunStatus | 'running'
  traceStatus: RunStatus
  complete: boolean
  progress: number
  elapsedMs: number
  remainingMs: number
  operations: TraceOperationState[]
  completed: number
  running: number
  pending: number
  failed: number
  cancelled: number
  current: TraceOperationState | null
  currentOperation: TraceOperationState | null
  currentIndex: number | null
  tokens: number
}

function stateAt(trace: NormalizedTrace, atMs: number): TraceState {
  const at = finiteNonNegative(atMs, 'Invalid trace time')
  const operations: TraceOperationState[] = trace.operations.map((raw, index) => {
    const endMs = raw.offsetMs + raw.durationMs
    const started = at >= raw.offsetMs
    const finished = raw.durationMs === 0 ? at >= raw.offsetMs : at >= endMs
    let status: TraceOperationState['status']
    if (!started) status = 'pending'
    else if (!finished) status = 'running'
    else if (raw.status === 'succeeded') status = 'completed'
    else status = raw.status
    const progress = raw.durationMs === 0
      ? (finished ? 1 : 0)
      : Math.min(1, Math.max(0, (at - raw.offsetMs) / raw.durationMs))
    return {
      index, kind: raw.kind, name: raw.kind === 'model' ? 'model' : raw.tool!,
      ...(raw.tool !== undefined && { tool: raw.tool }),
      offsetMs: raw.offsetMs, durationMs: raw.durationMs, endMs,
      status, outcome: raw.status, started, finished,
      progress: Math.round(progress * 1e6) / 1e6,
    }
  })
  const runningOps = operations.filter((operation) => operation.status === 'running')
  const current = runningOps.length
    ? runningOps.reduce((latest, operation) =>
        operation.offsetMs >= latest.offsetMs ? operation : latest)
    : null
  const complete = at >= trace.durationMs
  const elapsed = Math.min(at, trace.durationMs)
  return {
    traceId: trace.traceId,
    spanId: trace.spanId,
    at,
    status: complete ? trace.status : 'running',
    traceStatus: trace.status,
    complete,
    progress: trace.durationMs === 0 ? 1 : Math.round(Math.min(1, Math.max(0, at / trace.durationMs)) * 1e6) / 1e6,
    elapsedMs: elapsed,
    remainingMs: Math.max(0, trace.durationMs - at),
    operations,
    completed: operations.filter((operation) => operation.status === 'completed').length,
    running: runningOps.length,
    pending: operations.filter((operation) => operation.status === 'pending').length,
    failed: operations.filter((operation) => operation.status === 'failed').length,
    cancelled: operations.filter((operation) => operation.status === 'cancelled').length,
    current: current as TraceOperationState | null,
    currentOperation: current as TraceOperationState | null,
    currentIndex: current ? current.index : null,
    tokens: 0,
  }
}

/** Reconstruct a trace's operation state at a point in time (trace-based time travel). */
export function traceAt(trace: unknown, atMs: number): TraceState {
  return stateAt(normalizeTrace(trace), atMs)
}

interface ReplayTrace {
  traceId: string
  durationMs: number
  at(atMs: number): TraceState
  timeline(options?: { stepMs?: number } | number): TraceState[]
}

function buildReplay(trace: NormalizedTrace): ReplayTrace {
  return {
    traceId: trace.traceId,
    durationMs: trace.durationMs,
    at: (atMs: number) => stateAt(trace, atMs),
    timeline(options?: { stepMs?: number } | number) {
      const stepMs = typeof options === 'number' ? options : options?.stepMs
      if (stepMs !== undefined) {
        finiteNonNegative(stepMs, 'Invalid replay step')
        if (stepMs === 0) invalid('Invalid replay step')
      }
      const times = new Set<number>([0, trace.durationMs])
      for (const operation of trace.operations) {
        if (operation.offsetMs <= trace.durationMs) times.add(operation.offsetMs)
        const end = operation.offsetMs + operation.durationMs
        if (end <= trace.durationMs) times.add(end)
      }
      if (stepMs !== undefined) {
        for (let at = 0; at <= trace.durationMs; at += stepMs) times.add(at)
      }
      return [...times].sort((a, b) => a - b).map((at) => stateAt(trace, at))
    },
  }
}

/** Trace-based replay helper: `at(ms)` states and a deterministic state timeline. */
export function createReplayTrace(trace: unknown): ReplayTrace {
  return buildReplay(normalizeTrace(trace))
}

export function replayTrace(trace: unknown, atMs?: number): ReplayTrace | TraceState {
  if (atMs !== undefined) return traceAt(trace, atMs)
  return createReplayTrace(trace)
}

export function replayTimeline(trace: unknown, options?: { stepMs?: number } | number): TraceState[] {
  return createReplayTrace(trace).timeline(options)
}

// ---------------------------------------------------------------------------
// compareTraces / diffTraces
// ---------------------------------------------------------------------------

interface TraceOperationDiff {
  spanKey: string
  role: RunTrace['role']
  specialist?: string
  kind: 'model' | 'tool'
  name: string
  tool?: string
  status: 'added' | 'removed' | 'changed' | 'unchanged'
  baseline?: { status: RunStatus; offsetMs: number; durationMs: number }
  current?: { status: RunStatus; offsetMs: number; durationMs: number }
  durationDeltaMs?: number
  offsetDeltaMs?: number
  statusChange?: { from: RunStatus; to: RunStatus }
  regression: boolean
  improvement: boolean
  regressed: boolean
  improved: boolean
  reasons: string[]
}

interface TraceSpanDiff {
  key: string
  role: RunTrace['role']
  specialist?: string
  status: 'added' | 'removed' | 'changed' | 'unchanged'
  baseline?: { traceId: string; spanId: string; status: RunStatus; durationMs: number; modelCalls: number; tokens: number }
  current?: { traceId: string; spanId: string; status: RunStatus; durationMs: number; modelCalls: number; tokens: number }
  durationDeltaMs?: number
  regression: boolean
  improvement: boolean
  regressed: boolean
  improved: boolean
  reasons: string[]
  operations: TraceOperationDiff[]
}

interface TraceComparison {
  status: 'improved' | 'regressed' | 'unchanged'
  ok: boolean
  hasRegression: boolean
  added: number
  removed: number
  changed: number
  unchanged: number
  regressions: number
  improvements: number
  operations: TraceOperationDiff[]
  traces: TraceSpanDiff[]
  spans: TraceSpanDiff[]
  regressedOperations: TraceOperationDiff[]
  improvedOperations: TraceOperationDiff[]
  durationDeltaMs: number
  tokensDelta: number
  errorsDelta: number
  summary: {
    status: 'improved' | 'regressed' | 'unchanged'
    ok: boolean
    baseline: TraceSummary
    current: TraceSummary
    added: number
    removed: number
    changed: number
    unchanged: number
    regressions: number
    improvements: number
    durationDeltaMs: number
    tokensDelta: number
    errorsDelta: number
    baselineDurationMs: number
    currentDurationMs: number
    baselineTokens: number
    currentTokens: number
    baselineErrors: number
    currentErrors: number
  }
}

interface CompareTracesOptions {
  /** Duration increase must exceed this many ms to count as a regression. Default 0. */
  minDurationDeltaMs?: number
  durationDeltaMs?: number
  durationToleranceMs?: number
}

const STATUS_SEVERITY: Record<RunStatus, number> = { succeeded: 2, cancelled: 1, failed: 0 }

function compareOptions(options: unknown): CompareTracesOptions {
  if (options === undefined) return {}
  if (!isPlainRecord(options)) invalid('Invalid compare options')
  const result: CompareTracesOptions = {}
  for (const key of ['minDurationDeltaMs', 'durationDeltaMs', 'durationToleranceMs'] as const) {
    if (options[key] !== undefined) result.minDurationDeltaMs = finiteNonNegative(options[key], 'Invalid compare options')
  }
  return result
}

function spanKeyOf(trace: NormalizedTrace, occurrence: number): string {
  return trace.role + (trace.specialist ? ':' + trace.specialist : '') + '#' + occurrence
}

function opKeyOf(operation: TraceOp): string {
  return operation.kind === 'model' ? 'model' : 'tool:' + operation.tool
}

function matchOperations(baseline: readonly TraceOp[], current: readonly TraceOp[]): {
  pairs: { baselineIndex: number; currentIndex: number }[]
  removed: number[]
  added: number[]
} {
  const pairs: { baselineIndex: number; currentIndex: number }[] = []
  const usedBaseline = new Set<number>()
  const added: number[] = []
  let cursor = 0
  for (let currentIndex = 0; currentIndex < current.length; currentIndex += 1) {
    const key = opKeyOf(current[currentIndex])
    let found = -1
    for (let baselineIndex = cursor; baselineIndex < baseline.length; baselineIndex += 1) {
      if (!usedBaseline.has(baselineIndex) && opKeyOf(baseline[baselineIndex]) === key) {
        found = baselineIndex
        break
      }
    }
    if (found >= 0) {
      usedBaseline.add(found)
      pairs.push({ baselineIndex: found, currentIndex })
      cursor = Math.max(cursor, found + 1)
    } else added.push(currentIndex)
  }
  const removed: number[] = []
  for (let index = 0; index < baseline.length; index += 1)
    if (!usedBaseline.has(index)) removed.push(index)
  return { pairs, removed, added }
}

function diffSpanOperations(
  baselineOps: readonly TraceOp[],
  currentOps: readonly TraceOp[],
  context: { spanKey: string; role: RunTrace['role']; specialist?: string; tolerance: number },
): TraceOperationDiff[] {
  const diff: TraceOperationDiff[] = []
  const { pairs, removed, added } = matchOperations(baselineOps, currentOps)
  const makeBase = (operation: TraceOp, spanKey: string, role: RunTrace['role'], specialist?: string) => ({
    spanKey, role, ...(specialist !== undefined && { specialist }),
    kind: operation.kind, name: operation.kind === 'model' ? 'model' : operation.tool!,
    ...(operation.tool !== undefined && { tool: operation.tool }),
  })
  for (const { baselineIndex, currentIndex } of pairs) {
    const before = baselineOps[baselineIndex]
    const after = currentOps[currentIndex]
    const durationDeltaMs = after.durationMs - before.durationMs
    const offsetDeltaMs = after.offsetMs - before.offsetMs
    const reasons: string[] = []
    let regression = false
    let improvement = false
    const statusChange = before.status !== after.status
      ? { from: before.status, to: after.status }
      : undefined
    if (statusChange) {
      reasons.push('status')
      if (STATUS_SEVERITY[after.status] < STATUS_SEVERITY[before.status]) regression = true
      else if (STATUS_SEVERITY[after.status] > STATUS_SEVERITY[before.status]) improvement = true
    }
    if (durationDeltaMs > context.tolerance + 1e-9) {
      reasons.push('duration')
      regression = true
    } else if (durationDeltaMs < -context.tolerance - 1e-9) {
      reasons.push('duration')
      improvement = true
    }
    const changed = reasons.length > 0
    diff.push({
      ...makeBase(before, context.spanKey, context.role, context.specialist),
      status: changed ? 'changed' : 'unchanged',
      baseline: { status: before.status, offsetMs: before.offsetMs, durationMs: before.durationMs },
      current: { status: after.status, offsetMs: after.offsetMs, durationMs: after.durationMs },
      durationDeltaMs,
      offsetDeltaMs,
      ...(statusChange !== undefined && { statusChange }),
      regression,
      improvement,
      regressed: regression,
      improved: improvement,
      reasons,
    })
  }
  for (const index of removed) {
    const operation = baselineOps[index]
    diff.push({
      ...makeBase(operation, context.spanKey, context.role, context.specialist),
      status: 'removed',
      baseline: { status: operation.status, offsetMs: operation.offsetMs, durationMs: operation.durationMs },
      regression: false,
      improvement: false,
      regressed: false,
      improved: false,
      reasons: ['removed'],
    })
  }
  for (const index of added) {
    const operation = currentOps[index]
    diff.push({
      ...makeBase(operation, context.spanKey, context.role, context.specialist),
      status: 'added',
      current: { status: operation.status, offsetMs: operation.offsetMs, durationMs: operation.durationMs },
      regression: false,
      improvement: false,
      regressed: false,
      improved: false,
      reasons: ['added'],
    })
  }
  return diff
}

function compareTraceSets(baselineInput: unknown, currentInput: unknown, options?: CompareTracesOptions): TraceComparison {
  const settings = compareOptions(options)
  const tolerance = settings.minDurationDeltaMs ?? 0
  const baselineTraces = traceList(baselineInput)
  const currentTraces = traceList(currentInput)
  const baselineView = buildView({ traces: baselineTraces as unknown[] })
  const currentView = buildView({ traces: currentTraces as unknown[] })
  const keyed = (traces: NormalizedTrace[]) => {
    const occurrences = new Map<string, number>()
    return traces.map((trace) => {
      const base = trace.role + (trace.specialist ? ':' + trace.specialist : '')
      const occurrence = occurrences.get(base) ?? 0
      occurrences.set(base, occurrence + 1)
      return { key: spanKeyOf(trace, occurrence), trace }
    })
  }
  const baseKeyed = keyed(baselineTraces)
  const currentKeyed = keyed(currentTraces)
  const baseMap = new Map(baseKeyed.map((entry) => [entry.key, entry.trace]))
  const currentMap = new Map(currentKeyed.map((entry) => [entry.key, entry.trace]))
  const traces: TraceSpanDiff[] = []
  const allOperations: TraceOperationDiff[] = []
  const makeSpan = (key: string, trace: NormalizedTrace) => ({
    key, role: trace.role, ...(trace.specialist !== undefined && { specialist: trace.specialist }),
  })
  const metaOf = (trace: NormalizedTrace) => ({
    traceId: trace.traceId, spanId: trace.spanId, status: trace.status,
    durationMs: trace.durationMs, modelCalls: trace.modelCalls,
    tokens: trace.usage?.totalTokens ?? 0,
  })
  for (const { key, trace: currentTrace } of currentKeyed) {
    const baselineTrace = baseMap.get(key)
    if (!baselineTrace) {
      const ops = currentTrace.operations.map((operation) => ({
        spanKey: key, role: currentTrace.role,
        ...(currentTrace.specialist !== undefined && { specialist: currentTrace.specialist }),
        kind: operation.kind, name: operation.kind === 'model' ? 'model' : operation.tool!,
        ...(operation.tool !== undefined && { tool: operation.tool }),
        status: 'added' as const,
        current: { status: operation.status, offsetMs: operation.offsetMs, durationMs: operation.durationMs },
        regression: false, improvement: false, regressed: false, improved: false,
        reasons: ['added'],
      }))
      allOperations.push(...ops)
      traces.push({
        ...makeSpan(key, currentTrace),
        status: 'added',
        current: metaOf(currentTrace),
        regression: false, improvement: false, regressed: false, improved: false, reasons: ['added'], operations: ops,
      })
      continue
    }
    const reasons: string[] = []
    let regression = false
    let improvement = false
    if (currentTrace.status !== baselineTrace.status) {
      reasons.push('status')
      if (STATUS_SEVERITY[currentTrace.status] < STATUS_SEVERITY[baselineTrace.status]) regression = true
      else if (STATUS_SEVERITY[currentTrace.status] > STATUS_SEVERITY[baselineTrace.status]) improvement = true
    }
    const durationDeltaMs = currentTrace.durationMs - baselineTrace.durationMs
    if (durationDeltaMs > tolerance + 1e-9) {
      reasons.push('duration')
      regression = true
    } else if (durationDeltaMs < -tolerance - 1e-9) {
      reasons.push('duration')
      improvement = true
    }
    const operations = diffSpanOperations(baselineTrace.operations, currentTrace.operations, {
      spanKey: key, role: currentTrace.role,
      ...(currentTrace.specialist !== undefined && { specialist: currentTrace.specialist }),
      tolerance,
    })
    allOperations.push(...operations)
    for (const operation of operations) {
      if (operation.regression) regression = true
      if (operation.improvement) improvement = true
    }
    const opChanged = operations.some((operation) => operation.status !== 'unchanged')
    traces.push({
      ...makeSpan(key, currentTrace),
      status: reasons.length || opChanged ? 'changed' : 'unchanged',
      baseline: metaOf(baselineTrace),
      current: metaOf(currentTrace),
      durationDeltaMs,
      regression,
      improvement,
      regressed: regression,
      improved: improvement,
      reasons,
      operations,
    })
  }
  for (const { key, trace: baselineTrace } of baseKeyed) {
    if (currentMap.has(key)) continue
    const ops = baselineTrace.operations.map((operation) => ({
      spanKey: key, role: baselineTrace.role,
      ...(baselineTrace.specialist !== undefined && { specialist: baselineTrace.specialist }),
      kind: operation.kind, name: operation.kind === 'model' ? 'model' : operation.tool!,
      ...(operation.tool !== undefined && { tool: operation.tool }),
      status: 'removed' as const,
      baseline: { status: operation.status, offsetMs: operation.offsetMs, durationMs: operation.durationMs },
      regression: false, improvement: false, regressed: false, improved: false,
      reasons: ['removed'],
    }))
    allOperations.push(...ops)
    traces.push({
      ...makeSpan(key, baselineTrace),
      status: 'removed',
      baseline: metaOf(baselineTrace),
      regression: false, improvement: false, regressed: false, improved: false, reasons: ['removed'], operations: ops,
    })
  }
  // Deterministic flat operation order: added/removed first, then changed/unchanged, by span then name/index.
  const spanOrder = new Map(traces.map((entry, index) => [entry.key, index]))
  allOperations.sort((a, b) =>
    (spanOrder.get(a.spanKey) ?? 0) - (spanOrder.get(b.spanKey) ?? 0) ||
    a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  const regressedOperations = allOperations.filter((operation) => operation.regression)
  const improvedOperations = allOperations.filter((operation) => operation.improvement)
  const regressions = regressedOperations.length +
    traces.filter((entry) => entry.regression && !entry.operations.some((operation) => operation.regression)).length
  const improvements = improvedOperations.length +
    traces.filter((entry) => entry.improvement && !entry.operations.some((operation) => operation.improvement)).length
  const added = allOperations.filter((operation) => operation.status === 'added').length
  const removed = allOperations.filter((operation) => operation.status === 'removed').length
  const changed = allOperations.filter((operation) => operation.status === 'changed').length
  const unchanged = allOperations.filter((operation) => operation.status === 'unchanged').length
  const durationDeltaMs = currentView.totals.durationMs - baselineView.totals.durationMs
  const tokensDelta = currentView.totals.tokens - baselineView.totals.tokens
  const errorsDelta = currentView.totals.errors - baselineView.totals.errors
  const hasRegression = regressions > 0
  const status: TraceComparison['status'] = hasRegression
    ? 'regressed'
    : improvements > 0 ? 'improved' : 'unchanged'
  const summary: TraceComparison['summary'] = {
    status, ok: !hasRegression,
    baseline: baselineView.summary, current: currentView.summary,
    added, removed, changed, unchanged, regressions, improvements,
    durationDeltaMs, tokensDelta, errorsDelta,
    baselineDurationMs: baselineView.totals.durationMs,
    currentDurationMs: currentView.totals.durationMs,
    baselineTokens: baselineView.totals.tokens,
    currentTokens: currentView.totals.tokens,
    baselineErrors: baselineView.totals.errors,
    currentErrors: currentView.totals.errors,
  }
  return {
    status, ok: !hasRegression, hasRegression,
    added, removed, changed, unchanged, regressions, improvements,
    operations: allOperations, traces, spans: traces,
    regressedOperations, improvedOperations,
    durationDeltaMs, tokensDelta, errorsDelta,
    summary,
  }
}

/** Compare a baseline trace (or traces) with a current trace (or traces). */
export function compareTraces(baseline: unknown, current: unknown, options?: CompareTracesOptions): TraceComparison {
  return compareTraceSets(baseline, current, options)
}

export const diffTraces = compareTraces

// ---------------------------------------------------------------------------
// Viewer construction & formatting
// ---------------------------------------------------------------------------

function buildViewer(input: unknown, options?: TraceViewerOptions): TraceViewer {
  const initial = buildView(input, options)
  const rawInput = input
  const atFromInput = (atMs: number, traceId?: string): TraceState | TraceState[] => {
    const traces = traceList(rawInput)
    if (traceId !== undefined) {
      const trace = traces.find((entry) => entry.traceId === traceId || entry.spanId === traceId)
      if (!trace) invalid('Unknown trace id')
      return stateAt(trace, atMs)
    }
    if (traces.length === 1) return stateAt(traces[0], atMs)
    return traces.map((trace) => stateAt(trace, atMs))
  }
  const viewer: TraceViewer = {
    ...initial,
    view(next?: TraceViewerOptions): TraceView {
      return next === undefined ? buildView(rawInput, options) : buildView(rawInput, next)
    },
    summarize(): TraceSummary {
      return buildView(rawInput, options).summary
    },
    at: atFromInput,
    traceAt: atFromInput,
    format(format?: 'json' | 'markdown' | 'md' | TraceFormatOptions): string {
      return formatView(this, format)
    },
    toJSON(): Json {
      return safeViewJson(this)
    },
    toMarkdown(): string {
      return formatView(this, { format: 'markdown' })
    },
    render(format?: 'json' | 'markdown' | 'md' | TraceFormatOptions): string {
      return formatView(this, format)
    },
  }
  return viewer
}

/** Create a trace viewer for a trace, an array of traces, or `{ traces }`/`{ events }`. */
export function createTraceViewer(input: unknown, options?: TraceViewerOptions): TraceViewer {
  return buildViewer(input, options)
}

/** Convenience alias of `createTraceViewer`. */
export function viewTrace(input: unknown, options?: TraceViewerOptions): TraceViewer {
  return buildViewer(input, options)
}

/** Aggregate totals/slowest/gaps/overlaps for one or more traces. */
export function summarizeTraces(input: unknown, options?: TraceViewerOptions): TraceSummary & { summary: TraceSummary } {
  const view = buildView(input, options)
  return { ...view.summary, summary: view.summary }
}

function safeOperations(operations: readonly NormalizedOperation[], max: number): NormalizedOperation[] {
  return operations.slice(0, max).map((operation) => ({
    index: operation.index, kind: operation.kind,
    ...(operation.tool !== undefined && { tool: operation.tool }),
    name: operation.name, offsetMs: operation.offsetMs, durationMs: operation.durationMs,
    endMs: operation.endMs, status: operation.status, role: operation.role,
    traceId: operation.traceId, spanId: operation.spanId,
    ...(operation.parentSpanId !== undefined && { parentSpanId: operation.parentSpanId }),
    ...(operation.specialist !== undefined && { specialist: operation.specialist }),
    ...(operation.model !== undefined && { model: operation.model }),
    ...(operation.step !== undefined && { step: operation.step }),
    ...(operation.usage !== undefined && { usage: operation.usage }),
    ...(operation.tokens !== undefined && { tokens: operation.tokens }),
    ...(operation.cost !== undefined && { cost: operation.cost }),
    order: operation.order,
  }))
}

function safeTraceSummary(trace: NormalizedTrace): Json {
  return {
    traceId: trace.traceId, spanId: trace.spanId,
    ...(trace.parentSpanId !== undefined && { parentSpanId: trace.parentSpanId }),
    role: trace.role, ...(trace.specialist !== undefined && { specialist: trace.specialist }),
    status: trace.status, durationMs: trace.durationMs, modelCalls: trace.modelCalls,
    usage: trace.usage,
    ...(trace.model !== undefined && { model: trace.model }),
    ...(trace.step !== undefined && { step: trace.step }),
    operations: trace.operations.length,
  }
}

function safeViewJson(view: TraceView): Json {
  const max = view.maxOperations
  const timeline = safeOperations(view.timeline, max)
  const truncated = view.timeline.length > max
  return {
    traces: view.traces.map(safeTraceSummary),
    spans: view.spans,
    operations: timeline,
    timeline,
    totals: view.totals,
    slowest: view.slowest.map((operation) => ({
      ...safeOperations([operation], 1)[0],
      rank: (operation as NormalizedOperation & { rank?: number }).rank ?? 1,
    })),
    slowestOperations: view.slowest.map((operation) => safeOperations([operation], 1)[0]),
    gaps: view.gaps,
    overlaps: view.overlaps,
    truncated,
    maxOperations: max,
  }
}

function formatView(view: TraceView, input?: 'json' | 'markdown' | 'md' | TraceFormatOptions): string {
  let options: TraceFormatOptions
  if (input === undefined) options = {}
  else if (typeof input === 'string') options = { format: input }
  else if (isPlainRecord(input)) options = input as TraceFormatOptions
  else return invalid('Invalid trace format options')
  const max = options.maxOperations ?? view.maxOperations
  if (!Number.isSafeInteger(max) || max < 1 || max > MAX_OPERATIONS_PER_TRACE) invalid('Invalid trace format options')
  const format = options.format ?? 'json'
  if (format === 'json') {
    const json = safeViewJson({ ...view, maxOperations: max } as TraceView)
    return JSON.stringify(json, null, options.pretty === false ? 0 : 2) + '\n'
  }
  if (format !== 'markdown' && format !== 'md') return invalid('Invalid trace format')
  const totals = view.totals
  const lines: string[] = []
  lines.push('# Trace timeline')
  lines.push('')
  lines.push(`- **traces**: ${totals.traces} (succeeded ${totals.succeededTraces}, failed ${totals.failedTraces}, cancelled ${totals.cancelledTraces})`)
  lines.push(`- **operations**: ${totals.operations} (model ${totals.modelCalls} calls, tool ${totals.toolCalls} calls, errors ${totals.errors})`)
  lines.push(`- **duration**: ${Math.round(totals.durationMs * 1000) / 1000} ms`)
  lines.push(`- **tokens**: ${totals.tokens}${totals.missingUsage ? ` (missing usage for ${totals.missingUsage} trace(s))` : ''}`)
  lines.push('')
  if (view.traces.length) {
    lines.push('## Spans')
    lines.push('')
    lines.push('| Trace | Span | Role | Specialist | Status | Duration | Model calls | Tokens |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const trace of view.traces) {
      lines.push('| ' + [
        markdownCell(trace.traceId), markdownCell(trace.spanId), trace.role,
        trace.specialist ? markdownCell(trace.specialist) : '',
        trace.status, String(Math.round(trace.durationMs * 1000) / 1000),
        String(trace.modelCalls), String(trace.usage?.totalTokens ?? 'n/a'),
      ].join(' | ') + ' |')
    }
    lines.push('')
  }
  lines.push('## Timeline')
  lines.push('')
  const shown = view.timeline.slice(0, max)
  const truncated = view.timeline.length > max
  lines.push('| # | Offset | Duration | Kind | Name | Trace | Span | Status | Tokens |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const operation of shown) {
    lines.push('| ' + [
      String(operation.index + 1), String(Math.round(operation.offsetMs * 1000) / 1000),
      String(Math.round(operation.durationMs * 1000) / 1000), operation.kind,
      markdownCell(operation.name), markdownCell(operation.traceId), markdownCell(operation.spanId),
      operation.status, operation.tokens === undefined ? '' : String(operation.tokens),
    ].join(' | ') + ' |')
  }
  if (truncated) lines.push('', `_Timeline truncated: showing ${max} of ${view.timeline.length} operations._`)
  if (view.slowest.length) {
    lines.push('')
    lines.push('## Slowest operations')
    lines.push('')
    for (const operation of view.slowest) {
      lines.push(`- ${Math.round(operation.durationMs * 1000) / 1000} ms — ${operation.kind} ${markdownCell(operation.name)} (${operation.status}, offset ${Math.round(operation.offsetMs * 1000) / 1000} ms)`)
    }
  }
  if (view.gaps.length) {
    lines.push('')
    lines.push('## Gaps')
    lines.push('')
    for (const gap of view.gaps) {
      lines.push(`- ${markdownCell(gap.traceId)}: ${Math.round(gap.startMs * 1000) / 1000}–${Math.round(gap.endMs * 1000) / 1000} ms (${Math.round(gap.durationMs * 1000) / 1000} ms)`)
    }
  }
  if (view.overlaps.length) {
    lines.push('')
    lines.push('## Overlaps')
    lines.push('')
    for (const overlap of view.overlaps) {
      lines.push(`- ${markdownCell(overlap.traceId)}: ${Math.round(overlap.startMs * 1000) / 1000}–${Math.round(overlap.endMs * 1000) / 1000} ms (${overlap.operations.map((operation) => markdownCell(operation.name)).join(', ')})`)
    }
  }
  return lines.join('\n') + '\n'
}

function markdownCell(value: string): string {
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

/** Render a trace/timeline/traces/viewer as JSON or Markdown (safe, bounded). */
export function renderTraceTimeline(input: unknown, format?: 'json' | 'markdown' | 'md' | TraceFormatOptions): string {
  const view = isViewerLike(input) ? input : buildView(input)
  return formatView(view, format)
}

export const formatTrace = renderTraceTimeline

function isViewerLike(value: unknown): value is TraceView {
  return isPlainRecord(value) && Array.isArray(value.traces) && Array.isArray(value.timeline) &&
    isPlainRecord(value.totals)
}

// ---------------------------------------------------------------------------
// Intentional trace export (safe structural OTel spans)
// ---------------------------------------------------------------------------

interface SafeOtelSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: 'model' | 'tool' | 'span'
  startOffsetMs: number
  durationMs: number
  status: RunStatus
  attributes: Record<string, string | number | boolean>
}

interface OtelSpanOptions {
  /** Include host attribution labels (model/step) as attributes. Default true. */
  includeModel?: boolean
  /** Attach estimated model cost when `pricing` + `model` are supplied. */
  pricing?: Record<string, unknown>
}

function operationsModel(operations: readonly TraceOp[]): string | undefined {
  for (const operation of operations) {
    const model = (operation as TraceOp & { model?: unknown }).model
    if (typeof model === 'string' && model.trim()) return model
  }
  return undefined
}

function traceToOtelSpansInternal(input: unknown, options?: OtelSpanOptions): SafeOtelSpan[] {
  if (options !== undefined && !isPlainRecord(options)) invalid('Invalid OTel span options')
  const opts = options ?? {}
  const traces = traceList(input)
  const spans: SafeOtelSpan[] = []
  for (const trace of traces) {
    const attrs: Record<string, string | number | boolean> = {
      'dsh.role': trace.role,
      'dsh.status': trace.status,
      'dsh.duration_ms': trace.durationMs,
      'dsh.model_calls': trace.modelCalls,
    }
    if (trace.specialist !== undefined) attrs['dsh.specialist'] = trace.specialist
    if (trace.usage) {
      attrs['dsh.tokens.input'] = trace.usage.inputTokens
      attrs['dsh.tokens.output'] = trace.usage.outputTokens
      attrs['dsh.tokens.total'] = trace.usage.totalTokens
      if (trace.usage.cacheReadTokens !== null) attrs['dsh.tokens.cache_read'] = trace.usage.cacheReadTokens
    } else if (trace.modelCalls > 0) {
      attrs['dsh.usage.missing'] = true
    }
    const inferredModel = trace.model ?? (operationsModel(trace.operations) as string | undefined)
    if (opts.includeModel !== false && inferredModel !== undefined) attrs['dsh.model'] = inferredModel
    if (opts.includeModel !== false && trace.step !== undefined) attrs['dsh.step'] = trace.step
    spans.push({
      traceId: trace.traceId, spanId: trace.spanId,
      ...(trace.parentSpanId !== undefined && { parentSpanId: trace.parentSpanId }),
      name: 'dsh.' + trace.role,
      kind: 'span', startOffsetMs: 0, durationMs: trace.durationMs,
      status: trace.status, attributes: attrs,
    })
    trace.operations.forEach((operation, index) => {
      const operationAttrs: Record<string, string | number | boolean> = {
        'dsh.kind': operation.kind,
        'dsh.status': operation.status,
        'dsh.duration_ms': operation.durationMs,
        'dsh.offset_ms': operation.offsetMs,
      }
      if (operation.tool !== undefined) operationAttrs['dsh.tool'] = operation.tool
      const model = (operation as TraceOp & { model?: unknown }).model
      if (opts.includeModel !== false && typeof model === 'string' && model.trim()) operationAttrs['dsh.model'] = model
      const extraUsage = safeUsage((operation as TraceOp & { usage?: unknown }).usage)
      if (extraUsage) operationAttrs['dsh.tokens.total'] = extraUsage.totalTokens
      spans.push({
        traceId: trace.traceId, spanId: trace.spanId + '.' + index,
        parentSpanId: trace.spanId,
        name: operation.kind === 'model' ? 'dsh.model' : 'dsh.tool.' + operation.tool,
        kind: operation.kind, startOffsetMs: operation.offsetMs, durationMs: operation.durationMs,
        status: operation.status, attributes: operationAttrs,
      })
    })
  }
  return spans
}

/** Safe structural OTel-style spans for traces (no args/outputs/PII). Not an exporter. */
export function traceToOtelSpans(input: unknown, options?: OtelSpanOptions): SafeOtelSpan[] {
  return traceToOtelSpansInternal(input, options)
}

export const toOtelSpans = traceToOtelSpans

// ---------------------------------------------------------------------------
// Cost attribution
// ---------------------------------------------------------------------------

type CostDimension = 'tenant' | 'user' | 'model' | 'tool' | 'step' | 'run' | 'trace' | 'role' | 'specialist'

interface CostRates {
  inputPerMillion: number
  outputPerMillion: number
  cachedInputPerMillion?: number
}

interface ToolCostBreakdown {
  tool: string
  calls: number
  cost: number | null
  knownCost: number
}

interface CostEntry {
  traceId?: string
  runId?: string
  spanId?: string
  parentSpanId?: string
  tenant?: string
  user?: string
  step?: string
  model?: string
  role?: string
  specialist?: string
  status?: string
  usage: SafeUsage | null
  modelCalls: number
  toolCalls: number
  durationMs: number
  modelCost: number | null
  toolCost: number | null
  cost: number | null
  knownCost: number
  toolBreakdown: ToolCostBreakdown[]
  currency: string
  available: boolean
  unpriced: string[]
}

interface CostBucket {
  key: string
  cost: number | null
  total: number | null
  knownCost: number
  available: boolean
  modelCost: number | null
  toolCost: number | null
  knownModelCost: number
  knownToolCost: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number | null
  modelCalls: number
  toolCalls: number
  entries: number
  unpriced: number
}

interface CostUnpricedCounts {
  entries: number
  missingUsage: number
  missingPricing: number
  missingToolCost: number
  invalidUsage: number
  invalidToolCost: number
}

interface CostAttribution {
  currency: string
  available: boolean
  total: number | null
  cost: number | null
  knownTotal: number
  rounding?: number
  entries: CostEntry[]
  traces: number
  records: number
  modelCalls: number
  toolCalls: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number | null
  unpriced: CostUnpricedCounts
  byTenant: Record<string, CostBucket>
  byUser: Record<string, CostBucket>
  byModel: Record<string, CostBucket>
  byTool: Record<string, CostBucket>
  byStep: Record<string, CostBucket>
  byRun: Record<string, CostBucket>
  byTrace: Record<string, CostBucket>
  byRole: Record<string, CostBucket>
  bySpecialist: Record<string, CostBucket>
}

type ToolCostFn = (context: { tool: string; calls: number; durationMs: number; trace?: unknown; entry?: unknown }) => MaybePromise<number | null | undefined>
type ToolCosts = Record<string, number | ToolCostFn>

interface CostContextValue {
  tenant?: string
  user?: string
  step?: string
  model?: string
  runId?: string
  role?: string
  specialist?: string
}

interface AttributeCostInput {
  trace?: unknown
  traces?: unknown[]
  usageEvents?: unknown[]
  events?: unknown[]
  records?: unknown[]
  pricing?: unknown
  modelPricing?: unknown
  rates?: unknown
  toolCosts?: ToolCosts
  currency?: string
  rounding?: number | { decimals?: number }
  model?: string
  defaultModel?: string
  tenant?: string
  user?: string
  step?: string
  runId?: string
  context?: Record<string, CostContextValue> | ((entry: { traceId?: string; runId?: string; spanId?: string; index: number }) => CostContextValue | undefined)
  attributes?: Record<string, CostContextValue>
}

interface CostFormatOptions {
  format?: 'json' | 'markdown' | 'md'
  pretty?: boolean
  maxRows?: number
  redact?: (string | RegExp)[]
  secrets?: (string | RegExp)[]
}

interface NormalizedPricing {
  models: Map<string, CostRates>
  default?: CostRates
  toolCosts?: ToolCosts
  currency?: string
}

function validateRates(value: unknown, detail: string): CostRates {
  if (!isPlainRecord(value)) invalid(detail)
  const input = finiteNonNegative(value.inputPerMillion, detail)
  const output = finiteNonNegative(value.outputPerMillion, detail)
  const cached = value.cachedInputPerMillion ?? value.cacheReadPerMillion
  const cachedInputPerMillion = cached === undefined ? undefined : finiteNonNegative(cached, detail)
  return { inputPerMillion: input, outputPerMillion: output, ...(cachedInputPerMillion !== undefined && { cachedInputPerMillion }) }
}

function isRatesLike(value: unknown): boolean {
  return isPlainRecord(value) && (Object.hasOwn(value, 'inputPerMillion') || Object.hasOwn(value, 'outputPerMillion'))
}

function normalizeToolCosts(value: unknown, detail: string): ToolCosts {
  if (!isPlainRecord(value)) invalid(detail)
  const result: ToolCosts = {}
  for (const [tool, spec] of Object.entries(value)) {
    nonBlank(tool, detail)
    if (typeof spec === 'number') {
      finiteNonNegative(spec, detail)
      result[tool] = spec
    } else if (typeof spec === 'function') result[tool] = spec as ToolCostFn
    else invalid(detail)
  }
  return result
}

function normalizePricing(input: AttributeCostInput): NormalizedPricing {
  const detail = 'Invalid pricing'
  const models = new Map<string, CostRates>()
  let defaultRates: CostRates | undefined
  let toolCosts: ToolCosts | undefined
  let currency: string | undefined
  const sources = [input.pricing, input.modelPricing, input.rates].filter((value) => value !== undefined)
  for (const source of sources) {
    if (isRatesLike(source)) {
      const rates = validateRates(source, detail)
      defaultRates = rates
      if (isPlainRecord(source)) {
        if (source.toolCosts !== undefined) toolCosts = normalizeToolCosts(source.toolCosts, detail)
        if (source.currency !== undefined) currency = nonBlank(source.currency, detail)
      }
      continue
    }
    if (!isPlainRecord(source)) invalid(detail)
    for (const [key, value] of Object.entries(source)) {
      if (key === 'toolCosts') {
        toolCosts = normalizeToolCosts(value, detail)
        continue
      }
      if (key === 'currency') {
        currency = nonBlank(value, detail)
        continue
      }
      if (key === 'default' || key === 'defaultRates') {
        defaultRates = validateRates(value, detail)
        continue
      }
      if (key === 'models' || key === 'modelRates') {
        if (!isPlainRecord(value)) invalid(detail)
        for (const [model, rates] of Object.entries(value)) {
          nonBlank(model, detail)
          models.set(model, validateRates(rates, detail))
        }
        continue
      }
      if (key === 'rates') {
        defaultRates = validateRates(value, detail)
        continue
      }
      nonBlank(key, detail)
      models.set(key, validateRates(value, detail))
    }
  }
  if (input.toolCosts !== undefined) toolCosts = normalizeToolCosts(input.toolCosts, detail)
  if (input.currency !== undefined) currency = nonBlank(input.currency, detail)
  return {
    models,
    ...(defaultRates !== undefined && { default: defaultRates }),
    ...(toolCosts !== undefined && { toolCosts }),
    ...(currency !== undefined && { currency }),
  }
}

function normalizeRounding(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0 || value > 12) invalid('Invalid rounding')
    return value
  }
  if (isPlainRecord(value)) {
    if (value.decimals === undefined) return undefined
    if (!Number.isSafeInteger(value.decimals) || (value.decimals as number) < 0 || (value.decimals as number) > 12)
      invalid('Invalid rounding')
    return value.decimals as number
  }
  return invalid('Invalid rounding')
}

/** Cost for one usage at host rates; mirrors `estimateTokenCost` semantics (cache tokens, no fake zero). */
function costForRates(usage: SafeUsage, rates: CostRates): number | null {
  const { inputPerMillion: input, outputPerMillion: output, cachedInputPerMillion: cached } = rates
  const r = usage.cacheReadTokens
  if (cached !== undefined && cached !== input && r == null) return null
  const cacheRead = r ?? 0
  if (cacheRead > usage.inputTokens) return null
  const amount = ((usage.inputTokens - cacheRead) * input + cacheRead * (cached ?? input) + usage.outputTokens * output) / 1_000_000
  return Number.isFinite(amount) ? amount : null
}

function readContext(
  input: AttributeCostInput,
  ids: { traceId?: string; runId?: string; spanId?: string; index: number },
  own: CostContextValue,
): CostContextValue {
  const result: CostContextValue = {}
  const assign = (source: CostContextValue | undefined) => {
    if (!source) return
    for (const key of ['tenant', 'user', 'step', 'model', 'runId', 'role', 'specialist'] as const) {
      if (source[key] !== undefined && typeof source[key] === 'string' && source[key].trim()) result[key] = source[key]
    }
  }
  assign({ tenant: input.tenant, user: input.user, step: input.step, model: input.model ?? input.defaultModel, runId: input.runId })
  const contextMap = input.context ?? input.attributes
  if (typeof contextMap === 'function') {
    try {
      assign(contextMap(ids))
    } catch {
      /* host context lookup failures are treated as unattributed */
    }
  } else if (isPlainRecord(contextMap)) {
    for (const key of [ids.spanId, ids.traceId, ids.runId]) {
      if (key !== undefined && isPlainRecord(contextMap[key])) assign(contextMap[key] as CostContextValue)
    }
  }
  assign(own)
  return result
}

function ownString(record: Json, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

function ownUser(record: Json): { tenant?: string; user?: string } {
  const tenant = ownString(record, 'tenant')
  const user = ownString(record, 'user')
  if (tenant !== undefined || user !== undefined) return { ...(tenant !== undefined && { tenant }), ...(user !== undefined && { user }) }
  const principal = record.principal ?? record.owner ?? record.who
  if (isPlainRecord(principal)) {
    const pTenant = ownString(principal, 'tenant')
    const pUser = ownString(principal, 'user')
    return { ...(pTenant !== undefined && { tenant: pTenant }), ...(pUser !== undefined && { user: pUser }) }
  }
  return {}
}

function toolCallsOf(record: Json): { tool: string; calls: number; durationMs: number }[] {
  const tools = new Map<string, { calls: number; durationMs: number }>()
  const add = (tool: unknown, calls: number, durationMs: number) => {
    if (typeof tool !== 'string' || !tool.trim()) return
    const current = tools.get(tool) ?? { calls: 0, durationMs: 0 }
    current.calls += calls
    current.durationMs += durationMs
    tools.set(tool, current)
  }
  if (Array.isArray(record.operations)) {
    for (const operation of record.operations) {
      if (isPlainRecord(operation) && operation.kind === 'tool') {
        const duration = typeof operation.durationMs === 'number' && Number.isFinite(operation.durationMs) && operation.durationMs >= 0
          ? operation.durationMs : 0
        add(operation.tool ?? operation.name, 1, duration)
      }
    }
  }
  const rawToolCalls = record.toolCalls ?? record.calls
  if (Array.isArray(rawToolCalls)) {
    for (const entry of rawToolCalls) {
      if (typeof entry === 'string') add(entry, 1, 0)
      else if (isPlainRecord(entry)) {
        const duration = typeof entry.durationMs === 'number' && Number.isFinite(entry.durationMs) && entry.durationMs >= 0 ? entry.durationMs : 0
        add(entry.tool ?? entry.name, 1, duration)
      }
    }
  } else if (typeof rawToolCalls === 'number' && Number.isSafeInteger(rawToolCalls) && rawToolCalls >= 0) {
    if (typeof record.tool === 'string') add(record.tool, rawToolCalls, 0)
  } else if (typeof record.tool === 'string') {
    add(record.tool, 1, 0)
  }
  return [...tools.entries()].map(([tool, entry]) => ({ tool, calls: entry.calls, durationMs: entry.durationMs }))
}

function emptyBucket(key: string): CostBucket {
  return {
    key, cost: 0, total: 0, knownCost: 0, available: true,
    modelCost: 0, toolCost: 0, knownModelCost: 0, knownToolCost: 0,
    tokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
    modelCalls: 0, toolCalls: 0, entries: 0, unpriced: 0,
  }
}

function addToBucket(bucket: CostBucket, entry: CostEntry, rounding: number | undefined): void {
  bucket.entries += 1
  bucket.modelCalls += entry.modelCalls
  bucket.toolCalls += entry.toolCalls
  if (entry.usage) {
    bucket.tokens += entry.usage.totalTokens
    bucket.inputTokens += entry.usage.inputTokens
    bucket.outputTokens += entry.usage.outputTokens
    if (entry.usage.cacheReadTokens === null) bucket.cacheReadTokens = null
    else if (bucket.cacheReadTokens !== null) bucket.cacheReadTokens += entry.usage.cacheReadTokens
  }
  bucket.knownCost = addCost(bucket.knownCost, entry.knownCost, rounding)
  if (entry.modelCost !== null) bucket.knownModelCost = addCost(bucket.knownModelCost, entry.modelCost, rounding)
  if (entry.toolCost !== null) bucket.knownToolCost = addCost(bucket.knownToolCost, entry.toolCost, rounding)
  if (!entry.available) {
    bucket.available = false
    bucket.unpriced += 1
    bucket.cost = null
    bucket.total = null
    bucket.modelCost = null
    bucket.toolCost = null
  } else if (bucket.available) {
    bucket.cost = addCost(bucket.cost ?? 0, entry.cost ?? 0, rounding)
    bucket.total = bucket.cost
    bucket.modelCost = addCost(bucket.modelCost ?? 0, entry.modelCost ?? 0, rounding)
    bucket.toolCost = addCost(bucket.toolCost ?? 0, entry.toolCost ?? 0, rounding)
  }
  bucket.knownCost = finishCost(bucket.knownCost, rounding)
  bucket.knownModelCost = finishCost(bucket.knownModelCost, rounding)
  bucket.knownToolCost = finishCost(bucket.knownToolCost, rounding)
  if (bucket.cost !== null) bucket.cost = finishCost(bucket.cost, rounding)
  if (bucket.total !== null) bucket.total = bucket.cost
  if (bucket.modelCost !== null) bucket.modelCost = finishCost(bucket.modelCost, rounding)
  if (bucket.toolCost !== null) bucket.toolCost = finishCost(bucket.toolCost, rounding)
}

function costToolFor(
  toolCosts: ToolCosts | undefined,
  tool: string,
  calls: number,
  durationMs: number,
  trace: unknown,
  entry: unknown,
  rounding: number | undefined,
): { cost: number | null; knownCost: number; reason?: string } {
  if (toolCosts === undefined) return { cost: 0, knownCost: 0 }
  const spec = toolCosts[tool]
  if (spec === undefined) return { cost: null, knownCost: 0, reason: 'missingToolCost' }
  if (typeof spec === 'number') {
    const cost = finishCost(spec * calls, rounding)
    return { cost, knownCost: cost }
  }
  try {
    const value = spec({ tool, calls, durationMs, trace, entry })
    if (value === null || value === undefined) return { cost: null, knownCost: 0, reason: 'missingToolCost' }
    if (value instanceof Promise) return { cost: null, knownCost: 0, reason: 'missingToolCost' }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
      return { cost: null, knownCost: 0, reason: 'invalidToolCost' }
    const cost = finishCost(value, rounding)
    return { cost, knownCost: cost }
  } catch {
    return { cost: null, knownCost: 0, reason: 'invalidToolCost' }
  }
}

function costEntryFor(
  raw: unknown,
  index: number,
  options: {
    pricing: NormalizedPricing
    toolCosts: ToolCosts | undefined
    currency: string
    rounding: number | undefined
    input: AttributeCostInput
    traceLike: boolean
  },
): CostEntry {
  const { pricing, toolCosts, currency, rounding, input } = options
  const record = isPlainRecord(raw) ? raw : {}
  const ids = {
    traceId: ownString(record, 'traceId', 'trace_id'),
    runId: ownString(record, 'runId', 'run_id'),
    spanId: ownString(record, 'spanId', 'span_id'),
    parentSpanId: ownString(record, 'parentSpanId', 'parent_span_id'),
  }
  const ownOperations = Array.isArray(record.operations) ? record.operations : []
  const operationModel = ownOperations
    .map((operation) => isPlainRecord(operation) && typeof operation.model === 'string' && operation.model.trim() ? operation.model : undefined)
    .find((value): value is string => value !== undefined)
  const operationStep = ownOperations
    .map((operation) => isPlainRecord(operation) && typeof operation.step === 'string' && operation.step.trim() ? operation.step : undefined)
    .find((value): value is string => value !== undefined)
  const ownStep = ownString(record, 'step', 'stepName') ?? operationStep
  const ownModel = ownString(record, 'model', 'modelName') ?? operationModel
  const own: CostContextValue = {
    ...ownUser(record),
    ...(ownStep !== undefined && { step: ownStep }),
    ...(ownModel !== undefined && { model: ownModel }),
    ...(ids.runId !== undefined && { runId: ids.runId }),
    ...(ownString(record, 'role') !== undefined && { role: ownString(record, 'role') }),
    ...(ownString(record, 'specialist') !== undefined && { specialist: ownString(record, 'specialist') }),
  }
  const context = readContext(input, { ...ids, index }, own)
  const isTrace = options.traceLike
  // ---- model side ----
  const ownUsage = Object.hasOwn(record, 'usage')
  const rawUsage = record.usage
  const legacyTokens = record.tokens ?? record.totalTokens
  let usage: SafeUsage | null = null
  let usageInvalid = false
  if (ownUsage && rawUsage !== null && rawUsage !== undefined) {
    usage = safeUsage(rawUsage)
    if (!usage) usageInvalid = true
  }
  const modelCallsRaw = record.modelCalls
  const modelOperations = Array.isArray(record.operations)
    ? record.operations.filter((operation) => isPlainRecord(operation) && operation.kind === 'model').length
    : 0
  let modelCalls: number
  if (modelCallsRaw !== undefined) {
    if (typeof modelCallsRaw !== 'number' || !Number.isSafeInteger(modelCallsRaw) || modelCallsRaw < 0) invalid('Invalid cost input')
    modelCalls = modelCallsRaw
  } else if (isTrace) {
    modelCalls = Math.max(modelOperations, ownUsage && rawUsage !== null && rawUsage !== undefined ? 1 : 0,
      context.model !== undefined ? Math.max(1, modelOperations) : 0)
  } else if (ownUsage || context.model !== undefined || legacyTokens !== undefined) {
    modelCalls = 1
  } else modelCalls = 0
  if (usage === null && !usageInvalid && legacyTokens !== undefined && modelCalls > 0) {
    // Only a total token count is insufficient to apply input/output pricing (fail closed).
    usageInvalid = true
  }
  const model = context.model
  let modelCost: number | null = 0
  let modelKnown = 0
  const unpriced: string[] = []
  if (modelCalls > 0) {
    if (usageInvalid) {
      modelCost = null
      unpriced.push('invalidUsage')
    } else if (!usage) {
      modelCost = null
      unpriced.push('missingUsage')
    } else {
      const rates = (model !== undefined ? pricing.models.get(model) : undefined) ?? pricing.default
      if (!rates) {
        modelCost = null
        unpriced.push('missingPricing')
      } else if (model === undefined && pricing.models.size > 0 && !pricing.default) {
        modelCost = null
        unpriced.push('missingPricing')
      } else {
        const computed = costForRates(usage, rates)
        if (computed === null) {
          modelCost = null
          unpriced.push('missingPricing')
        } else {
          modelCost = finishCost(computed, rounding)
          modelKnown = modelCost
        }
      }
    }
  } else if (usage && usageInvalid) {
    modelCost = null
    unpriced.push('invalidUsage')
  }
  // ---- tool side ----
  const toolCalls = toolCallsOf(record)
  let toolCost: number | null = 0
  let toolKnown = 0
  const breakdown: ToolCostBreakdown[] = []
  for (const call of toolCalls) {
    const computed = costToolFor(toolCosts, call.tool, call.calls, call.durationMs, raw, undefined, rounding)
    breakdown.push({ tool: call.tool, calls: call.calls, cost: computed.cost, knownCost: computed.knownCost })
    if (computed.cost === null) {
      toolCost = null
      unpriced.push(computed.reason ?? 'missingToolCost')
    } else if (toolCost !== null) {
      toolKnown += computed.cost
    }
  }
  if (toolCost !== null) toolCost = finishCost(toolKnown, rounding)
  const toolCallCount = toolCalls.reduce((sum, call) => sum + call.calls, 0)
  const available = modelCost !== null && toolCost !== null && unpriced.length === 0
  const knownCost = finishCost(modelKnown + toolKnown, rounding)
  const cost = available ? finishCost(modelKnown + toolKnown, rounding) : null
  const durationMs = typeof record.durationMs === 'number' && Number.isFinite(record.durationMs) && record.durationMs >= 0
    ? record.durationMs : 0
  return {
    ...(ids.traceId !== undefined && { traceId: ids.traceId }),
    ...(context.runId !== undefined && { runId: context.runId }),
    ...(ids.spanId !== undefined && { spanId: ids.spanId }),
    ...(ids.parentSpanId !== undefined && { parentSpanId: ids.parentSpanId }),
    ...(context.tenant !== undefined && { tenant: context.tenant }),
    ...(context.user !== undefined && { user: context.user }),
    ...(context.step !== undefined && { step: context.step }),
    ...(model !== undefined && { model }),
    ...(context.role !== undefined && { role: context.role }),
    ...(context.specialist !== undefined && { specialist: context.specialist }),
    ...(ownString(record, 'status') !== undefined && { status: ownString(record, 'status') }),
    usage, modelCalls, toolCalls: toolCallCount, durationMs,
    modelCost, toolCost, cost, knownCost,
    toolBreakdown: breakdown, currency, available,
    unpriced: [...new Set(unpriced)],
  }
}

function buildCostBuckets(entries: readonly CostEntry[], selector: (entry: CostEntry) => readonly string[], rounding: number | undefined): Record<string, CostBucket> {
  const buckets = new Map<string, CostBucket>()
  for (const entry of entries) {
    for (const key of selector(entry)) {
      if (!buckets.has(key)) buckets.set(key, emptyBucket(key))
      addToBucket(buckets.get(key)!, entry, rounding)
    }
  }
  return Object.fromEntries([...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)))
}

function buildAttribution(input: AttributeCostInput, inputOptions?: AttributeCostInput): CostAttribution {
  const merged: AttributeCostInput = inputOptions === undefined ? input : { ...input, ...inputOptions }
  if (!isPlainRecord(merged)) invalid('Invalid cost attribution input')
  const pricing = normalizePricing(merged)
  const toolCosts = pricing.toolCosts
  const currency = pricing.currency ?? 'USD'
  const rounding = normalizeRounding(merged.rounding)
  if (merged.context !== undefined && typeof merged.context !== 'function' && !isPlainRecord(merged.context))
    invalid('Invalid cost context')
  if (merged.attributes !== undefined && typeof merged.attributes !== 'function' && !isPlainRecord(merged.attributes))
    invalid('Invalid cost context')
  if (merged.trace !== undefined && !isPlainRecord(merged.trace)) invalid('Invalid cost input')
  for (const key of ['traces', 'usageEvents', 'records', 'events'] as const) {
    const list = merged[key]
    if (list === undefined) continue
    if (!Array.isArray(list) || list.some((entry) => !isPlainRecord(entry))) invalid('Invalid cost input')
  }
  // Accept a prebuilt attribution as input for rollups/formatting.
  if (Array.isArray(merged.entries) && merged.pricing === undefined && merged.modelPricing === undefined && merged.rates === undefined) {
    const existing = merged as unknown as CostAttribution
    return existing
  }
  const rawTraces: unknown[] = []
  if (merged.trace !== undefined) rawTraces.push(merged.trace)
  if (Array.isArray(merged.traces)) rawTraces.push(...merged.traces)
  if (Array.isArray(merged.usageEvents)) rawTraces.push(...merged.usageEvents)
  if (Array.isArray(merged.events)) {
    for (const entry of merged.events) {
      if (isPlainRecord(entry) && isPlainRecord(entry.trace)) rawTraces.push(entry.trace)
      else rawTraces.push(entry)
    }
  }
  if (Array.isArray(merged.records)) rawTraces.push(...merged.records)
  if (rawTraces.length === 0 && Array.isArray((merged as { events?: unknown }).events))
    rawTraces.push(...(merged as { events: unknown[] }).events)
  const entries: CostEntry[] = []
  let traceCount = 0
  let recordCount = 0
  rawTraces.forEach((raw, index) => {
    const isTrace = isPlainRecord(raw) &&
      (Array.isArray(raw.operations) || (raw.traceId !== undefined && raw.spanId !== undefined && raw.durationMs !== undefined))
    if (isTrace) traceCount += 1
    else recordCount += 1
    entries.push(costEntryFor(raw, index, { pricing, toolCosts, currency, rounding, input: merged, traceLike: isTrace }))
  })
  const roundingFor = rounding
  const bucketDims: Record<Exclude<CostDimension, 'tool'>, (entry: CostEntry) => readonly string[]> = {
    tenant: (entry) => entry.tenant !== undefined ? [entry.tenant] : [],
    user: (entry) => entry.user !== undefined ? [entry.user] : [],
    model: (entry) => entry.model !== undefined ? [entry.model] : [],
    step: (entry) => entry.step !== undefined ? [entry.step] : [],
    run: (entry) => entry.runId !== undefined ? [entry.runId] : [],
    trace: (entry) => entry.traceId !== undefined ? [entry.traceId] : [],
    role: (entry) => entry.role !== undefined ? [entry.role] : [],
    specialist: (entry) => entry.specialist !== undefined ? [entry.specialist] : [],
  }
  const byDimension = (dimension: Exclude<CostDimension, 'tool' | 'model'>) =>
    buildCostBuckets(entries, bucketDims[dimension], roundingFor)
  // Model buckets carry model pricing only (tool costs live in `byTool` and the total dimensions).
  const modelBuckets = new Map<string, CostBucket>()
  for (const entry of entries) {
    if (entry.modelCalls === 0 && entry.model === undefined) continue
    const key = entry.model ?? 'unmodeled'
    if (!modelBuckets.has(key)) modelBuckets.set(key, emptyBucket(key))
    const bucket = modelBuckets.get(key)!
    bucket.entries += 1
    bucket.modelCalls += entry.modelCalls
    if (entry.usage) {
      bucket.tokens += entry.usage.totalTokens
      bucket.inputTokens += entry.usage.inputTokens
      bucket.outputTokens += entry.usage.outputTokens
      if (entry.usage.cacheReadTokens === null) bucket.cacheReadTokens = null
      else if (bucket.cacheReadTokens !== null) bucket.cacheReadTokens += entry.usage.cacheReadTokens
    }
    bucket.knownCost = addCost(bucket.knownCost, entry.modelCost ?? 0, roundingFor)
    bucket.knownModelCost = addCost(bucket.knownModelCost, entry.modelCost ?? 0, roundingFor)
    if (entry.modelCost === null) {
      bucket.available = false
      bucket.unpriced += 1
      bucket.cost = null
      bucket.total = null
      bucket.modelCost = null
    } else if (bucket.available) {
      bucket.cost = addCost(bucket.cost ?? 0, entry.modelCost, roundingFor)
      bucket.total = bucket.cost
      bucket.modelCost = bucket.cost
    }
  }
  const byModel = Object.fromEntries([...modelBuckets.entries()].sort(([a], [b]) => a.localeCompare(b)))
  // Tool buckets aggregate per-tool breakdowns only (model cost is not a tool cost).
  const toolBuckets = new Map<string, CostBucket>()
  for (const entry of entries) {
    for (const breakdown of entry.toolBreakdown) {
      if (!toolBuckets.has(breakdown.tool)) toolBuckets.set(breakdown.tool, emptyBucket(breakdown.tool))
      const bucket = toolBuckets.get(breakdown.tool)!
      bucket.entries += 1
      bucket.toolCalls += breakdown.calls
      if (entry.usage) {
        bucket.tokens += entry.usage.totalTokens
        bucket.inputTokens += entry.usage.inputTokens
        bucket.outputTokens += entry.usage.outputTokens
        if (entry.usage.cacheReadTokens === null) bucket.cacheReadTokens = null
        else if (bucket.cacheReadTokens !== null) bucket.cacheReadTokens += entry.usage.cacheReadTokens
      }
      bucket.knownCost = addCost(bucket.knownCost, breakdown.knownCost, roundingFor)
      bucket.knownToolCost = addCost(bucket.knownToolCost, breakdown.knownCost, roundingFor)
      if (breakdown.cost === null) {
        bucket.available = false
        bucket.unpriced += 1
        bucket.cost = null
        bucket.total = null
        bucket.toolCost = null
      } else if (bucket.available) {
        bucket.cost = addCost(bucket.cost ?? 0, breakdown.cost, roundingFor)
        bucket.total = bucket.cost
        bucket.toolCost = bucket.cost
      }
      bucket.knownCost = finishCost(bucket.knownCost, roundingFor)
      bucket.knownToolCost = finishCost(bucket.knownToolCost, roundingFor)
    }
  }
  const byTool = Object.fromEntries([...toolBuckets.entries()].sort(([a], [b]) => a.localeCompare(b)))
  const available = entries.every((entry) => entry.available)
  const knownTotal = finishCost(entries.reduce((sum, entry) => addCost(sum, entry.knownCost, roundingFor), 0), roundingFor)
  const total = available ? knownTotal : null
  const unpriced: CostUnpricedCounts = {
    entries: entries.filter((entry) => !entry.available).length,
    missingUsage: entries.filter((entry) => entry.unpriced.includes('missingUsage')).length,
    missingPricing: entries.filter((entry) => entry.unpriced.includes('missingPricing')).length,
    missingToolCost: entries.filter((entry) => entry.unpriced.includes('missingToolCost')).length,
    invalidUsage: entries.filter((entry) => entry.unpriced.includes('invalidUsage')).length,
    invalidToolCost: entries.filter((entry) => entry.unpriced.includes('invalidToolCost')).length,
  }
  const tokens = entries.reduce((sum, entry) => sum + (entry.usage?.totalTokens ?? 0), 0)
  const inputTokens = entries.reduce((sum, entry) => sum + (entry.usage?.inputTokens ?? 0), 0)
  const outputTokens = entries.reduce((sum, entry) => sum + (entry.usage?.outputTokens ?? 0), 0)
  let cacheReadTokens: number | null = 0
  for (const entry of entries) {
    if (!entry.usage) continue
    if (entry.usage.cacheReadTokens === null) cacheReadTokens = null
    else if (cacheReadTokens !== null) cacheReadTokens += entry.usage.cacheReadTokens
  }
  const modelCalls = entries.reduce((sum, entry) => sum + entry.modelCalls, 0)
  const toolCalls = entries.reduce((sum, entry) => sum + entry.toolCalls, 0)
  return {
    currency, available, total, cost: total, knownTotal,
    ...(rounding !== undefined && { rounding }),
    entries, traces: traceCount, records: recordCount,
    modelCalls, toolCalls, tokens, inputTokens, outputTokens, cacheReadTokens,
    unpriced,
    byTenant: byDimension('tenant'), byUser: byDimension('user'), byModel,
    byTool, byStep: byDimension('step'), byRun: byDimension('run'), byTrace: byDimension('trace'),
    byRole: byDimension('role'), bySpecialist: byDimension('specialist'),
  }
}

/**
 * Attribute model (token pricing) and host tool costs to traces/records.
 * Missing pricing, missing usage or missing tool costs yield `null` costs and
 * `available: false` — never a fabricated zero (the known subtotal stays in `knownTotal`).
 */
export function attributeCost(input: unknown, options?: AttributeCostInput): CostAttribution {
  if (Array.isArray(input)) return buildAttribution({ traces: input }, options)
  if (isPlainRecord(input) && !Array.isArray(input.entries) && !('pricing' in input) && !('traces' in input) &&
      !('trace' in input) && !('usageEvents' in input) && !('records' in input) && !('events' in input) &&
      'traceId' in input && 'operations' in input) {
    return buildAttribution({ trace: input }, options)
  }
  return buildAttribution(input as AttributeCostInput, options)
}

interface RollupOptions {
  by?: CostDimension | CostDimension[]
  rounding?: number | { decimals?: number }
}

function emptyGroupBucket(key: string): CostBucket {
  return {
    ...emptyBucket(key),
    cost: 0, total: 0, modelCost: 0, toolCost: 0,
  }
}

function rollupFromEntries(entries: readonly CostEntry[], by: CostDimension | CostDimension[], rounding: number | undefined): Record<string, CostBucket> {
  const dimensions = Array.isArray(by) ? by : [by]
  const buckets = new Map<string, CostBucket>()
  for (const entry of entries) {
    const keysFor = (dimension: CostDimension): string[] => {
      if (dimension === 'tool') return entry.toolBreakdown.map((breakdown) => breakdown.tool)
      if (dimension === 'model') return entry.model !== undefined ? [entry.model] : []
      if (dimension === 'tenant') return entry.tenant !== undefined ? [entry.tenant] : []
      if (dimension === 'user') return entry.user !== undefined ? [entry.user] : []
      if (dimension === 'step') return entry.step !== undefined ? [entry.step] : []
      if (dimension === 'run') return entry.runId !== undefined ? [entry.runId] : []
      if (dimension === 'trace') return entry.traceId !== undefined ? [entry.traceId] : []
      if (dimension === 'role') return entry.role !== undefined ? [entry.role] : []
      return entry.specialist !== undefined ? [entry.specialist] : []
    }
    const keyLists = dimensions.map(keysFor)
    const combine = (index: number, current: string): void => {
      if (index === keyLists.length) {
        if (!buckets.has(current)) buckets.set(current, emptyGroupBucket(current))
        const bucket = buckets.get(current)!
        if (index === keyLists.length) {
          // Special-case: a single tool dimension uses per-tool costs rather than the full entry cost.
        }
        return
      }
      for (const key of keyLists[index]) combine(index + 1, current === '' ? key : current + '|' + key)
    }
    combine(0, '')
  }
  // For single-dimension rollups use entry/tool semantics; multi-dimension only non-tool dimensions
  // are combined (tool costs are reported through the single `tool` dimension).
  const result = new Map<string, CostBucket>()
  for (const entry of entries) {
    if (!Array.isArray(by) && by === 'tool') {
      for (const breakdown of entry.toolBreakdown) {
        if (!result.has(breakdown.tool)) result.set(breakdown.tool, emptyGroupBucket(breakdown.tool))
        const bucket = result.get(breakdown.tool)!
        bucket.entries += 1
        bucket.toolCalls += breakdown.calls
        bucket.knownCost = addCost(bucket.knownCost, breakdown.knownCost, rounding)
        bucket.knownToolCost = addCost(bucket.knownToolCost, breakdown.knownCost, rounding)
        if (breakdown.cost === null) {
          bucket.available = false
          bucket.unpriced += 1
          bucket.cost = null
          bucket.total = null
          bucket.toolCost = null
        } else if (bucket.available) {
          bucket.cost = addCost(bucket.cost ?? 0, breakdown.cost, rounding)
          bucket.total = bucket.cost
          bucket.toolCost = bucket.cost
        }
      }
      continue
    }
    if (!Array.isArray(by) && by === 'model') {
      if (entry.modelCalls === 0 && entry.model === undefined) continue
      const key = entry.model ?? 'unmodeled'
      if (!result.has(key)) result.set(key, emptyGroupBucket(key))
      const bucket = result.get(key)!
      bucket.entries += 1
      bucket.modelCalls += entry.modelCalls
      if (entry.usage) {
        bucket.tokens += entry.usage.totalTokens
        bucket.inputTokens += entry.usage.inputTokens
        bucket.outputTokens += entry.usage.outputTokens
        if (entry.usage.cacheReadTokens === null) bucket.cacheReadTokens = null
        else if (bucket.cacheReadTokens !== null) bucket.cacheReadTokens += entry.usage.cacheReadTokens
      }
      bucket.knownCost = addCost(bucket.knownCost, entry.modelCost ?? 0, rounding)
      bucket.knownModelCost = addCost(bucket.knownModelCost, entry.modelCost ?? 0, rounding)
      if (entry.modelCost === null) {
        bucket.available = false
        bucket.unpriced += 1
        bucket.cost = null
        bucket.total = null
        bucket.modelCost = null
      } else if (bucket.available) {
        bucket.cost = addCost(bucket.cost ?? 0, entry.modelCost ?? 0, rounding)
        bucket.total = bucket.cost
        bucket.modelCost = bucket.cost
      }
      continue
    }
    let keys: string[]
    if (!Array.isArray(by)) {
      if (by === 'tenant') keys = entry.tenant !== undefined ? [entry.tenant] : []
      else if (by === 'user') keys = entry.user !== undefined ? [entry.user] : []
      else if (by === 'step') keys = entry.step !== undefined ? [entry.step] : []
      else if (by === 'run') keys = entry.runId !== undefined ? [entry.runId] : []
      else if (by === 'trace') keys = entry.traceId !== undefined ? [entry.traceId] : []
      else if (by === 'role') keys = entry.role !== undefined ? [entry.role] : []
      else keys = entry.specialist !== undefined ? [entry.specialist] : []
    } else {
      keys = []
      for (const dimension of by) {
        let value: string | undefined
        if (dimension === 'tenant') value = entry.tenant
        else if (dimension === 'user') value = entry.user
        else if (dimension === 'model') value = entry.model
        else if (dimension === 'step') value = entry.step
        else if (dimension === 'run') value = entry.runId
        else if (dimension === 'trace') value = entry.traceId
        else if (dimension === 'role') value = entry.role
        else if (dimension === 'specialist') value = entry.specialist
        if (value === undefined) break
        keys.push(value)
      }
      keys = keys.length === by.length ? [keys.join('|')] : []
    }
    for (const key of keys) {
      if (!result.has(key)) result.set(key, emptyGroupBucket(key))
      addToBucket(result.get(key)!, entry, rounding)
    }
  }
  const sorted = new Map([...result.entries()].sort(([a], [b]) => a.localeCompare(b)))
  for (const bucket of sorted.values()) {
    bucket.cost = bucket.cost === null ? null : finishCost(bucket.cost, rounding)
    bucket.total = bucket.cost
    bucket.knownCost = finishCost(bucket.knownCost, rounding)
  }
  return Object.fromEntries(sorted)
}

interface RollupResult {
  currency: string
  available: boolean
  total: number | null
  knownTotal: number
  dimension?: CostDimension | CostDimension[]
  groups: Record<string, CostBucket>
  by: Record<string, CostBucket>
  byTenant?: Record<string, CostBucket>
  byUser?: Record<string, CostBucket>
  byModel?: Record<string, CostBucket>
  byTool?: Record<string, CostBucket>
  byStep?: Record<string, CostBucket>
  byRun?: Record<string, CostBucket>
  byTrace?: Record<string, CostBucket>
  byRole?: Record<string, CostBucket>
  bySpecialist?: Record<string, CostBucket>
}

/** Roll up attributed costs by one or more dimensions (tenant/user/model/tool/step/run/trace/role/specialist). */
export function rollupCosts(input: unknown, options?: RollupOptions): RollupResult {
  if (options !== undefined && !isPlainRecord(options)) invalid('Invalid rollup options')
  const opts = options ?? {}
  const rawBy: unknown = (opts as Record<string, unknown>).by
  if (rawBy !== undefined) {
    const list = Array.isArray(rawBy) ? rawBy : [rawBy]
    const allowed: CostDimension[] = ['tenant', 'user', 'model', 'tool', 'step', 'run', 'trace', 'role', 'specialist']
    if (list.length === 0 || list.some((entry) => typeof entry !== 'string' || !allowed.includes(entry as CostDimension)))
      invalid('Invalid rollup dimension')
  }
  const byOption = rawBy as CostDimension | CostDimension[] | undefined
  let attribution: CostAttribution
  if (isPlainRecord(input) && Array.isArray(input.entries) && isPlainRecord(input.byTenant)) {
    attribution = input as unknown as CostAttribution
  } else {
    attribution = attributeCost(input)
  }
  const rounding = opts.rounding !== undefined
    ? normalizeRounding(opts.rounding)
    : attribution.rounding
  if (byOption === undefined) {
    return {
      currency: attribution.currency, available: attribution.available,
      total: attribution.total, knownTotal: attribution.knownTotal,
      groups: {
        tenant: attribution.byTenant, user: attribution.byUser, model: attribution.byModel,
        tool: attribution.byTool, step: attribution.byStep, run: attribution.byRun,
        trace: attribution.byTrace, role: attribution.byRole, specialist: attribution.bySpecialist,
      } as unknown as Record<string, CostBucket>,
      by: {} as Record<string, CostBucket>,
      byTenant: attribution.byTenant, byUser: attribution.byUser, byModel: attribution.byModel,
      byTool: attribution.byTool, byStep: attribution.byStep, byRun: attribution.byRun,
      byTrace: attribution.byTrace, byRole: attribution.byRole, bySpecialist: attribution.bySpecialist,
    }
  }
  const dimension = byOption
  const valid: CostDimension[] = ['tenant', 'user', 'model', 'tool', 'step', 'run', 'trace', 'role', 'specialist']
  const list = Array.isArray(dimension) ? dimension : [dimension]
  if (list.length === 0 || list.some((entry) => !valid.includes(entry))) invalid('Invalid rollup dimension')
  const groups = rollupFromEntries(attribution.entries, dimension, rounding)
  return {
    currency: attribution.currency, available: attribution.available,
    total: attribution.total, knownTotal: attribution.knownTotal,
    dimension,
    groups, by: groups,
    ...(!Array.isArray(dimension) && dimension === 'tenant' && { byTenant: groups }),
    ...(!Array.isArray(dimension) && dimension === 'user' && { byUser: groups }),
    ...(!Array.isArray(dimension) && dimension === 'model' && { byModel: groups }),
    ...(!Array.isArray(dimension) && dimension === 'tool' && { byTool: groups }),
    ...(!Array.isArray(dimension) && dimension === 'step' && { byStep: groups }),
    ...(!Array.isArray(dimension) && dimension === 'run' && { byRun: groups }),
    ...(!Array.isArray(dimension) && dimension === 'trace' && { byTrace: groups }),
    ...(!Array.isArray(dimension) && dimension === 'role' && { byRole: groups }),
    ...(!Array.isArray(dimension) && dimension === 'specialist' && { bySpecialist: groups }),
  }
}

// ---------------------------------------------------------------------------
// Cost report rendering
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
]

function redactor(extra: readonly (string | RegExp)[] = []): (text: string) => string {
  const literals = extra.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
  const patterns = extra.filter((entry): entry is RegExp => entry instanceof RegExp)
  return (text: string) => {
    let next = text
    for (const literal of literals) next = next.split(literal).join('[redacted]')
    for (const pattern of patterns) {
      const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'
      next = next.replace(new RegExp(pattern.source, flags), '[redacted]')
    }
    for (const pattern of SECRET_PATTERNS) next = next.replace(pattern, '[redacted]')
    return next
  }
}

function redactSafe(value: unknown, redact: (text: string) => string, depth = 0): unknown {
  if (depth > 32) return '[truncated]'
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((entry) => redactSafe(entry, redact, depth + 1))
  if (isPlainRecord(value)) {
    const copy: Json = {}
    for (const [key, entry] of Object.entries(value)) copy[redact(key)] = redactSafe(entry, redact, depth + 1)
    return copy
  }
  return value
}

function costFixed(value: number | null, digits = 6): string {
  return value === null ? 'unavailable' : value.toFixed(digits)
}

function costBucketTable(title: string, buckets: Record<string, CostBucket>, redact: (text: string) => string): string[] {
  const entries = Object.values(buckets)
  if (entries.length === 0) return []
  const lines: string[] = []
  lines.push('', `## ${title}`, '')
  lines.push('| Key | Cost | Known | Available | Model calls | Tool calls | Tokens |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- |')
  for (const bucket of entries) {
    lines.push('| ' + [
      markdownCell(redact(bucket.key)), costFixed(bucket.cost), costFixed(bucket.knownCost),
      bucket.available ? 'yes' : 'no', String(bucket.modelCalls), String(bucket.toolCalls), String(bucket.tokens),
    ].join(' | ') + ' |')
  }
  return lines
}

/** Format a cost attribution/rollup as JSON or Markdown (safe fields only). */
export function formatCostReport(input: unknown, format?: 'json' | 'markdown' | 'md' | CostFormatOptions): string {
  let options: CostFormatOptions
  if (format === undefined) options = {}
  else if (typeof format === 'string') options = { format }
  else if (isPlainRecord(format)) options = format as CostFormatOptions
  else return invalid('Invalid cost report options')
  const attribution = (isPlainRecord(input) && isPlainRecord(input.byTenant) && Array.isArray(input.entries) && 'pricing' in input === false)
    ? input as unknown as CostAttribution
    : attributeCost(input)
  const extraRedact = [...(options.redact ?? []), ...(options.secrets ?? [])]
  const redact = redactor(extraRedact)
  const maxRows = options.maxRows === undefined ? 200 : options.maxRows
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10_000) invalid('Invalid cost report options')
  const report = isPlainRecord(attribution) ? attribution as unknown as CostAttribution : attribution
  const fmt = options.format === 'md' ? 'markdown' : options.format ?? 'json'
  if (fmt === 'json') {
    const safe = redactSafe(report, redact)
    return JSON.stringify(safe, null, options.pretty === false ? 0 : 2) + '\n'
  }
  if (fmt !== 'markdown') return invalid('Invalid cost report format')
  const lines: string[] = []
  lines.push('# Cost attribution report')
  lines.push('')
  lines.push(`- **currency**: ${redact(report.currency)}`)
  lines.push(`- **total**: ${costFixed(report.total)} (${report.available ? 'complete' : 'incomplete — some costs unavailable'})`)
  lines.push(`- **known subtotal**: ${costFixed(report.knownTotal)}`)
  lines.push(`- **entries**: ${report.entries.length} (traces ${report.traces}, records ${report.records})`)
  lines.push(`- **calls**: model ${report.modelCalls}, tool ${report.toolCalls}`)
  lines.push(`- **tokens**: ${report.tokens} (input ${report.inputTokens}, output ${report.outputTokens}, cache read ${report.cacheReadTokens === null ? 'n/a' : report.cacheReadTokens})`)
  const unpriced = report.unpriced
  if (unpriced.entries > 0) {
    lines.push(`- **unavailable**: ${unpriced.entries} entr${unpriced.entries === 1 ? 'y' : 'ies'} (missing usage ${unpriced.missingUsage}, missing pricing ${unpriced.missingPricing}, missing tool cost ${unpriced.missingToolCost}, invalid usage ${unpriced.invalidUsage}, invalid tool cost ${unpriced.invalidToolCost})`)
  }
  lines.push(...costBucketTable('By tenant', report.byTenant, redact))
  lines.push(...costBucketTable('By user', report.byUser, redact))
  lines.push(...costBucketTable('By model', report.byModel, redact))
  lines.push(...costBucketTable('By tool', report.byTool, redact))
  lines.push(...costBucketTable('By step', report.byStep, redact))
  lines.push(...costBucketTable('By run', report.byRun, redact))
  lines.push(...costBucketTable('By trace', report.byTrace, redact))
  const rows = report.entries.slice(0, maxRows)
  if (rows.length) {
    lines.push('', '## Entries', '')
    lines.push('| Tenant | User | Model | Step | Trace | Model cost | Tool cost | Cost | Available |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const entry of rows) {
      lines.push('| ' + [
        entry.tenant !== undefined ? markdownCell(redact(entry.tenant)) : '',
        entry.user !== undefined ? markdownCell(redact(entry.user)) : '',
        entry.model !== undefined ? markdownCell(redact(entry.model)) : '',
        entry.step !== undefined ? markdownCell(redact(entry.step)) : '',
        entry.traceId !== undefined ? markdownCell(redact(entry.traceId)) : '',
        costFixed(entry.modelCost), costFixed(entry.toolCost), costFixed(entry.cost),
        entry.available ? 'yes' : 'no',
      ].join(' | ') + ' |')
    }
    if (report.entries.length > rows.length)
      lines.push('', `_Entries truncated: showing ${rows.length} of ${report.entries.length}._`)
  }
  return lines.join('\n') + '\n'
}
