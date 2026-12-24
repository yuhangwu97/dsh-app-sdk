import { randomUUID } from 'node:crypto'
import { AppError } from '../contracts/errors.js'
import { acquirePostgres, type PostgresConnection, type PostgresPool } from '../contracts/storage.js'
import {
  CAPABILITY_MEMORY_MAX_RECORDS,
  CAPABILITY_MEMORY_RECORD_LIMIT,
  cloneCapabilityMemoryRecord,
  normalizeCapabilityMemoryId,
  normalizeCapabilityMemoryQuery,
  normalizeCapabilityMemoryScope,
  normalizeCapabilityMemoryWrite,
  rankCapabilityMemoryRecords,
  type CapabilityMemoryForgetResult,
  type CapabilityMemoryQuery,
  type CapabilityMemoryRecord,
  type CapabilityMemoryScope,
  type CapabilityMemoryStore,
  type CapabilityMemoryWrite,
} from './memory-store.js'

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/
const TAGS_MAX = 8
const TAG_CHARS = 64
const LABEL = /^[^\u0000-\u001f]{1,128}$/
const MAX_TEXT_CHARS = 4_000
const MAX_TEXT_BYTES = 16 * 1024

export interface PostgresCapabilityMemoryStoreOptions {
  /** Validated SQL schema that owns the memory tables. Defaults to `dsh_app`. */
  schema?: string
  /** Validated table name for records. Defaults to `capability_memory`. */
  table?: string
  /** Lock wait bound for write transactions in milliseconds. Defaults to 5000. */
  lockTimeoutMs?: number
  /** Per-scope record cap; default 1000, max 10000. */
  maxRecords?: number
  now?: () => number
}

/**
 * Shared capability memory tables for stateless gateway nodes.
 *
 * `capability_memory` stores one row per (tenant, user, id) with bounded text,
 * JSON tags, optional namespace/source, an optional embedding column reserved for
 * host-side experiments (this store never writes or returns vectors), and
 * millisecond timestamps. `capability_memory_scopes` keeps the monotonic per-scope
 * revision counter, including after `forget` removes the last record.
 *
 * Deploy `postgresCapabilityMemoryStoreSchema` once on the primary and grant the
 * application role SELECT/INSERT/UPDATE/DELETE on both tables. Custom schema/table
 * names require matching operator DDL (scope table = `<table>_scopes`).
 *
 * All operations are scoped by `(tenant, user)`; the store never lists or mutates
 * another scope. Writes use a transaction with a local `lock_timeout`; concurrent
 * remember calls serialize through the scope row. CAS-like conflicts are not exposed
 * because memory records are immutable and only deleted; serialization/deadlock/lock
 * timeout errors map to `TENANT_BUSY`, other DB failures to `RUNTIME_FAILED`, and
 * corrupt stored rows to `INVALID_OUTPUT`. Errors never include memory text, tags or
 * ids. Every path releases its connection (destroyed on query errors).
 */
export const postgresCapabilityMemoryStoreSchema = `CREATE SCHEMA IF NOT EXISTS dsh_app;
CREATE TABLE IF NOT EXISTS dsh_app.capability_memory (
  tenant text NOT NULL,
  user text NOT NULL,
  id text NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 1),
  text text NOT NULL,
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  namespace text,
  source text,
  embedding jsonb,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  PRIMARY KEY (tenant, user, id)
);
CREATE INDEX IF NOT EXISTS capability_memory_scope_namespace
  ON dsh_app.capability_memory (tenant, user, namespace);
CREATE TABLE IF NOT EXISTS dsh_app.capability_memory_scopes (
  tenant text NOT NULL,
  user text NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 1),
  PRIMARY KEY (tenant, user)
);`

function invalid(detail = 'Invalid capability memory store'): never {
  throw new AppError('INVALID_INPUT', detail)
}

function identifier(value: unknown, detail: string): string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) invalid(detail)
  return value
}

function fixedError(detail: string): never {
  throw new AppError('RUNTIME_FAILED', detail)
}

function corrupt(): never {
  throw new AppError('INVALID_OUTPUT', 'Capability memory store is invalid')
}

function millis(value: unknown): number {
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN
  return Number.isSafeInteger(n) && n >= 0 && n <= 8.64e15 ? n : NaN
}

function rowToRecord(row: Record<string, unknown>): CapabilityMemoryRecord {
  if (!row || typeof row !== 'object') corrupt()
  if (typeof row.tenant !== 'string' || typeof row.user !== 'string' || typeof row.id !== 'string') corrupt()
  const revision = millis(row.revision)
  const created = millis(row.created_at)
  const updated = millis(row.updated_at)
  if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(created) || !Number.isSafeInteger(updated)) corrupt()
  if (typeof row.text !== 'string' || row.text.length === 0 || row.text.length > MAX_TEXT_CHARS || Buffer.byteLength(row.text, 'utf8') > MAX_TEXT_BYTES) corrupt()
  let tags: unknown = row.tags
  if (typeof tags === 'string') {
    try { tags = JSON.parse(tags) } catch { corrupt() }
  }
  if (!Array.isArray(tags) || tags.length > TAGS_MAX || tags.some((tag) => typeof tag !== 'string' || tag.length === 0 || tag.length > TAG_CHARS || !LABEL.test(tag))) corrupt()
  if (row.namespace !== null && row.namespace !== undefined && (typeof row.namespace !== 'string' || row.namespace.length > 64 || !LABEL.test(row.namespace))) corrupt()
  if (row.source !== null && row.source !== undefined && (typeof row.source !== 'string' || row.source.length > 256 || !LABEL.test(row.source))) corrupt()
  return {
    id: row.id,
    revision,
    text: row.text,
    tags: [...(tags as string[])],
    ...(typeof row.namespace === 'string' ? { namespace: row.namespace } : {}),
    ...(typeof row.source === 'string' ? { source: row.source } : {}),
    createdAt: new Date(created).toISOString(),
    updatedAt: new Date(updated).toISOString(),
  }
}

export function createPostgresCapabilityMemoryStore(
  pool: PostgresPool,
  options: PostgresCapabilityMemoryStoreOptions = {},
): CapabilityMemoryStore {
  if (typeof pool?.connect !== 'function') invalid()
  if (!options || typeof options !== 'object' || Array.isArray(options)) invalid()
  for (const key of Object.keys(options)) {
    if (!['schema', 'table', 'lockTimeoutMs', 'maxRecords', 'now'].includes(key)) invalid()
  }
  const schema = identifier(options.schema ?? 'dsh_app', 'Invalid capability memory store')
  const tableName = identifier(options.table ?? 'capability_memory', 'Invalid capability memory store')
  const scopeTableName = tableName + '_scopes'
  if (scopeTableName.length > 63 || !IDENTIFIER.test(scopeTableName)) invalid('Invalid capability memory store')
  const lockTimeoutMs = options.lockTimeoutMs ?? 5000
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 1 || lockTimeoutMs > 600_000) invalid()
  const maxRecords = options.maxRecords ?? CAPABILITY_MEMORY_MAX_RECORDS
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > CAPABILITY_MEMORY_RECORD_LIMIT) invalid()
  const now = options.now ?? Date.now
  if (typeof now !== 'function') invalid()
  const table = `${schema}.${tableName}`
  const scopeTable = `${schema}.${scopeTableName}`
  const columns = 'tenant, user, id, revision::text AS revision, text, tags, namespace, source, created_at::text AS created_at, updated_at::text AS updated_at'

  function mapError(error: unknown): never {
    if (error instanceof AppError) throw error
    const code = (error as { code?: string } | null)?.code
    if (code === '40001' || code === '40P01' || code === '55P03') throw new AppError('TENANT_BUSY')
    throw new AppError('RUNTIME_FAILED', 'Capability memory store unavailable')
  }

  async function withConnection<T>(action: (connection: PostgresConnection) => Promise<T>): Promise<T> {
    let connection: PostgresConnection
    try {
      connection = await acquirePostgres(pool)
    } catch {
      fixedError('Capability memory store unavailable')
    }
    let destroy = false
    try {
      return await action(connection)
    } catch (error) {
      if (error instanceof AppError) throw error
      destroy = true
      const code = (error as { code?: string } | null)?.code
      if (code === '40001' || code === '40P01' || code === '55P03') throw new AppError('TENANT_BUSY')
      throw new AppError('RUNTIME_FAILED', 'Capability memory store unavailable')
    } finally {
      try {
        connection.release(destroy)
      } catch {
        /* The pool owns the connection; never hide the result. */
      }
    }
  }

  async function read(connection: PostgresConnection, sql: string, values: unknown[]): Promise<Record<string, unknown>[]> {
    const result = await connection.query(sql, values)
    if (!result || !Array.isArray(result.rows)) fixedError('Capability memory store unavailable')
    return result.rows
  }

  return {
    async remember(scope, input) {
      const normalizedScope = normalizeCapabilityMemoryScope(scope)
      const write = normalizeCapabilityMemoryWrite(input)
      const at = now()
      if (!Number.isFinite(at)) fixedError('Capability memory store unavailable')
      return withConnection(async (connection) => {
        await read(connection, 'BEGIN', [])
        try {
          await read(connection, "SELECT set_config('lock_timeout', $1, true)", [lockTimeoutMs + 'ms'])
          const counted = await read(connection, `SELECT count(*)::int AS count FROM ${table} WHERE tenant = $1 AND user = $2`, [normalizedScope.tenant, normalizedScope.user])
          const count = Number(counted[0]?.count ?? 0)
          if (!Number.isSafeInteger(count) || count < 0) throw new Error('invalid count')
          if (count >= maxRecords) throw new AppError('TENANT_BUSY', 'Capability memory store is full')
          const next = await read(connection,
            `INSERT INTO ${scopeTable} (tenant, user, revision) VALUES ($1, $2, 1)
             ON CONFLICT (tenant, user) DO UPDATE SET revision = ${scopeTableName}.revision + 1
             RETURNING revision::text AS revision`,
            [normalizedScope.tenant, normalizedScope.user])
          const revision = Number(next[0]?.revision)
          if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('invalid revision')
          const record: CapabilityMemoryRecord = {
            id: randomUUID(),
            revision,
            text: write.text,
            tags: [...write.tags],
            ...(write.namespace !== undefined ? { namespace: write.namespace } : {}),
            ...(write.source !== undefined ? { source: write.source } : {}),
            createdAt: new Date(at).toISOString(),
            updatedAt: new Date(at).toISOString(),
          }
          await read(connection,
            `INSERT INTO ${table} (tenant, user, id, revision, text, tags, namespace, source, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)`,
            [normalizedScope.tenant, normalizedScope.user, record.id, revision, record.text, JSON.stringify(record.tags),
             record.namespace ?? null, record.source ?? null, at, at])
          await read(connection, 'COMMIT', [])
          return cloneCapabilityMemoryRecord(record)
        } catch (error) {
          try {
            await read(connection, 'ROLLBACK', [])
          } catch {
            throw new Error('rollback failed')
          }
          throw error
        }
      })
    },
    async get(scope, id) {
      const normalizedScope = normalizeCapabilityMemoryScope(scope)
      const recordId = normalizeCapabilityMemoryId(id)
      const rows = await withConnection((connection) =>
        read(connection, `SELECT ${columns} FROM ${table} WHERE tenant = $1 AND user = $2 AND id = $3`, [normalizedScope.tenant, normalizedScope.user, recordId]))
      if (rows.length === 0) return null
      if (rows.length !== 1) corrupt()
      return rowToRecord(rows[0]!)
    },
    async search(scope, query) {
      const normalizedScope = normalizeCapabilityMemoryScope(scope)
      const normalizedQuery = normalizeCapabilityMemoryQuery(query)
      const rows = await withConnection((connection) =>
        read(connection, `SELECT ${columns} FROM ${table} WHERE tenant = $1 AND user = $2${normalizedQuery.namespace !== undefined ? ' AND namespace = $3' : ''} ORDER BY updated_at DESC, revision DESC, id ASC LIMIT $${normalizedQuery.namespace !== undefined ? 4 : 3}`, normalizedQuery.namespace !== undefined
          ? [normalizedScope.tenant, normalizedScope.user, normalizedQuery.namespace, maxRecords]
          : [normalizedScope.tenant, normalizedScope.user, maxRecords]))
      return rankCapabilityMemoryRecords(rows.map(rowToRecord), normalizedQuery)
    },
    async forget(scope, id) {
      const normalizedScope = normalizeCapabilityMemoryScope(scope)
      const recordId = normalizeCapabilityMemoryId(id)
      return withConnection(async (connection) => {
        await read(connection, 'BEGIN', [])
        try {
          await read(connection, "SELECT set_config('lock_timeout', $1, true)", [lockTimeoutMs + 'ms'])
          const deleted = await read(connection, `DELETE FROM ${table} WHERE tenant = $1 AND user = $2 AND id = $3 RETURNING id`, [normalizedScope.tenant, normalizedScope.user, recordId])
          if (deleted.length === 0) throw new AppError('DENIED', 'Capability memory record')
          const next = await read(connection,
            `INSERT INTO ${scopeTable} (tenant, user, revision) VALUES ($1, $2, 1)
             ON CONFLICT (tenant, user) DO UPDATE SET revision = ${scopeTableName}.revision + 1
             RETURNING revision::text AS revision`,
            [normalizedScope.tenant, normalizedScope.user])
          const revision = Number(next[0]?.revision)
          if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('invalid revision')
          await read(connection, 'COMMIT', [])
          return { id: recordId, forgotten: true as const } satisfies CapabilityMemoryForgetResult
        } catch (error) {
          try {
            await read(connection, 'ROLLBACK', [])
          } catch {
            throw new Error('rollback failed')
          }
          throw error
        }
      })
    },
    async list(scope) {
      const normalizedScope = normalizeCapabilityMemoryScope(scope)
      const rows = await withConnection((connection) =>
        read(connection, `SELECT ${columns} FROM ${table} WHERE tenant = $1 AND user = $2 ORDER BY updated_at DESC, revision DESC, id ASC LIMIT $3`, [normalizedScope.tenant, normalizedScope.user, maxRecords]))
      return rows.map(rowToRecord)
    },
  }
}
