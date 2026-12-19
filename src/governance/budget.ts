import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Model, ModelUsage } from '../contracts/model.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import type { TokenRates } from '../contracts/trace.js'
import { createAgent, type AgentOptions } from '../runtime/agent.js'
import { estimateTokenCost } from './cost.js'

const label = z
  .string()
  .min(1)
  .max(160)
  .refine((s) => s.trim() === s && !/[\p{C}]/u.test(s))
const amount = z.int().nonnegative()
export const budgetEntryLimit = 10_000
const dimensions = ['department', 'application', 'user', 'model'] as const
const limit = z.strictObject({ by: z.enum(dimensions), value: label, max: amount })
const account = z.strictObject({ department: label, application: label })
const route = z.strictObject({ model: label, reserve: z.int().positive() })
const externalId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,160}$/)
const modelBill = z.strictObject({ billId: externalId, billed: amount, providerRequestId: externalId.optional() })
const invocation = z.strictObject({
  requestId: label, revision: z.int().positive(), nodeId: z.string().min(1).max(160), model: label,
  rates: z.strictObject({
    inputPerMillion: z.number().nonnegative(), outputPerMillion: z.number().nonnegative(),
    cachedInputPerMillion: z.number().nonnegative().optional(),
  }).nullable(),
})
const observation = z.union([z.literal('not_dispatched'), z.strictObject({
  providerRequestId: externalId.nullable(), responseModel: label.nullable(),
  usage: z.strictObject({
    inputTokens: z.int().positive(), outputTokens: z.int().positive(), totalTokens: z.int().positive(),
    cacheReadTokens: amount.nullable(),
  }).refine(u => u.inputTokens + u.outputTokens === u.totalTokens &&
    (u.cacheReadTokens ?? 0) <= u.inputTokens).nullable(),
})])
// Optional for compatibility with existing reservations. The budget row owns both
// the amount and its evidence, even if the business checkpoint is never committed.
const modelCall = invocation.extend({
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  observation: observation.optional(), interruptedAt: z.iso.datetime().optional(), billId: externalId.optional(),
})
const entry = account.extend({
  requestId: label,
  user: label,
  model: label,
  reserve: amount,
  estimated: amount.nullable(),
  billed: amount.nullable(),
  call: modelCall.optional(),
})
/** @internal Shared input and persisted row contracts for the PostgreSQL ledger. */
export const modelCostValidation = Object.freeze({ label, account, route, invocation, observation, modelBill, entry })
const ledger = z.strictObject({
  tenant: label,
  period: label,
  ceiling: amount,
  limits: z.array(limit),
  costOnly: z.literal(true).optional(),
  entries: z.array(entry).max(budgetEntryLimit),
})
const pageQuery = z.strictObject({
  status: z.enum(['all', 'pending', 'estimated', 'billed']).default('all'),
  app: label.optional(),
  offset: amount.default(0),
  limit: z.int().positive().max(100).default(50),
})
type Entry = z.infer<typeof entry>
type Ledger = z.infer<typeof ledger>
type Dimension = (typeof dimensions)[number]
type EntryStatus = Exclude<z.output<typeof pageQuery>['status'], 'all'>
type PageRow = Pick<Entry, 'model' | 'reserve' | 'estimated' | 'billed'> & {
  app: string
  status: EntryStatus
}
type Balance = { held: number; spent: number }
// Preserve the existing budget APIs. Upstream correlation IDs and rates belong
// only to the model ledger, which has its own host authorization boundary.
function budgetEntry({ call: _call, ...row }: Entry) {
  return row
}
export interface BudgetOptions {
  tenant: string
  /** Immutable accounting period, e.g. 2026-12. All amounts use one millionth of a currency unit. */
  period: string
  ceiling: number
  limits?: readonly z.infer<typeof limit>[]
  store: CheckpointStore
}
function accumulate(balance: Balance, row: Entry) {
  const cost = row.billed ?? row.estimated
  if (cost === null) balance.held += row.reserve
  else balance.spent += cost
}
function checkCommitted(committed: number) {
  if (!Number.isSafeInteger(committed)) throw new AppError('RUNTIME_FAILED')
}
function groups(rows: readonly Entry[], by: Dimension, values?: ReadonlySet<string>) {
  const grouped = new Map<string, Balance>()
  for (const row of rows) {
    const value = row[by]
    if (values && !values.has(value)) continue
    let balance = grouped.get(value)
    if (!balance) {
      balance = { held: 0, spent: 0 }
      grouped.set(value, balance)
    }
    accumulate(balance, row)
  }
  return grouped
}
function allocations<By extends Dimension>(rows: readonly Entry[], dimensions: readonly By[]) {
  return dimensions.flatMap(by => Array.from(groups(rows, by), ([value, { held, spent }]) =>
    ({ by, value, held, spent, committed: held + spent })))
}
function entryStatus({ billed, estimated }: Entry): EntryStatus {
  if (billed !== null) return 'billed'
  return estimated === null ? 'pending' : 'estimated'
}
function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) throw new AppError('INVALID_INPUT')
  return result.data
}

/** Host-only ledger. One atomic checkpoint per tenant and accounting period. */
export function createBudget(options: BudgetOptions) {
  const { reserve, settle, snapshot, summarize, receipt, page } = openBudget(options, false)
  return Object.freeze({ reserve, settle, snapshot, summarize, receipt, page })
}

/** Used by metered providers. Absence of a budget permits zero holds, never a policy override. */
export function createModelCostAccount(options: Pick<BudgetOptions, 'tenant' | 'period' | 'store'> & {
  policy?: Pick<BudgetOptions, 'ceiling' | 'limits'>
}) {
  const { tenant, period, store, policy } = options
  return openBudget({ tenant, period, store, ceiling: policy === undefined ? Number.MAX_SAFE_INTEGER : policy.ceiling,
    limits: policy?.limits }, policy === undefined)
}

function openBudget(options: BudgetOptions, costOnly: boolean) {
  const { store, ...config } = options
  if (store?.tenant !== undefined && store.tenant !== config.tenant) throw new AppError('DENIED')
  if (!store?.compareAndSwap || !store.read) throw new AppError('INVALID_INPUT')
  if ('costOnly' in config) throw new AppError('INVALID_INPUT')
  const initial = parse(ledger, { ...config, limits: config.limits ?? [], entries: [],
    ...(costOnly && { costOnly: true }) })
  const policy = JSON.stringify(initial)
  const limitedValues = new Map<Dimension, Set<string>>()
  for (const { by, value } of initial.limits) {
    let values = limitedValues.get(by)
    if (!values) {
      values = new Set()
      limitedValues.set(by, values)
    }
    values.add(value)
  }
  const key =
    'budget.v1.' +
    createHash('sha256')
      .update(JSON.stringify([initial.tenant, initial.period]))
      .digest('hex')
  function decode(raw: string | null) {
    try {
      const state: Ledger = raw === null ? structuredClone(initial) : ledger.parse(JSON.parse(raw))
      if (raw !== null && JSON.stringify({ ...state, entries: [] }) !== policy) throw Error()
      const byId = new Map<string, Entry>()
      const bills = new Set<string>()
      const balance = { held: 0, spent: 0 }
      let pending = 0
      for (const row of state.entries) {
        if (byId.has(row.requestId) || (costOnly ? !row.call || row.reserve !== 0 : !row.reserve)) throw Error()
        if (row.call && !row.call.observation && (row.estimated !== null || row.billed !== null)) throw Error()
        if (row.call?.observation === 'not_dispatched' &&
            (row.billed !== 0 || row.estimated !== null || row.call.billId)) throw Error()
        if (row.call?.billId) {
          if (row.billed === null || bills.has(row.call.billId)) throw Error()
          bills.add(row.call.billId)
        }
        byId.set(row.requestId, row)
        accumulate(balance, row)
        if (row.billed === null && row.estimated === null) pending++
      }
      const committed = balance.held + balance.spent
      checkCommitted(committed)
      return { state, byId, bills, totals: { ...balance, committed }, pending }
    } catch {
      throw new AppError('RUNTIME_FAILED', 'Budget state or policy mismatch')
    }
  }
  async function change<T>(apply: (data: ReturnType<typeof decode>) => { result: T; changed: boolean },
    beforeCommit?: () => Promise<void>) {
    for (let i = 0; i < 32; i++) {
      const raw = await store.read(key)
      const data = decode(raw)
      const { result, changed } = apply(data)
      // Repeated settlement with an identical amount needs no write or new version.
      if (!changed) return result
      if (beforeCommit) await beforeCommit()
      const committed = await store.compareAndSwap(key, raw, JSON.stringify(data.state))
      if (committed === true) return result
      if (committed !== false) throw new AppError('RUNTIME_FAILED')
    }
    throw new AppError('TENANT_BUSY')
  }
  async function allocate(
    who: Principal,
    requestId: string,
    allocation: z.infer<typeof account>,
    choices: readonly z.infer<typeof route>[],
    call?: z.infer<typeof modelCall>,
  ) {
    const person = identity(who)
    if (person.tenant !== initial.tenant) throw new AppError('DENIED')
    const owner = parse(account, allocation)
    const id = parse(label, requestId)
    if (costOnly && !call) throw new AppError('INVALID_INPUT')
    const routes = parse(z.array(costOnly ? route.extend({ reserve: z.literal(0) }) : route).min(1).max(32), choices)
    return change(({ state: { entries }, byId, totals }) => {
      if (byId.has(id)) throw new AppError('REVISION_CONFLICT')
      if (entries.length >= budgetEntryLimit) throw new AppError('QUOTA_EXCEEDED')
      const user = parse(label, person.user)
      const remaining = initial.ceiling - totals.committed
      const balances = new Map<Dimension, Map<string, Balance>>()
      for (const candidate of routes) {
        // With nonnegative amounts this also bounds the new commitment by the safe-integer ceiling.
        if (candidate.reserve > remaining) continue
        const row = {
          ...owner,
          user,
          requestId: id,
          ...candidate,
          billed: null,
          estimated: null,
          ...(call && { call }),
        }
        const fits = initial.limits.every(({ by, value, max }) => {
          if (row[by] !== value) return true
          let grouped = balances.get(by)
          if (!grouped) {
            grouped = groups(entries, by, limitedValues.get(by))
            balances.set(by, grouped)
          }
          const balance = grouped.get(value)
          const committed = balance ? balance.held + balance.spent : 0
          return candidate.reserve <= max - committed
        })
        if (fits) {
          entries.push(row)
          return { result: candidate, changed: true }
        }
      }
      throw new AppError('QUOTA_EXCEEDED')
    })
  }
  function reserve(who: Principal, id: string, owner: z.infer<typeof account>, choices: readonly z.infer<typeof route>[]) {
    return allocate(who, id, owner, choices)
  }
  function reserveModel(who: Principal, id: string, owner: z.infer<typeof account>, choice: z.infer<typeof route>,
    input: z.infer<typeof invocation>) {
    const now = new Date().toISOString()
    if (!costOnly && !input.rates) throw new AppError('INVALID_INPUT')
    return allocate(who, id, owner, [choice], { ...parse(invocation, input), createdAt: now, updatedAt: now })
  }
  async function settle(requestId: string, cost: number, field: 'estimated' | 'billed' = 'billed') {
    const id = parse(label, requestId)
    parse(amount, cost)
    if (field !== 'estimated' && field !== 'billed') throw new AppError('INVALID_INPUT')
    return change(({ byId, totals }) => {
      const row = byId.get(id)
      if (!row) throw new AppError('MISSING_RECEIPT')
      if (row.call && !row.call.observation) throw new AppError('REVISION_CONFLICT')
      if (row[field] === cost) return { result: budgetEntry(row), changed: false }
      if (row[field] !== null || (row.call && field === 'estimated')) throw new AppError('REVISION_CONFLICT')
      const before = row.billed ?? row.estimated ?? row.reserve
      row[field] = cost
      if (row.call) row.call.updatedAt = new Date().toISOString()
      const after = row.billed ?? row.estimated ?? row.reserve
      checkCommitted(totals.committed - before + after)
      return { result: budgetEntry(row), changed: true }
    })
  }
  async function observeModel(requestId: string, input: z.infer<typeof observation> | 'interrupted') {
    const observed = input === 'interrupted' ? { usage: null, providerRequestId: null, responseModel: null }
      : parse(observation, input)
    return change(({ byId, totals }) => {
      const row = byId.get(requestId)
      if (!row?.call) throw new AppError('MISSING_RECEIPT')
      if (input === 'interrupted' && row.call.interruptedAt) return { result: row, changed: false }
      if (row.call.observation !== undefined) throw new AppError('REVISION_CONFLICT')
      const before = row.billed ?? row.estimated ?? row.reserve
      if (observed === 'not_dispatched') {
        if (row.call.billId || (row.billed !== null && row.billed !== 0)) throw new AppError('REVISION_CONFLICT')
        row.billed = 0
      } else if (observed.usage && row.call.rates) {
        // A valid token receipt can still exceed the safe monetary range.
        // Retain the usage and original hold for manual reconciliation.
        try { row.estimated = estimateMicrounits(observed.usage, row.call.rates) }
        catch (error) {
          if (!(error instanceof AppError && error.code === 'INVALID_INPUT')) throw error
        }
        if (row.estimated !== null && !Number.isSafeInteger(totals.committed - before + row.estimated))
          row.estimated = null
      }
      row.call.observation = observed
      row.call.updatedAt = new Date().toISOString()
      if (input === 'interrupted') row.call.interruptedAt = row.call.updatedAt
      checkCommitted(totals.committed - before + (row.billed ?? row.estimated ?? row.reserve))
      return { result: row, changed: true }
    })
  }
  async function reconcileModel(requestId: string, input: z.infer<typeof modelBill>) {
    const id = parse(label, requestId)
    const { billId, billed, providerRequestId } = parse(modelBill, input)
    // A tenant-wide claim only fences reuse across periods. The amount, evidence
    // and settlement are committed together in the original period, never here.
    const index = 'budget.bill.v1.' + createHash('sha256')
      .update(JSON.stringify([initial.tenant, billId])).digest('hex')
    const owner = JSON.stringify([initial.period, id])
    let claimed = false
    async function claim() {
      if (claimed) return
      const current = await store.read(index)
      if (current !== owner) {
        if (current !== null && current !== 'null') throw new AppError('REVISION_CONFLICT')
        if (await store.compareAndSwap(index, current, owner) !== true && await store.read(index) !== owner)
          throw new AppError('REVISION_CONFLICT')
      }
      claimed = true
    }
    try {
      return await change(({ byId, totals, bills }) => {
        const row = byId.get(id)
        if (!row?.call) throw new AppError('MISSING_RECEIPT')
        const { observation, billId: previous } = row.call
        // An in-flight invocation may still return its upstream ID. Never allow a
        // settlement before its result or a host-confirmed interruption is durable.
        if (!observation || observation === 'not_dispatched' ||
            (observation.providerRequestId ?? undefined) !== providerRequestId ||
            (row.billed !== null && row.billed !== billed) || (previous && previous !== billId))
          throw new AppError('REVISION_CONFLICT')
        if (previous === billId) return { result: row, changed: false }
        if (bills.has(billId)) throw new AppError('REVISION_CONFLICT')
        checkCommitted(totals.committed - (row.billed ?? row.estimated ?? row.reserve) + billed)
        row.billed = billed
        row.call.billId = billId
        row.call.updatedAt = new Date().toISOString()
        return { result: row, changed: true }
      }, claim)
    } catch (error) {
      // When two bills race for a single call, release only the provable loser.
      // On any ambiguous storage failure retry with the same owner and bill.
      if (claimed && error instanceof AppError && error.code === 'REVISION_CONFLICT') {
        const row = await modelReceipt(id)
        if (row?.call && (row.call.observation === 'not_dispatched' ||
            (row.call.billId && row.call.billId !== billId)))
          await store.compareAndSwap(index, owner, 'null')
      }
      throw error
    }
  }
  async function snapshot() {
    const { state: { costOnly: _mode, ...state }, totals } = decode(await store.read(key))
    return { ...state, entries: state.entries.map(budgetEntry), ...totals, remaining: state.ceiling - totals.committed,
      allocations: allocations(state.entries, dimensions) }
  }
  async function summarize<By extends Dimension>(by: readonly By[]) {
    const { state, totals, pending } = decode(await store.read(key))
    return { ...totals, remaining: state.ceiling - totals.committed, pending, count: state.entries.length,
      allocations: allocations(state.entries, by) }
  }
  async function modelEntries() {
    return decode(await store.read(key)).state.entries
  }
  async function modelReceipt(requestId: string) {
    const id = parse(label, requestId)
    return decode(await store.read(key)).byId.get(id) ?? null
  }
  async function receipt(requestId: string) {
    const row = await modelReceipt(requestId)
    return row ? budgetEntry(row) : null
  }
  /** Redacted view ordered by status and newest reservations within each status. */
  async function page(query: z.input<typeof pageQuery> = {}) {
    const { status, app, offset, limit } = parse(pageQuery, query)
    const { state: { period, entries } } = decode(await store.read(key))
    const counts = { pending: 0, estimated: 0, billed: 0 }
    for (const row of entries) {
      if (app !== undefined && row.application !== app) continue
      const group = entryStatus(row)
      if (status === 'all' || status === group) counts[group]++
    }
    const total = counts.pending + counts.estimated + counts.billed
    // Start each group at its offset in the filtered list. Scan newest reservations first.
    const positions = { pending: 0, estimated: counts.pending, billed: counts.pending + counts.estimated }
    const size = Math.max(0, Math.min(limit, total - offset))
    const rows: PageRow[] = []
    let filled = 0
    for (let i = entries.length - 1; i >= 0 && filled < size; i--) {
      const row = entries[i]
      if (app !== undefined && row.application !== app) continue
      const group = entryStatus(row)
      if (status !== 'all' && status !== group) continue
      const position = positions[group]++ - offset
      if (position < 0 || position >= size) continue
      rows[position] = { app: row.application, model: row.model, status: group,
        reserve: row.reserve, estimated: row.estimated, billed: row.billed }
      filled++
    }
    return { period, total, offset, limit, rows }
  }
  return Object.freeze({ reserve, settle, snapshot, summarize, receipt, page,
    reserveModel, observeModel, reconcileModel, modelReceipt, modelEntries })
}

export interface ModelRoute {
  id: string
  model: Model
  reserve: number
  rates: TokenRates
}

// Represent decimal unit prices exactly to six places and round the final sum once.
const scale = 1_000_000n
function price(value: number) {
  const fixed = value.toFixed(6)
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    value > Number.MAX_SAFE_INTEGER ||
    Number(fixed) !== value
  )
    throw new AppError('INVALID_INPUT', 'Use up to six decimal places')
  return BigInt(fixed.replace('.', ''))
}

export function estimateMicrounits(usage: ModelUsage | null, rates: TokenRates) {
  // Validate token counts, including the provider's optional cache bucket.
  if (estimateTokenCost(usage, rates) === null || !usage) return null
  const cached = usage.cacheReadTokens ?? 0
  const units =
    BigInt(usage.inputTokens - cached) * price(rates.inputPerMillion) +
    BigInt(cached) * price(rates.cachedInputPerMillion ?? rates.inputPerMillion) +
    BigInt(usage.outputTokens) * price(rates.outputPerMillion)
  return parse(amount, Number((units + scale - 1n) / scale))
}

/** Select a model before execution. Never retry a possibly completed run on another provider. */
export function createBudgetRouter(options: {
  budget: Pick<ReturnType<typeof createBudget>, 'reserve' | 'settle' | 'snapshot'>
  routes: readonly ModelRoute[]
  agent?: Omit<AgentOptions, 'model'>
}) {
  const { budget } = options
  const checkAccess = options.agent?.checkAccess
  const routes = options.routes.map((r) => {
    const id = parse(label, r.id)
    const rates = { ...r.rates }
    estimateTokenCost(null, rates)
    price(rates.inputPerMillion)
    price(rates.outputPerMillion)
    if (rates.cachedInputPerMillion !== undefined) price(rates.cachedInputPerMillion)
    return {
      id,
      rates,
      reserve: r.reserve,
      agent: createAgent({ ...options.agent, model: r.model }),
    }
  })
  if (!routes.length || new Set(routes.map((r) => r.id)).size !== routes.length)
    throw new AppError('INVALID_INPUT')
  return Object.freeze({
    async run(
      input: string,
      who: Principal,
      requestId: string,
      allocation: z.infer<typeof account>,
      signal?: AbortSignal,
    ) {
      if (typeof input !== 'string' || !input.trim() || input.trimStart().startsWith('/'))
        throw new AppError('INVALID_INPUT')
      signal?.throwIfAborted()
      const principal = identity(who)
      await checkAccess?.()
      signal?.throwIfAborted()
      const selected = await budget.reserve(
        principal,
        requestId,
        allocation,
        routes.map((r) => ({ model: r.id, reserve: r.reserve })),
      )
      const route = routes.find((r) => r.id === selected.model)
      try {
        // Cancellation or revocation may have arrived while the reservation was committing.
        signal?.throwIfAborted()
        if (!route) throw new AppError('NOT_CONFIGURED')
        await checkAccess?.()
        signal?.throwIfAborted()
      } catch (error) {
        await budget.settle(requestId, 0)
        throw error
      }
      // Unknown costs, crashes and indeterminate calls leave their reservation for reconciliation.
      const result = await route.agent.run(input, principal, signal)
      const cost = estimateMicrounits(result.usage, route.rates)
      if (cost !== null) await budget.settle(requestId, cost, 'estimated')
      await checkAccess?.()
      signal?.throwIfAborted()
      return { model: selected.model, result }
    },
  })
}
