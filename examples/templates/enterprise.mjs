import { createHash, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import {
  markdownKnowledge,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createHttpHandler,
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  syncKnowledge,
} from '@yuhangwu97/dsh-app-sdk/knowledge'
import { businessCapabilities } from './business.mjs'

const env = process.env
const port = Number(env.PORT ?? 8787)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid PORT')
if (!/^[A-Za-z0-9._~+/-]{32,512}=*$/.test(env.DSH_SESSION_TOKEN ?? ''))
  throw Error('Set DSH_SESSION_TOKEN to a random bearer token. See README.md.')
const digest = (token) => createHash('sha256').update(token).digest()
const expected = digest(env.DSH_SESSION_TOKEN)
const principal = { tenant: 'local', user: 'operator' }
// Replace with a revocable session lookup for real callers. Both routes use this check.
function authenticate(token) {
  return token && timingSafeEqual(digest(token), expected) ? principal : null
}

const live = env.DSH_LIVE_MODEL === '1'
if (live && !env.DEEPSEEK_API_KEY?.trim()) throw Error('Set DEEPSEEK_API_KEY for live use')
const extensions = ['DSH_TRUST_CALC', 'DSH_ENABLE_TICKETS', 'DSH_TRUST_TODO', 'DSH_ENABLE_SKILLS']
if (!live && extensions.some(name => env[name] === '1'))
  throw Error('Optional tools and skills require explicit DSH_LIVE_MODEL=1')

const knowledge = markdownKnowledge()
const markdown = await readFile(new URL('./handbook.md', import.meta.url), 'utf8')
await syncKnowledge(knowledge, {
  tenant: principal.tenant,
  source: 'workbench',
  changes: [{ op: 'upsert', id: 'handbook', readers: [principal.user], markdown }],
})
const modes = live ? ['search', 'ask', 'run'] : ['search']
const capabilities = await businessCapabilities(principal, env)
const gateway = createTenantGateway({
  authenticate,
  tenants: [{
    tenant: principal.tenant,
    authorizeOperation: (_, op) => modes.includes(op),
    knowledge,
    agent: {
      model: live ? { apiKey: env.DEEPSEEK_API_KEY } : undefined,
      maxModelCalls: 4,
      maxTokens: 1024,
      ...capabilities,
    },
  }],
})
const api = createHttpHandler(gateway, { healthChecks: {} })

// Read only the public UI at startup. Never use a client-provided path for disk access.
const web = new URL(import.meta.url.endsWith('/enterprise.mjs') ? '../../studio/enterprise-web/' : './web/', import.meta.url)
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

// Only the local operator has access to this entire handbook. Never reuse the
// preview across users with different document grants.
function handbookPreview(source) {
  const chapters = []
  let remaining = 32 * 1024 - 2 // JSON array brackets
  for (const section of source.split(/^#[ \t]+/m, 25).slice(1)) {
    const newline = section.indexOf('\n')
    if (newline < 0) continue
    const title = section.slice(0, newline).split('·', 1)[0].trim()
    const text = section.slice(newline + 1).trim()
    if (!title || !text) continue
    const chapter = { title, text }
    remaining -= Buffer.byteLength(JSON.stringify(chapter)) + (chapters.length ? 1 : 0)
    if (remaining < 0) break
    chapters.push(chapter)
  }
  return chapters
}

const tools = []
if (capabilities.plugins.some(plugin => plugin.tools.includes('calc'))) tools.push('calc')
if (capabilities.tools.some(tool => tool.name === 'ticket_status')) tools.push('ticket_status')
if (capabilities.plugins.some(plugin => plugin.tools.includes('todo_write'))) tools.push('todo_write')
const skills = capabilities.skills.map(skill => skill.name)
const localSession = JSON.stringify({ modes, tools, ...(skills.length ? { skills } : {}), chapters: handbookPreview(markdown) })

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
    const auth = req.headersDistinct.authorization
    const token = auth?.length === 1 ? /^Bearer +([a-zA-Z0-9._~+/-]+=*)$/i.exec(auth[0])?.[1] : null
    const ok = authenticate(token) === principal
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' })
    return res.end(ok ? localSession : JSON.stringify({ error: { code: 'UNAUTHORIZED' } }))
  }
  const asset = req.method === 'GET' && assets.get(req.url)
  if (!asset) return api(req, res)
  res.writeHead(200, { 'Content-Type': asset.mime + '; charset=utf-8' })
  res.end(asset.bytes)
})
server.listen(port, '127.0.0.1', () => {
  console.log('http://127.0.0.1:' + server.address().port + (live ? ' · live model enabled' : ' · local search'))
})
