import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { GuardrailError } from './errors.js'
import { fail, isPlainObject } from './internal.js'

export type ReceiptStatus = 'completed' | 'failed' | 'pending'
const RECEIPT_STATUSES = new Set<ReceiptStatus>(['completed', 'failed', 'pending'])

/** Durable outcome of one business-key write. `pending` means claimed, in flight, or unknown. */
export interface Receipt<O = unknown> {
  key: string
  status: ReceiptStatus
  output: O | null
  tool: string
  tenant: string
  user: string
  createdAt: string
  updatedAt: string
  revision: number
}

export interface ReceiptStore {
  read(key: string): Promise<Receipt | null>
  /** Atomic compare-and-swap: create when expected is null, else replace when expected.revision matches. */
  compareAndSwap(key: string, expected: Receipt | null, next: Receipt): Promise<Receipt | false>
}

function cloneReceipt<T>(receipt: Receipt<T>): Receipt<T> {
  return { ...receipt, output: receipt.output === null ? null : structuredClone(receipt.output) }
}

function validateNext(next: unknown): asserts next is Receipt {
  if (!isPlainObject(next) || typeof next.key !== 'string' || !next.key.trim() || next.key.length > 256)
    fail('INVALID_INPUT', 'Invalid receipt')
  if (!RECEIPT_STATUSES.has(next.status as ReceiptStatus)) fail('INVALID_INPUT', 'Invalid receipt')
  if (typeof next.tool !== 'string' || typeof next.tenant !== 'string' || typeof next.user !== 'string')
    fail('INVALID_INPUT', 'Invalid receipt')
}

function nextReceipt(key: string, expected: Receipt | null, current: Receipt | null, next: Receipt): Receipt {
  const now = new Date().toISOString()
  return {
    key,
    tool: next.tool,
    tenant: next.tenant,
    user: next.user,
    status: next.status,
    output: next.output === undefined ? null : next.output,
    createdAt: current?.createdAt ?? next.createdAt ?? now,
    updatedAt: next.updatedAt ?? now,
    revision: (current?.revision ?? 0) + 1,
  }
}

/** Process-local receipt store with revision CAS. */
export function createMemoryReceiptStore(): ReceiptStore {
  const receipts = new Map<string, Receipt>()
  return {
    async read(key) {
      const receipt = receipts.get(key)
      return receipt ? cloneReceipt(receipt) : null
    },
    async compareAndSwap(key, expected, next) {
      validateNext(next)
      if (next.key !== key || next.key.length > 256) fail('INVALID_INPUT', 'Invalid receipt')
      const current = receipts.get(key) ?? null
      if ((current?.revision ?? null) !== (expected?.revision ?? null)) return false
      if (expected !== null && (current === null || expected.key !== key)) return false
      if (expected === null && current !== null) return false
      const receipt = nextReceipt(key, expected, current, next)
      receipts.set(key, receipt)
      return cloneReceipt(receipt)
    },
  }
}

/**
 * Single-process file receipt store: atomic JSON map write (temp file + rename) with
 * mode 0600. No cross-process lock; use a database or downstream receipt store for
 * multi-node deployments.
 */
export function createFileReceiptStore(file: string): ReceiptStore {
  if (typeof file !== 'string' || !file.trim() || !isAbsolute(file))
    fail('INVALID_INPUT', 'Expected an absolute receipt store path')
  async function load(): Promise<Record<string, Receipt>> {
    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return {}
      throw new GuardrailError('INVALID_OUTPUT', 'Receipt store is unreadable')
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!isPlainObject(parsed) || parsed.version !== 1 || !isPlainObject(parsed.receipts))
        throw new GuardrailError('INVALID_OUTPUT', 'Receipt store is invalid')
      return parsed.receipts as Record<string, Receipt>
    } catch (error) {
      if (error instanceof GuardrailError) throw error
      throw new GuardrailError('INVALID_OUTPUT', 'Receipt store is invalid')
    }
  }
  async function save(receipts: Record<string, Receipt>): Promise<void> {
    const directory = dirname(file)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temp = join(directory, '.' + basename(file) + '.' + process.pid + '.' + randomUUID() + '.tmp')
    try {
      await writeFile(temp, JSON.stringify({ version: 1, receipts }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } catch {
      await unlink(temp).catch(() => {})
      throw new GuardrailError('INVALID_OUTPUT', 'Receipt store write failed')
    }
  }
  return {
    async read(key) {
      const receipts = await load()
      const receipt = receipts[key]
      return receipt ? cloneReceipt(receipt) : null
    },
    async compareAndSwap(key, expected, next) {
      validateNext(next)
      if (next.key !== key || next.key.length > 256) fail('INVALID_INPUT', 'Invalid receipt')
      const receipts = await load()
      const current = receipts[key] ?? null
      if ((current?.revision ?? null) !== (expected?.revision ?? null)) return false
      if (expected !== null && (current === null || expected.key !== key)) return false
      if (expected === null && current !== null) return false
      const receipt = nextReceipt(key, expected, current, next)
      await save({ ...receipts, [key]: receipt })
      return cloneReceipt(receipt)
    },
  }
}
