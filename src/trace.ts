import { randomUUID } from 'node:crypto'
import { AppError } from './core.js'
import type { Model } from './model.js'
import type { ModelUsage } from './usage.js'

export type RunStatus = 'succeeded' | 'failed' | 'cancelled'
export interface RunTrace {
  traceId: string
  spanId: string
  parentSpanId?: string
  role: 'agent' | 'supervisor' | 'specialist'
  specialist?: string
  status: RunStatus
  durationMs: number
  modelCalls: number
  usage: ModelUsage | null
  operations: {
    kind: 'model' | 'tool'
    tool?: string
    offsetMs: number
    durationMs: number
    status: RunStatus
  }[]
}
export type TraceSink = (trace: RunTrace) => void | Promise<void>

/** Each observer receives an isolated trace. The audit snapshot is collected synchronously. */
export type AuditCapture = (trace: RunTrace, model: string) => void
export function captureTrace(
  sink: TraceSink | undefined,
  capture: AuditCapture | undefined,
  model: Model | undefined,
): TraceSink | undefined {
  if (!capture) return sink
  const name = model && 'script' in model ? 'script' : model?.name ?? 'deepseek-v4-flash'
  return trace => {
    capture(trace, name)
    return sink?.(trace)
  }
}

/** Shared by the supervisor and children for one request only. */
export interface RunScope {
  traceId: string
  spanId: string
  parentSpanId?: string
  specialist?: string
  reserveModelCall: () => void
}

export function traceRun(scope?: RunScope) {
  const started = performance.now()
  const operations: RunTrace['operations'] = []
  let modelCalls = 0
  const traceId = scope?.traceId ?? randomUUID()
  function begin(name?: string) {
    if (name === undefined) {
      scope?.reserveModelCall()
      modelCalls++
    }
    const start = performance.now()
    const row: RunTrace['operations'][number] = {
      kind: name === undefined ? 'model' : 'tool',
      ...(name === undefined ? {} : { tool: name }),
      offsetMs: start - started,
      durationMs: 0,
      status: 'cancelled',
    }
    operations.push(row)
    return (status: RunStatus) => {
      row.durationMs = performance.now() - start
      row.status = status
    }
  }
  function end(status: RunStatus, usage: ModelUsage | null, sink?: TraceSink) {
    const trace: RunTrace = {
      traceId,
      spanId: scope?.spanId ?? randomUUID(),
      ...(scope?.parentSpanId
        ? { parentSpanId: scope.parentSpanId, specialist: scope.specialist }
        : {}),
      role: !scope ? 'agent' : scope.parentSpanId ? 'specialist' : 'supervisor',
      status,
      durationMs: performance.now() - started,
      modelCalls,
      usage,
      operations,
    }
    // Telemetry must neither expose content nor turn a successful operation into an error.
    if (sink) {
      try {
        void Promise.resolve(sink(structuredClone(trace))).catch(() => {})
      } catch {
        /* best-effort observer */
      }
    }
    return trace
  }
  return { begin, end }
}

export interface TokenRates {
  inputPerMillion: number
  outputPerMillion: number
  cachedInputPerMillion?: number
}

/** In the caller's chosen currency. Unknown counts never become a zero estimate. */
export function estimateTokenCost(usage: ModelUsage | null, rates: TokenRates): number | null {
  const { inputPerMillion: input, outputPerMillion: output, cachedInputPerMillion: cached } = rates
  if (
    ![input, output, ...(cached === undefined ? [] : [cached])].every(
      (v) => Number.isFinite(v) && v >= 0,
    )
  )
    throw new AppError('INVALID_INPUT', 'Expected nonnegative token rates')
  if (!usage) return null
  const { inputTokens: i, outputTokens: o, cacheReadTokens: r, totalTokens: total } = usage
  if (
    ![i, o, r ?? 0, total].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    i + o !== total ||
    (r ?? 0) > i
  )
    throw new AppError('INVALID_INPUT', 'Inconsistent token counts')
  if (cached !== undefined && cached !== input && r == null) return null
  const amount = ((i - (r ?? 0)) * input + (r ?? 0) * (cached ?? input) + o * output) / 1_000_000
  if (!Number.isFinite(amount)) throw new AppError('INVALID_INPUT')
  return amount
}
