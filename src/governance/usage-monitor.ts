import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { RunTrace, TokenRates } from '../contracts/trace.js'
import { estimateTokenCost } from './cost.js'

const rates = z.strictObject({
  inputPerMillion: z.number().nonnegative(),
  outputPerMillion: z.number().nonnegative(),
  cachedInputPerMillion: z.number().nonnegative().optional(),
})
const thresholds = z.strictObject({
  failed: z.int().positive().optional(),
  cancelled: z.int().positive().optional(),
  maxDurationMs: z.number().positive().optional(),
  modelCalls: z.int().positive().optional(),
  totalTokens: z.int().positive().optional(),
  unpricedCalls: z.int().positive().optional(),
  knownCost: z.number().positive().optional(),
})
const config = z.strictObject({
  rates,
  specialistRates: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/), rates).optional(),
  thresholds: thresholds.optional(),
})

export type UsageAlert = Readonly<{
  metric: keyof z.infer<typeof thresholds>
  threshold: number
  value: number
}>

export interface TenantUsageOptions {
  /** One currency for all members. Specialists default to these rates. */
  rates: TokenRates
  specialistRates?: Readonly<Record<string, TokenRates>>
  thresholds?: z.infer<typeof thresholds>
  onAlert?: (alert: UsageAlert) => void | Promise<void>
}

function empty() {
  return {
    runs: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    totalDurationMs: 0,
    maxDurationMs: 0,
    modelCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    missingUsageCalls: 0,
    unpricedCalls: 0,
    knownCost: 0,
  }
}

export type TenantUsageSnapshot = Readonly<ReturnType<typeof empty> & {
  meanDurationMs: number | null
  estimatedCost: number | null
}>

/**
 * Bind one monitor to one tenant's trusted onTrace callbacks. Store counters only.
 * The host owns window rotation and durable export. This is not a billing ledger.
 */
export function createTenantUsageMonitor(options: TenantUsageOptions) {
  if (!options) throw new AppError('INVALID_INPUT')
  const { onAlert, ...settings } = options
  const parsed = config.safeParse(settings)
  if (!parsed.success || (onAlert !== undefined && typeof onAlert !== 'function'))
    throw new AppError('INVALID_INPUT', 'Invalid usage monitor configuration')
  const { rates, specialistRates, thresholds = {} } = parsed.data
  const overrides = new Map(Object.entries(specialistRates ?? {}))
  const metrics = Object.keys(thresholds) as UsageAlert['metric'][]
  if (!onAlert && metrics.some((metric) => thresholds[metric] !== undefined))
    throw new AppError('INVALID_INPUT', 'Expected an alert handler')

  let counts = empty()
  function snapshot(): TenantUsageSnapshot {
    return Object.freeze({
      ...counts,
      meanDurationMs: counts.runs ? counts.totalDurationMs / counts.runs : null,
      estimatedCost: counts.unpricedCalls ? null : counts.knownCost,
    })
  }

  function onTrace(trace: RunTrace) {
    if (
      !['agent', 'supervisor', 'specialist'].includes(trace.role) ||
      !['succeeded', 'failed', 'cancelled'].includes(trace.status) ||
      !Number.isFinite(trace.durationMs) || trace.durationMs < 0 ||
      !Number.isSafeInteger(trace.modelCalls) || trace.modelCalls < 0
    )
      throw new AppError('INVALID_INPUT', 'Invalid usage trace')
    const previous = counts
    const next = { ...previous }
    // Only root spans describe whole runs. Their elapsed time includes child work.
    if (trace.role === 'agent' || trace.role === 'supervisor') {
      next.runs++
      next[trace.status]++
      next.totalDurationMs += trace.durationMs
      next.maxDurationMs = Math.max(next.maxDurationMs, trace.durationMs)
    }
    // Every span reports just its own calls. Never add the aggregate team result.
    const { usage, modelCalls, specialist } = trace
    const price = trace.role === 'specialist' && specialist ? overrides.get(specialist) ?? rates : rates
    const cost = estimateTokenCost(usage, price)
    next.modelCalls += modelCalls
    if (usage) {
      next.inputTokens += usage.inputTokens
      next.outputTokens += usage.outputTokens
      next.totalTokens += usage.totalTokens
    } else next.missingUsageCalls += modelCalls
    if (cost === null) next.unpricedCalls += modelCalls
    else next.knownCost += cost

    counts = next
    if (!onAlert) return
    for (const metric of metrics) {
      const threshold = thresholds[metric]
      if (threshold === undefined || previous[metric] >= threshold || next[metric] < threshold)
        continue
      const alert = Object.freeze({ metric, threshold, value: next[metric] })
      try {
        void Promise.resolve(onAlert(alert)).catch(() => {})
      } catch {
        // A failed observer must not change counters, other alerts or the run outcome.
      }
    }
  }

  return Object.freeze({
    onTrace,
    snapshot,
    drain() {
      const closed = snapshot()
      counts = empty()
      return closed
    },
  })
}
