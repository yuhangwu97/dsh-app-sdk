import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { PostgresConnection } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import type { createPostgresModelCostAccount } from '@yuhangwu97/dsh-app-sdk/internal/governance/postgres-model-cost.js'
import { reference, type ModelBill, type StudioBudgetRef } from './model-ledger.js'

import type { SettlementScope } from '@yuhangwu97/dsh-app-sdk/internal/governance/postgres-settlement.js'
import { isSupplierStatement, type SupplierBillEvidence, type SupplierStatement } from './supplier-statement.js'

/** Bind a new period to one supplier account. Only the trusted host supplies the statement. */
export type PostgresSettlement = SettlementScope & { statement?: SupplierStatement }
export type SettlementRole = 'maker' | 'checker'
type Account = ReturnType<typeof createPostgresModelCostAccount>
type Entry = Awaited<ReturnType<Account['modelReceipt']>>
const id = z.string().regex(/^[a-zA-Z0-9_.:-]{1,160}$/)
const amount = z.int().nonnegative()
const scope = { app: reference.shape.app, batchId: id, period: z.string().min(1).max(160) }
const databaseText = (s: string) => !/[\0\p{Cs}]/u.test(s)
const line = z.strictObject({
  ref: reference.refine(r => databaseText(r.nodeId)), billId: id, billed: amount, providerRequestId: id.optional(),
})
const text = z.string().min(1).max(256).refine(s => s.trim() === s && databaseText(s))
const items = z.array(line).min(1).max(200)
export const importBills = z.strictObject({ op: z.literal('import'), ...scope, items })
export const readBatch = z.strictObject({ op: z.literal('batch'), ...scope })
export const resolveBill = z.strictObject({
  op: z.literal('resolve'), ...scope, billId: id, decision: z.enum(['accept', 'reject']), note: text,
})
const command = z.discriminatedUnion('op', [importBills, readBatch, resolveBill])
type Command = z.infer<typeof command>
type Item = z.infer<typeof line>
const reason = z.enum(['MISSING_RECEIPT','NOT_DISPATCHED','IN_PROGRESS','PROVIDER_MISMATCH',
  'BILL_CONFLICT','PENDING_DIFFERENCE'])
type Reason = z.infer<typeof reason>
const status = z.enum(['matched','pending_review','difference','conflict','accepted','rejected'])
type Status = z.infer<typeof status>
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function conflict(): never { throw new AppError('REVISION_CONFLICT') }
function invalid(): never { throw new AppError('INVALID_INPUT') }

function validateRow(row: Entry, bill: ModelBill): Reason | null {
  if (!row?.call) return 'MISSING_RECEIPT'
  const { observation, billId } = row.call
  if (!observation) return 'IN_PROGRESS'
  if (observation === 'not_dispatched') return 'NOT_DISPATCHED'
  if ((observation.providerRequestId ?? undefined) !== bill.providerRequestId) return 'PROVIDER_MISMATCH'
  if (billId && (billId !== bill.billId || row.billed !== bill.billed)) return 'BILL_CONFLICT'
  return null
}

function matchesUsage(row: Entry, source: Pick<SupplierBillEvidence, 'model' | 'inputTokens' | 'outputTokens'>) {
  const observation = row?.call?.observation
  return observation && observation !== 'not_dispatched' && observation.usage &&
    (observation.responseModel ?? row?.call?.model) === source.model &&
    observation.usage.inputTokens === source.inputTokens && observation.usage.outputTokens === source.outputTokens
}

function project(row: Record<string, unknown>) {
  const billed = amount.parse(Number(row.billed))
  const estimated = row.estimated === null ? null : amount.parse(Number(row.estimated))
  return {
    ...(row.source_scope != null && { reviewedBy: text.nullable().parse(row.decided_by) }),
    ref: reference.parse(row.ref), billId: id.parse(row.bill_id), billed,
    providerRequestId: id.nullable().parse(row.provider_request_id), estimated,
    delta: estimated === null ? null : billed - estimated,
    status: status.parse(row.status), reason: reason.nullable().parse(row.reason), note: text.nullable().parse(row.note),
  }
}

// Header uniqueness serializes identical imports. Lock model rows in
// charge order, then acquire bill identities in bill order across all periods.
export function postgresBilling(account: Account, tenant: string, period: string,
  chargeId: (ref: StudioBudgetRef) => string, settlement?: PostgresSettlement) {
  const statement = settlement?.statement
  if (statement !== undefined && (!isSupplierStatement(statement) || statement.account !== settlement?.account ||
      statement.supplier !== settlement?.supplier)) invalid()
  const sourceScope = settlement && hash([settlement.supplier, settlement.account])
  const key = (billId: string) => 'budget.bill.v1.' + hash([tenant, billId])
  const pending = async (c: PostgresConnection, charge: string) => (await c.query(
    `SELECT 1 FROM dsh_app.model_bill_lines WHERE tenant=$1 AND period=$2 AND charge_id=$3 AND status IN ('difference','pending_review')`,
    [tenant, period, charge])).rows.length > 0

  // No bypass through the original single-bill endpoint. A discrepancy
  // requires a durable decision on a batch line, including unpriced usage.
  async function reconcile(ref: StudioBudgetRef, bill: ModelBill, checkAccess?: () => Promise<void>) {
    if (settlement) throw new AppError('DENIED')
    const charge = chargeId(ref)
    return account.transaction(async tx => {
      const row = await tx.modelReceipt(charge)
      if (!row) throw new AppError('MISSING_RECEIPT')
      if (validateRow(row, bill) || (!row.call?.billId && row.estimated !== bill.billed) ||
          await pending(tx.connection, charge)) conflict()
      const settled = await tx.reconcileModel(charge, bill)
      await checkAccess?.()
      return settled
    })
  }

  async function execute(input: Command, actor: string, checkAccess?: () => Promise<void>, role?: SettlementRole) {
    const parsed = command.safeParse(input)
    if (!parsed.success || !text.safeParse(actor).success) invalid()
    const data = parsed.data
    if (data.period !== period) conflict()
    if (settlement && (role !== 'maker' && role !== 'checker' ||
        data.op === 'import' && role !== 'maker' || data.op === 'resolve' && role !== 'checker'))
      throw new AppError('DENIED')
    const { app, batchId } = data
    const values = [tenant, period, app, batchId]
    const where = 'tenant=$1 AND period=$2 AND application=$3 AND batch_id=$4'
    const hold = (charge: string) => JSON.stringify(['difference', period, app, batchId, charge])
    const ordered = data.op === 'import' ? data.items.map((item, position) => ({
      item, position, charge: chargeId(item.ref),
    })) : []
    if (ordered.some(({ item }) => item.ref.app !== app) ||
        new Set(ordered.map(x => x.charge)).size !== ordered.length ||
        new Set(ordered.map(x => x.item.billId)).size !== ordered.length ||
        !Number.isSafeInteger(ordered.reduce((sum, x) => sum + x.item.billed, 0))) invalid()
    // Validate the entire submission against an independently pinned export
    // before acquiring locks. A caller cannot submit or change its own evidence.
    const evidence = new Map<string, SupplierBillEvidence>()
    if (settlement) for (const { item } of ordered) {
      const source = statement?.lookup(item.billId)
      if (!source || source.billed !== item.billed || source.providerRequestId !== item.providerRequestId)
        throw new AppError('INSUFFICIENT_EVIDENCE')
      evidence.set(item.billId, source)
    }
    return account.transaction(async tx => {
      const c = tx.connection
      const fingerprint = data.op === 'import' ? hash(data.items) : null
      const created = fingerprint && (await c.query(
        `INSERT INTO dsh_app.model_bill_batches (tenant,period,application,batch_id,fingerprint,imported_by,
           supplier,supplier_account,statement_sha256)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING 1`,
        [...values, fingerprint, actor, settlement?.supplier ?? null, settlement?.account ?? null, statement?.sha256 ?? null])).rows.length
      const header = (await c.query(`SELECT * FROM dsh_app.model_bill_batches WHERE ${where}`, values)).rows[0]
      if (!header) throw new AppError('MISSING_RECEIPT')
      if (fingerprint && header.fingerprint !== fingerprint) conflict()
      if (settlement) {
        if (header.supplier !== settlement.supplier || header.supplier_account !== settlement.account ||
            !header.statement_sha256 || (fingerprint && header.statement_sha256 !== statement?.sha256)) conflict()
        if (data.op === 'resolve' && header.imported_by === actor) throw new AppError('DENIED')
      } else if (header.supplier != null) conflict()

      async function record(item: Item, position: number, charge: string, row: Entry) {
        const { ref, ...bill } = item
        const source = evidence.get(bill.billId)
        const usage = source && { model: source.model, inputTokens: source.inputTokens, outputTokens: source.outputTokens }
        let problem = validateRow(row, bill)
        if (!problem && usage && !matchesUsage(row, usage)) problem = 'PROVIDER_MISMATCH'
        let state: Status = 'conflict'
        if (!problem && row) {
          if (await pending(c, charge)) problem = 'PENDING_DIFFERENCE'
          else if (row.call?.billId) state = 'matched'
          else if (!settlement && row.estimated === bill.billed) {
            try {
              await tx.reconcileModel(charge, bill)
              state = 'matched'
            } catch (error) {
              if (!(error instanceof AppError && error.code === 'REVISION_CONFLICT')) throw error
              problem = 'BILL_CONFLICT'
            }
          } else {
            // Reserve the supplier line across both the new and legacy stores.
            const claim = await c.query(
              `INSERT INTO dsh_app.checkpoints AS t (tenant,key,value) VALUES ($1,$2,$3)
               ON CONFLICT (tenant,key) DO UPDATE SET value=EXCLUDED.value WHERE t.value='null' RETURNING 1`,
              [tenant, key(bill.billId), hold(charge)])
            if (claim.rows.length) state = row.estimated === bill.billed ? 'pending_review' : 'difference'
            else problem = 'BILL_CONFLICT'
          }
        }
        await c.query(
          `INSERT INTO dsh_app.model_bill_lines (tenant,period,application,batch_id,position,charge_id,
            ref,bill_id,provider_request_id,billed,estimated,status,reason,source_scope,source_usage)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb)`,
          [...values, position, charge, JSON.stringify(ref), bill.billId, bill.providerRequestId ?? null,
            bill.billed, row?.estimated ?? null, state, problem, sourceScope ?? null, usage ? JSON.stringify(usage) : null])
      }

      if (created) {
        const originals = new Map<string, Entry>()
        for (const { charge } of ordered.sort((a, b) => a.charge < b.charge ? -1 : 1))
          originals.set(charge, await tx.modelReceipt(charge))
        for (const { item, position, charge } of ordered.sort((a, b) => a.item.billId < b.item.billId ? -1 : 1))
          await record(item, position, charge, originals.get(charge)!)
      }
      if (data.op === 'resolve') {
        const { decision, billId, note } = data
        const raw = (await c.query(`SELECT * FROM dsh_app.model_bill_lines WHERE ${where} AND bill_id=$5 FOR UPDATE`,
          [...values, billId])).rows[0]
        if (!raw) throw new AppError('MISSING_RECEIPT')
        const item = project(raw)
        const next = decision === 'accept' ? 'accepted' : 'rejected'
        if (item.status === 'difference' || item.status === 'pending_review') {
          const charge = chargeId(item.ref)
          if (item.ref.app !== app || raw.charge_id !== charge) conflict()
          const original = await tx.modelReceipt(charge)
          const bill = { billId, billed: item.billed, providerRequestId: item.providerRequestId ?? undefined }
          if (validateRow(original, bill) || original?.estimated !== item.estimated || original.call?.billId) conflict()
          if (settlement) {
            const usage = z.strictObject({ model: z.string(), inputTokens: amount, outputTokens: amount }).parse(raw.source_usage)
            if (raw.source_scope !== sourceScope || !matchesUsage(original, usage)) conflict()
            // A replaced or unavailable export must never authorize a new payment.
            // Historical reads, repeat decisions and rejection need only durable evidence.
            if (decision === 'accept') {
              const verified = statement?.lookup(billId)
              if (!verified || verified.sha256 !== header.statement_sha256 || verified.billed !== item.billed ||
                  verified.providerRequestId !== item.providerRequestId || !matchesUsage(original, verified))
                throw new AppError('INSUFFICIENT_EVIDENCE')
            }
          }
          const released = await c.query(
            "UPDATE dsh_app.checkpoints SET value='null' WHERE tenant=$1 AND key=$2 AND value=$3 RETURNING 1",
            [tenant, key(billId), hold(charge)])
          if (!released.rows.length) conflict()
          if (decision === 'accept') await tx.reconcileModel(charge, bill)
          await c.query(`UPDATE dsh_app.model_bill_lines SET status=$6,decided_by=$7,
            decided_at=statement_timestamp(),note=$8 WHERE ${where} AND bill_id=$5`,
          [...values, billId, next, actor, note])
        } else if (item.status !== next || item.note !== note || (settlement && raw.decided_by !== actor)) conflict()
      }

      const rows = (await c.query(`SELECT * FROM dsh_app.model_bill_lines WHERE ${where} ORDER BY position`, values)).rows
      const lines = rows.map(project)
      if (!lines.length || lines.some(i => i.ref.app !== app)) throw new AppError('INVALID_OUTPUT')
      const count = (s: Status) => lines.filter(i => i.status === s).length
      const billed = lines.reduce((sum, i) => sum + (i.status === 'matched' || i.status === 'accepted' ? i.billed : 0), 0)
      await checkAccess?.()
      const audit = settlement && {
        importedBy: text.parse(header.imported_by), statementSha256: z.string().regex(/^[a-f0-9]{64}$/).parse(header.statement_sha256),
        supplier: settlement.supplier, account: settlement.account, currency: 'CNY', pendingReview: count('pending_review'),
      }
      return { period, app, batchId, ...audit, matched: count('matched'), differences: count('difference'),
        conflicts: count('conflict'), accepted: count('accepted'), rejected: count('rejected'), billed, items: lines }
    })
  }
  return { execute, reconcile, requiresSettlementRole: Boolean(settlement) }
}
