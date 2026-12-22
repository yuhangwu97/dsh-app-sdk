import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { bounded } from '@yuhangwu97/dsh-app-sdk/internal/connectors/openapi.js'
import { invalid } from '@yuhangwu97/dsh-app-sdk/internal/connectors/base.js'
import { checkIssuer, httpAuthorization, type ConnectorProfile, type OAuthRoute } from './connector-auth.js'
import { httpExecutionSteps, httpList, httpSteps, httpTargetId, parseHttpInputs, runHttpPlan, type HttpConnection, type HttpPlan, type HttpPlanContext } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import type { StudioContext, StudioPlugin } from './studio.js'
import type { StudioConnectorListing } from './connectors.js'
import type { connectorPolicy } from './connector-policy.js'

export class ProbeStepError extends AppError {
  constructor(error: AppError, readonly step: number, readonly trace?: HttpPlanContext['trace']) { super(error.code) }
}

export type HttpService = {
  id: string; baseURL: string; authHeader?: string; token: string
  profile?: ConnectorProfile; sourceId?: string; resolveSecret?: () => Promise<string>
}

export type HttpBinding = HttpService & {
  name: string; apps: string[]; revision: string; plan: HttpPlan
  flowOwner?: string
  routes?: readonly OAuthRoute[]; services?: readonly HttpService[]
  policy: ReturnType<typeof connectorPolicy>
}

export type SubmitWrite = (row: HttpBinding, ctx: StudioContext, input: string) => Promise<string>
function deny(): never { throw new AppError('DENIED') }

export function formFields(plan: HttpPlan) {
  const fields = new Map<string, { name: string; type: string; required: boolean }>()
  for (const step of httpSteps(plan)) for (const p of step?.params ?? []) {
    if (p.from !== 'input' || !p.value) continue
    const previous = fields.get(p.value)
    fields.set(p.value, { name: p.value, type: p.type, required: p.required || !!previous?.required })
  }
  return [...fields.values()]
}

export function httpInput(row: HttpBinding, principal: Principal, app: string, input: string, debugStep?: number) {
  if (!row.apps.includes(app) || !row.policy.authorizeList(principal)) deny()
  let raw: unknown
  try { raw = JSON.parse(input) } catch { invalid() }
  const parsed = parseHttpInputs(row.plan, raw, debugStep)
  const { method } = row.plan.request
  const id = method === 'GET' ? undefined : httpTargetId(row.plan, parsed)
  if (method !== 'GET' && id !== undefined && !row.policy.authorize(principal, String(id))) deny()
  return parsed
}

// Local Studio uses the very same request binding, projection and receipt validation as HTTPS.
// No URL is fetched and no production credential can enter the synthetic response.
export function httpOperations(demo: boolean, submit: SubmitWrite) {
  // One principal object per invocation, shared only by its trusted SDK nodes.
  // The callback sees counters and closed diagnostics, never query or record values.
  type Report = NonNullable<HttpPlanContext['trace']>
  const observers = new WeakMap<Principal, (nodeId: string, reports: Report) => void>()
  // A release candidate is scoped to this one authenticated invocation. It
  // cannot change credentials, origins, identity, authorizers or write plans.
  const candidates = new WeakMap<Principal, Pick<HttpBinding, 'id' | 'revision' | 'plan'>>()
  function observe(principal: Principal, collect: (nodeId: string, reports: Report) => void,
    candidate?: Pick<HttpBinding, 'id' | 'revision' | 'plan'>) {
    observers.set(principal, collect)
    if (candidate) candidates.set(principal, candidate)
  }
  const receipts = new Map<string, unknown>()
  async function run(row: HttpBinding, principal: Principal, app: string, input: string,
    signal: AbortSignal, checkAccess: () => Promise<void>, write?: HttpPlanContext['write'], trace?: HttpPlanContext['trace'],
    debugStep?: number, demoChange = false, repairFields = false) {
    const values = httpInput(row, principal, app, input, debugStep)
    const identity = { tenantId: principal.tenant, employeeId: principal.user }
    const simulate: NonNullable<HttpPlanContext['demo']> = ({ step, params, operation, path, index }) => {
      const moved = demoChange && !write && index === 0
      const single = (data: unknown) => moved ? { result: data } : { data }
      if (step === 'receipt') return write && receipts.get(write.idempotencyKey)
      if (!write && !operation.list && path.endsWith('/current-plan'))
        return single({ ...identity, id: 'P42', planId: 'P42' })
      if (!write && !operation.list && path.endsWith('/current-customer'))
        return single({ ...identity, id: 'C42', customerId: 'C42' })
      if (write) {
        const { runId, idempotencyKey } = write
        const data = { ...identity, id: (operation.method === 'POST' ? undefined : values.id) ?? 'B-' + runId.slice(-8), status: 'accepted',
          title: values.title ?? values.reason ?? '已受理', amount: values.amount ?? 0 }
        const result = { runId, idempotencyKey, status: 'completed', data }
        if (receipts.size >= 512) throw new AppError('QUOTA_EXCEEDED')
        if (receipts.has(idempotencyKey)) return receipts.get(idempotencyKey)
        receipts.set(idempotencyKey, result)
        return result
      }
      const items = ['open', 'closed', 'open'].map((status, i) => ({
        ...identity, id: 'T' + (i + 1), status, priority: i === 1 ? 'normal' : 'high',
        customer: { name: '  示例客户 ' + (i + 1) + '  ' }, customerId: params.customerId ?? 'C42',
        amount: String(120 + i), title: '工单 ' + (i + 1),
        channel: path.endsWith('/standard') ? '普通通道' : '优先通道',
      }))
      const matches = items.filter(item => (!params.status || item.status === params.status) &&
        (!params.priority || item.priority === params.priority))
      if (operation.list) return moved ? { items: matches } : { data: { records: matches } }
      const id = params.id ?? values.id
      const record = id ? matches.find(item => item.id === String(id)) : matches[0]
      return single(record ?? (id && matches.length ? { ...matches[0], id } : undefined))
    }
    await checkAccess()
    signal.throwIfAborted()
    // Resolve all grants before the first business call. Do not combine headers,
    // OAuth leases, URLs or credentials from distinct bindings.
    async function connection(service: HttpService): Promise<HttpConnection> {
      const { baseURL, profile, authHeader, resolveSecret } = service
      async function credential(scope: AbortSignal) {
        checkIssuer(baseURL, profile, row.routes ?? [])
        const token = resolveSecret ? await bounded(scope, 5000, resolveSecret) : service.token
        scope.throwIfAborted()
        const authorizeHttp = !demo && profile ? httpAuthorization({
          tenant: principal.tenant, id: service === row ? row.id : row.id + ':' + service.id,
          revision: row.revision, baseURL, token, profile, routes: row.routes,
        }) : undefined
        return { token, authorizeHttp }
      }
      return { baseURL, authHeader, ...await credential(signal), refreshCredential: credential }
    }
    const used = new Set(httpExecutionSteps(row.plan, debugStep).map(s => s.service))
    const extra = (row.services ?? []).filter(s => used.has(s.id))
    const [primary, ...others] = await Promise.all([
      used.has(undefined) ? connection(row) : { baseURL: row.baseURL, token: '' },
      ...extra.map(connection),
    ])
    const services = new Map(extra.map((service, index) => [service.id, others[index]]))
    return runHttpPlan(row.plan, values, {
      principal, signal, checkAccess, write, trace, debugStep, repairFields, ...primary, services,
      authorize: id => row.policy.authorize(principal, id),
      ...(demo && { demo: simulate }),
    })
  }

  function plugin(row: HttpBinding, probe = false, trace?: HttpPlanContext['trace'], debugStep?: number) {
    const { id, name, revision, apps, plan } = row
    const { method, path, outputs } = plan.request
    const list = httpList(plan)
    const count = httpSteps(plan).length
    const writing = method !== 'GET'
    const fields = formFields(plan).map(field => field.name)
    const systems = row.services?.length ? (row.services.length + 1) + ' 个服务 · ' : ''
    const summary = writing ? method + ' · 管理员批准后执行，按原请求号核对回执' :
      (count > 1 ? systems + count + ' 步 GET 查询 · 逐步核验记录归属' : 'GET · 只读查询') +
      (plan.review ? ' · ' + plan.review.label + '（应用内审批）' : '') +
      (plan.autoRepairResponse ? ' · 自动核验响应层级变更' : '')
    const entry: StudioPlugin = {
      id: 'connector-' + id, name, version: '1.0.0-' + revision,
      summary, tools: ['http_' + id], refreshOnResume: !writing,
      async execute(ctx) {
        const { principal, app, input, signal, checkAccess } = ctx
        await checkAccess()
        if (writing) {
          const args = httpInput(row, principal, app, input)
          // Draft validation must never submit an approval request or contact a business system.
          if (probe) return JSON.stringify({ validated: true })
          return submit(row, ctx, JSON.stringify(args))
        }
        const reports = trace ?? []
        if (!probe) observers.get(principal)?.(ctx.nodeId, reports)
        const candidate = !probe && candidates.get(principal)
        const target = candidate && candidate.id === id && candidate.revision === revision
          ? { ...row, plan: candidate.plan } : row
        const data = await run(target, principal, app, input, signal, checkAccess, undefined, reports, debugStep).catch(error => {
          if (trace?.length && error instanceof AppError) throw new ProbeStepError(error,
            trace.find(t => t.failed)?.step ?? trace.at(-1)!.step,
            debugStep || trace.some(t => t.responseDrift) ? trace : undefined)
          throw error
        })
        await checkAccess()
        const text = JSON.stringify(Array.isArray(data) ? { items: data } : data)
        if (text.length > 16000) throw new AppError('INVALID_OUTPUT')
        return text
      },
    }
    const catalog: StudioConnectorListing = {
      kind: 'openapi', title: name, summary, category: writing ? '业务写入' : '业务查询',
      input: fields.join('、') || '无业务输入', output: outputs.map(column => column.alias),
      binding: { name, apps, plugin: entry.id, revision, http: { method, path, list, fields, chained: count > 1 } },
    }
    return { entry, catalog }
  }
  return { plugin, run, observe }
}
