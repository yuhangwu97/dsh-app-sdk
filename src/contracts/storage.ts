/** Opaque JSON values. The comparison and write must be one atomic operation. */
export interface CheckpointStore {
  readonly tenant?: string
  /** Optional keyset page in ascending key order, strictly after the cursor. */
  scanTasks?(after: string, limit: number, group: string): Promise<readonly { key: string; value: string }[]>
  /** Ascending approval keys for the exact tenant/app prefix, exclusive cursor. */
  scanApprovals?(prefix: string, after: string, limit: number): Promise<readonly string[]>
  read(key: string): Promise<string | null>
  compareAndSwap(key: string, expected: string | null, next: string): Promise<boolean>
}

// Structural subset of pg.Pool. Applications supply and own their connections.
export interface PostgresConnection {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
  release(destroy?: boolean): void
  on?(event: 'error', listener: (error: Error) => void): unknown
  removeListener?(event: 'error', listener: (error: Error) => void): unknown
}

export interface PostgresPool {
  connect(): Promise<PostgresConnection>
}

/** pg-pool removes its idle error listener during checkout. A dropped socket
 * can then emit a fatal error in addition to rejecting the in-flight query.
 * Discard the broken connection and let the caller reconcile uncertain writes. */
export async function acquirePostgres(pool: PostgresPool): Promise<PostgresConnection> {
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
