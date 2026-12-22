import { setImmediate } from 'node:timers/promises'
import { z } from 'zod'

const label = z
  .string()
  .min(1)
  .max(160)
  .refine((s) => s.trim() === s && !/[\p{C}]/u.test(s))
const units = z.int().nonnegative()
const line = z
  .strictObject({
    requestId: label,
    model: label,
    inputTokens: units,
    outputTokens: units,
    cacheReadTokens: units.optional(),
    amountMicrounits: units.nullable(),
  })
  .refine(
    (row) =>
      row.inputTokens + row.outputTokens > 0 &&
      Number.isSafeInteger(row.inputTokens + row.outputTokens) &&
      (row.cacheReadTokens ?? 0) <= row.inputTokens,
  )
const statement = z.strictObject({
  account: label,
  currency: z.string().regex(/^[A-Z]{3}$/),
  period: z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
  totalMicrounits: units,
  entries: z.array(line).min(1).max(10000),
})

export const billingSchema = z.strictObject({
  ledger: statement,
  provider: statement,
  maxEntryDeltaMicrounits: units.default(0),
  maxTotalDeltaMicrounits: units.default(0),
})
export type BillingCheck = z.input<typeof billingSchema>
type Entry = z.output<typeof line>

/** Compare independent, normalized exports without modifying the ledger or submitting a charge. */
export async function checkBilling(
  input: BillingCheck,
  signal: AbortSignal,
): Promise<{ passed: boolean; metrics: Record<string, number> }> {
  const metrics = {
    ledgerRows: 0,
    providerRows: 0,
    matched: 0,
    duplicates: 0,
    missing: 0,
    unpriced: 0,
    mismatched: 0,
    amountMismatches: 0,
    totalMismatch: 0,
    scopeMismatch: 0,
  }
  const failed = { passed: false, metrics }
  try {
    signal.throwIfAborted()
    const { ledger, provider, maxEntryDeltaMicrounits, maxTotalDeltaMicrounits } =
      billingSchema.parse(input)
    metrics.ledgerRows = ledger.entries.length
    metrics.providerRows = provider.entries.length
    if (
      ledger.account !== provider.account ||
      ledger.currency !== provider.currency ||
      ledger.period !== provider.period
    ) {
      metrics.scopeMismatch = 1
      return failed
    }

    function index(rows: Entry[]) {
      const byId = new Map<string, Entry | null>()
      let total = 0n
      for (const row of rows) {
        if (row.amountMicrounits === null) metrics.unpriced++
        else total += BigInt(row.amountMicrounits)
        // Never resolve an ambiguous ID by choosing the first or last charge.
        if (byId.has(row.requestId)) {
          metrics.duplicates++
          byId.set(row.requestId, null)
        } else byId.set(row.requestId, row)
      }
      return { byId, total }
    }
    const left = index(ledger.entries)
    const right = index(provider.entries)
    // Let callers cancel a large batch after parsing and before joining the two statements.
    await setImmediate(undefined, { signal })
    if (
      left.total !== BigInt(ledger.totalMicrounits) ||
      right.total !== BigInt(provider.totalMicrounits) ||
      Math.abs(ledger.totalMicrounits - provider.totalMicrounits) > maxTotalDeltaMicrounits
    )
      metrics.totalMismatch = 1

    for (const key of new Set([...left.byId.keys(), ...right.byId.keys()])) {
      const local = left.byId.get(key)
      const billed = right.byId.get(key)
      if (local === undefined || billed === undefined) metrics.missing++
      else if (local && billed) {
        const sameUsage =
          local.model === billed.model &&
          local.inputTokens === billed.inputTokens &&
          local.outputTokens === billed.outputTokens &&
          local.cacheReadTokens === billed.cacheReadTokens
        if (!sameUsage) metrics.mismatched++
        if (local.amountMicrounits === null || billed.amountMicrounits === null) continue
        if (Math.abs(local.amountMicrounits - billed.amountMicrounits) > maxEntryDeltaMicrounits)
          metrics.amountMismatches++
        else if (sameUsage) metrics.matched++
      }
    }
    signal.throwIfAborted()
    const passed =
      metrics.totalMismatch === 0 &&
      metrics.matched === metrics.ledgerRows &&
      metrics.matched === metrics.providerRows
    return { passed, metrics }
  } catch {
    return failed
  }
}
