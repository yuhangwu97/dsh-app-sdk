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
const entry = account.extend({
  requestId: label,
  user: label,
  ...route.shape,
  estimated: amount.nullable(),
  billed: amount.nullable(),
})
const ledger = z.strictObject({
  tenant: label,
  period: label,
  ceiling: amount,
  limits: z.array(limit),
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
  const { store, ...config } = options
  if (store?.tenant !== undefined && store.tenant !== config.tenant) throw new AppError('DENIED')
  if (!store?.compareAndSwap || !store.read) throw new AppError('INVALID_INPUT')
  const initial = parse(ledger, { ...config, limits: config.limits ?? [], entries: [] })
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
      const balance = { held: 0, spent: 0 }
      let pending = 0
      for (const row of state.entries) {
        if (byId.has(row.requestId)) throw Error()
        byId.set(row.requestId, row)
        accumulate(balance, row)
        if (row.billed === null && row.estimated === null) pending++
      }
      const committed = balance.held + balance.spent
      checkCommitted(committed)
      return { state, byId, totals: { ...balance, committed }, pending }
    } catch {
      throw new AppError('RUNTIME_FAILED', 'Budget state or policy mismatch')
    }
  }
  async function change<T>(apply: (data: ReturnType<typeof decode>) => { result: T; changed: boolean }) {
    for (let i = 0; i < 32; i++) {
      const raw = await store.read(key)
      const data = decode(raw)
      const { result, changed } = apply(data)
      // Repeated settlement with an identical amount needs no write or new version.
      if (!changed) return result
      const committed = await store.compareAndSwap(key, raw, JSON.stringify(data.state))
      if (committed === true) return result
      if (committed !== false) throw new AppError('RUNTIME_FAILED')
    }
    throw new AppError('TENANT_BUSY')
  }
  async function reserve(
    who: Principal,
    requestId: string,
    allocation: z.infer<typeof account>,
    choices: readonly z.infer<typeof route>[],
  ) {
    const person = identity(who)
    if (person.tenant !== initial.tenant) throw new AppError('DENIED')
    const owner = parse(account, allocation)
    const id = parse(label, requestId)
    const routes = parse(z.array(route).min(1).max(32), choices)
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
  async function settle(requestId: string, cost: number, field: 'estimated' | 'billed' = 'billed') {
    const id = parse(label, requestId)
    parse(amount, cost)
    if (field !== 'estimated' && field !== 'billed') throw new AppError('INVALID_INPUT')
    return change(({ byId, totals }) => {
      const row = byId.get(id)
      if (!row) throw new AppError('MISSING_RECEIPT')
      if (row[field] === cost) return { result: { ...row, [field]: cost }, changed: false }
      if (row[field] !== null) throw new AppError('REVISION_CONFLICT')
      const before = row.billed ?? row.estimated ?? row.reserve
      row[field] = cost
      const after = row.billed ?? row.estimated ?? row.reserve
      checkCommitted(totals.committed - before + after)
      return { result: { ...row }, changed: true }
    })
  }
  async function snapshot() {
    const { state, totals } = decode(await store.read(key))
    return { ...state, ...totals, remaining: state.ceiling - totals.committed,
      allocations: allocations(state.entries, dimensions) }
  }
  async function summarize<By extends Dimension>(by: readonly By[]) {
    const { state, totals, pending } = decode(await store.read(key))
    return { ...totals, remaining: state.ceiling - totals.committed, pending, count: state.entries.length,
      allocations: allocations(state.entries, by) }
  }
  async function receipt(requestId: string) {
    const id = parse(label, requestId)
    return decode(await store.read(key)).byId.get(id) ?? null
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
  return Object.freeze({ reserve, settle, snapshot, summarize, receipt, page })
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
