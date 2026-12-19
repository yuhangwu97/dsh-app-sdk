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
}

export interface PostgresPool {
  connect(): Promise<PostgresConnection>
}
