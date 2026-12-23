import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { watch, type FSWatcher } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { basename, dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { createApp } from '../gateway/app.js'
import type { DshApp } from '../gateway/app.js'
import { tool } from '../runtime/tool.js'
import { debugPage } from './debug-ui.js'

export interface DebugTarget {
  /**
   * `close` is optional; when present it is awaited (best-effort) on reload and teardown.
   * `app.close` is detected as well, so a `DshApp`-shaped target closes without extra wiring.
   */
  app: Pick<DshApp, 'stream'> & { close?: () => Promise<void> | void }
  close?: () => Promise<void> | void
  session: string
  thread?: string
  query?: string
}

/** Best-effort disposal of a target: close errors and rejections never break the debugger. */
async function closeTargetApp(target: DebugTarget | undefined): Promise<void> {
  if (!target) return
  const direct = target.close
  const app = target.app as { close?: () => Promise<void> | void } | undefined
  const close = typeof direct === 'function' ? direct.bind(target) : app?.close?.bind(app)
  if (typeof close !== 'function') return
  try {
    await Promise.resolve(close())
  } catch {
    // The previous app may already be closed, broken or half-initialized; ignore and continue.
  }
}

/** Resolve the current target per `/run` request so a host can swap it without restarting. */
export type DebugTargetProvider = () => DebugTarget | Promise<DebugTarget>
export type DebugTargetSource = DebugTarget | DebugTargetProvider

function validTarget(value: unknown): value is DebugTarget {
  if (!value || typeof value !== 'object') return false
  const target = value as Partial<DebugTarget>
  return typeof target.app?.stream === 'function' &&
    typeof target.session === 'string' && target.session.trim() !== ''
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

/**
 * A local, single-user inspector. Only the question crosses into the server from the page.
 *
 * `target` may be a fixed `DebugTarget` (existing behavior) or a `DebugTargetProvider`
 * function resolved at startup and again for every `/run` request. Swapping the target
 * keeps `origin`, token and the page stable. `close()` aborts the active run and stops
 * the HTTP server.
 */
export async function startAppDebugger(target?: DebugTargetSource, port = 0) {
  const provider = typeof target === 'function' ? target : undefined
  const demo = target === undefined
  let fixed: DebugTarget | undefined
  let initial: DebugTarget
  if (provider) {
    initial = await provider()
  } else if (target === undefined) {
    initial = fixed = await offline()
  } else {
    initial = fixed = target as DebugTarget
  }
  if (!validTarget(initial) || !Number.isInteger(port) || port < 0 || port > 65535)
    throw new AppError('INVALID_INPUT')
  const token = randomBytes(32).toString('hex')
  let origin = ''
  let active: AbortController | undefined
  async function currentTarget(): Promise<DebugTarget> {
    if (!provider) return fixed!
    const value = await provider()
    if (!validTarget(value)) throw new AppError('INVALID_INPUT')
    return value
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (!origin || 'http://' + req.headers.host !== origin) return res.writeHead(403).end()
    if (req.method === 'GET' && req.url === '/') {
      const nonce = randomBytes(24).toString('hex')
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'")
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(debugPage(token, nonce, demo))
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
    const { app, session, thread, query } = await currentTarget()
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
  let closing = false
  return { origin, close: async () => {
    if (closing) return
    closing = true
    active?.abort()
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
    // Close the current target app (a freshly resolved provider target wins over the initial one).
    let last: DebugTarget | undefined
    try {
      last = await currentTarget()
    } catch {
      last = initial
    }
    await closeTargetApp(last)
  } }
}

const DEV_USAGE = 'dev [./debug.mjs] [--port n]'
const RELOAD_DEBOUNCE_MS = 100

function warning(line: string) {
  process.stderr.write('[dsh-app dev] ' + line + '\n')
}

/**
 * `dsh-app dev [./debug.mjs] [--port n]`.
 *
 * With a local module, the entry module is watched (directory watch filtered by
 * basename, so editors that save via rename work) and re-imported with a
 * cache-busting query after a short debounce. Static imports of the entry module
 * stay cached in Node's module graph; only the entry module itself reloads, and
 * query-busted modules cannot be evicted by Node (restart the debugger for long
 * sessions). After a successful reload the previous target's `app.close()` is
 * awaited best-effort; `handle.close()` closes the current target's app too.
 * Reload notices and warnings go to stderr; the CLI JSON on stdout is unchanged.
 * The returned handle exposes `close()` to stop the watcher and HTTP server.
 */
export async function debugCommand(args: string[]) {
  const file = args[0]?.endsWith('.mjs') ? args.shift() : undefined
  if ((file && /^(?:[a-z]+:\/\/|--)/i.test(file)) ||
      (args.length && (args.length !== 2 || args[0] !== '--port' || !/^\d+$/.test(args[1]))))
    throw new AppError('INVALID_INPUT', DEV_USAGE)
  const port = Number(args[1] ?? 0)
  if (!file) {
    const { origin, close } = await startAppDebugger(undefined, port)
    return { origin, mode: 'offline', close }
  }
  const targetPath = resolve(file)
  let revision = 0
  async function loadTarget(): Promise<DebugTarget> {
    let module: { default?: unknown }
    try {
      module = await import(
        pathToFileURL(targetPath).href + '?v=' + Date.now() + '-' + (++revision)
      )
    } catch {
      throw new AppError('INVALID_INPUT', 'Check the local module and its default export')
    }
    if (!validTarget(module.default))
      throw new AppError('INVALID_INPUT', 'Check the local module and its default export')
    return module.default
  }
  let current = await loadTarget()
  let closed = false
  let timer: NodeJS.Timeout | undefined
  let reloading = false
  let pending = false
  const handle = await startAppDebugger(() => current, port)

  async function reload() {
    if (closed) return
    if (reloading) {
      pending = true
      return
    }
    reloading = true
    try {
      const next = await loadTarget()
      if (closed) {
        // The debugger closed while the module was loading; never leak the new app.
        await closeTargetApp(next)
        return
      }
      const previous = current
      current = next
      // A swapped target keeps its resources (servers, pools, intervals) unless its app is closed.
      await closeTargetApp(previous)
      warning('reloaded ' + file)
    } catch (error) {
      if (closed) return
      const code = error instanceof AppError ? error.code : 'INVALID_INPUT'
      warning('reload failed; keeping previous target (' + code + ')')
    } finally {
      reloading = false
      if (pending && !closed) {
        pending = false
        schedule(0)
      }
    }
  }

  function schedule(delay = RELOAD_DEBOUNCE_MS) {
    if (closed) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void reload()
    }, delay)
  }

  let watcher: FSWatcher
  try {
    watcher = watch(dirname(targetPath), (_event, filename) => {
      if (filename === null || String(filename) === basename(targetPath)) schedule()
    })
    watcher.on('error', () => {
      if (!closed) warning('watcher stopped; hot reload is unavailable')
    })
  } catch {
    await handle.close()
    throw new AppError('INVALID_INPUT', 'Could not watch the local module')
  }

  return {
    origin: handle.origin,
    mode: 'local-module',
    close: async () => {
      if (closed) return
      closed = true
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      watcher.close()
      await handle.close()
    },
  }
}
