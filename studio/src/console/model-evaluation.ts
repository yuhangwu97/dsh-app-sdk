import { randomInt, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { identity, type Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { modelCostReceipt, registration, type StudioProvider } from './cost.js'
import { suiteId, suiteName, type RegressionCase, type suiteData } from './regressions.js'

const historyLimit = 20
const callLimit = 12
const runningLifetimeMs = 120_000
const nodeId = 'model-evaluation'
const id = registration.shape.id
const uuid = z.uuid()
const commandId = uuid.transform(value => value.toLowerCase())
const version = z.int().positive()
const count = z.int().nonnegative()
const scoreValue = z.literal([1, 2, 3, 4, 5])
const sampleNumber = z.int().min(1).max(5)
const candidateCount = z.int().min(1).max(4)
const amount = z.number().nonnegative().nullable()
const distinct = (values: string[]) => new Set(values).size === values.length
const promptLength = (value: string) => Array.from(value).length <= 1000
const nonblank = (value: string) => value.trim().length > 0
const replyText = z.string().max(16_000).refine(nonblank)
const codeSchema = z.enum([
  'ABORTED', 'DENIED', 'INVALID_INPUT', 'INVALID_OUTPUT', 'MISSING_RECEIPT', 'MODEL_LIMIT',
  'MODEL_UNAVAILABLE', 'NOT_CONFIGURED', 'QUOTA_EXCEEDED', 'REVISION_CONFLICT',
  'RUNTIME_FAILED', 'TENANT_BUSY', 'TOOL_FAILED',
])
type EvaluationCode = z.infer<typeof codeSchema>
const isolatedFailures = new Set<EvaluationCode>([
  'INVALID_OUTPUT', 'MISSING_RECEIPT', 'MODEL_LIMIT', 'MODEL_UNAVAILABLE', 'NOT_CONFIGURED', 'TOOL_FAILED',
])

export const evaluationAction = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('evaluate'), version, id: commandId, app: id,
    providers: z.array(id).min(2).max(4).refine(distinct),
    instruction: z.string().max(2000).refine(promptLength),
    samples: z.array(z.string().max(2000).refine(nonblank).refine(promptLength)).min(1).max(5),
    confirm: z.literal(true),
  }).refine(cmd => cmd.providers.length * cmd.samples.length <= callLimit),
  z.strictObject({
    type: z.literal('regress'), version, id: commandId, app: id,
    suite: suiteId, suiteRevision: version, prompt: id, promptRevision: version,
    providers: z.array(id).min(1).max(4).refine(distinct), confirm: z.literal(true),
  }),
  z.strictObject({
    type: z.literal('score'), version, id: commandId,
    scores: z.array(z.strictObject({ key: commandId, score: scoreValue })).min(1).max(callLimit)
      .refine(rows => distinct(rows.map(row => row.key))),
  }),
])
export type EvaluationAction = z.infer<typeof evaluationAction>

const storedRow = z.strictObject({
  sample: sampleNumber, requestId: uuid,
  key: uuid.optional(), score: scoreValue.optional(), code: codeSchema.optional(),
  reason: z.enum(['mismatch', 'missing', 'forbidden']).optional(),
})
const storedResult = z.strictObject({
  provider: id, model: registration.shape.model, demo: z.boolean(),
  success: count.max(5), failed: count.max(5), avgScore: z.number().min(1).max(5).nullable(),
  passRate: z.number().min(0).max(1), avgLatencyMs: amount, tokens: count.nullable(),
  estimate: amount, costPerPass: amount, rows: z.array(storedRow).max(5),
})
const storedBatch = z.strictObject({
  id: uuid, app: id, at: z.iso.datetime(), actor: id,
  revision: version,
  requestIds: z.array(uuid).min(1).max(callLimit).refine(distinct),
  scoreVersion: version.optional(),
  status: z.enum(['running', 'pending', 'scored', 'failed']),
  samples: sampleNumber, candidates: candidateCount, completed: count.max(callLimit), failed: count.max(callLimit),
  results: z.array(storedResult).min(1).max(4).optional(),
  regression: z.strictObject({
    suite: suiteId, suiteRevision: version, suiteName, prompt: id, promptRevision: version,
  }).optional(),
}).refine(batch => batch.requestIds.length === batch.samples * batch.candidates &&
  (batch.regression
    ? batch.status !== 'pending' && batch.scoreVersion === undefined
    : batch.candidates >= 2 && (!batch.results || batch.results.length >= 2) &&
      (batch.status !== 'pending' || batch.scoreVersion !== undefined)))
export const evaluationData = z.array(storedBatch).max(historyLimit)
  .refine(batches => distinct(batches.map(batch => batch.id)))

type StoredBatch = z.infer<typeof storedBatch>
type StoredResult = z.infer<typeof storedResult>
type StoredRow = z.infer<typeof storedRow>
type Result = Omit<StoredResult, 'rows'> & { rows: Omit<StoredRow, 'key'>[] }
type Batch = Omit<StoredBatch, 'results' | 'scoreVersion' | 'requestIds'> & {
  /** Preallocated ledger lookup IDs, including requests that may never dispatch. */
  requestIds: string[]
  results?: Result[]
}
type Answer = { key: string; sample: number; text?: string; code?: EvaluationCode }
type EvaluationReply = { version: number; batch: Batch; answers?: Answer[] }

export interface EvaluationContext {
  version: number
  evaluations: z.infer<typeof evaluationData>
  suites: z.infer<typeof suiteData>
  prompt: (id: string, revision: number) => string
  revision: (app: string) => number
  route: (app: string, id: string) => Pick<StudioProvider, 'execute'> & { info: z.infer<typeof registration> }
  record: (action: 'evaluate' | 'evaluateDone' | 'score', app: string, id: string) => void
}
type Dependencies = {
  signal: AbortSignal
  guard: () => Promise<void>
  read: () => Promise<EvaluationContext>
  save: (fn: (ctx: EvaluationContext) => void) => Promise<number>
}
type Route = ReturnType<EvaluationContext['route']>
type Measurement = { row: StoredRow; latencyMs: number | null; tokens: number | null; estimate: number | null }
type Candidate = { route: Route; requestIds: string[]; measurements: Measurement[] }
type Sample = { input: string; rule?: RegressionCase }

function expired(batch: StoredBatch, now: number) {
  return batch.status === 'running' && now - Date.parse(batch.at) >= runningLifetimeMs
}

function publicBatch(entry: StoredBatch, now = Date.now()): Batch {
  const { id, app, at, actor, revision, requestIds, samples, candidates, completed, failed, regression } = entry
  const status = expired(entry, now) ? 'failed' : entry.status
  const batch: Batch = {
    id, app, at, actor, revision, requestIds: requestIds.toSorted(), status, samples, candidates, completed, failed,
    ...(regression && { regression: { ...regression } }),
  }
  if (entry.results && (status === 'scored' || (status === 'failed' && completed === 0 && failed === samples * candidates))) {
    batch.results = entry.results.map(result => {
      const { provider, model, demo, success, failed, avgScore, passRate, avgLatencyMs, tokens, estimate, costPerPass } = result
      const rows = result.rows.map(({ sample, requestId, score, code, reason }) => ({
        sample, requestId, ...(score !== undefined && { score }), ...(code !== undefined && { code }),
        ...(reason !== undefined && { reason }),
      }))
      return { provider, model, demo, success, failed, avgScore, passRate, avgLatencyMs, tokens, estimate, costPerPass, rows }
    })
  }
  return batch
}

export function evaluationView(data: z.infer<typeof evaluationData>): Batch[] {
  const now = Date.now()
  return data.map(batch => publicBatch(batch, now))
}

function errorCode(error: unknown): EvaluationCode {
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) return 'ABORTED'
  const parsed = codeSchema.safeParse(error instanceof AppError ? error.code : undefined)
  return parsed.success ? parsed.data : 'RUNTIME_FAILED'
}

function requireVersion(ctx: EvaluationContext, expected: number) {
  if (ctx.version !== expected) throw new AppError('REVISION_CONFLICT')
}

function shuffle<T>(items: readonly T[]): T[] {
  const ordered = [...items]
  for (let i = ordered.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const previous = ordered[i]
    ordered[i] = ordered[j]
    ordered[j] = previous
  }
  return ordered
}

function sumKnown(values: (number | null)[]) {
  let total = 0
  for (const value of values) {
    if (value === null) return null
    total += value
  }
  return Number.isFinite(total) ? total : null
}

function regressionReason({ exact, include, exclude }: RegressionCase, reply: string): StoredRow['reason'] {
  const text = reply.trim()
  if (exact !== undefined) return text === exact ? undefined : 'mismatch'
  if (include.some(phrase => !text.includes(phrase))) return 'missing'
  if (exclude.some(phrase => text.includes(phrase))) return 'forbidden'
}

function scoreMetrics(rows: StoredRow[], samples: number, estimate: number | null) {
  const scores = rows.flatMap(({ score }) => score === undefined ? [] : [score])
  const passes = scores.filter(score => score >= 4).length
  return {
    avgScore: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
    passRate: passes / samples,
    costPerPass: passes && estimate !== null ? estimate / passes : null,
  }
}

function summarize({ route, measurements }: Candidate, samples: number): StoredResult {
  const { id: provider, model, demo } = route.info
  const latencies = measurements.flatMap(({ latencyMs }) => latencyMs === null ? [] : [latencyMs])
  const tokens = sumKnown(measurements.map(row => row.tokens))
  const success = latencies.length
  const estimate = sumKnown(measurements.map(row => row.estimate))
  const rows = measurements.map(({ row }) => row)
  return {
    provider, model, demo, success, failed: measurements.length - success,
    avgLatencyMs: success ? latencies.reduce((sum, value) => sum + value, 0) / success : null,
    tokens: tokens !== null && Number.isSafeInteger(tokens) ? tokens : null,
    estimate, rows, ...scoreMetrics(rows, samples, estimate),
  }
}

function applyScores(batch: StoredBatch, entries: Extract<EvaluationAction, { type: 'score' }>['scores']) {
  if (!batch.results || entries.length !== batch.completed) throw new AppError('INVALID_INPUT')
  const remaining = new Map(entries.map(({ key, score }) => [key, score]))
  const results = batch.results.map(result => {
    const rows = result.rows.map(({ key, sample, requestId, code }) => {
      if (code !== undefined) return { sample, requestId, code }
      const score = key === undefined ? undefined : remaining.get(key)
      if (score === undefined || key === undefined) throw new AppError('INVALID_INPUT')
      remaining.delete(key)
      return { sample, requestId, score }
    })
    return { ...result, rows, ...scoreMetrics(rows, batch.samples, result.estimate) }
  })
  if (remaining.size) throw new AppError('INVALID_INPUT')
  batch.results = results
  batch.status = 'scored'
  delete batch.scoreVersion
}

export async function evaluateModels(who: Principal, cmd: EvaluationAction, deps: Dependencies): Promise<EvaluationReply> {
  function checkSignal() {
    if (deps.signal.aborted) throw new AppError('ABORTED')
  }
  async function checkSession() {
    checkSignal()
    await deps.guard()
    checkSignal()
  }
  async function readAuthorized() {
    await checkSession()
    const ctx = await deps.read()
    checkSignal()
    return ctx
  }
  async function readCurrent(expected: number) {
    const ctx = await readAuthorized()
    requireVersion(ctx, expected)
    return ctx
  }

  try {
    const parsed = evaluationAction.safeParse(cmd)
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    const command = parsed.data
    const principal = identity(who)
    const actor = principal.user
    const findBatch = (ctx: EvaluationContext) => ctx.evaluations.find(batch => batch.id === command.id)
    function confirmed(ctx: EvaluationContext, status: StoredBatch['status']) {
      const batch = findBatch(ctx)
      if (!batch || batch.actor !== actor || batch.status !== status || ctx.revision(batch.app) !== batch.revision)
        throw new AppError('REVISION_CONFLICT')
      return publicBatch(batch)
    }

    await checkSession()
    if (command.type === 'score') {
      const committed = await deps.save(ctx => {
        checkSignal()
        const batch = findBatch(ctx)
        if (!batch || batch.actor !== actor) throw new AppError('DENIED')
        if (batch.regression || batch.status !== 'pending' ||
            (command.version !== batch.scoreVersion && command.version !== ctx.version) ||
            ctx.revision(batch.app) !== batch.revision) throw new AppError('REVISION_CONFLICT')
        applyScores(batch, command.scores)
        ctx.record('score', batch.app, command.id)
      })
      const batch = confirmed(await readAuthorized(), 'scored')
      checkSignal()
      return { version: committed, batch }
    }

    const { id, app, providers } = command
    let claim!: {
      at: string; revision: number; candidates: Candidate[]; samples: Sample[]; instruction: string
      regression?: StoredBatch['regression']
    }
    const committed = await deps.save(ctx => {
      checkSignal()
      requireVersion(ctx, command.version)
      if (findBatch(ctx)) throw new AppError('REVISION_CONFLICT')
      const now = Date.now()
      if (ctx.evaluations.some(batch => batch.status === 'running' && !expired(batch, now)))
        throw new AppError('TENANT_BUSY')
      const revision = ctx.revision(app)
      let samples: Sample[]
      let instruction: string
      let regression: StoredBatch['regression']
      if (command.type === 'regress') {
        const suite = ctx.suites.find(item => item.id === command.suite)
        if (!suite || suite.revision !== command.suiteRevision) throw new AppError('REVISION_CONFLICT')
        if (providers.length * suite.cases.length > callLimit) throw new AppError('INVALID_INPUT')
        instruction = ctx.prompt(command.prompt, command.promptRevision)
        samples = suite.cases.map(rule => ({ input: rule.input, rule }))
        regression = {
          suite: suite.id, suiteRevision: suite.revision, suiteName: suite.name,
          prompt: command.prompt, promptRevision: command.promptRevision,
        }
      } else {
        instruction = command.instruction
        samples = command.samples.map(input => ({ input }))
      }
      const candidates: Candidate[] = providers.map(provider => ({
        route: ctx.route(app, provider), requestIds: samples.map(() => randomUUID()), measurements: [],
      }))
      const demo = candidates[0].route.info.demo
      if (candidates.some(({ route }, index) => route.info.id !== providers[index] || route.info.demo !== demo))
        throw new AppError('INVALID_INPUT')

      for (const batch of ctx.evaluations) {
        if (expired(batch, now)) {
          batch.status = 'failed'
          ctx.record('evaluateDone', batch.app, batch.id)
        }
      }
      const at = new Date(now).toISOString()
      ctx.evaluations.unshift({
        id, app, at, actor, revision, requestIds: candidates.flatMap(candidate => candidate.requestIds).sort(),
        status: 'running', samples: samples.length, candidates: candidates.length, completed: 0, failed: 0,
        ...(regression && { regression }),
      })
      ctx.evaluations.splice(historyLimit)
      ctx.record('evaluate', app, id)
      claim = { at, revision, candidates, samples, instruction, regression }
    })
    if (!claim) throw new AppError('RUNTIME_FAILED')
    const { at, revision, candidates, samples, instruction, regression } = claim
    function runningBatch(ctx: EvaluationContext) {
      const batch = findBatch(ctx)
      if (batch?.status === 'running' && batch.at === at && batch.actor === actor && batch.app === app &&
          batch.revision === revision)
        return batch
    }
    function requireRunning(ctx: EvaluationContext) {
      const batch = runningBatch(ctx)
      if (!batch || ctx.revision(app) !== revision) throw new AppError('REVISION_CONFLICT')
      if (expired(batch, Date.now())) throw new AppError('ABORTED')
      return batch
    }
    const checkAccess = async () => { requireRunning(await readCurrent(committed)) }

    let completed = 0
    let failed = 0
    const answers: Answer[] = []
    try {
      for (const [index, { input, rule }] of samples.entries()) {
        const sample = index + 1
        const sampleAnswers: Answer[] = []
        for (const { route, requestIds, measurements } of shuffle(candidates)) {
          await checkAccess()
          const requestId = requestIds[index]
          const key = rule ? undefined : randomUUID()
          const started = performance.now()
          let measurement: Measurement
          let answer: Answer | undefined
          try {
            const result = await route.execute({
              principal, app, requestId, nodeId, instruction, input, checkAccess, signal: deps.signal,
            }, { revision, id: randomUUID() })
            const latencyMs = performance.now() - started
            const text = replyText.safeParse(result?.text)
            if (!text.success) throw new AppError('INVALID_OUTPUT')
            const { usage, estimate } = modelCostReceipt(route.info, { app, revision, requestId, nodeId }, result.usage ?? null)
            const row: StoredRow = { sample, requestId }
            if (rule) {
              const reason = regressionReason(rule, text.data)
              row.score = reason === undefined ? 5 : 1
              if (reason !== undefined) row.reason = reason
            } else if (key !== undefined) {
              row.key = key
              answer = { key, sample, text: text.data }
            }
            measurement = { row, latencyMs, tokens: usage?.totalTokens ?? null, estimate }
          } catch (error) {
            const code = errorCode(error)
            if (!isolatedFailures.has(code)) throw error
            measurement = { row: { sample, requestId, code }, latencyMs: null, tokens: null, estimate: null }
            if (key !== undefined) answer = { key, sample, code }
          } finally {
            await checkAccess()
          }
          measurements.push(measurement)
          if (answer) sampleAnswers.push(answer)
          if (measurement.row.code === undefined) completed++
          else failed++
        }
        if (!regression) answers.push(...shuffle(sampleAnswers))
      }

      const results = candidates.map(candidate => summarize(candidate, samples.length))
      const status = completed ? (regression ? 'scored' : 'pending') : 'failed'
      const settled = await deps.save(ctx => {
        checkSignal()
        requireVersion(ctx, committed)
        const batch = requireRunning(ctx)
        Object.assign(batch, { status, completed, failed, results })
        // The host increments the tenant version in the same CAS as this settlement.
        if (status === 'pending') batch.scoreVersion = ctx.version + 1
        ctx.record('evaluateDone', app, id)
      })
      const batch = confirmed(await readCurrent(settled), status)
      checkSignal()
      return { version: settled, batch, ...(!regression && { answers }) }
    } catch (error) {
      // A confirmed claim permits closing that record without dispatch or disclosure.
      // Leave any terminal outcome intact if the settlement acknowledgement was lost.
      try {
        if (runningBatch(await deps.read())) {
          await deps.save(ctx => {
            const batch = runningBatch(ctx)
            if (!batch) throw new AppError('REVISION_CONFLICT')
            Object.assign(batch, { status: 'failed', completed, failed })
            ctx.record('evaluateDone', app, id)
          })
        }
      } catch { /* The next authorized evaluation can retire an expired claim. */ }
      throw error
    }
  } catch (error) {
    throw new AppError(deps.signal.aborted ? 'ABORTED' : errorCode(error))
  }
}
