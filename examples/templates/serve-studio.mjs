import { createServer, get } from 'node:http'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { createEnterpriseConsole, memoryCheckpointStore, postgresCheckpointStore, postgresConsoleSchema } from '@yuhangwu97/dsh-app-sdk'
import { createStudioHost } from './studio-host.mjs'

const secret = async key => (await readFile('/run/secrets/' + key, 'utf8')).trim()
const { tenant, admin, mode, origin, publishOrigin } = JSON.parse(await secret('settings'))
const local = mode === 'local'
if (!['local','production'].includes(mode) || ![tenant, admin].every(v => /^[a-zA-Z0-9_-]{1,64}$/.test(v)) ||
    origin === publishOrigin || ![origin, publishOrigin].every(value => {
      const url = new URL(value)
      return url.origin === value && (local ? url.protocol === 'http:' && url.hostname === '127.0.0.1' : url.protocol === 'https:')
    })) throw Error('Invalid studio deployment configuration')

async function pool(user) {
  const password = await secret(user)
  if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid deployment secret')
  const connection = new Pool({ host: 'db', user, password, database: 'studio',
    max: 6, connectionTimeoutMillis: 5000, statement_timeout: 10000 })
  connection.on('error', () => console.error('Database connection closed'))
  return connection
}
async function initialize() {
  const owner = await pool('postgres')
  const connection = await owner.connect()
  const digest = createHash('sha256').update(postgresConsoleSchema).digest('hex')
  try {
    await connection.query('BEGIN')
    const state = await connection.query("SELECT to_regnamespace('dsh_app') AS installed")
    if (!state.rows[0].installed) {
      const password = await secret('workflow')
      if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid workflow credential')
      await connection.query(postgresConsoleSchema)
      await connection.query("CREATE ROLE workflow LOGIN PASSWORD '" + password + "'")
      await connection.query("INSERT INTO dsh_app.bindings VALUES ('workflow',$1,'workflow')", [tenant])
      await connection.query(`REVOKE ALL ON DATABASE studio FROM PUBLIC;
        GRANT CONNECT ON DATABASE studio TO workflow;
        GRANT USAGE ON SCHEMA dsh_app TO workflow;
        GRANT SELECT ON dsh_app.bindings TO workflow;
        GRANT SELECT, INSERT, UPDATE ON dsh_app.checkpoints TO workflow;
        CREATE TABLE dsh_app.deployment (digest text PRIMARY KEY, tenant text, mode text, initialized boolean)`)
      await connection.query('INSERT INTO dsh_app.deployment VALUES ($1,$2,$3,false)', [digest, tenant, mode])
    }
    const { rows } = await connection.query('SELECT * FROM dsh_app.deployment')
    if (rows.length !== 1 || rows[0].digest !== digest || rows[0].tenant !== tenant || rows[0].mode !== mode)
      throw Error('Existing deployment differs. Review the database before migration.')
    await connection.query('COMMIT')
    const client = await pool('workflow')
    try {
      const instance = createEnterpriseConsole({ tenant, store: postgresCheckpointStore({ tenant, pool: client }) })
      if (!rows[0].initialized) {
        const members = [{ id: admin, name: admin, role: 'admin', active: true, department: '管理部' }]
        if (local) members.push({ id: 'employee', name: '本机员工', role: 'member', active: true, department: '业务部' })
        try { await instance.bootstrap({ members, apps: [] }) }
        catch (error) { if (error.code !== 'REVISION_CONFLICT') throw error }
        await instance.view({ tenant, user: admin })
        await connection.query('UPDATE dsh_app.deployment SET initialized=true')
      }
      const result = await client.query('SELECT 1 FROM dsh_app.checkpoints WHERE tenant=$1 LIMIT 1', [tenant])
      if (!result.rowCount) throw Error('Missing tenant checkpoint. Restore from backup.')
    } finally { await client.end() }
  } catch (error) {
    await connection.query('ROLLBACK')
    throw error
  } finally { connection.release(); await owner.end() }
}

async function authorization() {
  if (!local) {
    const { access } = await import('./studio-access.mjs')
    const hooks = await access({ tenant, admin, origin, publishOrigin, settings: JSON.parse(await secret('sessions')) })
    if (!['authenticate', 'authenticateApp', 'allow'].every(key => typeof hooks?.[key] === 'function'))
      throw Error('Missing session or authorization adapter')
    return hooks
  }
  const keys = JSON.parse(await secret('sessions'))
  if (![keys.console, keys.app].every(k => /^[a-f0-9]{64}$/.test(k)) || keys.console === keys.app)
    throw Error('Invalid local credentials')
  return {
    apiKeys: true, schedules: true, vectors: { provider: 'local', mode: 'hybrid' },
    demoConnectors: true, localWebhookReceiver: true,
    queue: keys.queueKey && keys.recovery ? { key: keys.queueKey } : undefined,
    webhooks: { targets: [{ id: 'summary-notify', name: '会议纪要回执', app: 'summary',
      url: 'https://local.invalid/', secret: randomBytes(32).toString('hex') }] },
    authenticate: token => token === keys.console ? { tenant, user: admin } : null,
    authenticateApp: token => token === keys.app ? { tenant, user: 'employee' } : null,
    allow: who => who.tenant === tenant && who.user === 'employee',
    studio: { recovery: keys.recovery ?? true, agent: ({ instruction, input }) => '[本机回显，未调用模型] ' + instruction + '\n' + input },
  }
}
// Check the proposed directory against the current database before replacing a running service.
// An administrator handover must work without retaining the original account.
async function checkDirectory() {
  const { consoleUsers } = await authorization()
  if (!consoleUsers) return // Custom adapters own their directory checks.
  const client = await pool('workflow')
  try {
    const store = postgresCheckpointStore({ tenant, pool: client })
    const instance = createEnterpriseConsole({ tenant, store })
    for (const user of consoleUsers) {
      try {
        const { members } = await instance.view({ tenant, user })
        if (members.some(m => m.active && m.role === 'admin' && consoleUsers.includes(m.id))) return
        break
      } catch (error) {
        if (error.code !== 'DENIED') throw error
      }
    }
    console.error('Map a verified console subject to an active administrator in this tenant.')
    throw Error('Missing administrator binding')
  } finally { await client.end() }
}
async function health(port, url) {
  return new Promise((resolve, reject) => {
    get({ hostname: '127.0.0.1', port, path: '/api/info', headers: { Host: new URL(url).host },
      signal: AbortSignal.timeout(3000) }, response => {
      response.resume()
      if (response.statusCode === 200) resolve()
      else reject(Error('Studio endpoint unavailable'))
    }).on('error', reject)
  })
}
function host(store, access) {
  const { sso, authenticate, authenticateApp, allow, studio, providers, apiKeys,
    vectors, webhooks, schedules, queue, connectors, demoConnectors, localWebhookReceiver } = access
  return createStudioHost({
    origin, publishOrigin, sso, authenticate, authenticateApp, allow,
    tenants: [{ name: tenant, tenant, store, studio, providers, apiKeys,
      vectors, webhooks, schedules, queue, connectors, demoConnectors, localWebhookReceiver }],
  })
}
async function serve() {
  const access = await authorization()
  const client = await pool('workflow')
  const store = postgresCheckpointStore({ tenant, pool: client })
  const { handler, publishedHandler, startWorkers } = host(store, access)
  const servers = [createServer(handler), createServer(publishedHandler)]
  await Promise.all(servers.map((server, i) => once(server.listen(8080 + i, '0.0.0.0'), 'listening')))
  const stop = startWorkers()
  console.log('Studio ready', origin, publishOrigin)
  process.once('SIGTERM', async () => {
    await stop()
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
    await client.end()
  })
}
try {
  if (process.argv[2] === 'init') await initialize()
  // Validate host wiring before replacing the live service. No workers or listeners.
  else if (process.argv[2] === 'check') host(memoryCheckpointStore(), await authorization())
  else if (process.argv[2] === 'directory') await checkDirectory()
  else if (process.argv[2] === 'health') await Promise.all([health(8080, origin), health(8081, publishOrigin)])
  else await serve()
} catch (error) {
  console.error('Studio startup failed. Check session adapters, database bindings and service configuration.',
    /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : '')
  process.exit(1)
}
