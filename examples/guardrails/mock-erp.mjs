#!/usr/bin/env node
/**
 * Offline mock ERP sandbox for the write-recipe library.
 *
 * A deterministic in-memory `node:http` server that exposes the contract-skeleton
 * endpoints used by `guardrails/recipes/*.json`: create/update/list/approve/cancel/receipt,
 * `Idempotency-Key` dedupe, and lost-reply simulation (`x-mock-lost-reply: 1`).
 *
 * It is a local test fixture only; it never calls a real ERP/vendor API and stores
 * nothing on disk. CLI: `--port <n>` (default 0) or `--demo` (runs a loopback demo
 * and exits). See `guardrails/recipes/README.md` and docs/guardrails-package.md.
 */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const MAX_BODY_BYTES = 64 * 1024
const MAX_KEY_CHARS = 256
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const FIXED_TIME = '2026-01-01T00:00:00.000Z'
const STATUSES = new Set(['completed', 'pending', 'failed'])

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('body_too_large')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (data === null || typeof data !== 'object' || Array.isArray(data))
    throw new Error('invalid_body')
  return data
}

function recordId(base, collection, key) {
  return 'mock:' + base.slice(1) + ':' + collection + ':' + key
}

function clone(record) {
  return JSON.parse(JSON.stringify(record))
}

/**
 * Start the mock ERP server on loopback. `port: 0` picks an ephemeral port.
 * @returns {Promise<{server: import('node:http').Server, port: number, baseURL: string, store: Map<string, Map<string, object>>, close: () => Promise<void>}>}
 */
export async function startMockErp({ port = 0, host = '127.0.0.1' } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Expected an integer port 0..65535')
  if (host !== '127.0.0.1' && host !== 'localhost')
    throw new Error('The mock ERP only listens on loopback')
  const store = new Map()
  const collectionStore = (base, collection) => {
    const key = base + '/' + collection
    let records = store.get(key)
    if (!records) {
      records = new Map()
      store.set(key, records)
    }
    return records
  }
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET'
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1')
      const segments = parsed.pathname.split('/').filter(Boolean)
      if (segments.length < 2 || !segments.every((part) => NAME_PATTERN.test(part) || KEY_PATTERN.test(part))) {
        return send(res, 404, { status: 'not_found' })
      }
      const base = '/' + segments[0]
      const rest = segments.slice(1)
      const headerKey = req.headers['idempotency-key']
      const lostReply = req.headers['x-mock-lost-reply'] === '1'
      const mockStatus = req.headers['x-mock-status']
      const status =
        typeof mockStatus === 'string' && STATUSES.has(mockStatus) ? mockStatus : 'completed'
      const finish = (statusCode, body) => {
        if (lostReply) {
          // Simulate a lost reply: the state change is committed and stored,
          // but the caller receives no HTTP response.
          req.socket.destroy()
          return
        }
        send(res, statusCode, body)
      }
      if (method === 'POST' || method === 'PATCH') {
        const body = await readBody(req)
        if (method === 'POST' && rest.length === 3 && (rest[2] === 'approve' || rest[2] === 'cancel')) {
          const [collection, key, action] = rest
          const records = collectionStore(base, collection)
          const existing = records.get(key)
          if (!existing) return send(res, 404, { status: 'not_found' })
          if (action === 'approve') {
            if (existing.status === 'failed') return send(res, 409, { status: 'failed' })
            existing.status = 'approved'
          } else {
            existing.status = 'cancelled'
          }
          return finish(200, clone(existing))
        }
        let collection
        let key
        if (method === 'POST' && rest.length === 1) {
          collection = rest[0]
          if (typeof headerKey !== 'string' || !KEY_PATTERN.test(headerKey))
            return send(res, 400, { status: 'failed' })
          key = headerKey
        } else if (method === 'PATCH' && rest.length === 2) {
          collection = rest[0]
          key = rest[1]
          if (!KEY_PATTERN.test(key) || (headerKey !== undefined && headerKey !== key))
            return send(res, 400, { status: 'failed' })
        } else {
          return send(res, 404, { status: 'not_found' })
        }
        const records = collectionStore(base, collection)
        const existing = records.get(key)
        if (existing) return finish(200, clone(existing))
        const record = {
          id: recordId(base, collection, key),
          basePath: base,
          collection,
          idempotencyKey: key,
          status,
          output: body,
          createdAt: FIXED_TIME,
        }
        records.set(key, record)
        return finish(200, clone(record))
      }
      if (method === 'GET') {
        if (rest.length === 1) {
          const collection = rest[0]
          const records = [...collectionStore(base, collection).values()]
            .sort((a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey))
            .filter((record) => !parsed.searchParams.has('status') || record.status === parsed.searchParams.get('status'))
            .map(clone)
          return send(res, 200, { items: records })
        }
        if (rest.length === 2) {
          const [collection, key] = rest
          const record = collectionStore(base, collection).get(key)
          if (!record) return send(res, 404, { status: 'not_found' })
          return send(res, 200, clone(record))
        }
        return send(res, 404, { status: 'not_found' })
      }
      return send(res, 405, { status: 'method_not_allowed' })
    } catch {
      send(res, 400, { status: 'failed' })
    }
  })
  server.listen(port, host)
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Mock ERP failed to listen')
  let closed = false
  return {
    server,
    port: address.port,
    baseURL: 'http://' + host + ':' + address.port,
    store,
    async close() {
      if (closed) return
      closed = true
      server.closeAllConnections()
      await new Promise((resolveClose) => server.close(() => resolveClose()))
    },
  }
}

async function demo() {
  const mock = await startMockErp()
  try {
    const url = mock.baseURL
    const post = async (path, key, body) => {
      const response = await fetch(url + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify(body),
      })
      return response.json()
    }
    const created = await post('/jira-servicenow/jira-changes', 'CHG-DEMO-1', {
      changeId: 'CHG-DEMO-1',
      summary: 'demo change',
    })
    const receipt = await (
      await fetch(url + '/jira-servicenow/jira-changes/CHG-DEMO-1')
    ).json()
    const approved = await post(
      '/jira-servicenow/jira-changes/CHG-DEMO-1/approve',
      'CHG-DEMO-1',
      { changeId: 'CHG-DEMO-1' },
    )
    const listed = await (await fetch(url + '/jira-servicenow/jira-changes')).json()
    return {
      ok: true,
      port: mock.port,
      baseURL: url,
      demo: {
        created: created.status,
        receipt: receipt.status,
        approved: approved.status,
        listed: listed.items?.length ?? 0,
      },
    }
  } finally {
    await mock.close()
  }
}

const isCli =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isCli) {
  try {
    const args = process.argv.slice(2)
    let port = 0
    let demoMode = false
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--demo') demoMode = true
      else if (args[i] === '--port') {
        const value = Number(args[++i])
        if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error('Invalid --port')
        port = value
      } else throw new Error('Use --port <n> or --demo')
    }
    if (demoMode) {
      console.log(JSON.stringify(await demo()))
    } else {
      const mock = await startMockErp({ port })
      console.log(JSON.stringify({ ok: true, port: mock.port, baseURL: mock.baseURL }))
      const stop = async () => {
        await mock.close()
        process.exit(0)
      }
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
    }
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : 'Mock ERP failed' }))
    process.exitCode = 1
  }
}
