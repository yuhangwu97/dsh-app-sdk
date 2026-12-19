import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import type { ModelUsage } from '../../contracts/model.js'
import { estimateTokenCost, type TokenRates } from '../../governance/cost.js'
import type { StudioContext } from './extensions.js'
import type { StudioInvocation } from './invocation.js'

type ProviderResult = { text: string; usage: ModelUsage | null }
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
export const receipt = z.strictObject({
  at: z.iso.datetime(), app: key, revision: z.int().positive(), requestId: key,
  nodeId: z.string().min(1).max(160), provider: key, model: label, demo: z.boolean(),
  usage: usage.nullable(), estimate: price.nullable(),
})
export const modelData = z.strictObject({
  provider: key.optional(), changedAtVersion: count, receipts: z.array(receipt).max(500),
  disabled: z.array(key).refine(ids => new Set(ids).size === ids.length).optional(),
  overrides: z.array(z.strictObject({ app: key, provider: key })).max(500)
    .refine(rows => new Set(rows.map(row => row.app)).size === rows.length).optional(),
  appVersions: z.array(z.strictObject({ app: key, version: count })).max(500)
    .refine(rows => new Set(rows.map(row => row.app)).size === rows.length).optional(),
})
type ModelData = z.infer<typeof modelData>

type Route = {
  info: z.infer<typeof registration>
  execute: StudioProvider['execute']
  binding?: StudioProvider['knowledgeBinding']
}

export function modelCostReceipt(
  { id: provider, model, demo, rates }: Route['info'],
  context: Pick<z.infer<typeof receipt>, 'app' | 'revision' | 'requestId' | 'nodeId'>,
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
    return {
      ...publicData,
      providers: Array.from(directory.values(), p => structuredClone(p.info)),
    }
  }
  function available(data: ModelData, id: string) {
    return data.disabled?.includes(id) ? undefined : directory.get(id)
  }
  function allows(info: z.infer<typeof registration>, app: string) {
    return !info.apps || info.apps.includes(app)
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
  function touchRoute(data: ModelData, id: string, version: number) {
    if (data.provider === id) data.changedAtVersion = version
    for (const row of data.overrides ?? []) {
      if (row.provider === id) touchApp(data, row.app, version)
    }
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
  function select(data: ModelData, app: string) {
    const override = data.overrides?.find(row => row.app === app)
    const id = override?.provider ?? data.provider
    const version = Math.max(override ? 0 : data.changedAtVersion,
      data.appVersions?.find(row => row.app === app)?.version ?? 0)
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
    if (info?.protocol || info?.apps) return bindingFor(selection, app)
  }
  // Buffer per invocation, including parallel branches. Commit only with the run record.
  function begin({ route, error }: ReturnType<typeof select>, revision: number, checkpoint?: StudioInvocation['checkpoint']) {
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
      records.push(modelCostReceipt(route.info, { app, revision, requestId, nodeId }, result.usage))
      return result.text
    }
    function commit(next: ModelData) {
      next.receipts = [...records.toReversed(), ...next.receipts].slice(0, 500)
    }
    return { execute, commit, records }
  }
  return { view, choose, toggle, chooseApp, touchRoute, select, begin, knowledgeBinding, checkpointBinding,
    initial: directory.keys().next().value }
}
