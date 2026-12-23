import { randomUUID } from 'node:crypto'
import { AppError } from '../contracts/errors.js'
import { acquirePostgres, type PostgresConnection, type PostgresPool } from '../contracts/storage.js'
import type { CapabilityQuotas } from './quota.js'

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/
const WINDOW_MS = 60_000
const MAX_LABEL = 128

/**
 * Shared capability quota tables for stateless gateway nodes.
 *
 * `capability_quota_window` holds one fixed-window request count per tenant and
 * 60-second window (minute index). `capability_quota_active` holds one lease per
 * in-flight capability call; a lease expires at `expires_at` and is cleaned up on
 * the next acquire for the same tenant. Deploy once on the primary (for example
 * the Patroni-managed primary via `postgresHaPool`). The application role needs
 * SELECT, INSERT, UPDATE and DELETE on both tables. No extra table for tenants is
 * required: shared mode does not evict tenants.
 */
export const postgresCapabilityQuotaSchema = `CREATE SCHEMA IF NOT EXISTS dsh_app;
CREATE TABLE IF NOT EXISTS dsh_app.capability_quota_window (
  tenant text NOT NULL,
  window_start bigint NOT NULL,
  count integer NOT NULL CHECK (count >= 0),
  PRIMARY KEY (tenant, window_start)
);
CREATE TABLE IF NOT EXISTS dsh_app.capability_quota_active (
  id text PRIMARY KEY,
  tenant text NOT NULL,
  expires_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS capability_quota_active_tenant_expires
  ON dsh_app.capability_quota_active (tenant, expires_at);`

export interface PostgresCapabilityQuotaOptions {
  /** Requests allowed per tenant per fixed 60-second window. */
  requestsPerMinute?: number
  /** Concurrent in-flight calls allowed per tenant. */
  concurrency?: number
  /** Crash-recovery TTL for an in-flight lease in milliseconds. */
  leaseMs?: number
  /** Accepted for parity with the in-memory limiter; shared mode has no local tenant eviction. */
  maxTenants?: number
  /** Clock override for tests; defaults to `Date.now`. */
  now?: () => number
  /** Validated SQL schema that owns the two quota tables. Defaults to `dsh_app`. */
  schema?: string
  /** Lock wait bound in milliseconds for quota transactions. */
  lockTimeoutMs?: number
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Invalid capability quota configuration')
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) invalid()
  return value
}

function unavailable(): never {
  throw new AppError('RUNTIME_FAILED', 'Capability quota unavailable')
}

function tenantOf(tenant: unknown): string {
  if (typeof tenant !== 'string' || !tenant.trim() || tenant.length > MAX_LABEL || /[\u0000-\u001f]/.test(tenant))
    invalid()
  return tenant
}

/**
 * Globally shared per-tenant capability quota across gateway nodes.
 *
 * Each acquire is one database transaction:
 *  - delete expired leases for the tenant;
 *  - reject with TENANT_BUSY when active leases reach `concurrency`;
 *  - insert a new lease with a random id and `expires_at = now + leaseMs`;
 *  - increment the fixed 60-second window counter only when it is below
 *    `requestsPerMinute`; otherwise roll back and reject with TENANT_BUSY.
 *
 * The count covers attempts admitted to the provider, including calls that later
 * fail, like the in-memory limiter. Rejections before incrementing are not
 * counted. A crash leaves a lease until its TTL expires; release deletes it and
 * is idempotent. Release is best-effort and never throws: a failed delete is
 * safe because the lease expires at TTL. A database failure fails closed with
 * RUNTIME_FAILED; serialization/deadlock/lock-timeout errors map to
 * TENANT_BUSY. The schema/id/table names are validated; tenant values are
 * parameters, never SQL text.
 *
 * There is no local cache or per-node tenant eviction: all nodes share the
 * tables, so limits hold across replicas. `maxTenants` is validated for parity
 * with the in-memory limiter but not enforced globally; operators should prune
 * old `capability_quota_window` rows if the table grows over time.
 */
export function createPostgresCapabilityQuotas(
  pool: PostgresPool,
  options: PostgresCapabilityQuotaOptions = {},
): CapabilityQuotas {
  if (typeof pool?.connect !== 'function') invalid()
  const {
    requestsPerMinute = 60,
    concurrency = 8,
    leaseMs = 60_000,
    maxTenants = 1024,
    now = Date.now,
    lockTimeoutMs = 5000,
  } = options
  if (
    !Number.isSafeInteger(requestsPerMinute) || requestsPerMinute < 1 || requestsPerMinute > 100_000 ||
    !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 10_000 ||
    !Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 600_000 ||
    !Number.isSafeInteger(maxTenants) || maxTenants < 1 || maxTenants > 100_000 ||
    typeof now !== 'function' ||
    !Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 1 || lockTimeoutMs > 600_000
  ) invalid()
  const schema = identifier(options.schema ?? 'dsh_app')
  const windows = schema + '.capability_quota_window'
  const active = schema + '.capability_quota_active'

  async function withConnection<T>(
    action: (connection: PostgresConnection, query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<T>,
  ): Promise<T> {
    let connection: PostgresConnection
    try {
      connection = await acquirePostgres(pool)
    } catch {
      unavailable()
    }
    let destroy = false
    try {
      return await action(connection, (sql, values) => connection.query(sql, values))
    } catch (error) {
      destroy = !(error instanceof AppError)
      throw error
    } finally {
      try {
        connection.release(destroy)
      } catch {
        /* The pool owns the connection; never hide the query result. */
      }
    }
  }

  async function endLease(id: string): Promise<void> {
    try {
      await withConnection(async (_connection, query) => {
        await query(`DELETE FROM ${active} WHERE id = $1`, [id])
      })
    } catch {
      /* The lease expires at TTL; a failed release must not fail the call. */
    }
  }

  return Object.freeze({
    async acquire(tenant: string, signal?: AbortSignal) {
      const name = tenantOf(tenant)
      if (signal !== undefined && (typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function'))
        invalid()
      if (signal?.aborted) throw new AppError('ABORTED')
      const at = now()
      if (!Number.isFinite(at)) throw new AppError('RUNTIME_FAILED')
      const windowStart = Math.floor(at / WINDOW_MS)
      let connection: PostgresConnection
      try {
        connection = await acquirePostgres(pool)
      } catch {
        unavailable()
      }
      let destroy = false
      try {
        await connection.query('BEGIN')
        try {
          await connection.query("SELECT set_config('lock_timeout', $1, true)", [lockTimeoutMs + 'ms'])
          if (signal?.aborted) throw new AppError('ABORTED')
          await connection.query(`DELETE FROM ${active} WHERE tenant = $1 AND expires_at <= $2`, [name, at])
          const current = await connection.query(
            `SELECT count(*)::int AS active FROM ${active} WHERE tenant = $1 AND expires_at > $2`,
            [name, at],
          )
          const count = Number(current.rows[0]?.active ?? 0)
          if (!Number.isSafeInteger(count) || count < 0) throw new AppError('RUNTIME_FAILED')
          if (count >= concurrency) throw new AppError('TENANT_BUSY', 'capability quota')
          const lease = randomUUID()
          await connection.query(
            `INSERT INTO ${active} (id, tenant, expires_at) VALUES ($1, $2, $3)`,
            [lease, name, at + leaseMs],
          )
          const incremented = await connection.query(
            `INSERT INTO ${windows} (tenant, window_start, count) VALUES ($1, $2, 1)
             ON CONFLICT (tenant, window_start) DO UPDATE SET count = capability_quota_window.count + 1
             WHERE capability_quota_window.count < $3
             RETURNING count`,
            [name, windowStart, requestsPerMinute],
          )
          if (incremented.rows.length !== 1) throw new AppError('TENANT_BUSY', 'capability quota')
          await connection.query('COMMIT')
          return () => endLease(lease) as unknown as void
        } catch (error) {
          try {
            await connection.query('ROLLBACK')
          } catch {
            destroy = true
          }
          throw error
        }
      } catch (error) {
        if (error instanceof AppError) throw error
        destroy = true
        const code = (error as { code?: string } | null)?.code
        if (code === '40001' || code === '40P01' || code === '55P03')
          throw new AppError('TENANT_BUSY')
        unavailable()
      } finally {
        try {
          connection.release(destroy)
        } catch {
          /* The pool owns the connection; never hide the query result. */
        }
      }
    },
  })
}
