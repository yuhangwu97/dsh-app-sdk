import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { identity } from '../../contracts/principal.js'
import { budgetEntryLimit, createBudget, estimateMicrounits, type BudgetOptions } from '../../governance/budget.js'
import { receipt as modelReceipt, registration, usage, type StudioProvider } from './cost.js'

export type StudioBudgetConfig = Pick<BudgetOptions, 'period' | 'ceiling' | 'limits'> & {
  /** Per model invocation, in millionths of CNY. */
  reserve: number
  departments?: Readonly<Record<string, string>>
}
const reference = modelReceipt.pick({ app: true, requestId: true, revision: true, nodeId: true })
export type StudioBudgetRef = z.infer<typeof reference>

/** Administrator projection. Never forward individual entries, member limits or departments. */
export interface StudioBudgetSummary {
  period: string
  ceiling: number
  reserve: number
  spent: number
  held: number
  remaining: number
  pending: number
  count: number
  capacity: number
  slotsRemaining: number
  warnings: ('budget_low' | 'budget_blocked' | 'capacity_low' | 'capacity_full' | 'pending')[]
  allocations: { by: 'application' | 'model'; value: string; held: number; spent: number; committed: number }[]
}

function hash(parts: readonly unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/** Server-only adapter. Keep the tenant ledger separate from console version writes. */
export function createStudioBudget(options: Pick<BudgetOptions, 'tenant' | 'store'> & {
  providers: readonly StudioProvider[]
  budget: StudioBudgetConfig
  managedRoutes?: boolean
}) {
  const { tenant, store, budget, providers } = options
  const settings = z.strictObject({
    period: z.string(), ceiling: z.int(), limits: z.array(z.unknown()).optional(),
    reserve: z.int().positive(),
    departments: z.record(registration.shape.id, z.string().min(1).max(160)
      .refine(s => s.trim() === s && !/[\p{C}]/u.test(s))).optional(),
  }).safeParse(budget)
  if (!settings.success || !Array.isArray(providers) || providers.length > 32 ||
      (!providers.length && options.managedRoutes !== true))
    throw new AppError('INVALID_INPUT')
  const { period, ceiling, reserve } = settings.data
  const ledger = createBudget({ tenant, store, period, ceiling, limits: budget.limits })
  const departments = new Map(Object.entries(settings.data.departments ?? {}))
  const requireDepartment = budget.limits?.some(limit => limit.by === 'department')

  async function summary(): Promise<StudioBudgetSummary> {
    const { spent, held, remaining, entries, allocations } = await ledger.snapshot()
    const count = entries.length
    const slotsRemaining = budgetEntryLimit - count
    const pending = entries.reduce((n, e) => e.billed === null && e.estimated === null ? n + 1 : n, 0)
    const warnings: StudioBudgetSummary['warnings'] = []
    if (remaining < reserve) warnings.push('budget_blocked')
    else if (remaining <= ceiling / 10) warnings.push('budget_low')
    if (!slotsRemaining) warnings.push('capacity_full')
    else if (slotsRemaining <= budgetEntryLimit / 10) warnings.push('capacity_low')
    if (pending) warnings.push('pending')
    return {
      period, ceiling, reserve, spent, held, remaining, pending, count, capacity: budgetEntryLimit,
      slotsRemaining, warnings,
      allocations: allocations.flatMap(({ by, value, held, spent, committed }) =>
        by === 'application' || by === 'model' ? [{ by, value, held, spent, committed }] : []),
    }
  }

  function chargeId(input: StudioBudgetRef) {
    const ref = reference.safeParse(input)
    if (!ref.success) throw new AppError('INVALID_INPUT')
    const { app, revision, requestId, nodeId } = ref.data
    return `studio.${requestId}.${revision}.${hash([tenant, app, requestId, revision, nodeId])}`
  }

  const ids = new Set<string>()
  function wrap(provider: StudioProvider): StudioProvider {
    const parsed = registration.safeParse(provider)
    if (!parsed.success || ids.has(parsed.data.id) || typeof provider.execute !== 'function' ||
        (provider.knowledgeBinding !== undefined && typeof provider.knowledgeBinding !== 'function'))
      throw new AppError('INVALID_INPUT')
    const { id, rates, apps } = parsed.data
    ids.add(id)
    // Validate precision before dispatch, including any separate cache rate.
    estimateMicrounits({ inputTokens: 1, outputTokens: 1, totalTokens: 2, cacheReadTokens: 0 }, rates)
    const execute = provider.execute.bind(provider)
    const wrapped: StudioProvider = {
      ...parsed.data, rates: Object.freeze(rates),
      knowledgeBinding: provider.knowledgeBinding?.bind(provider),
      async execute(ctx, run) {
        const who = identity(ctx.principal)
        const { app, requestId, nodeId, signal } = ctx
        const department = departments.get(who.user)
        if (who.tenant !== tenant || (!department && requireDepartment) || (apps && !apps.includes(app)))
          throw new AppError('DENIED')
        if (!run?.id) throw new AppError('NOT_CONFIGURED')
        const charge = chargeId({ app, requestId, nodeId, revision: run.revision })
        signal.throwIfAborted()
        await ctx.checkAccess()
        signal.throwIfAborted()

        // One immutable claim per request, including across periods and flow revisions.
        // Parallel nodes share a run. Recovery authenticates the original input and owner.
        const key = 'console.budget.run.v1.' + hash([tenant, app, requestId])
        const claim = JSON.stringify([period, who.user, run.revision, run.id])
        if (await store.compareAndSwap(key, null, claim) !== true && await store.read(key) !== claim)
          throw new AppError('REVISION_CONFLICT')
        await ledger.reserve(who, charge, { application: app, department: department ?? 'unassigned' },
          [{ model: id, reserve }])
        try {
          await ctx.checkAccess()
          signal.throwIfAborted()
        } catch (error) {
          // Dispatch provably did not start. Keep the idempotency record.
          await ledger.settle(charge, 0)
          throw error
        }

        // A timeout or invalid receipt after dispatch must leave the reservation open.
        const result = await execute(ctx, run)
        if (result?.usage == null) throw new AppError('MISSING_RECEIPT')
        const parsedUsage = usage.safeParse(result.usage)
        if (!parsedUsage.success || !parsedUsage.data.inputTokens || !parsedUsage.data.outputTokens)
          throw new AppError('INVALID_OUTPUT')
        let estimate
        try { estimate = estimateMicrounits(parsedUsage.data, rates) }
        catch { throw new AppError('INVALID_OUTPUT') }
        if (estimate === null) throw new AppError('MISSING_RECEIPT')
        await ledger.settle(charge, estimate, 'estimated')
        await ctx.checkAccess()
        signal.throwIfAborted()
        return { text: result.text, usage: parsedUsage.data }
      },
    }
    return Object.freeze(wrapped)
  }
  return Object.freeze({
    tenant,
    providers: Object.freeze(providers.map(wrap)),
    snapshot: ledger.snapshot,
    summary,
    async receipt(ref: StudioBudgetRef) {
      const id = chargeId(ref)
      return (await ledger.snapshot()).entries.find(entry => entry.requestId === id) ?? null
    },
    reconcile: (ref: StudioBudgetRef, billed: number) => ledger.settle(chargeId(ref), billed),
  })
}
