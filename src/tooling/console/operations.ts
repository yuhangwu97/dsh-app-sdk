import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import type { EnterpriseConsole } from './console.js'
import type { StudioQueue } from './queue.js'
import type { StudioScheduler } from './schedules.js'

const query = z.strictObject({
  version: z.int().positive().optional(),
  app: z.string().regex(/^[\w-]{1,64}$/).optional(),
  window: z.enum(['1h', '24h', '7d']).default('24h'),
  errorRate: z.number().min(0).max(100).default(10),
  slowMs: z.int().min(1).max(3600000).default(5000),
})
export type StudioMetricsQuery = z.input<typeof query>
type Snapshot = Awaited<ReturnType<EnterpriseConsole['view']>>
type Sources = {
  queue?: Awaited<ReturnType<StudioQueue['view']>>
  schedules?: Awaited<ReturnType<StudioScheduler['view']>>
}
type Run = NonNullable<Snapshot['runs']>[number]
type Installed = Snapshot['studio']['installed'][number]
type Listing = NonNullable<Snapshot['connectors']>[number]
type ConnectorListing = Pick<Listing, 'title'> & {
  kind: Listing['kind'] | 'openapi'
  binding?: NonNullable<Listing['binding']> & { mapping?: { operationId?: unknown } }
}
type ConnectorSample = Pick<Run, 'app' | 'revision' | 'requestId' | 'at'> & {
  node: string
  status: Run['nodes'][number]['status']
  durationMs: number
  code: string | null
}
const operationId = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)

function stats(rows: Pick<Run, 'status' | 'durationMs'>[]) {
  const durations = rows.filter(r => r.status !== 'paused').map(r => r.durationMs).sort((a, b) => a - b)
  const total = durations.length
  const failed = rows.filter(r => r.status === 'failed').length
  return {
    total, failed, paused: rows.length - total,
    successRate: total ? Math.round((total - failed) / total * 10000) / 100 : null,
    p50: durations[Math.ceil(total * .5) - 1] ?? null,
    p95: durations[Math.ceil(total * .95) - 1] ?? null,
  }
}

function connectorHealth(snapshot: Snapshot, installed: Map<string, Installed>, rows: Run[], app: string | undefined, slowMs: number) {
  const samples = new Map<string, ConnectorSample[]>()
  for (const run of rows) {
    const flow = installed.get(run.app)
    // Attribute an executed span only if its exact published revision still has current bindings.
    const steps = flow?.published && flow.revision === run.revision ? flow.publishedSteps
      : flow?.canary?.current && flow.canary.revision === run.revision ? flow.canary.steps : undefined
    if (!steps) continue
    const plugins = new Map<string, string>()
    steps.forEach((step, index) => {
      const id = step.id ?? 'step-' + (index + 1)
      if (step.kind === 'plugin') plugins.set(id, step.plugin)
      if (step.kind === 'knowledgeAnswer' && step.lookup) plugins.set(id + '@lookup', step.lookup)
    })
    for (const node of run.nodes) {
      if (node.kind !== 'plugin' || node.reused) continue
      const plugin = plugins.get(node.id)
      if (!plugin) continue
      const history = samples.get(plugin) ?? []
      history.push({ app: run.app, requestId: run.requestId, revision: run.revision, at: run.at,
        node: node.id, status: node.status, durationMs: node.durationMs, code: node.code ?? null })
      samples.set(plugin, history)
    }
  }
  const available = new Set(snapshot.studio.plugins.filter(p => p.available).map(p => p.id))
  const grants = new Set(snapshot.studio.grants)
  return (snapshot.connectors ?? []).flatMap(({ kind, title, binding }: ConnectorListing) => {
    if (!binding) return []
    const inScope = (id: string) => kind === 'demo' || binding.apps.includes(id)
    if (app && !inScope(app)) return []
    const nodes = (samples.get(binding.plugin) ?? []).filter(row => inScope(row.app))
    const { total, failed, p95 } = stats(nodes)
    const slow = nodes.filter(row => row.durationMs >= slowMs).length
    const source = nodes.find(row => row.status === 'failed' || row.durationMs >= slowMs) ?? nodes[0]
    const approval = !available.has(binding.plugin) ? 'unavailable' : grants.has(binding.plugin) ? 'approved' : 'unapproved'
    return [{ kind, title, plugin: binding.plugin, name: binding.name, revision: binding.revision,
      operationId: operationId.safeParse(binding.mapping?.operationId).data ?? null, approval,
      runtime: source ? { total, failed, slow, p95, source } : null }] as const
  })
}

/** Use only fresh, server-side snapshots. No prompts, document text, task inputs or credentials. */
export function studioMetrics(snapshot: Snapshot, input: StudioMetricsQuery = {}, sources: Sources = {}) {
  if (!['admin', 'auditor'].includes(snapshot.role) || !snapshot.runs) throw new AppError('DENIED')
  if ([sources.queue, sources.schedules].some(data => data && data.tenant !== snapshot.tenant)) throw new AppError('DENIED')
  const parsed = query.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const { app, window, slowMs, errorRate } = parsed.data
  if (app && !snapshot.apps.some(a => a.id === app)) throw new AppError('INVALID_INPUT')
  if (parsed.data.version !== undefined && parsed.data.version !== snapshot.version)
    throw new AppError('REVISION_CONFLICT')
  const now = Date.now()
  const from = now - { '1h': 1, '24h': 24, '7d': 168 }[window] * 3600000
  const within = (row: { at: string; app: string }) => (!app || row.app === app) &&
    Date.parse(row.at) >= from && Date.parse(row.at) <= now
  const rows = snapshot.runs.filter(within)
  const summary = stats(rows)
  const installed = new Map(snapshot.studio.installed.map(row => [row.id, row]))
  const appHealth = snapshot.apps.filter(row => !app || row.id === app).map(({ id, enabled }) => {
    const flow = installed.get(id)
    const status = !flow ? 'uninstalled' : snapshot.policy.paused ? 'paused' : !enabled ? 'disabled'
      : flow.published ? 'published' : flow.revision ? 'needsReview' : 'unpublished'
    return { id, status, revision: flow?.revision ?? null,
      canaryPercent: status === 'published' && flow?.canary?.current ? flow.canary.percent : null } as const
  })
  const receipts = snapshot.models.receipts.filter(within)
  const costs = {
    samples: receipts.length, unpriced: receipts.filter(r => r.estimate === null).length,
    unknownUsage: receipts.filter(r => !r.usage).length,
    tokens: receipts.reduce((n, r) => n + (r.usage?.totalTokens ?? 0), 0),
    estimate: receipts.reduce((n, r) => n + (r.estimate ?? 0), 0),
  }
  const buckets = window === '7d' ? 7 : 12
  const interval = (now - from) / buckets
  const trend = Array.from({ length: buckets }, (_, i) => {
    const at = from + interval * i
    return { at, ...stats(rows.filter(r => Date.parse(r.at) >= at &&
      (i === buckets - 1 || Date.parse(r.at) < at + interval))) }
  })
  const apps = [...new Set(rows.map(r => r.app))].map(id => {
    const runs = rows.filter(r => r.app === id)
    return { id, ...stats(runs), requestId: runs[0].requestId }
  }).sort((a, b) => b.failed - a.failed || b.total - a.total)
  const issues = rows.flatMap(r => {
    const failed = r.status === 'failed'
    const unknown = r.checkpoint?.status === 'unknown'
    const slow = r.status !== 'paused' && r.durationMs >= slowMs
    if (!failed && !unknown && !slow) return []
    const node = r.nodes.find(n => n.status === 'failed') ?? [...r.nodes].sort((a, b) => b.durationMs - a.durationMs)[0]
    return [{ app: r.app, requestId: r.requestId, revision: r.revision, at: r.at, failed, unknown, slow,
      durationMs: r.durationMs, status: r.status, code: r.code ?? (unknown ? 'RESULT_UNKNOWN' : failed ? 'RUNTIME_FAILED' : 'SLOW'),
      node: (unknown ? r.checkpoint?.pending : undefined) ?? node?.id ?? null }]
  })
  const alerts: { kind: string; value: number; threshold: number }[] = []
  if (summary.failed && summary.failed * 100 >= errorRate * summary.total)
    alerts.push({ kind: 'errorRate', value: Math.round(summary.failed * 10000 / summary.total) / 100, threshold: errorRate })
  if (summary.p95 !== null && summary.p95 >= slowMs)
    alerts.push({ kind: 'slow', value: summary.p95, threshold: slowMs })
  const unknownResults = issues.filter(row => row.unknown).length
  if (unknownResults) alerts.push({ kind: 'unknownResults', value: unknownResults, threshold: 1 })
  const match = (r: { app: string }) => !app || r.app === app
  const admin = snapshot.role === 'admin'
  const jobs = admin ? sources.queue?.jobs.filter(match) : undefined
  const hooks = admin ? snapshot.webhooks?.events.filter(match) : undefined
  const schedules = admin ? sources.schedules?.jobs.filter(match) : undefined
  const health = {
    backlog: jobs?.filter(j => ['waiting', 'retry'].includes(j.status)).length ?? null,
    overdue: jobs?.filter(j => ['waiting', 'retry', 'running'].includes(j.status) && j.due < now - 60000).length ?? null,
    dead: jobs?.filter(j => ['dead', 'review'].includes(j.status)).length ?? null,
    notifications: hooks?.filter(e => ['failed', 'orphan'].includes(e.status)).length ?? null,
    schedules: schedules?.filter(j => j.needsReview || ['failed', 'unknown'].includes(j.last?.status ?? '')).length ?? null,
  }
  for (const [kind, value] of Object.entries(health))
    if (kind !== 'backlog' && value) alerts.push({ kind, value, threshold: 1 })
  return { tenant: snapshot.tenant, version: snapshot.version, app: app ?? null, window, from, now,
    summary, trend, apps, appHealth, costs, issues, health, alerts, thresholds: { errorRate, slowMs },
    ...(admin ? { connectors: connectorHealth(snapshot, installed, rows, app, slowMs) } : {}),
    capped: { runs: snapshot.runs.length >= 100, receipts: snapshot.models.receipts.length >= 500 } }
}
