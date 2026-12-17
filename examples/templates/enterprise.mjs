import { createHash, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import {
  createHttpHandler, createTenantGateway, markdownKnowledge, syncKnowledge,
} from '@yuhangwu97/dsh-app-sdk'
import { businessCapabilities } from './business.mjs'

const env = process.env
const port = Number(env.PORT ?? 8787)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid PORT')
if (!/^[A-Za-z0-9._~+/-]{32,512}=*$/.test(env.DSH_SESSION_TOKEN ?? ''))
  throw Error('Set DSH_SESSION_TOKEN to a random bearer token. See README.md.')
const digest = (token) => createHash('sha256').update(token).digest()
const expected = digest(env.DSH_SESSION_TOKEN)
const principal = { tenant: 'local', user: 'operator' }
const live = env.DSH_LIVE_MODEL === '1'
if (live && !env.DEEPSEEK_API_KEY?.trim()) throw Error('Set DEEPSEEK_API_KEY for live use')
if (!live && (env.DSH_TRUST_CALC === '1' || env.DSH_ENABLE_TICKETS === '1'))
  throw Error('Optional tools require explicit DSH_LIVE_MODEL=1')

const knowledge = markdownKnowledge()
const markdown = await readFile(new URL('./handbook.md', import.meta.url), 'utf8')
await syncKnowledge(knowledge, {
  tenant: principal.tenant,
  source: 'workbench',
  changes: [{ op: 'upsert', id: 'handbook', readers: [principal.user], markdown }],
})
const gateway = createTenantGateway({
  // One local operator. Replace this with a revocable session lookup for each real caller.
  authenticate: token => timingSafeEqual(digest(token), expected) ? principal : null,
  tenants: [{
    tenant: principal.tenant,
    authorizeOperation: (_, op) => op === 'search' || (live && (op === 'run' || op === 'ask')),
    knowledge,
    agent: {
      model: live ? { apiKey: env.DEEPSEEK_API_KEY } : undefined,
      maxModelCalls: 4,
      maxTokens: 1024,
      ...await businessCapabilities(principal, env),
    },
  }],
})
const api = createHttpHandler(gateway, { healthChecks: {} })

// Read only the public UI at startup. Never use a client-provided path for disk access.
const web = new URL(import.meta.url.endsWith('/enterprise.mjs') ? '../../apps/enterprise-web/' : './web/', import.meta.url)
const assets = new Map()
for (const [file, mime] of [
  ['index.html', 'text/html'],
  ['workbench.js', 'text/javascript'],
  ['workbench.css', 'text/css'],
  ['NOTICE.txt', 'text/plain'],
]) {
  assets.set('/' + file, { mime, bytes: await readFile(new URL(file, web)) })
}
assets.set('/', assets.get('/index.html'))
// Report only enabled modes after checking the same local session as the gateway.
const modes = live ? ['search', 'ask', 'run'] : ['search']

const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
  const origin = new URL('http://127.0.0.1:' + req.socket.localPort)
  if (req.headers.host !== origin.host ||
      (req.headers.origin !== undefined && req.headers.origin !== origin.origin) ||
      req.headers['sec-fetch-site'] === 'cross-site') {
    res.writeHead(403, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: { code: 'DENIED' } }))
  }
  if (req.method === 'GET' && req.url === '/session') {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]
    const ok = token && timingSafeEqual(digest(token), expected)
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify(ok ? { modes } : { error: { code: 'UNAUTHORIZED' } }))
  }
  const asset = req.method === 'GET' && assets.get(req.url)
  if (!asset) return api(req, res)
  res.writeHead(200, { 'Content-Type': asset.mime + '; charset=utf-8' })
  res.end(asset.bytes)
})
server.listen(port, '127.0.0.1', () => {
  console.log('http://127.0.0.1:' + server.address().port + (live ? ' · live model enabled' : ' · local search'))
})
