import type { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { acquirePostgres, type PostgresPool } from '../contracts/storage.js'
import type { BusinessTool } from '../contracts/tool.js'
import { fields, invalid, readConnector, type ConnectorPolicy } from './base.js'

export interface PostgresLookupOptions extends ConnectorPolicy {
  reader: PostgresPool
  schema: string
  view: string
  output: z.ZodObject
}

/** Read a host-approved PostgreSQL view with text tenant_id, reader_id and id columns. */
export function postgresLookupTool(options: PostgresLookupOptions): BusinessTool {
  const { schema, view, reader } = options
  const columns = fields(options.output)
  if (
    typeof reader?.connect !== 'function' ||
    columns.includes('tenant_id') ||
    columns.includes('reader_id')
  )
    invalid()
  const quote = (s: string) => {
    if (typeof s !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(s)) invalid()
    return '"' + s + '"'
  }
  const projection = [...new Set(['tenant_id', 'reader_id', 'id', ...columns])].map(quote)
  const sql =
    'SELECT ' +
    projection.join(', ') +
    ' FROM ' +
    quote(schema) +
    '.' +
    quote(view) +
    ' WHERE tenant_id = $1 AND reader_id = $2 AND id = $3 LIMIT 2'
  return readConnector({
    ...options,
    async read(id, { principal: { tenant, user }, signal }) {
      const connection = await acquirePostgres(reader)
      let destroy = false
      try {
        signal.throwIfAborted()
        destroy = true
        await connection.query('BEGIN READ ONLY')
        try {
          signal.throwIfAborted()
          const { rows } = await connection.query(sql, [tenant, user, id])
          const row = rows[0]
          if (
            rows.length !== 1 ||
            row.tenant_id !== tenant ||
            row.reader_id !== user ||
            row.id !== id
          )
            throw new AppError('DENIED')
          return row
        } finally {
          await connection.query('ROLLBACK')
          destroy = false
        }
      } finally {
        // Never reuse a connection in an uncertain transaction state.
        connection.release(destroy)
      }
    },
  })
}
