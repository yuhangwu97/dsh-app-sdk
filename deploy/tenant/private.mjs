// The bootstrap job is the only Node process with administrative credentials.
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { Pool } from 'pg'
import { postgresKnowledge, postgresSchema } from '@yuhangwu97/dsh-app-sdk/postgres'
import { startWorker } from './server.mjs'

const tenants = ['alpha', 'beta']
const secret = async (name) => (await readFile('/run/secrets/' + name, 'utf8')).trim()
async function pool(user) {
  const password = await secret(user)
  if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid database credential')
  const client = new Pool({
    host: 'db',
    database: 'handbooks',
    user,
    password,
    max: 4,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  })
  client.on('error', () => console.error('Database connection closed'))
  return client
}

async function initialize() {
  const admin = await pool('postgres')
  const client = await admin.connect()
  try {
    await client.query('BEGIN')
    const digest = createHash('sha256').update(postgresSchema).digest('hex')
    const state = await client.query("select to_regnamespace('dsh_app') as installed")
    if (!state.rows[0].installed) {
      await client.query('REVOKE ALL ON DATABASE handbooks FROM PUBLIC')
      await client.query(postgresSchema)
      await client.query('CREATE TABLE dsh_app.deployment (digest text PRIMARY KEY)')
      await client.query('INSERT INTO dsh_app.deployment VALUES ($1)', [digest])
      for (const tenant of tenants) {
        for (const purpose of ['read', 'ingest']) {
          const user = tenant + '_' + purpose
          const password = await secret(user)
          if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid database credential')
          await client.query(`CREATE ROLE ${user} LOGIN PASSWORD '${password}'`)
          await client.query('INSERT INTO dsh_app.bindings VALUES ($1,$2,$3)', [
            user,
            tenant,
            purpose,
          ])
          const grants = purpose === 'read' ? 'SELECT' : 'SELECT, INSERT, DELETE'
          await client.query(`GRANT CONNECT ON DATABASE handbooks TO ${user};
            GRANT USAGE ON SCHEMA dsh_app TO ${user};
            GRANT SELECT ON dsh_app.bindings TO ${user};
            GRANT ${grants} ON dsh_app.passages TO ${user}`)
        }
      }
    } else {
      const stored = await client.query('SELECT digest FROM dsh_app.deployment')
      if (stored.rowCount !== 1 || stored.rows[0].digest !== digest)
        throw Error('Schema version changed. Review migrations before starting.')
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
    await admin.end()
  }
}

async function serve() {
  const tenant = process.env.TENANT
  if (!tenants.includes(tenant)) throw Error('Invalid tenant')
  const reader = await pool(tenant + '_read')
  const writer = await pool(tenant + '_ingest')
  for (const [purpose, client] of [
    ['read', reader],
    ['ingest', writer],
  ]) {
    const r = await client.query('SELECT tenant, purpose FROM dsh_app.bindings')
    if (r.rowCount !== 1 || r.rows[0].tenant !== tenant || r.rows[0].purpose !== purpose)
      throw Error('Incorrect role binding')
  }
  const official = process.env.OFFICIAL_MODEL === '1'
  const model = official ? { apiKey: await secret('deepseek') } : undefined
  if (official && !model.apiKey) throw Error('Missing model key')
  const server = await startWorker({
    tenant,
    port: 8787,
    host: '0.0.0.0',
    model,
    knowledge: postgresKnowledge({ tenant, reader, writer }),
    credentials: async () => ({ reader: await secret('reader'), editor: await secret('editor') }),
    authorizeOperation: (principal, action) =>
      action === 'search' ||
      (action === 'sync' && principal.user === 'editor') ||
      (action === 'ask' && official),
  })
  process.once('SIGTERM', () => server.close(() => Promise.all([reader.end(), writer.end()])))
}

if (import.meta.main) {
  try {
    if (process.argv[2] === 'init') await initialize()
    else if (process.argv[2] === 'health') {
      const r = await fetch('http://127.0.0.1:8787/v1/search', {
        method: 'POST',
        signal: AbortSignal.timeout(3500),
        headers: {
          authorization: 'Bearer ' + (await secret('reader')),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ query: 'healthprobe', limit: 1 }),
      })
      if (!r.ok) throw Error()
    } else await serve()
  } catch {
    console.error('Private gateway failed. Check database, reviewed schema, tenant and secret files.')
    process.exitCode = 1
  }
}
