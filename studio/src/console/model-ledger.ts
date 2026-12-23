import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { ModelUsage } from '@yuhangwu97/dsh-app-sdk/internal/contracts/model.js'
import type { createPostgresModelCostAccount } from '@yuhangwu97/dsh-app-sdk/internal/governance/postgres-model-cost.js'
import type { createModelCostAccount } from '@yuhangwu97/dsh-app-sdk/internal/governance/budget.js'
import { receipt, type StudioProvider } from './cost.js'

type Account = ReturnType<typeof createModelCostAccount> | ReturnType<typeof createPostgresModelCostAccount>
type Entry = NonNullable<Awaited<ReturnType<Account['modelReceipt']>>>
// `user` is optional for compatibility; when omitted, receipt/reconcile resolve
// a unique matching entry from the ledger's own rows.
export const reference = receipt.pick({ app: true, requestId: true, revision: true, nodeId: true })
  .extend({ user: z.string().min(1).max(160).optional() })
export type StudioBudgetRef = z.infer<typeof reference>
export type ModelBill = Parameters<Account['reconcileModel']>[1]

const statuses = z.enum(['unknown', 'not_dispatched', 'estimated', 'unverified', 'billed'])
const filter = z.strictObject({ app: reference.shape.app.optional() })
const pageQuery = filter.extend({
  status: z.union([statuses, z.literal('all')]).default('all'),
  offset: z.int().nonnegative().default(0), limit: z.int().positive().max(100).default(50),
})

/** The budget's model dimension is the provider route ID. Preserve the actual
 * configured model separately from both the route and the upstream alias. */
function project(row: Entry) {
  const { call, application: app, model: provider, reserve, estimated, billed } = row
  if (!call) throw new AppError('MISSING_RECEIPT')
  const { requestId, revision, nodeId, model, rates, observation, createdAt, updatedAt, billId } = call
  const evidence = observation === 'not_dispatched' ? undefined : observation
  const status: z.infer<typeof statuses> = observation === 'not_dispatched' ? 'not_dispatched'
    : billId ? 'billed' : billed !== null ? 'unverified' : estimated !== null ? 'estimated' : 'unknown'
  return {
    ref: { app, requestId, revision, nodeId }, provider, model, rates, status,
    awaitingObservation: observation === undefined, interruptedAt: call.interruptedAt ?? null,
    responseModel: evidence?.responseModel ?? null, providerRequestId: evidence?.providerRequestId ?? null,
    usage: evidence?.usage ?? null, reserve, estimated, billed, billId: billId ?? null, createdAt, updatedAt,
  }
}
export type ModelLedgerRow = ReturnType<typeof project>

function addUsage(total: ModelUsage, usage: ModelUsage) {
  total.inputTokens += usage.inputTokens
  total.outputTokens += usage.outputTokens
  total.totalTokens += usage.totalTokens
  total.cacheReadTokens = total.cacheReadTokens === null || usage.cacheReadTokens === null
    ? null : total.cacheReadTokens + usage.cacheReadTokens
  if (!Number.isSafeInteger(total.totalTokens)) throw new AppError('RUNTIME_FAILED')
}

/** Server-side finance view. Never expose the underlying checkpoint or a user's
 * other calls to a browser. Legacy rows without an original ref remain budget-only. */
export function modelLedgerView(
  tenant: string, period: string, providers: readonly StudioProvider[], account: Account,
  chargeId: (ref: StudioBudgetRef) => string,
) {
  async function entries(app?: string) {
    if (!('modelEntries' in account)) throw new AppError('NOT_CONFIGURED')
    const entries = await account.modelEntries()
    return entries.filter(row => row.call && (!app || row.application === app))
  }
  async function page(query: z.input<typeof pageQuery> = {}) {
    const parsed = pageQuery.safeParse(query)
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    const { app, status, offset, limit } = parsed.data
    if ('modelPage' in account) {
      const { total, rows } = await account.modelPage(parsed.data)
      return { period, total, offset, limit, rows: rows.map(project) }
    }
    const rows: ModelLedgerRow[] = []
    let total = 0
    for (const row of (await entries(app)).reverse()) {
      const item = project(row)
      if (status !== 'all' && status !== item.status) continue
      if (total >= offset && rows.length < limit) rows.push(item)
      total++
    }
    return { period, total, offset, limit, rows }
  }
  async function summary(query: z.input<typeof filter> = {}) {
    const parsed = filter.safeParse(query)
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    if ('modelSummary' in account) return account.modelSummary(parsed.data)
    const rows = await entries(parsed.data.app)
    const usage: ModelUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 }
    const totals = {
      period, count: rows.length, unknown: 0, notDispatched: 0, estimatedCount: 0, unverified: 0,
      billedCount: 0, held: 0, estimated: 0, unverifiedAmount: 0, billed: 0, spent: 0, usage, usageCount: 0,
    }
    for (const row of rows) {
      const item = project(row)
      if (item.usage) {
        addUsage(usage, item.usage)
        totals.usageCount++
      }
      switch (item.status) {
        case 'unknown': totals.unknown++; totals.held += item.reserve; break
        case 'not_dispatched': totals.notDispatched++; break
        case 'estimated': totals.estimatedCount++; totals.estimated += item.estimated!; break
        case 'unverified': totals.unverified++; totals.unverifiedAmount += item.billed!; break
        case 'billed': totals.billedCount++; totals.billed += item.billed!; break
      }
    }
    totals.spent = totals.estimated + totals.unverifiedAmount + totals.billed
    return totals
  }
  async function entryId(ref: StudioBudgetRef) {
    if (ref.user !== undefined) return chargeId(ref)
    const rows = await entries(ref.app)
    const found = rows.filter(row => row.requestId === ref.requestId &&
      row.call?.revision === ref.revision && row.call?.nodeId === ref.nodeId)
    if (found.length > 1) throw new AppError('REVISION_CONFLICT')
    return found[0]?.requestId ?? chargeId(ref)
  }
  return Object.freeze({
    tenant, period, providers, page, summary,
    async receipt(ref: StudioBudgetRef) {
      const row = await account.modelReceipt(await entryId(ref))
      return row?.call ? project(row) : null
    },
    /** Host-only. First verify the interrupted worker has stopped and cannot return a late result. */
    async confirmInterrupted(ref: StudioBudgetRef) {
      return project(await account.observeModel(await entryId(ref), 'interrupted'))
    },
    async reconcile(ref: StudioBudgetRef, bill: ModelBill, checkAccess?: () => Promise<void>) {
      await checkAccess?.()
      return project(await account.reconcileModel(await entryId(ref), bill))
    },
  })
}

export type ModelLedger = ReturnType<typeof modelLedgerView>
