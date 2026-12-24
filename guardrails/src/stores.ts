import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { GuardrailError } from './errors.js'
import { byteLength, fail, isPlainObject, MAX_OUTPUT_BYTES, measureOutput } from './internal.js'

export type ReceiptStatus = 'completed' | 'failed' | 'pending'
const RECEIPT_STATUSES = new Set<ReceiptStatus>(['completed', 'failed', 'pending'])
const MAX_KEY = 256
const MAX_TENANT = 256
const MAX_BINDING = 160
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/
const ARGS_HASH = /^[a-f0-9]{32,128}$/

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
  /** SHA-256 of the canonical argument snapshot; raw arguments are never stored. */
  argsHash?: string
  /** Optional host request id bound to the receipt; never arguments or a business key. */
  requestId?: string
}

export interface ReceiptListOptions {
  tenant: string
  status?: ReceiptStatus
  limit?: number
  after?: string
}

export interface ReceiptStore {
  read(key: string): Promise<Receipt | null>
  /** Atomic compare-and-swap: create when expected is null, else replace when expected.revision matches. */
  compareAndSwap(key: string, expected: Receipt | null, next: Receipt): Promise<Receipt | false>
  /** Bounded tenant-scoped listing; returns receipts in ascending key order. */
  list?(options: ReceiptListOptions): Promise<Receipt[]>
  /** Bounded tenant-scoped pending listing for reconcile workers. */
  listPending?(options: Omit<ReceiptListOptions, 'status'>): Promise<Receipt[]>
}

function cloneReceipt<T>(receipt: Receipt<T>): Receipt<T> {
  return {
    ...receipt,
    output: receipt.output === null ? null : structuredClone(receipt.output),
  }
}

function validateBinding(value: unknown, detail: string, max = MAX_BINDING): void {
  if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)))
    fail('INVALID_INPUT', detail)
}

function validateNext(next: unknown): asserts next is Receipt {
  if (!isPlainObject(next) || typeof next.key !== 'string' || !next.key.trim() || next.key.length > MAX_KEY)
    fail('INVALID_INPUT', 'Invalid receipt')
  if (!RECEIPT_STATUSES.has(next.status as ReceiptStatus)) fail('INVALID_INPUT', 'Invalid receipt')
  if (typeof next.tool !== 'string' || typeof next.tenant !== 'string' || typeof next.user !== 'string')
    fail('INVALID_INPUT', 'Invalid receipt')
  if (next.argsHash !== undefined && (typeof next.argsHash !== 'string' || !ARGS_HASH.test(next.argsHash)))
    fail('INVALID_INPUT', 'Invalid receipt')
  validateBinding(next.requestId, 'Invalid receipt')
}

function validateKey(key: unknown): string {
  if (typeof key !== 'string' || !key.trim() || key.length > MAX_KEY || /[\u0000-\u001f\u007f]/.test(key))
    fail('INVALID_INPUT', 'Invalid receipt key')
  return key
}

function validateTenant(tenant: unknown): string {
  if (typeof tenant !== 'string' || !tenant.trim() || tenant.length > MAX_TENANT || /[\u0000-\u001f\u007f]/.test(tenant))
    fail('INVALID_INPUT', 'Invalid receipt tenant')
  return tenant
}

function validateListOptions(options: unknown, withStatus: boolean): { tenant: string; status?: ReceiptStatus; limit: number; after?: string } {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid receipt list options')
  for (const key of Object.keys(options)) {
    if (!['tenant', 'status', 'limit', 'after'].includes(key)) fail('INVALID_INPUT', 'Invalid receipt list options')
  }
  if (!withStatus && options.status !== undefined) fail('INVALID_INPUT', 'Invalid receipt list options')
  const tenant = validateTenant(options.tenant)
  const status = options.status === undefined ? undefined : options.status as ReceiptStatus
  if (status !== undefined && !RECEIPT_STATUSES.has(status)) fail('INVALID_INPUT', 'Invalid receipt list options')
  const limitValue = options.limit
  if (limitValue !== undefined && (typeof limitValue !== 'number' || !Number.isInteger(limitValue) || limitValue < 1 || limitValue > 500))
    fail('INVALID_INPUT', 'Invalid receipt list options')
  const limit: number = limitValue === undefined ? 100 : (limitValue as number)
  validateBinding(options.after, 'Invalid receipt list options', MAX_KEY)
  return { tenant, ...(status !== undefined && { status }), limit, ...(options.after !== undefined && { after: options.after as string }) }
}

function nextReceipt(key: string, expected: Receipt | null, current: Receipt | null, next: Receipt): Receipt {
  const now = new Date().toISOString()
  const argsHash = next.argsHash ?? current?.argsHash
  const requestId = next.requestId ?? current?.requestId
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
    ...(argsHash !== undefined && { argsHash }),
    ...(requestId !== undefined && { requestId }),
  }
}

function listReceipts(receipts: Iterable<Receipt>, options: ReturnType<typeof validateListOptions>): Receipt[] {
  const rows = [...receipts].filter((receipt) =>
    receipt.tenant === options.tenant &&
    (options.status === undefined || receipt.status === options.status) &&
    (options.after === undefined || receipt.key > options.after))
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return rows.slice(0, options.limit).map(cloneReceipt)
}

/** Process-local receipt store with revision CAS. */
export function createMemoryReceiptStore(): ReceiptStore {
  const receipts = new Map<string, Receipt>()
  return {
    async read(key) {
      validateKey(key)
      const receipt = receipts.get(key)
      return receipt ? cloneReceipt(receipt) : null
    },
    async compareAndSwap(key, expected, next) {
      validateNext(next)
      validateKey(key)
      if (next.key !== key) fail('INVALID_INPUT', 'Invalid receipt')
      const current = receipts.get(key) ?? null
      if ((current?.revision ?? null) !== (expected?.revision ?? null)) return false
      if (expected !== null && (current === null || expected.key !== key)) return false
      if (expected === null && current !== null) return false
      const receipt = nextReceipt(key, expected, current, next)
      receipts.set(key, receipt)
      return cloneReceipt(receipt)
    },
    async list(options) {
      return listReceipts(receipts.values(), validateListOptions(options, true))
    },
    async listPending(options) {
      return listReceipts(receipts.values(), { ...validateListOptions(options, false), status: 'pending' })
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
      validateKey(key)
      const receipts = await load()
      const receipt = receipts[key]
      return receipt ? cloneReceipt(receipt) : null
    },
    async compareAndSwap(key, expected, next) {
      validateNext(next)
      validateKey(key)
      if (next.key !== key) fail('INVALID_INPUT', 'Invalid receipt')
      const receipts = await load()
      const current = receipts[key] ?? null
      if ((current?.revision ?? null) !== (expected?.revision ?? null)) return false
      if (expected !== null && (current === null || expected.key !== key)) return false
      if (expected === null && current !== null) return false
      const receipt = nextReceipt(key, expected, current, next)
      await save({ ...receipts, [key]: receipt })
      return cloneReceipt(receipt)
    },
    async list(options) {
      const parsed = validateListOptions(options, true)
      return listReceipts(Object.values(await load()), parsed)
    },
    async listPending(options) {
      const parsed = validateListOptions(options, false)
      return listReceipts(Object.values(await load()), { ...parsed, status: 'pending' })
    },
  }
}

// --- Structural PostgreSQL port (no `pg` dependency) -------------------------

/** Structural subset of pg.Pool; the host owns the pool and credentials. */
export interface PostgresConnection {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
  release(destroy?: boolean): void
  on?(event: 'error', listener: (error: Error) => void): unknown
  removeListener?(event: 'error', listener: (error: Error) => void): unknown
}

export interface PostgresPool {
  connect(): Promise<PostgresConnection>
}

async function acquirePostgres(pool: PostgresPool): Promise<PostgresConnection> {
  const client = await pool.connect()
  let broken = false
  function disconnected() { broken = true }
  const watching = client.on && client.removeListener
  if (watching) client.on!('error', disconnected)
  return {
    query: (sql, values) => client.query(sql, values),
    release(destroy = false) {
      if (watching) client.removeListener!('error', disconnected)
      client.release(broken || destroy)
    },
  }
}

export interface PostgresReceiptStoreOptions {
  /** Validated SQL schema that owns the table. Defaults to `dsh_app`. */
  schema?: string
  /** Validated table name. Defaults to `guardrail_receipts`. */
  table?: string
  /** Lock wait bound for CAS transactions in milliseconds. */
  lockTimeoutMs?: number
}

/** Reviewed base DDL for the shared guardrail receipt table. */
export const postgresReceiptStoreSchema = `CREATE SCHEMA IF NOT EXISTS dsh_app;
CREATE TABLE IF NOT EXISTS dsh_app.guardrail_receipts (
  key text PRIMARY KEY,
  tenant text NOT NULL,
  tool text NOT NULL,
  status text NOT NULL CHECK (status IN ('completed', 'failed', 'pending')),
  output jsonb,
  args_hash text,
  request_id text,
  revision bigint NOT NULL CHECK (revision >= 1),
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS guardrail_receipts_pending
  ON dsh_app.guardrail_receipts (tenant, status, key);`

function identifier(value: unknown, detail: string): string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) fail('INVALID_INPUT', detail)
  return value
}

function fixedError(detail: string): never {
  throw new GuardrailError('RUNTIME_FAILED', detail)
}

function timestamp(value: unknown, detail: string): number {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isSafeInteger(ms) || ms < 0) fail('INVALID_INPUT', detail)
  return ms
}

function outputForDb(output: unknown): string | null {
  if (output === null || output === undefined) return null
  measureOutput(output, MAX_OUTPUT_BYTES)
  return JSON.stringify(output)
}

function rowToReceipt(row: Record<string, unknown>): Receipt {
  if (
    typeof row.key !== 'string' || typeof row.tenant !== 'string' || typeof row.tool !== 'string' ||
    typeof row.user !== 'string' || !RECEIPT_STATUSES.has(row.status as ReceiptStatus)
  ) throw new GuardrailError('INVALID_OUTPUT', 'Receipt store is invalid')
  const revision = typeof row.revision === 'string' || typeof row.revision === 'number'
    ? Number(row.revision) : NaN
  const createdAt = typeof row.created_at === 'string' || typeof row.created_at === 'number'
    ? Number(row.created_at) : NaN
  const updatedAt = typeof row.updated_at === 'string' || typeof row.updated_at === 'number'
    ? Number(row.updated_at) : NaN
  if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(createdAt) || !Number.isSafeInteger(updatedAt))
    throw new GuardrailError('INVALID_OUTPUT', 'Receipt store is invalid')
  // jsonb is returned parsed by pg (a JSON string value is a JS string; SQL NULL is null).
  const output: unknown = row.output === null || row.output === undefined ? null : structuredClone(row.output)
  const argsHash = row.args_hash ?? undefined
  const requestId = row.request_id ?? undefined
  if (argsHash !== undefined && (typeof argsHash !== 'string' || !ARGS_HASH.test(argsHash)))
    throw new GuardrailError('INVALID_OUTPUT', 'Receipt store is invalid')
  if (requestId !== undefined && (typeof requestId !== 'string' || !requestId.trim() || requestId.length > MAX_BINDING))
    throw new GuardrailError('INVALID_OUTPUT', 'Receipt store is invalid')
  return {
    key: row.key,
    status: row.status as ReceiptStatus,
    output,
    tool: row.tool,
    tenant: row.tenant,
    user: row.user,
    createdAt: new Date(createdAt).toISOString(),
    updatedAt: new Date(updatedAt).toISOString(),
    revision,
    ...(argsHash !== undefined && { argsHash }),
    ...(requestId !== undefined && { requestId }),
  }
}

/**
 * Shared PostgreSQL receipt store for multi-node guardrail deployments.
 *
 * Only the receipt fields are stored: the hashed receipt key, tenant/tool/user,
 * status, bounded output (<= 16 KiB), args hash, optional request id, revision and
 * millisecond timestamps. Raw arguments, approval snapshots and business keys are
 * never written. CAS is a single INSERT/UPDATE inside a transaction with a local
 * lock timeout; revision conflicts return `false` (the ReceiptStore contract the
 * kernel's race handling expects, not an exception). Serialization/deadlock/lock
 * timeout errors map to TENANT_BUSY; unavailable/malformed DB responses fail closed
 * with RUNTIME_FAILED; stored corrupt rows fail with INVALID_OUTPUT.
 *
 * Deploy `postgresReceiptStoreSchema` once on the primary and grant the application
 * role SELECT/INSERT/UPDATE on the table. Custom schema/table names require matching
 * operator DDL. HA: use the Patroni-managed primary (`postgresHaPool`); no local
 * cache and no cross-tenant listing.
 */
export function createPostgresReceiptStore(
  pool: PostgresPool,
  options: PostgresReceiptStoreOptions = {},
): ReceiptStore {
  if (typeof pool?.connect !== 'function') fail('INVALID_INPUT', 'Invalid receipt store pool')
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid receipt store options')
  for (const key of Object.keys(options)) {
    if (!['schema', 'table', 'lockTimeoutMs'].includes(key)) fail('INVALID_INPUT', 'Invalid receipt store options')
  }
  const schema = identifier(options.schema ?? 'dsh_app', 'Invalid receipt store schema')
  const tableName = identifier(options.table ?? 'guardrail_receipts', 'Invalid receipt store table')
  const lockValue = options.lockTimeoutMs
  if (lockValue !== undefined && (typeof lockValue !== 'number' || !Number.isSafeInteger(lockValue) || lockValue < 1 || lockValue > 600_000))
    fail('INVALID_INPUT', 'Invalid receipt store options')
  const lockTimeoutMs: number = lockValue === undefined ? 5000 : (lockValue as number)
  const table = `${schema}.${tableName}`
  const columns = 'key, tenant, tool, user, status, output, args_hash, request_id, revision::text AS revision, created_at::text AS created_at, updated_at::text AS updated_at'

  function mapError(error: unknown): never {
    if (error instanceof GuardrailError) throw error
    const code = (error as { code?: string } | null)?.code
    if (code === '40001' || code === '40P01' || code === '55P03') throw new GuardrailError('TENANT_BUSY')
    throw new GuardrailError('RUNTIME_FAILED', 'Receipt store unavailable')
  }

  async function withQuery<T>(action: (connection: PostgresConnection) => Promise<T>): Promise<T> {
    let connection: PostgresConnection
    try {
      connection = await acquirePostgres(pool)
    } catch {
      fixedError('Receipt store unavailable')
    }
    let destroy = false
    try {
      return await action(connection)
    } catch (error) {
      if (error instanceof GuardrailError) throw error
      destroy = true
      const code = (error as { code?: string } | null)?.code
      if (code === '40001' || code === '40P01' || code === '55P03') throw new GuardrailError('TENANT_BUSY')
      throw new GuardrailError('RUNTIME_FAILED', 'Receipt store unavailable')
    } finally {
      try {
        connection.release(destroy)
      } catch {
        /* The pool owns the connection; never hide the result. */
      }
    }
  }

  async function queryRows(connection: PostgresConnection, sql: string, values: unknown[]): Promise<Record<string, unknown>[]> {
    const result = await connection.query(sql, values)
    if (!result || !Array.isArray(result.rows)) throw new GuardrailError('RUNTIME_FAILED', 'Receipt store unavailable')
    return result.rows
  }

  return {
    async read(key) {
      const parsedKey = validateKey(key)
      const rows = await withQuery((connection) =>
        queryRows(connection, `SELECT ${columns} FROM ${table} WHERE key = $1`, [parsedKey]))
      if (rows.length === 0) return null
      if (rows.length !== 1) fixedError('Receipt store unavailable')
      return rowToReceipt(rows[0]!)
    },
    async list(listOptions) {
      const parsed = validateListOptions(listOptions, true)
      const values: unknown[] = [parsed.tenant]
      let where = 'tenant = $1'
      if (parsed.status !== undefined) {
        values.push(parsed.status)
        where += ` AND status = $${values.length}`
      }
      if (parsed.after !== undefined) {
        values.push(parsed.after)
        where += ` AND key > $${values.length}`
      }
      values.push(parsed.limit)
      const rows = await withQuery((connection) =>
        queryRows(connection, `SELECT ${columns} FROM ${table} WHERE ${where} ORDER BY key ASC LIMIT $${values.length}`, values))
      return rows.map(rowToReceipt)
    },
    async listPending(listOptions) {
      const parsed = validateListOptions(listOptions, false)
      return (this as ReceiptStore).list!({ ...parsed, status: 'pending' })
    },
    async compareAndSwap(key, expected, next) {
      validateNext(next)
      const parsedKey = validateKey(key)
      if (next.key !== key) fail('INVALID_INPUT', 'Invalid receipt')
      if (expected !== null) {
        if (!isPlainObject(expected) || expected.key !== key) fail('INVALID_INPUT', 'Invalid receipt')
        if (!Number.isSafeInteger(expected.revision) || expected.revision < 1) fail('INVALID_INPUT', 'Invalid receipt')
      }
      const argsHash = next.argsHash ?? (expected?.argsHash ?? undefined)
      const requestId = next.requestId ?? (expected?.requestId ?? undefined)
      const created = timestamp(next.createdAt ?? new Date().toISOString(), 'Invalid receipt timestamp')
      const updated = timestamp(next.updatedAt ?? new Date().toISOString(), 'Invalid receipt timestamp')
      let outputText: string | null
      try {
        outputText = outputForDb(next.output === undefined ? null : next.output)
      } catch (error) {
        if (error instanceof GuardrailError) throw error
        fail('INVALID_OUTPUT', 'Output exceeds limit')
      }
      return withQuery(async (connection) => {
        await queryRows(connection, 'BEGIN', [])
        try {
          await queryRows(connection, "SELECT set_config('lock_timeout', $1, true)", [lockTimeoutMs + 'ms'])
          const rows = expected === null
            ? await queryRows(connection,
                `INSERT INTO ${table} (key, tenant, tool, user, status, output, args_hash, request_id, revision, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, 1, $9, $10)
                 ON CONFLICT (key) DO NOTHING
                 RETURNING ${columns}`,
                [parsedKey, next.tenant, next.tool, next.user, next.status, outputText, argsHash ?? null, requestId ?? null, created, updated])
            : await queryRows(connection,
                `UPDATE ${table} SET tenant = $3, tool = $4, user = $5, status = $6, output = $7::jsonb,
                   args_hash = $8, request_id = $9, revision = revision + 1, updated_at = $10
                 WHERE key = $1 AND revision = $2::bigint
                 RETURNING ${columns}`,
                [parsedKey, expected.revision, next.tenant, next.tool, next.user, next.status, outputText, argsHash ?? null, requestId ?? null, updated])
          if (rows.length === 0) {
            await queryRows(connection, 'COMMIT', [])
            return false
          }
          if (rows.length !== 1) throw new Error('invalid receipt row count')
          const receipt = rowToReceipt(rows[0]!)
          await queryRows(connection, 'COMMIT', [])
          return receipt
        } catch (error) {
          try {
            await queryRows(connection, 'ROLLBACK', [])
          } catch {
            throw new Error('rollback failed')
          }
          throw error
        }
      })
    },
  }
}
