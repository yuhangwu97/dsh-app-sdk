import type { ModelUsage } from './model.js'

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

/** Shared by the supervisor and children for one request only. */
export interface RunScope {
  traceId: string
  spanId: string
  parentSpanId?: string
  specialist?: string
  reserveModelCall: () => void
}

export interface TokenRates {
  inputPerMillion: number
  outputPerMillion: number
  cachedInputPerMillion?: number
}
