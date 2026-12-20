import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { httpPlan, httpResponseEnvelopes, httpSteps, type HttpPlan, type HttpStepReport } from '../../connectors/http-plan.js'
import { historyReport } from './connector-history.js'
import { stagingTarget } from './connector-staging.js'

const revision = stagingTarget.shape.revision
const version = z.int().positive()
const subject = stagingTarget.shape.user
const limits = { percent: z.int().min(1).max(99), minSuccess: z.int().min(1).max(100) }
const interval = z.int().min(10000).max(86400000)
const changes = z.array(z.strictObject({
  step: z.int().min(1).max(6), responsePath: z.enum(httpResponseEnvelopes),
})).max(6)
const result = z.strictObject({
  at: z.int().nonnegative(), slot: stagingTarget.shape.slot, count: z.int().nonnegative(),
  status: z.enum(['healthy', 'blocked', 'repaired', 'drift', 'canary', 'rolled_back', 'promoted', 'stopped']),
  code: subject.optional(), repairs: changes, history: historyReport.optional(),
})
export const stageCommand = stagingTarget.extend({
  type: z.literal('stage'), version, mode: z.enum(['inspect', 'repair', 'watch', 'canary']),
  intervalMs: interval.default(3600000), autoCanary: z.boolean().default(false),
  percent: limits.percent.default(10), minSuccess: limits.minSuccess.default(3),
}).refine(c => (!c.autoCanary || c.mode === 'watch') && (c.slot === 'live' || !['watch', 'canary'].includes(c.mode)))
export const stopCommand = z.strictObject({ type: z.literal('stopStage'), id: stagingTarget.shape.id, version })
const watch = stagingTarget.omit({ id: true, slot: true, input: true, revision: true }).extend({
  revision: z.uuid(), live: revision, binding: z.string().length(64), sealed: z.string().max(20000), intervalMs: interval,
  autoCanary: z.boolean(), ...limits,
})
const canary = z.strictObject({
  ...limits, revision: z.uuid(), live: revision, app: subject, release: version,
  changes: changes.min(1), successes: z.int().nonnegative(),
  samples: z.array(z.string().length(64)).max(100),
  // Pin all approved destinations. An unrelated deployment must not inherit a pass.
  targets: z.array(z.strictObject({ id: subject, app: subject, revision, release: version })).max(6),
})
export const connectorReleases = z.array(z.strictObject({
  id: stagingTarget.shape.id, owner: subject, last: result,
  lastRollback: z.strictObject({ at: z.int().nonnegative(), code: subject }).optional(),
  observation: canary.optional(), canary: canary.optional(), watch: watch.optional(),
})).max(48).refine(rows => new Set(rows.map(r => r.id)).size === rows.length)
export type StageCommand = z.infer<typeof stageCommand>
export type ConnectorRelease = z.infer<typeof connectorReleases>[number]
export type Candidate = NonNullable<ConnectorRelease['canary']>
export type StageReport = z.infer<typeof result>

export function applyPaths(live: HttpPlan, edits: Candidate['changes'], strict = false) {
  const next = structuredClone(live)
  const steps = httpSteps(next)
  for (const edit of edits) {
    const step = steps[edit.step - 1]
    if (!step || step.method !== 'GET' || !httpResponseEnvelopes.some(path => path === step.responsePath))
      throw new AppError('INVALID_INPUT')
    step.responsePath = edit.responsePath
  }
  // A fallback must never turn a bad canary into a positive observation.
  if (strict) next.autoRepairResponse = false
  const parsed = httpPlan.safeParse(next)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  return parsed.data
}

export function completeTrace(steps: HttpStepReport[] | undefined, plan: HttpPlan) {
  return steps?.length === httpSteps(plan).length && steps.every(s => s.calls && s.records &&
    !s.failed && !s.alternate && !s.responseDrift && !s.responseRepair && !s.skippedErrors && !s.omitted)
}

export function stopRelease(item: ConnectorRelease, code?: string) {
  delete item.canary
  delete item.observation
  if (code) item.lastRollback = { code, at: Date.now() }
  if (code && item.watch) item.watch.autoCanary = false
  if (!code) delete item.watch
  item.last = { ...item.last, at: Date.now(), status: code ? 'rolled_back' : 'stopped', code }
}
