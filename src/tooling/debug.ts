import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { createApp } from '../gateway/app.js'
import type { DshApp } from '../gateway/app.js'
import { tool } from '../runtime/tool.js'
import { debugPage } from './debug-ui.js'

export interface DebugTarget {
  app: Pick<DshApp, 'stream'>
  session: string
  thread?: string
  query?: string
}

async function offline(): Promise<DebugTarget> {
  const session = randomBytes(24).toString('hex')
  const app = await createApp({
    tenant: 'demo', authenticate: key => key === session ? { tenant: 'demo', user: 'lin' } : null,
    knowledge: [{ id: 'returns', revision: '7', markdown: '签收后七天内可以申请退货。', readers: ['lin'] }],
    tools: [tool({
      name: 'getOrder', description: '查询签收天数',
      input: z.object({ id: z.string() }), output: z.object({ days: z.int() }),
      authorize: (who, args) => who.user === 'lin' && args.id === 'A41',
      execute: () => ({ days: 3 }),
    })],
    requiredTools: ['getOrder'],
    model: { script: (_, index) => index === 0
      ? { tool: 'getOrder', args: { id: 'A41' } }
      : JSON.stringify({ answer: '订单 A41 已签收 3 天。按 7 天退货期计算，你还有 4 天可以申请退货。', citations: [1] }) },
  })
  return { app, session, query: '退货' }
}

const question = z.strictObject({ input: z.string().trim().min(1).max(4096) })

/** A local, single-user inspector. Only the question crosses into the server from the page. */
export async function startAppDebugger(target?: DebugTarget, port = 0) {
  const { app, session, thread, query } = target ?? await offline()
  if (typeof app?.stream !== 'function' || typeof session !== 'string' || !session.trim() ||
      !Number.isInteger(port) || port < 0 || port > 65535) throw new AppError('INVALID_INPUT')
  const token = randomBytes(32).toString('hex')
  let origin = ''
  let active: AbortController | undefined
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (!origin || 'http://' + req.headers.host !== origin) return res.writeHead(403).end()
    if (req.method === 'GET' && req.url === '/') {
      const nonce = randomBytes(24).toString('hex')
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'")
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(debugPage(token, nonce, !target))
    }
    if (req.method !== 'POST' || req.url !== '/run') return res.writeHead(404).end()
    if (req.headers.origin !== origin || req.headers['x-debug-key'] !== token ||
        req.headers['content-type'] !== 'application/json') return res.writeHead(403).end()
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > 16_384) return res.writeHead(413, { Connection: 'close' }).end()
      chunks.push(chunk)
    }
    const { input } = question.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    if (active) return res.writeHead(409).end()
    const stop = active = new AbortController()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(120_000)])
    res.on('close', () => stop.abort())
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
    const start = performance.now()
    try {
      for await (const event of app.stream(session, input, { thread, query, signal })) {
        if (res.destroyed) break
        const ms = Math.round(performance.now() - start)
        if (!res.write(JSON.stringify({ ms, event }) + '\n')) await once(res, 'drain', { signal })
      }
      res.end()
    } finally {
      stop.abort()
      active = undefined
    }
  }
  const server = createServer({ requestTimeout: 10_000 }, (req, res) => {
    void handle(req, res).catch(() => {
      if (res.headersSent) res.destroy()
      else res.writeHead(400).end()
    })
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new AppError('RUNTIME_FAILED')
  origin = 'http://127.0.0.1:' + address.port
  return { origin, close: async () => {
    active?.abort()
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  } }
}

export async function debugCommand(args: string[]) {
  const file = args[0]?.endsWith('.mjs') ? args.shift() : undefined
  if ((file && /^(?:[a-z]+:\/\/|--)/i.test(file)) ||
      (args.length && (args.length !== 2 || args[0] !== '--port' || !/^\d+$/.test(args[1]))))
    throw new AppError('INVALID_INPUT', 'dev [./debug.mjs] [--port n]')
  let target: DebugTarget | undefined
  if (file) {
    try {
      target = (await import(pathToFileURL(file).href)).default
      if (!target) throw Error()
    } catch {
      throw new AppError('INVALID_INPUT', 'Check the local module and its default export')
    }
  }
  const { origin } = await startAppDebugger(target, Number(args[1] ?? 0))
  return { origin, mode: file ? 'local-module' : 'offline' }
}
