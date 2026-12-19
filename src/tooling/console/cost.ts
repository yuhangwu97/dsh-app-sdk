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
})
type ModelData = z.infer<typeof modelData>

export function modelCenter(providers: readonly StudioProvider[] = []) {
  if (!Array.isArray(providers) || providers.length > 32) throw new AppError('INVALID_INPUT')
  const directory = new Map<string, {
    info: z.infer<typeof registration>; execute: StudioProvider['execute']; binding?: StudioProvider['knowledgeBinding']
  }>()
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
  function view(data: ModelData) {
    return {
      ...data,
      providers: Array.from(directory.values(), p => structuredClone(p.info)),
    }
  }
  function choose(data: ModelData, id: string, version: number) {
    if (!directory.has(id)) throw new AppError('INVALID_INPUT')
    if (data.provider === id) throw new AppError('REVISION_CONFLICT')
    data.provider = id
    data.changedAtVersion = version
  }
  function knowledgeBinding(data: ModelData, app: string) {
    const route = data.provider && directory.get(data.provider)
    if (!route) return
    const { id, model, demo } = route.info
    const scope = route.binding?.(app)
    if (typeof scope !== 'string' || !scope.trim()) return
    return createHash('sha256').update(JSON.stringify([id, model, demo, data.changedAtVersion, scope])).digest('hex')
  }
  // Buffer per invocation, including parallel branches. Commit only with the run record.
  function begin(data: ModelData, revision: number, checkpoint?: StudioInvocation['checkpoint']) {
    if (!directory.size && !data.provider) return
    const selected = data.provider && directory.get(data.provider)
    const run = Object.freeze({ revision, id: checkpoint ? 'checkpoint' : randomUUID() })
    const records: ModelData['receipts'] = []
    async function execute(ctx: StudioContext) {
      if (!selected) throw new AppError('NOT_CONFIGURED')
      const { id: provider, model, rates, demo } = selected.info
      const { app, requestId, nodeId } = ctx
      const result = await selected.execute(ctx, run)
      const parsed = usage.nullable().safeParse(result?.usage)
      if (!parsed.success || typeof result?.text !== 'string') throw new AppError('INVALID_OUTPUT')
      let estimate
      try { estimate = estimateTokenCost(parsed.data, rates) }
      catch { throw new AppError('INVALID_OUTPUT') }
      records.push({ at: new Date().toISOString(), app, revision, requestId, nodeId,
        provider, model, demo, usage: parsed.data, estimate })
      return result.text
    }
    function commit(next: ModelData) {
      next.receipts = [...records.reverse(), ...next.receipts].slice(0, 500)
    }
    return { execute, commit, records, provider: selected ? selected.info : null }
  }
  return { view, choose, begin, knowledgeBinding, initial: directory.keys().next().value }
}
