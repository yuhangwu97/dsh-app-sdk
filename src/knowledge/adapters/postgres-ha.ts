import { AppError } from '../../contracts/errors.js'
import { acquirePostgres, type PostgresConnection, type PostgresPool } from '../../contracts/storage.js'

/** Install in one transaction after the base schema. The owner needs access
 * to replication statistics. Grant only EXECUTE to each application role. */
function writerGuard(patroni: boolean) {
  // Patroni controls cluster_name and renders a single named sync standby.
  // Pin both the local member name and the database system identifier from DCS.
  const name = patroni ? 'patroni_writable' : 'ha_writable'
  const member = patroni
    ? `current_setting('dsh.ha_node', true) IS DISTINCT FROM expected_primary
     OR (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) IS DISTINCT FROM expected_system`
    : "current_setting('cluster_name') <> expected_primary"
  const sync = patroni
    ? "current_setting('synchronous_standby_names') NOT IN (expected_standby, '\"' || expected_standby || '\"')"
    : "current_setting('synchronous_standby_names') <> 'FIRST 1 (' || expected_standby || ')'"
  return `
CREATE FUNCTION dsh_app.${name}(expected_primary text, expected_standby text, read_only_tx boolean${patroni ? ', expected_system text' : ''})
RETURNS pg_lsn LANGUAGE plpgsql VOLATILE STRICT SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $ha$
DECLARE
  replayed pg_lsn;
BEGIN
  IF pg_is_in_recovery()
     OR ${member}
     OR current_setting('default_transaction_read_only') <> 'off'
     OR current_setting('transaction_read_only') <> (CASE WHEN read_only_tx THEN 'on' ELSE 'off' END)
     OR current_setting('synchronous_commit') <> 'remote_apply'
     OR ${sync}
  THEN RETURN NULL;
  END IF;

  PERFORM pg_stat_clear_snapshot();
  SELECT CASE WHEN count(*) = 1 AND bool_and(
           application_name = expected_standby AND state = 'streaming' AND sync_state = 'sync'
         ) THEN (array_agg(replay_lsn))[1] END INTO replayed
  FROM pg_catalog.pg_stat_replication
  WHERE lower(application_name) = expected_standby;
  RETURN replayed;
END;
$ha$;
REVOKE ALL ON FUNCTION dsh_app.${name}(text, text, boolean${patroni ? ', text' : ''}) FROM PUBLIC;
`
}

export const postgresHaSchema = writerGuard(false)
/** Apply once after the base schema. The owner also needs pg_control_system(). */
export const postgresPatroniSchema = writerGuard(true)

export type PostgresHaRoute = Readonly<{
  epoch: number
  primary: string
  standby: string
  /** Required for Patroni. The authority must pin the expected database cluster. */
  systemIdentifier?: string
}>

const nodeName = /^[a-z][a-z0-9_]{0,62}$/
function unavailable(): never { throw new AppError('TENANT_BUSY') }

/** The authority must perform a fresh, bounded, strongly consistent read.
 * The host fences the old primary before publishing a new epoch and owns
 * the physical pools. Only use with the SDK's explicit transaction adapters.
 * A failure during or after COMMIT requires a receipt lookup on the new route. */
export function postgresHaPool({ nodes, authority }: {
  nodes: Readonly<Record<string, PostgresPool>>
  authority: () => Promise<PostgresHaRoute | null>
}): PostgresPool {
  const pools = new Map(Object.entries(nodes ?? {}))
  if (typeof authority !== 'function' || !pools.size || [...pools].some(([id, pool]) =>
    !nodeName.test(id) || typeof pool?.connect !== 'function')) throw new AppError('INVALID_INPUT')

  let current: PostgresHaRoute | undefined
  let disputed = false
  async function route() {
    const next = await Promise.resolve().then(authority).catch(unavailable)
    if (!next) unavailable()
    const { epoch, primary, standby, systemIdentifier } = next
    if (systemIdentifier !== undefined &&
        (typeof systemIdentifier !== 'string' || !/^[1-9][0-9]{0,19}$/.test(systemIdentifier))) unavailable()
    if (current && systemIdentifier !== current.systemIdentifier) unavailable()
    if (!Number.isSafeInteger(epoch) || epoch < 1 || typeof primary !== 'string' || typeof standby !== 'string' ||
        !nodeName.test(primary) || !nodeName.test(standby) || primary === standby) unavailable()
    if (!current || epoch > current.epoch) {
      current = { epoch, primary, standby, systemIdentifier }
      disputed = false
    } else if (epoch < current.epoch) unavailable()
    else if (primary !== current.primary || standby !== current.standby) disputed = true
    if (disputed) unavailable()
    return current
  }

  async function connect(): Promise<PostgresConnection> {
    const pinned = await route()
    const pool = pools.get(pinned.primary)
    if (!pool) unavailable()
    const client = await acquirePostgres(pool).catch(unavailable)
    let active = false, readOnly = false, failed = false, released = false, busy = false

    async function check(readOnlyTx: boolean, watermark?: string) {
      if (current !== pinned || disputed) unavailable()
      const args: unknown[] = [pinned.primary, pinned.standby, readOnlyTx, watermark ?? null]
      const guard = pinned.systemIdentifier
        ? 'dsh_app.patroni_writable($1, $2, $3, $5)'
        : 'dsh_app.ha_writable($1, $2, $3)'
      if (pinned.systemIdentifier) args.push(pinned.systemIdentifier)
      const { rows } = await client.query(
        `SELECT replayed IS NOT NULL AS healthy, replayed >= $4::pg_lsn AS applied
         FROM ${guard} AS guard(replayed)`, args)
      if (rows[0]?.healthy !== true || await route() !== pinned) unavailable()
      return rows[0].applied === true
    }

    // Cancelling synchronous replication can still commit locally. Before
    // returning success verify replay through a fixed post-commit WAL position.
    async function confirm() {
      const { rows } = await client.query('SELECT pg_catalog.pg_current_wal_flush_lsn()::text AS target')
      const target = rows[0]?.target
      if (typeof target !== 'string') unavailable()
      const deadline = Date.now() + 3000
      while (!await check(false, target)) {
        if (Date.now() >= deadline) unavailable()
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    }

    try { await check(false) }
    catch { client.release(true); unavailable() }

    return {
      async query(sql, values) {
        if (busy || released) unavailable()
        busy = true
        try {
          const statement = sql.trim()
          if (statement === 'ROLLBACK') {
            if (!active) return { rows: [] }
            const result = await client.query(statement)
            active = false
            // Read-only lookup tools finish with ROLLBACK.
            if (!failed && readOnly) await check(false)
            return result
          }
          if (failed) unavailable()
          if (!active) {
            if (!['BEGIN', 'BEGIN READ ONLY', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'].includes(statement))
              unavailable()
            const result = await client.query(statement)
            active = true
            readOnly = statement.endsWith('READ ONLY')
            await check(readOnly)
            return result
          }
          if (statement === 'COMMIT') {
            await check(readOnly)
            try {
              const result = await client.query(statement)
              active = false
              if (readOnly) await check(false)
              else await confirm()
              return result
            } catch {
              // Avoid retryable contention codes once a commit might be durable.
              throw new AppError('RUNTIME_FAILED')
            }
          }
          if (!/^(SELECT|WITH|INSERT|UPDATE|DELETE)\b/.test(statement) || statement.includes(';')) unavailable()
          return await client.query(sql, values)
        } catch (error) {
          failed = true
          throw error
        } finally {
          busy = false
        }
      },
      release(destroy = false) {
        if (released) return
        released = true
        client.release(destroy || failed || active || busy || disputed || current !== pinned)
      },
    }
  }
  return Object.freeze({ connect })
}
