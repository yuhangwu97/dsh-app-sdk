import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { AppOutcome } from './app-events.js'
import type { ComposedApp } from './composed.js'

const label = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/)
const text = z.string().max(65_536).regex(/\S/)
const list = z.array(text).max(128)
const sample = z.strictObject({
  id: label,
  input: text.refine(v => !v.trimStart().startsWith('/')),
  query: text.optional(),
  thread: text.max(256).optional(),
  expect: z.discriminatedUnion('status', [
    z.strictObject({
      status: z.literal('completed'),
      contains: list.optional(),
      excludes: list.optional(),
      citations: list.optional(),
      receipts: list.optional(),
    }),
    z.strictObject({ status: z.literal('pending_approval'), tool: text }),
    z.strictObject({ status: z.literal('denied') }),
  ]),
})
const suite = z.array(sample).min(1).max(1000)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length)

export type AppEvaluationCase = z.infer<typeof sample>
export interface AppEvaluationOptions {
  version: string
  session: string
  cases: readonly AppEvaluationCase[]
  signal?: AbortSignal
}

type Failure = 'status' | 'contains' | 'excludes' | 'citations' | 'receipts' | 'tool'
type Outcome = AppOutcome | { status: 'denied' | 'error' }

function failures(expect: AppEvaluationCase['expect'], outcome: Outcome): Failure[] {
  if (outcome.status !== expect.status) return ['status']
  if (expect.status === 'pending_approval' && outcome.status === 'pending_approval')
    return expect.tool === outcome.approval.tool ? [] : ['tool']
  const reasons: Failure[] = []
  if (expect.status === 'completed' && outcome.status === 'completed') {
    if (expect.contains?.some(term => !outcome.text.includes(term))) reasons.push('contains')
    if (expect.excludes?.some(term => outcome.text.includes(term))) reasons.push('excludes')
    if (expect.citations?.some(id => !outcome.citations.some(c => c.id === id))) reasons.push('citations')
    if (expect.receipts?.some(tool => !outcome.receipts.includes(tool))) reasons.push('receipts')
  }
  return reasons
}

/** Run a trusted offline dataset serially. Do not pass a live application with write tools. */
export async function evaluateApp(
  app: Pick<ComposedApp, 'run'>,
  { version, session, cases, signal }: AppEvaluationOptions,
) {
  const parsed = suite.safeParse(cases)
  if (!parsed.success || !label.safeParse(version).success || typeof session !== 'string' ||
      !session.trim() || typeof app?.run !== 'function' ||
      (signal !== undefined && !(signal instanceof AbortSignal))) throw new AppError('INVALID_INPUT')

  const rows = []
  for (const { id, input, thread, query, expect } of parsed.data) {
    if (signal?.aborted) throw new AppError('ABORTED')
    const start = performance.now()
    let outcome: Outcome
    try {
      outcome = await app.run(session, input, { thread, query, signal })
    } catch (error) {
      outcome = { status: error instanceof AppError && error.code === 'DENIED' ? 'denied' : 'error' }
    }
    if (signal?.aborted) throw new AppError('ABORTED')
    const durationMs = performance.now() - start
    const reasons = failures(expect, outcome)
    rows.push({
      id, status: outcome.status, passed: !reasons.length, failures: reasons, durationMs,
      modelCalls: outcome.status === 'completed' ? outcome.modelCalls : null,
      totalTokens: outcome.status === 'completed' ? outcome.usage?.totalTokens ?? null : null,
    })
  }
  // Order matters when cases share a thread. Never hash the session into a persisted report.
  const dataset = createHash('sha256').update(JSON.stringify(parsed.data)).digest('hex')
  const times = rows.map(row => row.durationMs).sort((a, b) => a - b)
  const passed = rows.filter(row => row.passed).length
  return {
    version, dataset, rows, passed, passRate: passed / rows.length,
    p95Ms: times[Math.ceil(times.length * 0.95) - 1],
    modelCalls: rows.some(row => row.modelCalls === null)
      ? null : rows.reduce((sum, row) => sum + row.modelCalls!, 0),
    totalTokens: rows.some(row => row.totalTokens === null)
      ? null : rows.reduce((sum, row) => sum + row.totalTokens!, 0),
  }
}

export type AppEvaluationReport = Awaited<ReturnType<typeof evaluateApp>>

export function compareAppEvaluations(before: AppEvaluationReport, after: AppEvaluationReport) {
  if (before.dataset !== after.dataset || before.rows.length !== after.rows.length ||
      before.rows.some((row, i) => row.id !== after.rows[i].id))
    throw new AppError('INVALID_INPUT', 'evaluation dataset changed')

  function delta(base: number | null, current: number | null) {
    return base === null || current === null ? null : current - base
  }

  return {
    from: before.version, to: after.version,
    regressions: after.rows.filter((row, i) => before.rows[i].passed && !row.passed).map(row => row.id),
    improvements: after.rows.filter((row, i) => !before.rows[i].passed && row.passed).map(row => row.id),
    passRateDelta: after.passRate - before.passRate,
    p95MsDelta: after.p95Ms - before.p95Ms,
    modelCallsDelta: delta(before.modelCalls, after.modelCalls),
    totalTokensDelta: delta(before.totalTokens, after.totalTokens),
  }
}
