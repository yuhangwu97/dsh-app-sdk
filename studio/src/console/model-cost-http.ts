import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { modelCostHttpHandler } from '@yuhangwu97/dsh-app-sdk/internal/gateway/http.js'
import { importBills, readBatch, resolveBill, type postgresBilling, type SettlementRole } from './model-bills.js'
import { reference, type ModelLedger } from './model-ledger.js'

const period = z.string().min(1).max(160)
const externalId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,160}$/)
const request = z.discriminatedUnion('op', [
  importBills, readBatch, resolveBill,
  z.strictObject({ op: z.literal('summary'), period, app: reference.shape.app.optional() }),
  z.strictObject({ op: z.literal('receipt'), period, ref: reference }),
  z.strictObject({
    op: z.literal('reconcile'), period, ref: reference, billId: externalId,
    billed: z.int().nonnegative(), providerRequestId: externalId.optional(),
  }),
])

/** An absent app on summary requests means tenant-wide access. Never delegate
 * this check to an applicant or conversation-review authorization policy. */
export type ModelCostScope = Readonly<{
  tenant: string
  period: string
  operation: z.infer<typeof request>['op']
  app?: string
}>

export function createModelCostHandler({ ledger, authorize }: {
  ledger: ModelLedger & { batches?: Pick<ReturnType<typeof postgresBilling>, 'execute' | 'requiresSettlementRole'> }
  /** Batch operations require a stable, server-authenticated accounting identity. */
  authorize(session: string, scope: ModelCostScope, signal: AbortSignal):
    boolean | { actor: string; role?: SettlementRole } | Promise<boolean | { actor: string; role?: SettlementRole }>
}) {
  if (!ledger || typeof authorize !== 'function') throw new AppError('INVALID_INPUT')
  return modelCostHttpHandler(async (session, body, signal) => {
    const parsed = request.safeParse(body)
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    const input = parsed.data
    const scope = Object.freeze({
      tenant: ledger.tenant, period: input.period, operation: input.op,
      app: 'ref' in input ? input.ref.app : input.app,
    })
    let actor: string | undefined
    let role: SettlementRole | undefined
    async function checkAccess() {
      signal.throwIfAborted()
      const allowed = await authorize(session, scope, signal)
      const current = typeof allowed === 'object' && allowed ? allowed.actor : undefined
      if (allowed !== true && (typeof current !== 'string' || !current.trim())) throw new AppError('DENIED')
      const currentRole = typeof allowed === 'object' && allowed ? allowed.role : undefined
      if (ledger.batches?.requiresSettlementRole && (!current || current !== current.trim() ||
          current.length > 256 || /[\0\p{Cs}]/u.test(current) || (currentRole !== 'maker' && currentRole !== 'checker')))
        throw new AppError('DENIED')
      if (actor !== undefined && (current !== actor || currentRole !== role)) throw new AppError('DENIED')
      actor = current
      role = currentRole
      signal.throwIfAborted()
    }
    await checkAccess()
    if (input.period !== ledger.period) throw new AppError('REVISION_CONFLICT')
    if (input.op === 'import' || input.op === 'batch' || input.op === 'resolve') {
      if (!ledger.batches) throw new AppError('NOT_CONFIGURED')
      if (!actor) throw new AppError('DENIED')
      const result = await ledger.batches.execute(input, actor, checkAccess, role)
      await checkAccess()
      return result
    }
    if (input.op === 'summary') {
      const totals = await ledger.summary({ app: input.app })
      await checkAccess()
      const { period, count, unknown, notDispatched, estimatedCount, held, estimated, spent, usage, usageCount } = totals
      return {
        period, count, unknown, notDispatched, estimatedCount, held, estimated, spent, usage, usageCount,
        billedCount: totals.billedCount + totals.unverified, billed: totals.billed + totals.unverifiedAmount,
      }
    }
    const row = input.op === 'receipt' ? await ledger.receipt(input.ref) : await ledger.reconcile(input.ref, {
      billId: input.billId, billed: input.billed, providerRequestId: input.providerRequestId,
    }, checkAccess)
    await checkAccess()
    if (!row) throw new AppError('MISSING_RECEIPT')
    const { ref, provider, model, status, reserve, usage, estimated, billed, billId, responseModel, providerRequestId } = row
    return {
      period: ledger.period, ref, provider, model, status: status === 'unverified' ? 'billed' : status,
      reserve, usage, estimated, billed, billId, responseModel, providerRequestId,
    }
  })
}
