import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { identity } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { budgetEntryLimit, createModelCostAccount, estimateMicrounits, type BudgetOptions } from '@yuhangwu97/dsh-app-sdk/internal/governance/budget.js'
import type { PostgresPool } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import { createPostgresModelCostAccount, postgresModelCostSchema } from '@yuhangwu97/dsh-app-sdk/internal/governance/postgres-model-cost.js'
import type { ObservationJournalConfig } from '@yuhangwu97/dsh-app-sdk/internal/governance/model-observation-journal.js'
import { postgresBillSchema } from '@yuhangwu97/dsh-app-sdk/internal/governance/postgres-bill-schema.js'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/adapters/postgres.js'
import { postgresSettlementMigration } from '@yuhangwu97/dsh-app-sdk/internal/governance/postgres-settlement.js'
import { postgresBilling, type PostgresSettlement } from './model-bills.js'
import { registration, usage, type StudioProvider } from './cost.js'
import { modelLedgerView, reference, type StudioBudgetRef } from './model-ledger.js'
import { readProviderEvidence, withProviderObserver, type ProviderEvidence } from './provider-evidence.js'
import { bindStudioDispatch } from './studio-dispatch.js'
export type { ModelLedger, ModelLedgerRow, ModelBill, StudioBudgetRef } from './model-ledger.js'
export { withStudioDispatch, type StudioDispatchProvider } from './studio-dispatch.js'

export type StudioBudgetConfig = Pick<BudgetOptions, 'period' | 'ceiling' | 'limits'> & {
  /** Per model invocation, in millionths of CNY. */
  reserve: number
  departments?: Readonly<Record<string, string>>
}

type LedgerOptions = Pick<BudgetOptions, 'tenant' | 'store' | 'period'> & {
  providers?: readonly StudioProvider[]
  /** Routes whose configured fallback rates are placeholders, not real prices. */
  unpricedProviders?: readonly string[]
}
const upstreamId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,160}$/)
const counts = usage.refine(u => u.inputTokens > 0 && u.outputTokens > 0 &&
  u.inputTokens + u.outputTokens === u.totalTokens && (u.cacheReadTokens ?? 0) <= u.inputTokens)
function evidence(value?: Omit<ProviderEvidence, 'usage'> & { usage?: ProviderEvidence['usage'] | null }) {
  return {
    providerRequestId: upstreamId.safeParse(value?.providerRequestId).data ?? null,
    responseModel: registration.shape.model.safeParse(value?.responseModel).data ?? null,
    usage: counts.safeParse(value?.usage).data ?? null,
  }
}

/** Administrator totals with allocations by application and model. */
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
  const ledger = createModelCostAccount({ tenant, store, period, policy: { ceiling, limits: budget.limits } })
  const { chargeId, modelLedger } = meteredProviders({ tenant, store, period, providers }, ledger, reserve,
    new Map(Object.entries(settings.data.departments ?? {})), budget.limits?.some(limit => limit.by === 'department'))

  async function summary(): Promise<StudioBudgetSummary> {
    const { spent, held, remaining, count, pending, allocations } =
      await ledger.summarize(['application', 'model'])
    const slotsRemaining = budgetEntryLimit - count
    const warnings: StudioBudgetSummary['warnings'] = []
    if (remaining < reserve) warnings.push('budget_blocked')
    else if (remaining <= ceiling / 10) warnings.push('budget_low')
    if (!slotsRemaining) warnings.push('capacity_full')
    else if (slotsRemaining <= budgetEntryLimit / 10) warnings.push('capacity_low')
    if (pending) warnings.push('pending')
    return {
      period, ceiling, reserve, spent, held, remaining, pending, count, capacity: budgetEntryLimit,
      slotsRemaining, warnings, allocations,
    }
  }

  async function entryId(ref: StudioBudgetRef) {
    if (ref.user !== undefined) return chargeId(ref)
    if (!('modelEntries' in ledger)) return chargeId(ref)
    const rows = await ledger.modelEntries()
    const found = rows.filter(row => row.call && row.application === ref.app &&
      row.requestId === ref.requestId && row.call.revision === ref.revision && row.call.nodeId === ref.nodeId)
    if (found.length > 1) throw new AppError('REVISION_CONFLICT')
    return found[0]?.requestId ?? chargeId(ref)
  }
  return Object.freeze({
    tenant,
    providers: modelLedger.providers,
    modelLedger,
    snapshot: ledger.snapshot,
    summary,
    page: ledger.page,
    async receipt(ref: StudioBudgetRef) {
      return ledger.receipt(await entryId(ref))
    },
    reconcile: async (ref: StudioBudgetRef, billed: number) => ledger.settle(await entryId(ref), billed),
  })
}

/** Persistent host-only cost accounting without a spending cap. Omit providers
 * to reopen a period for lookups and settlement without model credentials. */
export function createModelLedger(options: LedgerOptions) {
  const { tenant, store, period } = options
  const ledger = createModelCostAccount({ tenant, store, period })
  return meteredProviders(options, ledger, 0).modelLedger
}

/** Apply once after the base checkpoint schema using the migration role. */
export { postgresSettlementMigration, settlementPeriod } from '@yuhangwu97/dsh-app-sdk/internal/governance/postgres-settlement.js'
export const postgresModelLedgerSchema = postgresModelCostSchema + postgresBillSchema + postgresSettlementMigration

export type { ObservationJournalConfig }
export type { PostgresSettlement } from './model-bills.js'

/** Per-invocation PostgreSQL accounting, using the same pool for claims, receipts and bills. */
export function createPostgresModelLedger(options: Omit<LedgerOptions, 'store'> & {
  pool: PostgresPool; settlement?: PostgresSettlement
  /** Optional, signed write-ahead observations. Call recoverObservations on
   * startup and periodically on each host that has access to the journal. */
  observationJournal?: ObservationJournalConfig
}) {
  const { tenant, period, pool } = options
  const settlement = options.settlement === undefined ? undefined : Object.freeze({ ...options.settlement })
  const account = createPostgresModelCostAccount({ tenant, period, pool, settlement, observationJournal: options.observationJournal })
  const store = postgresCheckpointStore({ tenant, pool })
  const { modelLedger, chargeId } = meteredProviders({ ...options, store }, account, 0)
  const { reconcile, ...batches } = postgresBilling(account, tenant, period, chargeId, settlement)
  return Object.freeze({
    ...modelLedger, batches: Object.freeze(batches), recoverObservations: account.recoverObservations,
    async reconcile(ref: StudioBudgetRef, bill: Parameters<typeof account.reconcileModel>[1], checkAccess?: () => Promise<void>) {
      await reconcile(ref, bill, checkAccess)
      const row = await modelLedger.receipt(ref)
      if (!row) throw new AppError('MISSING_RECEIPT')
      return row
    },
  })
}

function meteredProviders(options: LedgerOptions,
  ledger: ReturnType<typeof createModelCostAccount> | ReturnType<typeof createPostgresModelCostAccount>,
  reserve: number, departments = new Map<string, string>(), requireDepartment = false) {
  const { tenant, store, period, providers = [] } = options
  const unpriced = z.array(registration.shape.id).max(32).safeParse(options.unpricedProviders ?? [])
  if (!unpriced.success || !Array.isArray(providers) || providers.length > 32) throw new AppError('INVALID_INPUT')
  const missingPrices = new Set(unpriced.data)
  function chargeId(input: StudioBudgetRef) {
    const ref = reference.safeParse(input)
    if (!ref.success) throw new AppError('INVALID_INPUT')
    const { app, revision, requestId, nodeId } = ref.data
    // requestId is client-chosen; include the member so another member's run with
    // the same app/requestId cannot occupy this ledger entry.
    return `studio.${requestId}.${revision}.${hash([tenant, input.user ?? null, app, requestId, revision, nodeId])}`
  }

  const ids = new Set<string>()
  function wrap(provider: StudioProvider): StudioProvider {
    const parsed = registration.safeParse(provider)
    if (!parsed.success || ids.has(parsed.data.id) || typeof provider.execute !== 'function' ||
        (provider.knowledgeBinding !== undefined && typeof provider.knowledgeBinding !== 'function'))
      throw new AppError('INVALID_INPUT')
    const { id, rates, apps, model } = parsed.data
    const prices = missingPrices.has(id) ? null : rates
    ids.add(id)
    // Validate precision before dispatch, including any separate cache rate.
    estimateMicrounits({ inputTokens: 1, outputTokens: 1, totalTokens: 2, cacheReadTokens: 0 }, rates)
    const execute = bindStudioDispatch(provider)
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
        const { revision } = run
        const charge = chargeId({ app, requestId, nodeId, revision, user: who.user })
        signal.throwIfAborted()
        await ctx.checkAccess()
        signal.throwIfAborted()

        // One immutable claim per member and request, including across periods and
        // flow revisions. requestId is client-chosen, so the member is part of the
        // key; the claim still binds period, user, revision and run. Parallel
        // nodes share a run. Recovery authenticates the original input and owner.
        const key = 'console.budget.run.v2.' + hash([tenant, who.user, app, requestId])
        const claim = JSON.stringify([period, who.user, revision, run.id])
        if (await store.compareAndSwap(key, null, claim) !== true && await store.read(key) !== claim)
          throw new AppError('REVISION_CONFLICT')
        await ledger.reserveModel(who, charge, { application: app, department: department ?? 'unassigned' },
          { model: id, reserve }, { requestId, revision, nodeId, model, rates: prices })
        let dispatched = false
        let pending: ReturnType<typeof ledger.observeModel> | undefined
        const context = 'recoverObservations' in ledger && ledger.recoverObservations
          ? withProviderObserver(ctx, value => pending ??= ledger.observeModel(charge, evidence(value)))
          : ctx
        let result
        try {
          await ctx.checkAccess()
          signal.throwIfAborted()
          result = await execute(context, run, () => { dispatched = true })
        } catch (error) {
          // Only this invocation's marker is authoritative. Keep the original claim and row.
          await (pending ?? ledger.observeModel(charge, dispatched ? evidence(readProviderEvidence(error)) : 'not_dispatched'))
          throw error
        }

        // Persist usage before any further access check, business parsing or console commit.
        const observed = evidence(result)
        const row = await (pending ?? ledger.observeModel(charge, observed))
        if (!observed.usage) throw new AppError(result?.usage == null ? 'MISSING_RECEIPT' : 'INVALID_OUTPUT')
        if (reserve && row.estimated === null) throw new AppError('MISSING_RECEIPT')
        await ctx.checkAccess()
        signal.throwIfAborted()
        return { text: result.text, usage: observed.usage,
          ...(observed.providerRequestId && { providerRequestId: observed.providerRequestId }),
          ...(observed.responseModel && { responseModel: observed.responseModel }) }
      },
    }
    return Object.freeze(wrapped)
  }
  const wrapped = Object.freeze(providers.map(wrap))
  if (unpriced.data.some(id => !ids.has(id))) throw new AppError('INVALID_INPUT')
  return { chargeId, modelLedger: modelLedgerView(tenant, period, wrapped, ledger, chargeId) }
}
