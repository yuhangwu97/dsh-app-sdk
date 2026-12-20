import { request as http } from 'node:http'
import { Agent, request as https } from 'node:https'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'

export type PatroniEtcdOptions = Readonly<{
  /** Trusted etcd v3 gateway origins. Do not put credentials or paths in URLs. */
  endpoints: readonly string[]
  /** Exact Patroni namespace and scope, for example /service/dshha. */
  prefix: string
  /** Decimal identifiers pinned from trusted provisioning records. */
  clusterId: string
  systemIdentifier: string
  nodes: readonly string[]
  /** Total deadline across all endpoints. */
  timeoutMs?: number
  tls?: Readonly<{ ca: Buffer; cert: Buffer; key: Buffer }>
  /** Optional etcd RBAC identity. Grant read access only to this Patroni prefix. */
  auth?: Readonly<{ username: string; password: string }>
  /** Plain HTTP is for isolated, non-production exercises only. */
  allowInsecure?: boolean
}>

const maxKeys = 256
const maxBytes = 1024 * 1024
const uint64 = z.string().refine(x => /^[1-9][0-9]{0,19}$/.test(x) && BigInt(x) <= 18446744073709551615n)
const node = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)
const revision = z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number).pipe(z.int().positive())
const config = z.object({
  synchronous_mode: z.union([z.literal(true), z.literal('on')]),
  synchronous_mode_strict: z.literal(true), synchronous_node_count: z.literal(1),
  pause: z.literal(false).optional(), failsafe_mode: z.literal(false).optional(),
})
const syncState = z.object({ leader: node, sync_standby: node, quorum: z.literal(0).optional() })
const authenticated = z.object({
  header: z.object({ cluster_id: uint64 }), token: z.string().min(1).max(8192).regex(/^[!-~]+$/),
})
const response = z.object({
  header: z.object({ cluster_id: uint64, revision }),
  more: z.literal(false).optional(), count: revision,
  kvs: z.array(z.object({
    key: z.string(), value: z.string().optional(), create_revision: revision, mod_revision: revision,
    lease: z.string().optional(),
  })).min(4).max(maxKeys),
})

function invalid(): never { throw new AppError('INVALID_INPUT') }

function gateway(raw: string, tls: boolean, insecure: boolean) {
  if (typeof raw !== 'string' || !/^https?:\/\/[^/?#@\\\s]+\/?$/.test(raw)) invalid()
  let url: URL
  try { url = new URL(raw) } catch { invalid() }
  if (url.protocol === 'https:' ? !tls : !insecure || tls) invalid()
  return new URL('/v3/kv/range', url.origin)
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
function decode(raw?: string) {
  if (!raw) invalid()
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.toString('base64') !== raw) invalid()
  return decoder.decode(bytes)
}

// Only transport failures and unavailable gateways allow trying another
// endpoint. Never follow redirects, merge snapshots or reuse a cached leader.
function post(url: URL, payload: Buffer, timeout: number, agent: Agent | false, token?: string) {
  return new Promise<Buffer | null>((resolve, reject) => {
    const request = url.protocol === 'https:' ? https : http
    const req = request(url, {
      method: 'POST', agent, signal: AbortSignal.timeout(timeout),
      headers: {
        'content-type': 'application/json', 'content-length': payload.length, 'accept-encoding': 'identity',
        ...(token && { authorization: token }),
      },
    }, res => {
      const status = res.statusCode ?? 0
      if (status !== 200 || Number(res.headers['content-length']) > maxBytes) {
        if (status >= 500 || status === 429) reject()
        else resolve(null)
        res.destroy()
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      res.on('error', reject)
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxBytes) {
          resolve(null)
          res.destroy()
        } else chunks.push(chunk)
      })
      res.on('end', () => resolve(res.complete ? Buffer.concat(chunks) : null))
    })
    req.on('error', reject)
    req.end(payload)
  })
}

/** Read the Patroni leader and sync state atomically from a single linearizable
 * etcd range. This observes the election. Only Patroni may change the DCS. */
export function patroniEtcdAuthority(options: PatroniEtcdOptions) {
  if (!options || !Array.isArray(options.endpoints) || !options.endpoints.length || options.endpoints.length > 9 ||
      !Array.isArray(options.nodes) || !options.nodes.every(x => node.safeParse(x).success) ||
      typeof options.prefix !== 'string' || options.prefix.length > 512 ||
      !/^([/][A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/.test(options.prefix)) invalid()
  const { clusterId, systemIdentifier, prefix, timeoutMs = 2500 } = options
  const nodes = new Set(options.nodes)
  if (!uint64.safeParse(clusterId).success || !uint64.safeParse(systemIdentifier).success ||
      nodes.size < 2 || nodes.size !== options.nodes.length ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) invalid()
  const creds = options.tls
  if (creds !== undefined && (!creds || ![creds.ca, creds.cert, creds.key].every(x => Buffer.isBuffer(x) && x.length)))
    invalid()
  const tls = creds && { ca: Buffer.from(creds.ca), cert: Buffer.from(creds.cert), key: Buffer.from(creds.key) }
  // Isolate client certificates per authority. Only the TLS transport is reused.
  const agent = tls && new Agent({ ...tls, rejectUnauthorized: true, keepAlive: true, maxFreeSockets: 4, timeout: 10000 })
  const auth = options.auth
  if (auth !== undefined && (!auth || !tls || typeof auth.username !== 'string' || !auth.username.trim() ||
      typeof auth.password !== 'string' || !auth.password || auth.username.length > 256 || auth.password.length > 4096))
    invalid()
  const login = auth && Buffer.from(JSON.stringify({ name: auth.username, password: auth.password }))
  const urls = options.endpoints.map(raw => gateway(raw, !!tls, options.allowInsecure === true))
  if (new Set(urls.map(x => x.origin)).size !== urls.length) invalid()
  // '/' is ASCII 47. Replacing it with '0' gives the exclusive end for the prefix.
  const start = prefix + '/'
  const payload = Buffer.from(JSON.stringify({
    key: Buffer.from(start).toString('base64'), range_end: Buffer.from(prefix + '0').toString('base64'),
    serializable: false, limit: String(maxKeys),
  }))

  // Concurrent failed requests must not evict a fresh token from another call.
  let token: string | undefined
  let refreshAfter = 0
  let first = 0
  let floor = 0
  return async function authority() {
    const deadline = performance.now() + timeoutMs
    const offset = first
    for (let i = 0; i < urls.length; i++) {
      const index = (offset + i) % urls.length
      const remaining = deadline - performance.now()
      if (remaining <= 0) return null
      const gatewayDeadline = performance.now() + remaining / (urls.length - i)
      const timeout = () => Math.max(1, Math.ceil(gatewayDeadline - performance.now()))
      if (login && (!token || performance.now() >= refreshAfter)) {
        let body
        try { body = await post(new URL('/v3/auth/authenticate', urls[index]), login, timeout(), agent ?? false) }
        catch { continue }
        if (!body) return null
        try {
          const result = authenticated.parse(JSON.parse(decoder.decode(body)))
          if (result.header.cluster_id !== clusterId) return null
          token = result.token
          refreshAfter = performance.now() + 120000
        } catch { return null }
      }
      if (performance.now() >= deadline) return null
      const used = token
      let raw
      try { raw = await post(urls[index], payload, timeout(), agent ?? false, used) }
      catch { continue }
      if (!raw) {
        // Do not reauthenticate or bypass a denial within this invocation.
        if (token === used) token = undefined
        return null
      }
      try {
        const { header, kvs, count } = response.parse(JSON.parse(decoder.decode(raw)))
        if (header.cluster_id !== clusterId || header.revision < floor || kvs.length !== count) return null
        floor = Math.max(floor, header.revision)
        const entries = new Map<string, typeof kvs[number]>()
        for (const entry of kvs) {
          const key = decode(entry.key)
          if (!key.startsWith(start) || entry.create_revision > entry.mod_revision ||
              entry.mod_revision > header.revision || entries.has(key)) return null
          entries.set(key, entry)
        }
        const get = (name: string) => entries.get(start + name) ?? invalid()
        if (decode(get('initialize').value) !== systemIdentifier) return null
        const policy = get('config')
        config.parse(JSON.parse(decode(policy.value)))
        const leader = get('leader'), sync = get('sync')
        const primary = decode(leader.value)
        const state = syncState.parse(JSON.parse(decode(sync.value)))
        const standby = state.sync_standby
        if (!uint64.safeParse(leader.lease).success || state.leader !== primary || !nodes.has(primary) ||
            !nodes.has(standby) || primary === standby || performance.now() >= deadline) return null
        // Patroni can replace a lease in place under the same leader name.
        // Keepalives leave mod_revision unchanged. Recheck after policy edits too.
        const epoch = Math.max(leader.mod_revision, sync.mod_revision, policy.mod_revision)
        first = index
        return { epoch, primary, standby, systemIdentifier }
      } catch { return null }
    }
    return null
  }
}
