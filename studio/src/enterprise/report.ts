import { z } from 'zod'

// Shared between the CLI and the offline browser reader. Never trust a report's totals.
export const checksCatalog = {
  access: ['组织权限与离职撤权', 'Directory grants and revocation'],
  connector: ['连接器字段与跨租户隔离', 'Connector fields and tenant isolation'],
  answer: ['引用与报销结论', 'Citation and reimbursement'],
  audit: ['脱敏审计与审批回执', 'Audit privacy and receipts'],
  recovery: ['流程重开与重复审批', 'Workflow reopen and duplicate review'],
  budget: ['预算与模型选择', 'Budget and model selection'],
  governance: ['制度过期与撤回', 'Policy expiry and withdrawal'],
  isolation: ['双租户并发读取', 'Concurrent tenant reads'],
  directory: ['员工登录与离职撤权', 'Employee sign-in and offboarding'],
  externalKnowledge: ['外部知识库权限', 'External knowledge permissions'],
  liveModel: ['真实模型业务评测', 'Live model evaluation'],
  billing: ['供应商账单核对', 'Provider reconciliation'],
  restore: ['目标环境容灾恢复', 'Target recovery'],
  sustainedLoad: ['持续负载与容量', 'Sustained load and capacity'],
} as const
export const targets = [
  'directory',
  'externalKnowledge',
  'liveModel',
  'billing',
  'restore',
  'sustainedLoad',
] as const
const ids = Object.keys(checksCatalog) as (keyof typeof checksCatalog)[]
const nonnegative = z.int().nonnegative()
type Target = (typeof targets)[number]
const fields: Record<Target, string[]> = {
  directory: ['activeReads', 'directoryReads', 'disabled', 'deniedReads'],
  externalKnowledge: ['difyReads', 'difyDenied', 'ragflowReads', 'ragflowDenied'],
  liveModel: ['calls', 'correct', 'inputTokens', 'outputTokens', 'estimatedMicrounits'],
  billing: [
    'ledgerRows',
    'providerRows',
    'matched',
    'duplicates',
    'missing',
    'unpriced',
    'mismatched',
    'amountMismatches',
    'totalMismatch',
    'scopeMismatch',
  ],
  restore: ['instances', 'verifiedReads', 'foreignReadsDenied', 'rtoMs', 'rpoMs'],
  sustainedLoad: [
    'elapsedMs',
    'requests',
    'verifiedReads',
    'foreignReadsDenied',
    'errors',
    'p95Ms',
    'peak',
    'maxGapMs',
    'interrupted',
  ],
}
function validEvidence(id: Target, e: Record<string, number>, passed: boolean) {
  const keys = fields[id]
  if (Object.keys(e).some((k) => !keys.includes(k))) return false
  if (
    Object.keys(e).length !== keys.length &&
    !(
      id === 'restore' &&
      !passed &&
      Object.keys(e).length === 3 &&
      e.instances === 0 &&
      e.verifiedReads === 0 &&
      e.foreignReadsDenied === 0
    )
  )
    return false
  if (!passed) return true
  switch (id) {
    case 'directory':
      return e.activeReads === 1 && e.directoryReads >= 3 && e.disabled === 1 && e.deniedReads === 1
    case 'externalKnowledge':
      return (
        e.difyReads === 3 && e.difyDenied === 1 && e.ragflowReads === 3 && e.ragflowDenied === 1
      )
    case 'liveModel':
      return (
        e.calls === 3 &&
        e.correct === 3 &&
        e.inputTokens >= 3 &&
        e.outputTokens >= 3 &&
        e.estimatedMicrounits > 0
      )
    case 'billing':
      return (
        e.matched > 0 &&
        e.matched === e.ledgerRows &&
        e.matched === e.providerRows &&
        keys.slice(3).every((k) => e[k] === 0)
      )
    case 'restore':
      return e.instances === 2 && e.verifiedReads === 4 && e.foreignReadsDenied === 4
    case 'sustainedLoad':
      return (
        e.elapsedMs >= 300000 &&
        e.requests >= 570 &&
        e.peak <= 128 &&
        e.verifiedReads >= e.foreignReadsDenied &&
        e.verifiedReads - e.foreignReadsDenied <= 2 &&
        e.requests === e.verifiedReads + e.foreignReadsDenied &&
        e.verifiedReads >= 2 &&
        e.foreignReadsDenied >= 2 &&
        e.peak >= 2 &&
        e.errors === 0 &&
        e.interrupted === 0 &&
        e.maxGapMs <= 3000
      )
  }
}
const row = z.strictObject({
  id: z.enum(ids),
  scope: z.enum(['local', 'target']),
  status: z.enum(['passed', 'failed', 'pending']),
  durationMs: nonnegative,
  evidence: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/), nonnegative).optional(),
  metrics: z
    .strictObject({
      concurrent: nonnegative.optional(),
      p95Ms: nonnegative.optional(),
      cases: nonnegative.optional(),
      correct: nonnegative.optional(),
      estimatedMicrounits: nonnegative.optional(),
    })
    .optional(),
})
export type EnterpriseCheck = z.infer<typeof row>
const schema = z
  .strictObject({
    schemaVersion: z.literal(1),
    checkedAt: z.iso.datetime(),
    requireTarget: z.boolean(),
    ok: z.boolean(),
    complete: z.boolean(),
    maxP95Ms: nonnegative.optional(),
    checks: z.array(row).length(ids.length),
  })
  .refine((report) => {
    const { checks, requireTarget, maxP95Ms } = report
    if (new Set(checks.map((c) => c.id)).size !== ids.length) return false
    for (const c of checks) {
      const target = targets.some((id) => id === c.id)
      if (target !== (c.scope === 'target') || (!target && c.status === 'pending')) return false
      if (
        c.evidence &&
        (!target ||
          c.status === 'pending' ||
          !validEvidence(c.id as Target, c.evidence, c.status === 'passed'))
      )
        return false
      if (c.metrics) {
        const keys = Object.keys(c.metrics).sort().join(',')
        if (c.id === 'isolation') {
          if (keys !== 'concurrent,p95Ms' || c.metrics.concurrent !== 100) return false
        } else if (
          c.status !== 'passed' ||
          (c.id === 'budget'
            ? keys !== 'estimatedMicrounits'
            : c.id !== 'answer' || keys !== 'cases,correct')
        )
          return false
      }
      if (c.status === 'passed') {
        if (
          c.id === 'isolation' &&
          (c.metrics?.concurrent !== 100 ||
            c.metrics.p95Ms === undefined ||
            (maxP95Ms !== undefined && c.metrics.p95Ms > maxP95Ms))
        )
          return false
        if (c.id === 'answer' && (c.metrics?.cases !== 2 || c.metrics.correct !== 2)) return false
        if (c.id === 'budget' && c.metrics?.estimatedMicrounits !== 20) return false
      }
    }
    const complete = checks.every((c) => c.status === 'passed')
    return (
      report.complete === complete &&
      report.ok === (complete || (!requireTarget && checks.every((c) => c.status !== 'failed')))
    )
  })
export type EnterpriseReport = z.infer<typeof schema>
export function parseEnterpriseReport(input: unknown): EnterpriseReport {
  const result = schema.safeParse(input)
  if (!result.success) throw Error('Invalid enterprise report')
  return result.data
}

/** Standalone, script-free HTML. Interpolate only validated numbers, ISO times and fixed labels. */
export function enterpriseReportHtml(input: EnterpriseReport): string {
  const report = parseEnterpriseReport(input)
  const status = { passed: '通过 · Passed', failed: '失败 · Failed', pending: '待验 · Pending' }
  const rows = report.checks
    .map((c) => {
      const [zh, en] = checksCatalog[c.id]
      const metrics = Object.entries(c.metrics ?? c.evidence ?? {})
        .map(([k, v]) => k + ' ' + v)
        .join(' · ')
      return `<tr><td>${zh}<br><small>${en}</small></td><td>${c.scope}</td><td class="${c.status}">${status[c.status]}</td><td>${c.durationMs} ms<br><small>${metrics}</small></td></tr>`
    })
    .join('')
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH App SDK · 企业验收</title><style>body{font:16px/1.6 system-ui;color:#16342e;max-width:940px;margin:auto;padding:4vw}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:.7em;border-bottom:1px solid #cad9d5}small{color:#47645e}.passed{color:#00674a}.failed{color:#b01c21}.pending{color:#87540c}div{overflow:auto}</style>
<h1>DSH App SDK · 企业验收</h1><p>${report.checkedAt} · ${report.complete ? '所有声明项通过 / All checks passed' : report.ok ? '本地通过，目标环境待验 / Target checks pending' : '未达到要求 / Requirements unmet'}</p>
<p>Local 使用合成数据和脚本模型。Target 由宿主提供。金额按本地示例或目标配置费率估算，单位为百万分之一。耗时单位为毫秒。</p>
<p>Local checks use synthetic data and a scripted model. Target checks come from the host. Cost uses illustrative or configured rates in millionths. Time is in ms.</p>
<div><table><thead><tr><th>检查项 / Check</th><th>范围 / Scope</th><th>结果 / Status</th><th>指标 / Metrics</th></tr></thead><tbody>${rows}</tbody></table></div></html>`
}
