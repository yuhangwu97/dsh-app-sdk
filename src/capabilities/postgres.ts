import { AppError } from '../contracts/errors.js'
import { acquirePostgres, type PostgresPool } from '../contracts/storage.js'
import { parseCapabilityPolicy } from './policy.js'
import type { CapabilityPolicy } from './types.js'
import type { CapabilityPolicySnapshot, CapabilityPolicyStore } from './policy-store.js'

/** Reviewed base schema for the shared capability policy table. */
export const postgresCapabilityPolicySchema = `CREATE SCHEMA IF NOT EXISTS dsh_app;
CREATE TABLE IF NOT EXISTS dsh_app.capability_policy (
  id text PRIMARY KEY,
  revision bigint NOT NULL CHECK (revision >= 1),
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);`

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/
const REVISION = /^[1-9][0-9]{0,18}$/

export interface PostgresCapabilityPolicyStoreOptions {
  /** Validated SQL schema that owns the table. Defaults to `dsh_app`. */
  schema?: string
  /** Row ID for this deployment's policy. Defaults to `default`. */
  id?: string
  /** Lock wait bound in milliseconds for the CAS statement. */
  lockTimeoutMs?: number
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Invalid capability policy store')
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) invalid()
  return value
}

function unavailable(): never {
  throw new AppError('RUNTIME_FAILED', 'Capability policy unavailable')
}

function revisionOf(value: unknown): string {
  const text = typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''
  if (!REVISION.test(text)) unavailable()
  return text
}

function policyOf(value: unknown): CapabilityPolicy {
  try {
    return parseCapabilityPolicy(typeof value === 'string' ? JSON.parse(value) : value)
  } catch {
    unavailable()
  }
}

/**
 * Shared capability policy for stateless gateway nodes. The only writable state
 * is one row in the validated table; every read goes to the database (no local
 * cache), and writes are a single-row CAS so concurrent nodes cannot both win
 * from the same revision.
 *
 * Revision is a monotonically increasing bigint per row. A new row starts at 1;
 * `expectedRevision: null` inserts only when the row is absent, and a non-null
 * expected revision updates only that exact revision. A stale or racing writer
 * gets REVISION_CONFLICT and must re-read before retrying.
 *
 * For HA, point `pool` at the Patroni-managed primary (for example
 * `postgresHaPool` from the postgres-ha guide). Deploy the schema with
 * `postgresCapabilityPolicySchema` once on the primary; the application role
 * needs SELECT/INSERT/UPDATE on the table. The store never retries a failed write
 * and fails closed (RUNTIME_FAILED) when the database is unavailable.
 */
export function createPostgresCapabilityPolicyStore(
  pool: PostgresPool,
  options: PostgresCapabilityPolicyStoreOptions = {},
): CapabilityPolicyStore {
  if (typeof pool?.connect !== 'function') invalid()
  const schema = identifier(options.schema ?? 'dsh_app')
  const rowId = identifier(options.id ?? 'default')
  const lockTimeoutMs = options.lockTimeoutMs ?? 5000
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 1 || lockTimeoutMs > 600_000) invalid()
  const table = schema + '.capability_policy'
  const select = `SELECT revision::text AS revision, policy FROM ${table} WHERE id = $1`

  async function run<T>(action: (query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<T>): Promise<T> {
    let connection: Awaited<ReturnType<typeof acquirePostgres>>
    try {
      connection = await acquirePostgres(pool)
    } catch {
      unavailable()
    }
    let destroy = false
    try {
      return await action((sql, values) => connection.query(sql, values))
    } catch (error) {
      // A business/CAS error was already rolled back; release a healthy connection.
      destroy = !(error instanceof AppError)
      if (error instanceof AppError) throw error
      const code = (error as { code?: string } | null)?.code
      if (code === '40001' || code === '40P01' || code === '55P03') throw new AppError('TENANT_BUSY')
      throw new AppError('RUNTIME_FAILED', 'Capability policy unavailable')
    } finally {
      try {
        connection.release(destroy)
      } catch {
        /* The pool owns the connection; a failed release must not hide the result. */
      }
    }
  }

  return Object.freeze({
    async read(): Promise<CapabilityPolicySnapshot> {
      const result = await run(async query => query(select, [rowId]))
      if (result.rows.length === 0) return { policy: { version: 1 }, revision: null }
      if (result.rows.length !== 1) unavailable()
      const row = result.rows[0]!
      return { policy: policyOf(row.policy), revision: revisionOf(row.revision) }
    },
    async write(policy: CapabilityPolicy, expectedRevision: string | null): Promise<CapabilityPolicySnapshot> {
      const parsed = parseCapabilityPolicy(policy)
      if (expectedRevision !== null && (typeof expectedRevision !== 'string' || !REVISION.test(expectedRevision)))
        invalid()
      return run(async query => {
        await query('BEGIN')
        try {
          await query("SELECT set_config('lock_timeout', $1, true)", [lockTimeoutMs + 'ms'])
          const result = expectedRevision === null
            ? await query(
                `INSERT INTO ${table} (id, revision, policy) VALUES ($1, 1, $2::jsonb)
                 ON CONFLICT (id) DO NOTHING
                 RETURNING revision::text AS revision, policy`,
                [rowId, JSON.stringify(parsed)],
              )
            : await query(
                `UPDATE ${table} SET revision = revision + 1, policy = $3::jsonb, updated_at = now()
                 WHERE id = $1 AND revision = $2::bigint
                 RETURNING revision::text AS revision, policy`,
                [rowId, expectedRevision, JSON.stringify(parsed)],
              )
          if (result.rows.length !== 1) throw new AppError('REVISION_CONFLICT')
          await query('COMMIT')
          return { policy: parsed, revision: revisionOf(result.rows[0]!.revision) }
        } catch (error) {
          try {
            await query('ROLLBACK')
          } catch {
            throw new AppError('RUNTIME_FAILED', 'Capability policy unavailable')
          }
          throw error
        }
      })
    },
  })
}

export type { CapabilityPolicySnapshot, CapabilityPolicyStore } from './policy-store.js'
