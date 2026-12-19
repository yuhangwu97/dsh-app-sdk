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
type Entry = z.infer<typeof entry>
type Ledger = z.infer<typeof ledger>
export interface BudgetOptions {
  tenant: string
  /** Immutable accounting period, e.g. 2026-12. All amounts use one millionth of a currency unit. */
  period: string
  ceiling: number
  limits?: readonly z.infer<typeof limit>[]
  store: CheckpointStore
}
function total(rows: Entry[]) {
  let held = 0,
    spent = 0
  for (const e of rows) {
    const cost = e.billed ?? e.estimated
    if (cost === null) held += e.reserve
    else spent += cost
  }
  if (!Number.isSafeInteger(held + spent)) throw new AppError('RUNTIME_FAILED')
  return { held, spent, committed: held + spent }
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
  const key =
    'budget.v1.' +
    createHash('sha256')
      .update(JSON.stringify([initial.tenant, initial.period]))
      .digest('hex')
  function decode(raw: string | null): Ledger {
    if (raw === null) return structuredClone(initial)
    try {
      const state = ledger.parse(JSON.parse(raw))
      if (
        JSON.stringify({ ...state, entries: [] }) !== policy ||
        new Set(state.entries.map((e) => e.requestId)).size !== state.entries.length
      )
        throw Error()
      total(state.entries)
      return state
    } catch {
      throw new AppError('RUNTIME_FAILED', 'Budget state or policy mismatch')
    }
  }
  async function change<T>(apply: (rows: Entry[]) => T) {
    for (let i = 0; i < 32; i++) {
      const raw = await store.read(key)
      const state = decode(raw)
      const result = apply(state.entries)
      total(state.entries)
      // Repeated settlement with an identical amount needs no write or new version.
      const next = JSON.stringify(state)
      if (raw === next) return result
      const committed = await store.compareAndSwap(key, raw, next)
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
    return change((entries) => {
      if (entries.some((e) => e.requestId === id)) throw new AppError('REVISION_CONFLICT')
      if (entries.length >= budgetEntryLimit) throw new AppError('QUOTA_EXCEEDED')
      const remaining = initial.ceiling - total(entries).committed
      for (const candidate of routes) {
        const row = {
          ...owner,
          user: parse(label, person.user),
          requestId: id,
          ...candidate,
          billed: null,
          estimated: null,
        }
        if (candidate.reserve > remaining) continue
        const fits = initial.limits.every(
          ({ by, value, max }) =>
            row[by] !== value ||
            candidate.reserve <= max - total(entries.filter((e) => e[by] === value)).committed,
        )
        if (fits) {
          entries.push(row)
          return candidate
        }
      }
      throw new AppError('QUOTA_EXCEEDED')
    })
  }
  async function settle(requestId: string, cost: number, field: 'estimated' | 'billed' = 'billed') {
    const id = parse(label, requestId)
    parse(amount, cost)
    if (field !== 'estimated' && field !== 'billed') throw new AppError('INVALID_INPUT')
    return change((entries) => {
      const row = entries.find((e) => e.requestId === id)
      if (!row) throw new AppError('MISSING_RECEIPT')
      if (row[field] !== null && row[field] !== cost) throw new AppError('REVISION_CONFLICT')
      row[field] = cost
      return { ...row }
    })
  }
  async function snapshot() {
    const state = decode(await store.read(key))
    const totals = total(state.entries)
    const allocations = dimensions.flatMap((by) => {
      const groups = new Map<string, Entry[]>()
      for (const entry of state.entries) {
        const value = entry[by]
        if (!groups.has(value)) groups.set(value, [])
        groups.get(value)!.push(entry)
      }
      return Array.from(groups, ([value, rows]) => ({ by, value, ...total(rows) }))
    })
    return { ...state, ...totals, remaining: state.ceiling - totals.committed, allocations }
  }
  return Object.freeze({ reserve, settle, snapshot })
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
  budget: ReturnType<typeof createBudget>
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
      const route = routes.find((r) => r.id === selected.model)!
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
