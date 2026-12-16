import { readFile } from 'node:fs/promises'
import { createServer, type RequestListener, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import { AppError } from '../../contracts/errors.js'
import { identity, type Principal } from '../../contracts/principal.js'
import { createEnterpriseConsole, type EnterpriseConsole } from './console.js'
import { memoryCheckpointStore } from '../../orchestration/checkpoint.js'
import { verifyEnterprise } from '../enterprise/verify.js'

export interface ConsoleHttpOptions {
  console: EnterpriseConsole
  /** Resolve an existing server-managed session, including expiration and offboarding. */
  authenticate: (token: string, signal: AbortSignal) => Promise<Principal | null> | Principal | null
  /** Canonical HTTPS origin of the dedicated console, with no path or trailing slash. */
  origin: string
}

async function body(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new AppError('INVALID_INPUT')
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 65536) throw new AppError('INVALID_INPUT')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new AppError('INVALID_INPUT')
  }
}

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
])

function handler(opts: ConsoleHttpOptions, demo: boolean): RequestListener {
  const { console: admin, authenticate, origin } = opts
  let host: string
  try {
    const url = new URL(origin)
    if (
      url.origin !== origin ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
    )
      throw Error()
    host = url.host
  } catch {
    throw new AppError('INVALID_INPUT')
  }
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(value))
    }
    try {
      if (
        req.headers.host !== host ||
        (req.headers.origin !== undefined && req.headers.origin !== origin) ||
        req.headers['sec-fetch-site'] === 'cross-site'
      )
        return reply(403, { code: 'DENIED' })
      const file = files.get(req.url ?? '')
      if (file && req.method === 'GET') {
        const bytes = await readFile(new URL('../../../apps/console/' + file[0], import.meta.url))
        res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8' })
        res.end(bytes)
        return
      }
      if (req.url === '/api/info' && req.method === 'GET') return reply(200, { demo })
      const write = req.url === '/api/action' && req.method === 'POST'
      if (!write && !(req.url === '/api/state' && req.method === 'GET'))
        return reply(404, { code: 'NOT_FOUND' })
      const token = req.headers.authorization?.match(/^Bearer ([a-zA-Z0-9._~+/-]{1,8192}=*)$/i)?.[1]
      if (!token) return reply(401, { code: 'DENIED' })
      const deadline = AbortSignal.timeout(15000)
      const controller = new AbortController()
      const signal = AbortSignal.any([deadline, controller.signal])
      res.on('close', () => controller.abort())
      const auth = async () => {
        signal.throwIfAborted()
        const p = await authenticate(token, signal)
        signal.throwIfAborted()
        return p ? identity(p) : null
      }
      const who = await auth()
      if (!who) return reply(401, { code: 'DENIED' })
      const guard = async () => {
        const next = await auth()
        if (!next || next.tenant !== who.tenant || next.user !== who.user)
          throw new AppError('DENIED')
      }
      if (write) await admin.apply(who, await body(req), guard)
      const snapshot = await admin.view(who)
      await guard()
      reply(200, snapshot)
    } catch (error) {
      if (res.destroyed || res.headersSent) return
      const code = error instanceof AppError ? error.code : 'RUNTIME_FAILED'
      switch (code) {
        case 'DENIED':
          return reply(403, { code })
        case 'QUOTA_EXCEEDED':
        case 'REVISION_CONFLICT':
          return reply(409, { code })
        case 'INVALID_INPUT':
          return reply(400, { code })
        default:
          return reply(503, { code: 'RUNTIME_FAILED' })
      }
    }
  }
}

/** Serve on a dedicated origin. No built-in identities or default tenant are configured. */
export function createConsoleHandler(options: ConsoleHttpOptions): RequestListener {
  return handler(options, false)
}

export async function startConsoleDemo(port = 0) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new AppError('INVALID_INPUT')
  const tenant = 'demo'
  const admin = createEnterpriseConsole({ tenant, store: memoryCheckpointStore() })
  const who = (user: string) => ({ tenant, user })
  const yuan = 1_000_000
  await admin.bootstrap({
    members: [
      { id: 'admin', name: '林可', department: '信息中心', role: 'admin', active: true },
      { id: 'reviewer', name: '周宁', department: '财务部', role: 'reviewer', active: true },
      { id: 'auditor', name: '陈川', department: '审计部', role: 'auditor', active: true },
      { id: 'yan', name: '颜悦', department: '客户服务部', role: 'member', active: true },
      { id: 'li', name: '李航', department: '研发部', role: 'member', active: true },
      { id: 'lu', name: '陆云', department: '人力资源部', role: 'member', active: false },
    ],
    apps: [
      { id: 'support', name: '客户服务助手', enabled: true, budget: 3000 * yuan },
      { id: 'travel', name: '差旅报销助手', enabled: true, budget: 1800 * yuan },
      { id: 'knowledge', name: '制度知识库', enabled: true, budget: 2400 * yuan },
      { id: 'code', name: '研发工单助手', enabled: false, budget: 1200 * yuan },
    ],
  })
  for (const [app, cost] of [
    ['support', 1950],
    ['travel', 558],
    ['knowledge', 960],
  ] as const) {
    await admin.reserve(who('yan'), app, app, cost * yuan)
    await admin.settle(app, cost * yuan)
  }
  await admin.reserve(who('li'), 'knowledge', 'batch', 120 * yuan)
  await admin.submit(who('li'), {
    app: 'travel',
    id: 'BX-1024',
    amount: 350 * yuan,
    summary: '杭州出差住宿报销',
  })
  await admin.submit(who('yan'), {
    app: 'support',
    id: 'CS-1048',
    amount: 120 * yuan,
    summary: '订单退货运费补偿',
  })
  await admin.submit(who('li'), {
    app: 'knowledge',
    id: 'KB-021',
    amount: 0,
    summary: '更新差旅制度版本',
  })
  await admin.apply(who('reviewer'), {
    version: (await admin.view(who('reviewer'))).version,
    type: 'review',
    id: 'KB-021',
    decision: 'approve',
  })
  await admin.apply(who('admin'), {
    version: (await admin.view(who('admin'))).version,
    type: 'report',
    report: await verifyEnterprise(),
  })
  const sessions = new Map(
    ['admin', 'reviewer', 'auditor'].map((user) => ['demo-' + user, who(user)]),
  )
  const server = createServer()
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new AppError('RUNTIME_FAILED')
  }
  const origin = 'http://127.0.0.1:' + address.port
  server.on(
    'request',
    handler({ console: admin, origin, authenticate: (token) => sessions.get(token) ?? null }, true),
  )
  return { server, origin }
}
