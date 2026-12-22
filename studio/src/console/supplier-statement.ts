import { createHash } from 'node:crypto'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { settlementCode } from '@yuhangwu97/dsh-app-sdk/internal/governance/postgres-settlement.js'
import { parseModelCostJson } from '@yuhangwu97/dsh-app-sdk/internal/gateway/model-cost-json.js'

const fields = [
  'supplier', 'account', 'billId', 'providerRequestId', 'model', 'currency', 'amount', 'inputTokens', 'outputTokens',
] as const
type Field = typeof fields[number]
export type SupplierStatementColumns = Readonly<Partial<Record<Field, string>>>
export type SupplierStatementOptions = Readonly<{
  bytes: Uint8Array
  /** SHA-256 of the exact original bytes, from a trusted source independent of the upload. */
  sha256: string
  supplier: string
  account: string
  currency?: 'CNY'
  columns?: SupplierStatementColumns
}>
export type SupplierBillEvidence = Readonly<{
  supplier: string
  account: string
  billId: string
  providerRequestId: string
  model: string
  currency: 'CNY'
  /** Actual supplier charge, in millionths of CNY. */
  billed: number
  inputTokens: number
  outputTokens: number
  sha256: string
}>
export type SupplierStatement = Readonly<{
  supplier: string
  account: string
  currency: 'CNY'
  sha256: string
  size: number
  lookup(billId: string): SupplierBillEvidence | null
}>

const verified = new WeakSet<SupplierStatement>()
export function isSupplierStatement(value: unknown): value is SupplierStatement {
  return verified.has(value as SupplierStatement)
}

function invalid(): never { throw new AppError('INVALID_INPUT') }
function label(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 160 || value.trim() !== value || /[\p{C}]/u.test(value))
    invalid()
  return value
}

function externalId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.:-]{1,160}$/.test(value)) invalid()
  return value
}

function tokens(value: unknown): number {
  const count = typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value) ? Number(value) : value
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) invalid()
  return count
}

function amount(value: unknown): number {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,6})?$/.test(value)) invalid()
  const [yuan, fraction = ''] = value.split('.')
  const micros = BigInt(yuan) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  if (micros > Number.MAX_SAFE_INTEGER) invalid()
  return Number(micros)
}

// Parse complete records, including quoted commas, embedded newlines and escaped quotes.
function* csvRecords(source: string) {
  let i = 0
  while (i < source.length) {
    const row: string[] = []
    for (;;) {
      if (row.length >= 256) invalid()
      let value = ''
      if (source[i] === '"') {
        i++
        for (;;) {
          const end = source.indexOf('"', i)
          if (end < 0) invalid()
          value += source.slice(i, end)
          i = end + 1
          if (source[i] !== '"') break
          value += '"'
          i++
        }
      } else {
        const start = i
        while (i < source.length && !',\r\n'.includes(source[i])) {
          if (source[i] === '"') invalid()
          i++
        }
        value = source.slice(start, i)
      }
      row.push(value)
      if (i === source.length) break
      if (source[i] === ',') { i++; continue }
      if (source[i] === '\r') i++
      if (source[i++] !== '\n') invalid()
      break
    }
    yield row
  }
}

type ReadField = (name: Field) => unknown
function* records(source: string, columns: SupplierStatementColumns): Generator<ReadField> {
  if (!columns || typeof columns !== 'object' || Array.isArray(columns) ||
      Object.keys(columns).some(name => !fields.includes(name as Field))) invalid()
  const names = new Map(fields.map(key => [key, label(Object.hasOwn(columns, key) ? columns[key] : key)]))
  if (new Set(names.values()).size !== fields.length) invalid()

  if (/^[\t\r\n ]*\[/.test(source)) {
    // Reject duplicate JSON keys, including escaped aliases, before projecting any row.
    const rows = parseModelCostJson(source)
    if (!Array.isArray(rows)) invalid()
    // A decimal such as 1.00000000000000001 can round to an apparently valid
    // integer. Check the original JSON lexemes of numeric token counts too.
    const counters = new Set([names.get('inputTokens')!, names.get('outputTokens')!])
    JSON.parse(source, (key: string, value: unknown, context?: { source?: string }) => {
      if (counters.has(key) && typeof value === 'number' && !/^[1-9][0-9]{0,15}$/.test(context?.source ?? ''))
        invalid()
      return value
    })
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) invalid()
      yield key => {
        const column = names.get(key)!
        if (!Object.hasOwn(row, column)) invalid()
        return row[column]
      }
    }
    return
  }
  const rows = csvRecords(source)
  const header = rows.next().value
  if (!header || new Set(header).size !== header.length) invalid()
  const positions = new Map(header.map((name, index) => [label(name), index]))
  for (const name of names.values()) if (!positions.has(name)) invalid()
  for (const row of rows) {
    if (row.length !== header.length) invalid()
    yield key => row[positions.get(names.get(key)!)!]
  }
}

/** Host-only, immutable index of a single authorized supplier export. Verify the
 * entire file before making even a single line available for reconciliation. */
export function createSupplierStatement(options: SupplierStatementOptions): SupplierStatement {
  if (!options || !(options.bytes instanceof Uint8Array) || !options.bytes.length ||
      options.bytes.length > 16 * 1024 * 1024 || typeof options.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(options.sha256) || (options.currency !== undefined && options.currency !== 'CNY'))
    invalid()
  const supplier = settlementCode(options.supplier)
  const account = settlementCode(options.account)
  // Snapshot mutable input so the digest and parser always see identical bytes.
  const bytes = new Uint8Array(options.bytes)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== options.sha256.toLowerCase()) throw new AppError('INSUFFICIENT_EVIDENCE')
  const bills = new Map<string, SupplierBillEvidence>()
  const requests = new Set<string>()
  try {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (source.includes('\0')) invalid()
    for (const read of records(source, options.columns === undefined ? {} : options.columns)) {
      if (read('supplier') !== supplier || read('account') !== account || read('currency') !== 'CNY') invalid()
      const billId = externalId(read('billId'))
      const providerRequestId = externalId(read('providerRequestId'))
      const inputTokens = tokens(read('inputTokens'))
      const outputTokens = tokens(read('outputTokens'))
      if (bills.has(billId) || requests.has(providerRequestId) || !Number.isSafeInteger(inputTokens + outputTokens))
        invalid()
      requests.add(providerRequestId)
      bills.set(billId, Object.freeze({
        supplier, account, billId, providerRequestId, model: label(read('model')), currency: 'CNY',
        billed: amount(read('amount')), inputTokens, outputTokens, sha256,
      }))
    }
  } catch {
    // Do not expose supplier rows or parser excerpts in errors.
    invalid()
  }
  if (!bills.size) invalid()
  const statement: SupplierStatement = Object.freeze({
    supplier, account, currency: 'CNY', sha256, size: bills.size,
    lookup: (billId: string) => bills.get(billId) ?? null,
  })
  verified.add(statement)
  return statement
}
