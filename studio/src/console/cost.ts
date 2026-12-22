import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { ModelUsage } from '@yuhangwu97/dsh-app-sdk/internal/contracts/model.js'
import { estimateTokenCost, type TokenRates } from '@yuhangwu97/dsh-app-sdk/internal/governance/cost.js'
import type { StudioContext } from './extensions.js'
import type { StudioInvocation } from './invocation.js'

type ProviderResult = {
  text: string
  usage: ModelUsage | null
  /** Server-side accounting only. The ID is a correlation key, never proof of payment. */
  providerRequestId?: string
  responseModel?: string
}
/** Server-side model registration. Rates are CNY per million tokens. */
export interface StudioProvider {
  id: string
  name: string
  model: string
  rates: TokenRates
  demo?: boolean
  protocol?: string
  apps?: readonly string[]
  /** Required for protected knowledge. Return a stable server-side route identity or null to deny this app. */
  knowledgeBinding?(app: string): string | null
  /** Host-owned dispatch identity. Only verified checkpoint resumes may reuse a run. */
  execute(context: StudioContext, run?: Readonly<{ revision: number; id: string }>): ProviderResult | Promise<ProviderResult>
}

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const label = z.string().trim().min(1).max(100).refine(s => !/[\p{C}]/u.test(s))
const count = z.int().nonnegative()
const price = z.number().nonnegative()
export const registration = z.object({
  id: key, name: label, model: label, demo: z.boolean().default(false),
  rates: z.object({
    inputPerMillion: price, outputPerMillion: price, cachedInputPerMillion: price.optional(),
  }),
  protocol: z.enum(['deepseek', 'openai', 'anthropic', 'gemini', 'zhipu']).optional().catch(undefined),
  apps: z.array(key).readonly().optional(),
})
export const usage = z.object({
  inputTokens: count, outputTokens: count, totalTokens: count, cacheReadTokens: count.nullable(),
})
const routeReason = z.enum(['primary', 'economy', 'disabled', 'unhealthy', 'unavailable', 'denied'])
export const receipt = z.strictObject({
  at: z.iso.datetime(), app: key, revision: z.int().positive(), requestId: key,
  nodeId: z.string().min(1).max(160), provider: key, model: label, demo: z.boolean(),
  usage: usage.nullable(), estimate: price.nullable(), routeReason: routeReason.optional(),
})
const routePolicyFields = { primary: key, backup: key, mode: z.enum(['priority', 'economy']) }
const distinctCandidates = ({ primary, backup }: { primary: string; backup: string }) => primary !== backup
export const smartRoutePolicy = z.strictObject(routePolicyFields).refine(distinctCandidates)
export const modelData = z.strictObject({
  provider: key.optional(), changedAtVersion: count, receipts: z.array(receipt).max(500),
  disabled: z.array(key).refine(ids => new Set(ids).size === ids.length).optional(),
  unhealthy: z.array(key).max(32).refine(ids => new Set(ids).size === ids.length).optional(),
  overrides: z.array(z.strictObject({ app: key, provider: key })).max(500)
    .refine(rows => new Set(rows.map(row => row.app)).size === rows.length).optional(),
  strategies: z.array(z.strictObject({ app: key, ...routePolicyFields }).refine(distinctCandidates)).max(500)
    .refine(rows => new Set(rows.map(row => row.app)).size === rows.length).optional(),
  appVersions: z.array(z.strictObject({ app: key, version: count })).max(500)
    .refine(rows => new Set(rows.map(row => row.app)).size === rows.length).optional(),
})
export type ModelData = z.infer<typeof modelData>

export type Route = {
  info: z.infer<typeof registration>
  execute: StudioProvider['execute']
  binding?: StudioProvider['knowledgeBinding']
}
type Strategy = NonNullable<ModelData['strategies']>[number]
type Selection = {
  version: number
  route?: Route
  error?: 'NOT_CONFIGURED' | 'DENIED' | 'MODEL_UNAVAILABLE'
  reason?: z.infer<typeof routeReason>
}

export function modelCostReceipt(
  { id: provider, model, demo, rates }: Route['info'],
  context: Pick<z.infer<typeof receipt>, 'app' | 'revision' | 'requestId' | 'nodeId' | 'routeReason'>,
  reportedUsage: unknown,
) {
  const parsed = usage.nullable().safeParse(reportedUsage)
  if (!parsed.success) throw new AppError('INVALID_OUTPUT')
  let estimate
  try { estimate = estimateTokenCost(parsed.data, rates) }
  catch { throw new AppError('INVALID_OUTPUT') }
  return { ...context, at: new Date().toISOString(), provider, model, demo, usage: parsed.data, estimate }
}

function registerProviders(providers: readonly StudioProvider[]) {
  if (!Array.isArray(providers) || providers.length > 32) throw new AppError('INVALID_INPUT')
  const directory = new Map<string, Route>()
  for (const provider of providers) {
    // Allowlist public fields. Never serialize the host's credentials or executable.
    const result = registration.safeParse(provider)
    if (!result.success || directory.has(result.data.id) || typeof provider.execute !== 'function')
      throw new AppError('INVALID_INPUT')
    if (provider.knowledgeBinding !== undefined && typeof provider.knowledgeBinding !== 'function')
      throw new AppError('INVALID_INPUT')
    directory.set(result.data.id, {
      info: result.data, execute: provider.execute.bind(provider), binding: provider.knowledgeBinding?.bind(provider),
    })
  }
  return directory
}

export function modelCenter(providers: readonly StudioProvider[] = []) {
  const staticRoutes = registerProviders(providers)
  return {
    ...modelDirectory(staticRoutes),
    has: (id: string) => staticRoutes.has(id),
    withManaged(ids: ReadonlySet<string>, providers: readonly StudioProvider[]) {
      const directory = new Map(staticRoutes)
      for (const id of ids) directory.delete(id)
      for (const [id, route] of registerProviders(providers)) {
        if (!ids.has(id)) throw new AppError('INVALID_INPUT')
        // A host configuration change must not repurpose an existing managed ID.
        if (!staticRoutes.has(id)) directory.set(id, route)
      }
      return modelDirectory(directory, ids.size > 0)
    },
  }
}

function modelDirectory(directory: ReadonlyMap<string, Route>, hasManaged = false) {
  function view(data: ModelData) {
    const { appVersions, ...publicData } = data
    const decisions = data.strategies?.map(({ app }) => {
      const { route, reason } = select(data, app)
      return { app, ...(route && { provider: route.info.id }), reason: reason! }
    })
    return {
      ...publicData,
      providers: Array.from(directory.values(), p => structuredClone(p.info)),
      ...(decisions && { decisions }),
    }
  }
  function available(data: ModelData, id: string) {
    return data.disabled?.includes(id) ? undefined : directory.get(id)
  }
  function allows(info: z.infer<typeof registration>, app: string) {
    return !info.apps || info.apps.includes(app)
  }
  function evaluationRoute(data: ModelData, app: string, id: string): Route {
    const route = available(data, id)
    if (!route) throw new AppError('NOT_CONFIGURED')
    if (!allows(route.info, app)) throw new AppError('DENIED')
    return route
  }
  function choose(data: ModelData, id: string, version: number) {
    if (!available(data, id)) throw new AppError('INVALID_INPUT')
    if (data.provider === id) throw new AppError('REVISION_CONFLICT')
    data.provider = id
    data.changedAtVersion = version
  }
  function touchApp(data: ModelData, app: string, version: number) {
    const versions = data.appVersions ??= []
    const previous = versions.find(row => row.app === app)
    if (previous) previous.version = version
    else versions.push({ app, version })
  }
  function touchStrategies(data: ModelData, id: string, version: number) {
    for (const row of data.strategies ?? []) {
      if (row.primary === id || row.backup === id) touchApp(data, row.app, version)
    }
  }
  function touchRoute(data: ModelData, id: string, version: number) {
    if (data.provider === id) data.changedAtVersion = version
    const strategyApps = new Set(data.strategies?.map(row => row.app))
    for (const row of data.overrides ?? []) {
      if (row.provider === id && !strategyApps.has(row.app)) touchApp(data, row.app, version)
    }
    touchStrategies(data, id, version)
  }
  function setUnhealthy(data: ModelData, id: string, unhealthy: boolean, version?: number) {
    const previous = data.unhealthy ?? []
    if (previous.includes(id) === unhealthy) return false
    const next = unhealthy ? [...previous, id] : previous.filter(provider => provider !== id)
    if (next.length) data.unhealthy = next
    else delete data.unhealthy
    if (version !== undefined) touchStrategies(data, id, version)
    return true
  }
  function toggle(data: ModelData, id: string, enabled: boolean, version: number) {
    if (!directory.has(id)) throw new AppError('INVALID_INPUT')
    const disabled = data.disabled ?? []
    const wasEnabled = !disabled.includes(id)
    if (wasEnabled === enabled) throw new AppError('REVISION_CONFLICT')
    if (!enabled) data.disabled = [...disabled, id]
    else if (disabled.length > 1) data.disabled = disabled.filter(provider => provider !== id)
    else delete data.disabled
    touchRoute(data, id, version)
  }
  function chooseApp(data: ModelData, app: string, id: string | null, version: number) {
    if (data.strategies?.some(row => row.app === app)) throw new AppError('REVISION_CONFLICT')
    if (id !== null) {
      const route = available(data, id)
      if (!route) throw new AppError('INVALID_INPUT')
      if (!allows(route.info, app)) throw new AppError('DENIED')
    }
    const overrides = data.overrides ?? []
    if ((overrides.find(row => row.app === app)?.provider ?? null) === id) throw new AppError('REVISION_CONFLICT')
    const next = overrides.filter(row => row.app !== app)
    if (id !== null) next.push({ app, provider: id })
    if (next.length) data.overrides = next
    else delete data.overrides
    // Keep the version on removal so an older inherited response stays invalid.
    touchApp(data, app, version)
  }
  function chooseStrategy(data: ModelData, app: string, policy: z.infer<typeof smartRoutePolicy> | null, version: number) {
    const strategies = data.strategies ?? []
    const previous = strategies.find(row => row.app === app)
    if (policy) {
      const primary = available(data, policy.primary)
      const backup = available(data, policy.backup)
      if (!primary || !backup || !distinctCandidates(policy) || primary.info.demo !== backup.info.demo)
        throw new AppError('INVALID_INPUT')
      if (!allows(primary.info, app) || !allows(backup.info, app)) throw new AppError('DENIED')
      if (previous?.primary === policy.primary && previous.backup === policy.backup && previous.mode === policy.mode)
        throw new AppError('REVISION_CONFLICT')
    } else if (!previous) throw new AppError('REVISION_CONFLICT')
    const next = strategies.filter(row => row.app !== app)
    if (policy) next.push({ app, ...policy })
    if (next.length) data.strategies = next
    else delete data.strategies
    touchApp(data, app, version)
  }
  function selectStrategy(data: ModelData, strategy: Strategy, version: number): Selection {
    const primary = directory.get(strategy.primary)
    const backup = directory.get(strategy.backup)
    // Validate the full policy before allowing a health or enablement fallback.
    if (!primary || !backup) return { version, reason: 'unavailable', error: 'NOT_CONFIGURED' }
    if (!allows(primary.info, strategy.app) || !allows(backup.info, strategy.app) || primary.info.demo !== backup.info.demo)
      return { version, reason: 'denied', error: 'DENIED' }
    const rate = ({ info: { rates } }: Route) => rates.inputPerMillion + rates.outputPerMillion
    const economy = strategy.mode === 'economy'
    const [preferred, alternate] = economy && rate(backup) < rate(primary) ? [backup, primary] : [primary, backup]
    const blocked = ({ info: { id } }: Route) => data.disabled?.includes(id) ? 'disabled'
      : data.unhealthy?.includes(id) ? 'unhealthy' : undefined
    const reason = blocked(preferred)
    if (!reason) return { version, route: preferred, reason: economy ? 'economy' : 'primary' }
    if (!blocked(alternate)) return { version, route: alternate, reason }
    return { version, reason: 'unavailable', error: 'MODEL_UNAVAILABLE' }
  }
  function select(data: ModelData, app: string): Selection {
    const appVersion = data.appVersions?.find(row => row.app === app)?.version ?? 0
    const strategy = data.strategies?.find(row => row.app === app)
    if (strategy) return selectStrategy(data, strategy, appVersion)
    const override = data.overrides?.find(row => row.app === app)
    const id = override?.provider ?? data.provider
    const version = Math.max(override ? 0 : data.changedAtVersion, appVersion)
    const route = id === undefined ? undefined : available(data, id)
    if (!route) return { version, error: id !== undefined || directory.size > 0 || hasManaged ? 'NOT_CONFIGURED' as const : undefined }
    if (!allows(route.info, app)) return { version, error: 'DENIED' as const }
    return { version, route }
  }
  function bindingFor({ version, route }: ReturnType<typeof select>, app: string) {
    if (!route) return
    const scope = route.binding?.(app)
    if (typeof scope !== 'string' || !scope.trim()) return
    const { id, model, demo } = route.info
    return createHash('sha256').update(JSON.stringify([id, model, demo, version, scope])).digest('hex')
  }
  function knowledgeBinding(data: ModelData, app: string) {
    return bindingFor(select(data, app), app)
  }
  function checkpointBinding(selection: ReturnType<typeof select>, app: string) {
    const info = selection.route?.info
    // Managed routes can bind a checkpoint to host-side configuration while
    // existing custom providers without route metadata keep their legacy scope.
    if (selection.reason || info?.protocol || info?.apps) return bindingFor(selection, app)
  }
  // Buffer per invocation, including parallel branches. Commit only with the run record.
  function begin({ route, error, reason }: ReturnType<typeof select>, revision: number, checkpoint?: StudioInvocation['checkpoint']) {
    if (!route && !error) return
    const run = Object.freeze({ revision, id: checkpoint ? 'checkpoint' : randomUUID() })
    const records: ModelData['receipts'] = []
    async function execute(ctx: StudioContext) {
      if (!route) throw new AppError(error ?? 'NOT_CONFIGURED')
      const { app, requestId, nodeId } = ctx
      await ctx.checkAccess()
      const result = await route.execute(ctx, run)
      await ctx.checkAccess()
      if (typeof result?.text !== 'string') throw new AppError('INVALID_OUTPUT')
      records.push(modelCostReceipt(route.info, { app, revision, requestId, nodeId, ...(reason && { routeReason: reason }) }, result.usage))
      return result.text
    }
    function commit(next: ModelData) {
      next.receipts = [...records.toReversed(), ...next.receipts].slice(0, 500)
    }
    return { execute, commit, records }
  }
  return { view, choose, toggle, chooseApp, chooseStrategy, touchRoute, setUnhealthy, select, evaluationRoute, begin,
    knowledgeBinding, checkpointBinding,
    initial: directory.keys().next().value }
}
