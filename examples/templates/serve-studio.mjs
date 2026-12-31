import { createServer, get } from 'node:http'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { readFile, open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { Pool } from 'pg'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { checkKnowledgeReadiness, createEnterpriseConsole } from '@yuhangwu97/dsh-app-studio'
import { postgresCheckpointStore, postgresConsoleSchema } from '@yuhangwu97/dsh-app-sdk/postgres'
import { knowledgeReaderCheck } from './knowledge-access.mjs'
import { createStudioHost } from './studio-host.mjs'

const secret = async key => (await readFile('/run/secrets/' + key, 'utf8')).trim()
const { tenant, admin, mode, origin, publishOrigin, firstMember, stagingFile } = JSON.parse(await secret('settings'))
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
        else if (firstMember) members.push({ id: firstMember, name: firstMember, role: 'member', active: true, department: '业务部' })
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

async function checkModelManagementKey(key) {
  if (key !== undefined && key === await secret('workflow'))
    throw Error('Model management requires a separate deployment secret')
}

async function readStaging() {
  const file = await open('/run/studio-staging/credentials.json', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const meta = await file.stat()
    if (!meta.isFile() || meta.nlink !== 1 || meta.size > 2 * 1024 * 1024) throw Error()
    return JSON.parse(await file.readFile('utf8'))
  } finally { await file.close() }
}

async function authorization(store) {
  const keys = JSON.parse(await secret('sessions'))
  const checkKnowledgeReader = knowledgeReaderCheck(tenant, '/run/studio-knowledge-access/revocations.json')
  const loadStaging = stagingFile === true ? readStaging : undefined
  if (loadStaging) {
    const resources = local ? keys.resources : keys
    if (!resources || resources.stagingCredentials !== undefined) throw Error()
    resources.stagingCredentials = await loadStaging()
  }
  if (!local) {
    const { access } = await import('./studio-access.mjs')
    const hooks = await access({ tenant, admin, origin, publishOrigin, store, settings: keys, loadStaging, checkKnowledgeReader })
    if (!['authenticate', 'authenticateApp', 'allow'].every(key => typeof hooks?.[key] === 'function'))
      throw Error('Missing session or authorization adapter')
    await checkModelManagementKey(hooks.modelManagement?.key)
    return hooks
  }
  if (![keys.console, keys.app].every(k => /^[a-f0-9]{64}$/.test(k)) || keys.console === keys.app)
    throw Error('Invalid local credentials')
  // A newly configured private instance has scoped real routes and no synthetic fallback.
  if (keys.resources) {
    const { bindResources } = await import('./studio-access.mjs')
    const allowed = new Set(keys.resources.grants.employee)
    const resources = bindResources({ ...keys.resources, tenant, store, recovery: keys.recovery },
      [keys.console, keys.app, keys.queueKey], loadStaging, checkKnowledgeReader)
    await checkModelManagementKey(resources.modelManagement?.key)
    return {
      ...resources,
      authenticate: token => token === keys.console ? { tenant, user: admin } : null,
      authenticateApp: token => token === keys.app ? { tenant, user: 'employee' } : null,
      allow: (who, app) => who.tenant === tenant && who.user === 'employee' && allowed.has(app),
    }
  }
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
  const client = await pool('workflow')
  try {
    const store = postgresCheckpointStore({ tenant, pool: client })
    const { consoleUsers, billing, providers, modelManagement } = await authorization(store)
    await billing?.snapshot() // Refuse conflicting accounting policies before replacing a running service.
    const users = consoleUsers ?? (local && modelManagement ? [admin] : undefined)
    if (!users) return // Custom adapters own their directory checks.
    const instance = createEnterpriseConsole({ tenant, store, ...(modelManagement && { providers, modelManagement }) })
    for (const user of users) {
      try {
        // The administrator view verifies stored vendor credentials, including vendors with no routes.
        const { role } = await instance.view({ tenant, user })
        if (role === 'admin') return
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
  const { sso, authenticate, authenticateApp, allow, studio, providers, billing, apiKeys,
    vectors, webhooks, schedules, queue, connectors, connectorSources, connectorStagingSources,
    demoConnectors, localWebhookReceiver, modelManagement } = access
  const users = local ? [admin] : access.consoleUsers
  const allowReviewer = access.allowReviewer ?? ((who, signal) =>
    !signal.aborted && who.tenant === tenant && Array.isArray(users) && users.includes(who.user))
  return createStudioHost({
    origin, publishOrigin, sso, authenticate, authenticateApp, allow, allowReviewer,
    tenants: [{ name: tenant, tenant, store, studio, providers, billing, apiKeys, modelManagement,
      vectors, webhooks, schedules, queue, connectors, connectorSources, connectorStagingSources,
      demoConnectors, localWebhookReceiver }],
  })
}
// Only accessible from an operator shell. Keep receipts and identity data off the public routes.
async function operatorInput() {
  let raw = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    raw += chunk
    if (raw.length > 1024 * 1024) throw Error()
  }
  return JSON.parse(raw)
}
async function operate(command) {
  if (process.argv.length !== 3 || (local && !JSON.parse(await secret('sessions')).resources)) throw Error()
  const client = await pool('workflow')
  try {
    if (command === 'knowledge-access') {
      const config = JSON.parse(await secret('sessions'))
      const { knowledgeSources } = local ? config.resources : config
      const report = await checkKnowledgeReadiness({ tenant, knowledgeSources, cases: await operatorInput() },
        AbortSignal.timeout(120000))
      console.log(JSON.stringify(report))
      if (!report.passed) process.exitCode = 1
      return
    }
    const { billing, sso, sharedSsoEnabled } = await authorization(postgresCheckpointStore({ tenant, pool: client }))
    if (command === 'budget') {
      const { held, spent, remaining } = await billing.snapshot()
      console.log(JSON.stringify({ held, spent, remaining }))
      return
    }
    const data = await operatorInput()
    if (command === 'revoke-user') {
      if (!sharedSsoEnabled || !/^[a-zA-Z0-9_-]{1,64}$/.test(data?.user) ||
          typeof data.user !== 'string') throw Error()
      console.log(JSON.stringify({ revoked: await sso.revokeUser(data.user) }))
      return
    }
    const entry = command === 'receipt' ? await billing.receipt(data)
      : await billing.reconcile(data.ref, data.billed)
    if (!entry) throw Error()
    console.log(JSON.stringify(entry))
  } finally {
    await client.end()
  }
}
async function serve() {
  const client = await pool('workflow')
  const store = postgresCheckpointStore({ tenant, pool: client })
  const access = await authorization(store)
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
  else if (process.argv[2] === 'check') {
    const store = memoryCheckpointStore()
    host(store, await authorization(store))
  } else if (process.argv[2] === 'directory') await checkDirectory()
  else if (process.argv[2] === 'health') await Promise.all([health(8080, origin), health(8081, publishOrigin)])
  else if (['budget', 'receipt', 'reconcile', 'revoke-user', 'knowledge-access'].includes(process.argv[2])) await operate(process.argv[2])
  else if (!process.argv[2] || process.argv[2] === 'serve') await serve()
  else throw Error('Unknown command')
} catch (error) {
  console.error('Studio startup failed. Check session adapters, database bindings and service configuration.',
    /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : '')
  process.exit(1)
}
