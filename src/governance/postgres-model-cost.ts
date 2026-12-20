import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity } from '../contracts/principal.js'
import { acquirePostgres, type PostgresConnection, type PostgresPool } from '../contracts/storage.js'
import { estimateMicrounits, modelCostValidation as fields, type createModelCostAccount } from './budget.js'

import { observationJournal, type ObservationJournalConfig } from './model-observation-journal.js'
import { settlementPeriod, type SettlementScope } from './postgres-settlement.js'
export { postgresModelCostSchema } from './postgres-model-schema.js'

type Entry = z.infer<typeof fields.entry>
type Account = ReturnType<typeof createModelCostAccount>
type ModelCostTransaction = {
  connection: PostgresConnection
  modelReceipt: Account['modelReceipt']
  reconcileModel: Account['reconcileModel']
}

const owner = fields.route.extend({ reserve: z.literal(0) })
const filter = z.strictObject({ app: fields.label.optional() })
const page = filter.extend({
  status: z.enum(['all', 'unknown', 'not_dispatched', 'estimated', 'billed', 'unverified']),
  offset: z.int().nonnegative(), limit: z.int().positive().max(100),
})

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new AppError('INVALID_INPUT')
  return result.data
}

// pg returns int8 and numeric as strings unless the application supplies parsers.
function amount(value: unknown): number {
  if (typeof value !== 'number' && typeof value !== 'bigint' &&
      !(typeof value === 'string' && /^\d+$/.test(value))) throw new AppError('RUNTIME_FAILED')
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 0) throw new AppError('RUNTIME_FAILED')
  return n
}
function optional(value: unknown) { return value === null ? null : amount(value) }
function iso(value: unknown) {
  const date = typeof value === 'string' ? new Date(value) : value
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw new AppError('RUNTIME_FAILED')
  return date.toISOString()
}

function entry(row: Record<string, unknown>): Entry {
  const inputTokens = optional(row.input_tokens)
  const outputTokens = optional(row.output_tokens)
  const usage = inputTokens === null || outputTokens === null ? null : {
    inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cacheReadTokens: optional(row.cache_read_tokens),
  }
  const parsed = fields.entry.safeParse({
    requestId: row.charge_id, application: row.application, department: row.department, user: row.actor,
    model: row.provider, reserve: 0, estimated: optional(row.estimated), billed: optional(row.billed),
    call: {
      requestId: row.request_id, revision: amount(row.revision), nodeId: row.node_id, model: row.model, rates: row.rates,
      createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
      ...(row.interrupted_at !== null && { interruptedAt: iso(row.interrupted_at) }),
      ...(row.bill_id !== null && { billId: row.bill_id }),
      ...(row.observation !== 'pending' && {
        observation: row.observation === 'not_dispatched' ? 'not_dispatched' : {
          providerRequestId: row.provider_request_id, responseModel: row.response_model, usage,
        },
      }),
    },
  })
  if (!parsed.success) throw new AppError('RUNTIME_FAILED')
  return parsed.data
}

const keyFor = (parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

/** Cost-only storage. Share the existing workflow database, tenant and period.
 * Use a new period when moving from a checkpoint ledger. No model credentials are required for reads. */
export function createPostgresModelCostAccount({ tenant, period, pool, settlement, observationJournal: config }: {
  settlement?: SettlementScope
  observationJournal?: ObservationJournalConfig
  tenant: string
  period: string
  pool: PostgresPool
}) {
  validate(fields.label, tenant)
  validate(fields.label, period)
  if (typeof pool?.connect !== 'function') throw new AppError('INVALID_INPUT')
  const { key: periodKey, value: marker } = settlementPeriod(tenant, period, settlement)

  // The original ledger and this one race for the same immutable period key.
  // A read of a new period must not pre-empt the host's choice of budget policy.
  async function checkPeriod(c: PostgresConnection, write: boolean) {
    const check = () => c.query(
      'SELECT value=$3 AS compatible FROM dsh_app.checkpoints WHERE tenant=$1 AND key=$2' + (write ? ' FOR SHARE' : ''),
      [tenant, periodKey, marker])
    let { rows } = await check()
    if (!rows.length) {
      if (!write) return
      const created = await c.query(
        'INSERT INTO dsh_app.checkpoints (tenant,key,value) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1',
        [tenant, periodKey, marker])
      if (created.rows.length) return
      rows = (await check()).rows
    }
    if (rows[0]?.compatible !== true) throw new AppError('RUNTIME_FAILED', 'Budget state or policy mismatch')
  }

  async function session<T>(write: boolean, action: (c: PostgresConnection) => Promise<T>): Promise<T> {
    const c = await acquirePostgres(pool)
    let destroy = false
    try {
      await c.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const binding = await c.query(
        `SELECT 1 FROM dsh_app.bindings b JOIN pg_catalog.pg_roles r ON r.rolname=b.login
         WHERE b.login=session_user AND current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls
         AND b.tenant=$1 AND b.purpose='workflow'`, [tenant])
      if (binding.rows.length !== 1) throw new AppError('DENIED')
      await checkPeriod(c, write)
      const result = await action(c)
      await c.query('COMMIT')
      return result
    } catch (error) {
      try { await c.query('ROLLBACK') } catch { destroy = true }
      if (error instanceof AppError) throw error
      const code = (error as { code?: string } | null)?.code
      if (code === '23505') throw new AppError('REVISION_CONFLICT')
      if (code === '40001' || code === '40P01' || code === '55P03') throw new AppError('TENANT_BUSY')
      throw new AppError('RUNTIME_FAILED')
    } finally {
      c.release(destroy)
    }
  }

  async function receipt(c: PostgresConnection, id: string, lock: boolean) {
    const { rows } = await c.query(
      `SELECT * FROM dsh_app.model_costs WHERE tenant=$1 AND period=$2 AND charge_id=$3${lock ? ' FOR UPDATE' : ''}`,
      [tenant, period, validate(fields.label, id)])
    return rows.length ? entry(rows[0]) : null
  }

  const reserveModel: Account['reserveModel'] = async (who, id, allocation, route, input) => {
    const person = identity(who)
    if (person.tenant !== tenant) throw new AppError('DENIED')
    const user = validate(fields.label, person.user)
    const charge = validate(fields.label, id)
    const { application, department } = validate(fields.account, allocation)
    const chosen = validate(owner, route)
    const call = validate(fields.invocation, input)
    if (/[\0\p{Cs}]/u.test(call.nodeId)) throw new AppError('INVALID_INPUT')
    if (journal) await journal.ready()
    return session(true, async c => {
      const { rows } = await c.query(
        `INSERT INTO dsh_app.model_costs (tenant,period,charge_id,application,department,actor,provider,
           request_id,revision,node_id,model,rates)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) ON CONFLICT DO NOTHING RETURNING 1`,
        [tenant, period, charge, application, department, user, chosen.model, call.requestId, call.revision,
          call.nodeId, call.model, call.rates === null ? null : JSON.stringify(call.rates)])
      if (!rows.length) throw new AppError('REVISION_CONFLICT')
      return chosen
    })
  }

  async function observe(id: string, input: Parameters<Account['observeModel']>[1], replay = false) {
    const interrupted = input === 'interrupted'
    const observation = interrupted ? { usage: null, providerRequestId: null, responseModel: null }
      : validate(fields.observation, input)
    return session(true, async c => {
      const row = await receipt(c, id, true)
      if (!row?.call) throw new AppError('MISSING_RECEIPT')
      if (interrupted && row.call.interruptedAt) return row
      if (row.call.observation !== undefined) {
        // Recovery may race the original writer, including a lost COMMIT reply.
        // Preserve manual interruption decisions and never overwrite a mismatch.
        if (replay && !row.call.interruptedAt && isDeepStrictEqual(row.call.observation, observation)) return row
        throw new AppError('REVISION_CONFLICT')
      }
      const evidence = observation === 'not_dispatched' ? null : observation
      const usage = evidence?.usage
      let estimated = null
      if (usage && row.call.rates) {
        // Preserve valid upstream token counts even when the estimate is out of range.
        try { estimated = estimateMicrounits(usage, row.call.rates) }
        catch (error) {
          if (!(error instanceof AppError && error.code === 'INVALID_INPUT')) throw error
        }
      }
      const { rows } = await c.query(
        `UPDATE dsh_app.model_costs SET observation=$4, provider_request_id=$5, response_model=$6,
           input_tokens=$7, output_tokens=$8, cache_read_tokens=$9, estimated=$10, billed=$11,
           interrupted_at=CASE WHEN $12 THEN statement_timestamp() END, updated_at=statement_timestamp()
         WHERE tenant=$1 AND period=$2 AND charge_id=$3 AND observation='pending' RETURNING *`,
        [tenant, period, id, evidence ? 'observed' : 'not_dispatched', evidence?.providerRequestId ?? null,
          evidence?.responseModel ?? null, usage?.inputTokens ?? null, usage?.outputTokens ?? null,
          usage?.cacheReadTokens ?? null, estimated, evidence ? null : 0, interrupted])
      if (!rows.length) throw new AppError('REVISION_CONFLICT')
      return entry(rows[0])
    })
  }

  const journal = config === undefined ? undefined : observationJournal(config,
    JSON.stringify([tenant, period, marker]), (id, observation) => observe(id, observation, true))
  const observeModel: Account['observeModel'] = async (id, input) => {
    if (!journal) return observe(id, input)
    if (input !== 'interrupted') return journal.observe(id, input)
    const row = await session(false, c => receipt(c, id, false))
    if (!row?.call) throw new AppError('MISSING_RECEIPT')
    if (row.call.interruptedAt) return row
    if (row.call.observation !== undefined) throw new AppError('REVISION_CONFLICT')
    // No SQL locks while reading the journal. observe rechecks under FOR
    // UPDATE if another host completes recovery before the interruption.
    await journal.assertNoEvidence(id)
    return observe(id, input)
  }

  async function reconcile(c: PostgresConnection, id: string, bill: Parameters<Account['reconcileModel']>[1]) {
    const { billId, billed, providerRequestId } = validate(fields.modelBill, bill)
    const row = await receipt(c, id, true)
    if (!row?.call) throw new AppError('MISSING_RECEIPT')
    const { observation, billId: previous } = row.call
    if (!observation || observation === 'not_dispatched' ||
        (observation.providerRequestId ?? undefined) !== providerRequestId ||
        (row.billed !== null && row.billed !== billed) || (previous && previous !== billId))
      throw new AppError('REVISION_CONFLICT')
    if (previous === billId) return row

    // Fence legacy checkpoint-ledger periods too. Both this key and the row update
    // commit in the same transaction. A losing contender can report a per-line conflict.
    const index = 'budget.bill.v1.' + keyFor([tenant, billId])
    const claimed = await c.query(
      `INSERT INTO dsh_app.checkpoints AS target (tenant,key,value) VALUES ($1,$2,$3)
       ON CONFLICT (tenant,key) DO UPDATE SET value=EXCLUDED.value
       WHERE target.value='null' OR target.value=EXCLUDED.value RETURNING 1`,
      [tenant, index, JSON.stringify([period, id])])
    if (!claimed.rows.length) throw new AppError('REVISION_CONFLICT')
    const { rows } = await c.query(
      `UPDATE dsh_app.model_costs SET billed=$4,bill_id=$5,updated_at=statement_timestamp()
       WHERE tenant=$1 AND period=$2 AND charge_id=$3 RETURNING *`,
      [tenant, period, id, billed, billId])
    if (!rows.length) throw new AppError('RUNTIME_FAILED')
    return entry(rows[0])
  }

  // A batch can lock the originals, write its report and settle selected lines
  // together. Callers must take locks in a consistent order across batches.
  function transaction<T>(run: (tx: ModelCostTransaction) => Promise<T>) {
    return session(true, connection => run({
      connection,
      modelReceipt: id => receipt(connection, id, true),
      reconcileModel: (id, bill) => reconcile(connection, id, bill),
    }))
  }

  async function modelPage(query: z.infer<typeof page>) {
    const { app, status, limit, offset } = validate(page, query)
    // Repeatable read keeps total and rows in the same snapshot even for an empty page.
    return session(false, async c => {
      const args: unknown[] = [tenant, period]
      let where = 'WHERE tenant=$1 AND period=$2'
      if (app !== undefined) where += ` AND application=$${args.push(app)}`
      if (status !== 'all') where += ` AND status=$${args.push(status)}`
      const count = await c.query('SELECT count(*) AS total FROM dsh_app.model_costs ' + where, args)
      const result = await c.query(
        `SELECT * FROM dsh_app.model_costs ${where} ORDER BY entry_id DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
        [...args, limit, offset])
      return { total: amount(count.rows[0].total), rows: result.rows.map(entry) }
    })
  }

  async function modelSummary(query: z.infer<typeof filter>) {
    const { app } = validate(filter, query)
    return session(false, async c => {
      const { rows: [row] } = await c.query(
        `SELECT count(*) AS total, count(*) FILTER (WHERE status='unknown') AS unknown_count,
           count(*) FILTER (WHERE status='not_dispatched') AS not_dispatched,
           count(*) FILTER (WHERE status='estimated') AS estimated_count,
           count(*) FILTER (WHERE status='billed') AS billed_count,
           coalesce(sum(estimated) FILTER (WHERE status='estimated'),0) AS estimated,
           coalesce(sum(billed) FILTER (WHERE status='billed'),0) AS billed,
           count(input_tokens) AS usage_count,
           coalesce(sum(input_tokens),0) AS input_tokens, coalesce(sum(output_tokens),0) AS output_tokens,
           CASE WHEN count(input_tokens)=count(cache_read_tokens)
             THEN coalesce(sum(cache_read_tokens),0) END AS cache_read_tokens
         FROM dsh_app.model_costs WHERE tenant=$1 AND period=$2${app === undefined ? '' : ' AND application=$3'}`,
        app === undefined ? [tenant, period] : [tenant, period, app])
      const inputTokens = amount(row.input_tokens), outputTokens = amount(row.output_tokens)
      const estimated = amount(row.estimated), billed = amount(row.billed)
      return {
        period, count: amount(row.total), unknown: amount(row.unknown_count), notDispatched: amount(row.not_dispatched),
        estimatedCount: amount(row.estimated_count), billedCount: amount(row.billed_count),
        unverified: 0, unverifiedAmount: 0, held: 0, estimated, billed, spent: amount(estimated + billed),
        usageCount: amount(row.usage_count),
        usage: {
          inputTokens, outputTokens, totalTokens: amount(inputTokens + outputTokens),
          cacheReadTokens: optional(row.cache_read_tokens),
        },
      }
    })
  }

  return Object.freeze({
    reserveModel, observeModel, modelPage, modelSummary, transaction, recoverObservations: journal?.recover,
    modelReceipt: (id: string) => session(false, c => receipt(c, id, false)),
    reconcileModel: (id: string, bill: Parameters<Account['reconcileModel']>[1]) =>
      transaction(tx => tx.reconcileModel(id, bill)),
  })
}
