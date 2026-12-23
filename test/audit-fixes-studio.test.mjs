import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createConsoleHandler, createEnterpriseConsole, createPublishedAppHandler } from '@yuhangwu97/dsh-app-studio'

const tenant = 'east'
const admin = { tenant, user: 'admin' }
const body = JSON.stringify({ type: 'app', id: 'summary', name: 'Summary', enabled: true, budget: 100, version: 1 })

async function listen(t, handler) {
  const server = createServer(handler)
  t.after(() => { server.close(); server.closeAllConnections() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

function slowRequest(port, path, headers) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: 'POST', path, headers }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => { req.destroy(); resolve({ status: res.statusCode, data }) })
    })
    req.on('error', reject)
    req.write(body.slice(0, 8))
    const timer = setTimeout(() => { req.destroy(new Error('request held open')) }, 5000)
    timer.unref()
    req.on('close', () => clearTimeout(timer))
  })
}

test('console POST body reads stop at the request deadline and return a fixed error', async t => {
  const store = memoryCheckpointStore()
  const console = createEnterpriseConsole({ tenant, store })
  await console.bootstrap({
    members: [{ id: 'admin', name: 'admin', department: 'ops', role: 'admin', active: true }],
    apps: [],
  })
  const port = await listen(t, (req, res) => {
    const origin = 'http://127.0.0.1:' + port
    return createConsoleHandler({
      console, origin, authenticate: token => token === 'admin' ? admin : null,
    })(req, res)
  })
  const original = AbortSignal.timeout
  AbortSignal.timeout = ms => original(Math.min(ms, 150))
  try {
    const result = await slowRequest(port, '/api/action', {
      origin: 'http://127.0.0.1:' + port, authorization: 'Bearer admin',
      'x-console-tenant': tenant, 'content-type': 'application/json', 'content-length': '1000000',
    })
    assert.equal(result.status, 504)
    assert.deepEqual(JSON.parse(result.data), { code: 'ABORTED' })
  } finally {
    AbortSignal.timeout = original
  }
})

test('published webhook body reads stop at the deadline before signature verification', async t => {
  const port = await listen(t, (req, res) => createPublishedAppHandler({
    tenants: [{ tenant, async runPublished() { throw Error('must not run') } }],
    origin: 'https://apps.example.org',
    authenticate: () => null, allow: () => true,
  })(req, res))
  const original = AbortSignal.timeout
  AbortSignal.timeout = ms => original(Math.min(ms, 150))
  try {
    const result = await slowRequest(port, '/api/webhooks/east/orders', {
      host: 'apps.example.org', 'content-type': 'application/json',
      'x-dsh-event': 'evt-1', 'x-dsh-time': String(Math.floor(Date.now() / 1000)),
      'x-dsh-signature': 'v1=' + '0'.repeat(64), 'content-length': '1000000',
    })
    assert.equal(result.status, 504)
    assert.deepEqual(JSON.parse(result.data), { code: 'ABORTED' })
  } finally {
    AbortSignal.timeout = original
  }
})
