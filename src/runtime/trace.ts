import { randomUUID } from 'node:crypto'
import type { Model, ModelUsage } from '../contracts/model.js'
import type { AuditCapture, RunScope, RunStatus, RunTrace, TraceSink } from '../contracts/trace.js'

export function captureTrace(
  sink: TraceSink | undefined,
  capture: AuditCapture | undefined,
  model: Model | string | undefined,
): TraceSink | undefined {
  if (!capture) return sink
  const name = typeof model === 'string'
    ? model === 'deepseek' ? 'deepseek-v4-flash' : model
    : model && ('script' in model || model.name === 'scripted') ? 'script' : model?.name ?? 'deepseek-v4-flash'
  return (trace) => {
    capture(trace, name)
    return sink?.(trace)
  }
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
