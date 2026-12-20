import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { AppError, z } from '@yuhangwu97/dsh-app-sdk/app'
import { patroniEtcdAuthority, postgresCheckpointStore, postgresHaPool } from '@yuhangwu97/dsh-app-sdk/postgres'

const nodeName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)
const hosts = z.record(nodeName, z.string().max(253).regex(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/))
const filePath = z.string().refine(isAbsolute)
const patroniConfig = z.strictObject({
  endpoints: z.array(z.string()).min(1),
  prefix: z.string(),
  clusterId: z.string(),
  systemIdentifier: z.string(),
  timeoutMs: z.int().positive().optional(),
  tls: z.strictObject({ ca: filePath, cert: filePath, key: filePath }).optional(),
  auth: z.strictObject({ username: z.string().min(1), passwordFile: filePath }).optional(),
  allowInsecure: z.boolean().optional(),
})
const haConfig = z.union([
  z.strictObject({ nodes: hosts, authorityFile: filePath }),
  z.strictObject({ nodes: hosts, patroni: patroniConfig }),
])
const route = z.strictObject({
  epoch: z.int().positive(), primary: nodeName, standby: nodeName, expiresAt: z.iso.datetime({ offset: true }),
})

async function readControlled(path, limit, secret = false) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat({ bigint: true })
    if (!info.isFile() || info.size < 1n || info.size > BigInt(limit) ||
        (info.mode & (secret ? 0o7177n : 0o022n))) throw new AppError('INVALID_INPUT')
    const bytes = Buffer.alloc(Number(info.size) + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    const current = await lstat(path, { bigint: true })
    if (BigInt(length) !== info.size || current.dev !== info.dev || current.ino !== info.ino ||
        current.ctimeNs !== info.ctimeNs) throw new AppError('INVALID_INPUT')
    return bytes.subarray(0, length)
  } finally {
    await file.close()
  }
}

// Exercise only. Mount a trusted directory read-only and have the controller
// atomically rename each lease into place after fencing. Never cache a lease.
async function localAuthority({ authorityFile, nodes }) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(await readControlled(authorityFile, 4096))
  // Exactly four scalar members, with no shadowed duplicate keys.
  if (source.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length !== 4) return null
  const lease = route.parse(JSON.parse(source))
  if (!(Date.parse(lease.expiresAt) > Date.now()) ||
      !Object.hasOwn(nodes, lease.primary) || !Object.hasOwn(nodes, lease.standby)) return null
  return lease
}

async function selectAuthority(config) {
  if ('authorityFile' in config) return () => localAuthority(config)
  const { tls: files, auth, ...options } = config.patroni
  const nodes = Object.keys(config.nodes)
  if (!files) {
    if (auth || options.allowInsecure !== true) throw new AppError('INVALID_INPUT')
    return patroniEtcdAuthority({ ...options, nodes })
  }
  if (options.allowInsecure || options.endpoints.some(endpoint => new URL(endpoint).protocol !== 'https:'))
    throw new AppError('INVALID_INPUT')
  const tls = {}
  for (const [name, path] of Object.entries(files)) {
    if (await realpath(path) !== path) throw new AppError('INVALID_INPUT')
    tls[name] = await readControlled(path, 1024 * 1024, name === 'key')
  }
  if (auth) {
    if (await realpath(auth.passwordFile) !== auth.passwordFile) throw new AppError('INVALID_INPUT')
    const bytes = await readControlled(auth.passwordFile, 4096, true)
    try {
      const password = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r?\n$/, '')
      if (!password || /[\0\r\n]/.test(password)) throw new AppError('INVALID_INPUT')
      options.auth = { username: auth.username, password }
    } finally {
      bytes.fill(0)
    }
  }
  return patroniEtcdAuthority({ ...options, nodes, tls })
}

async function routedPool(connectionString, raw, createPool) {
  const config = haConfig.parse(raw)
  const entries = Object.entries(config.nodes)
  const url = new URL(connectionString)
  if (entries.length < 2 || new Set(entries.map(([, host]) => host.toLowerCase())).size !== entries.length ||
      ['host', 'hostaddr', 'query_timeout', 'statement_timeout', 'connectionTimeoutMillis'].some(k => url.searchParams.has(k)))
    throw new AppError('INVALID_INPUT')
  // Automatic production routes also authenticate the physical database host.
  if (config.patroni && !config.patroni.allowInsecure &&
      (!config.patroni.auth || url.searchParams.getAll('sslmode').length !== 1 ||
       url.searchParams.get('sslmode') !== 'verify-full' || url.searchParams.has('ssl')))
    throw new AppError('INVALID_INPUT')
  const authority = await selectAuthority(config)
  const nodes = Object.fromEntries(entries.map(([name, host]) => {
    url.hostname = host
    if (url.hostname !== host) throw new AppError('INVALID_INPUT')
    return [name, createPool(url.href)]
  }))
  const pool = postgresHaPool({ nodes, authority })
  return { connect: pool.connect, end: () => Promise.all(Object.values(nodes).map(node => node.end())) }
}

// Loaded only for the PostgreSQL registry example. The workflow login must be
// bound to this tenant. No schema-owner credentials or local SQLite fallback.
export async function openPostgresArchive({ connectionString, tenant, target, nodeId, ha }) {
  const opened = []
  try {
    const { Pool } = await import('pg')
    function createPool(url) {
      // The server-side statement timeout cannot stop a wait on a broken link.
      const pool = new Pool({ connectionString: url, max: 8, connectionTimeoutMillis: 5000, statement_timeout: 10000,
        ...(ha !== undefined && { query_timeout: 12000 }),
        application_name: 'dsh-archive-' + nodeId })
      pool.on('error', () => console.error('[archive] Database connection closed'))
      opened.push(pool)
      return pool
    }
    const pool = ha === undefined ? createPool(connectionString) : await routedPool(connectionString, ha, createPool)
    const store = postgresCheckpointStore({ tenant, pool })
    if (typeof store.createWithBindings !== 'function') throw new AppError('NOT_CONFIGURED')
    const key = 'artifact-archive.registry-target.v1'
    if (!await store.compareAndSwap(key, null, target) && await store.read(key) !== target)
      throw new AppError('REVISION_CONFLICT')
    return { store, pool, records: postgresRecords(store, target, nodeId) }
  } catch {
    await Promise.allSettled(opened.map(pool => pool.end()))
    throw Error('Check pg installation, PostgreSQL workflow binding, HA route and archive target')
  }
}

function postgresRecords(store, target, nodeId) {
  const requestKey = id => 'artifact-archive.request.v1.' + id
  const dispatchKey = id => 'artifact-archive.dispatch.v1.' + id
  const runKey = id => 'artifact-archive.run.v1.' + id
  const idempotencyKey = id => 'artifact-archive.idempotency.v1.' + id
  const read = async key => JSON.parse(await store.read(key) ?? 'null')
  const conflict = () => { throw new AppError('REVISION_CONFLICT') }

  async function request(turnId) {
    const row = await read(requestKey(turnId))
    if (row && (row.turnId !== turnId || row.target !== target)) conflict()
    return row
  }

  async function updateRequest(turnId, check, fields) {
    const row = await request(turnId)
    if (!row || !check(row)) return false
    return store.compareAndSwap(requestKey(turnId), JSON.stringify(row), JSON.stringify({ ...row, ...fields }))
  }

  async function byRun(runId) {
    const index = await read(runKey(runId))
    if (!index) return null
    if (index.runId !== runId || typeof index.turnId !== 'string' || !index.turnId ||
        typeof index.idempotencyKey !== 'string' || !index.idempotencyKey) conflict()
    const row = await read(dispatchKey(index.turnId))
    if (!row) return null
    if (row.turnId !== index.turnId || row.runId !== runId || row.idempotencyKey !== index.idempotencyKey ||
        !['unknown', 'failed', 'completed'].includes(row.state) ||
        !isDeepStrictEqual(await read(idempotencyKey(index.idempotencyKey)), index))
      conflict()
    const original = await request(index.turnId)
    if (!original) conflict()
    return { ...original, ...row }
  }

  return {
    request,
    async insert(row) {
      const draft = { ...row, purpose: null, scope: null, routeId: null, assessment: null }
      if (!await store.compareAndSwap(requestKey(row.turnId), null, JSON.stringify(draft))) conflict()
    },
    confirm(turnId, purpose, routeId) {
      return updateRequest(turnId, row => row.purpose === null && Object.hasOwn(JSON.parse(row.bindings), routeId),
        { purpose, routeId, scope: 'registry' })
    },
    assess({ turnId, purpose, routeId }, assessment) {
      return updateRequest(turnId, row => row.scope === 'registry' && row.purpose === purpose &&
        row.routeId === routeId && row.assessment === null, { assessment })
    },
    async dispatch(key) {
      const row = await byRun(key.runId)
      if (row && row.idempotencyKey !== key.idempotencyKey) conflict()
      return row
    },
    async keys({ turnId, binding }) {
      const row = await read(dispatchKey(turnId))
      return row?.turnId === turnId && row.dispatchBinding === binding ? row : null
    },
    async writeDispatch({ runId, idempotencyKey: id }, expected, next) {
      const { binding, ...snapshot } = next.request
      const { turnId } = snapshot
      const slot = dispatchKey(turnId)
      if (expected === null && next.status !== 'completed') {
        // Both request updates are single-use CAS operations. Once assessed, the
        // snapshot is immutable and may be read without holding a DB transaction.
        const original = await request(turnId)
        if (!binding || !original?.assessment || !isDeepStrictEqual(original, { ...snapshot, scope: 'registry' }))
          conflict()
        const identity = { turnId, runId, idempotencyKey: id }
        const index = JSON.stringify(identity)
        const record = { ...identity, dispatchBinding: binding, recordedAt: new Date().toISOString(),
          claimedBy: nodeId, state: next.status === 'running' ? 'unknown' : 'failed' }
        // Only an acknowledged commit grants permission to send. A lost reply
        // is resolved through the original run and its matching reverse index.
        return store.createWithBindings(slot, JSON.stringify(record), {
          [runKey(runId)]: index, [idempotencyKey(id)]: index,
        })
      }
      if (expected?.status !== 'running' || next.status === 'running') return false
      const row = await read(slot)
      if (row?.state !== 'unknown' || row.runId !== runId || row.idempotencyKey !== id ||
          row.turnId !== turnId || row.dispatchBinding !== binding) return false
      const result = next.status === 'failed'
        ? { state: 'failed', failureCode: 'REGISTRY_READ_ONLY' }
        : { state: 'completed', manifestDigest: next.output.receipt }
      return store.compareAndSwap(slot, JSON.stringify(row), JSON.stringify({
        ...row, ...result, settledBy: nodeId, settledAt: new Date().toISOString(),
      }))
    },
    async failureCode(runId) {
      const row = await byRun(runId)
      return row?.state === 'failed' ? row.failureCode : null
    },
    async result(runId) {
      const row = await byRun(runId)
      return row?.state === 'completed' ? row : null
    },
  }
}
