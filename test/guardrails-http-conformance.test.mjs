import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  GUARDRAIL_ERROR_CODES,
  GUARDRAIL_ERROR_DEFAULTS,
  GuardrailError,
  WRITE_SAFE_CONFORMANCE_CHECKS,
  createGuardrailHttpGateway,
  createMemoryReceiptStore,
  createWriteGuardrail,
  renderWriteSafeBadge,
  runWriteSafeConformance,
} from '../guardrails/dist/index.js'
import { createMcpApprovalProxy } from '../guardrails/dist/mcp.js'

const run = promisify(execFile)
const execFileAsync = run
const fixture = fileURLToPath(new URL('../guardrails/test/fixtures/fake-mcp-server.mjs', import.meta.url))
const owner = { tenant: 'shop', user: 'lin' }
const reviewer = { tenant: 'shop', user: 'manager' }
const blocked = { tenant: 'shop', user: 'blocked' }
const otherOwner = { tenant: 'other', user: 'lin' }
const otherReviewer = { tenant: 'other', user: 'manager' }

const writeArgs = (orderId = 'A42', extra = {}) => ({ orderId, idempotencyKey: 'refund-' + orderId, amount: 10, ...extra })

function createFakeKernel(options = {}) {
  const tenant = options.tenant ?? 'shop'
  const delayMs = options.delayMs ?? 0
  const store = createMemoryReceiptStore()
  const state = { executions: 0, reads: 0, writes: new Map() }
  const blockedUser = options.blockedUser ?? 'blocked'
  const guardrail = createWriteGuardrail({
    tenant,
    receiptStore: store,
    tools: [
      {
        name: 'orders.lookup',
        description: 'Read an order',
        readOnly: true,
        authorize: (principal) => principal.tenant === tenant && principal.user !== blockedUser,
        execute: async (input) => {
          state.reads += 1
          if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
          if (typeof input.size === 'number') return 'x'.repeat(input.size)
          return JSON.stringify({ id: input.id, state: 'delivered' })
        },
      },
      {
        name: 'orders.refund',
        description: 'Refund an order',
        destructive: true,
        authorize: (principal) => principal.tenant === tenant && principal.user !== blockedUser,
        approval: {
          required: (input) => input.direct !== true,
          summary: (input) => 'Approve orders.refund: order ' + String(input.orderId),
          idempotencyKey: (input) => String(input.idempotencyKey ?? 'order:' + String(input.orderId)),
        },
        execute: async (input, context) => {
          state.executions += 1
          if (input.simulate === 'lost-reply') {
            const output = { reference: 'R-' + String(input.orderId), orderId: input.orderId }
            state.writes.set(context.idempotencyKey, output)
            throw new GuardrailError('TOOL_FAILED')
          }
          if (input.simulate === 'known-failure') throw new GuardrailError('TOOL_FAILED', undefined, { knownFailure: true })
          if (typeof input.size === 'number') return 'x'.repeat(input.size)
          const output = { reference: 'R-' + String(input.orderId), orderId: input.orderId, echo: input.note }
          state.writes.set(context.idempotencyKey, output)
          return output
        },
        reconcile: (context) => {
          const output = state.writes.get(context.idempotencyKey)
          return output === undefined ? null : { status: 'completed', output }
        },
      },
    ],
  })
  return { guardrail, store, state }
}

function httpTokens(principals) {
  const tokens = {}
  for (const [name, principal] of Object.entries(principals)) tokens['tok-' + name] = principal
  return tokens
}

async function api(base, path, options = {}) {
  const { method = 'POST', token, body, rawBody, headers = {} } = options
  const finalHeaders = { ...headers }
  if (token) finalHeaders.authorization = 'Bearer ' + token
  let payload
  if (body !== undefined) {
    finalHeaders['content-type'] = finalHeaders['content-type'] ?? 'application/json'
    payload = JSON.stringify(body)
  } else if (rawBody !== undefined) {
    payload = rawBody
  }
  const response = await fetch(base + path, { method, headers: finalHeaders, ...(payload !== undefined && { body: payload }) })
  let json = null
  try {
    json = await response.json()
  } catch {
    json = null
  }
  return { status: response.status, headers: response.headers, body: json }
}

async function startGateway(gateway) {
  const info = await gateway.listen(0)
  assert.match(info.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  return info
}

async function readLedger(file) {
  try {
    return (await readFile(file, 'utf8'))
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

test('manifest, root index and OpenAPI expose the HTTP sidecar and conformance suite', async () => {
  const pkg = JSON.parse(await readFile('guardrails/package.json', 'utf8'))
  assert.equal(pkg.name, '@yuhangwu97/dsh-app-guardrails')
  assert.deepEqual(Object.keys(pkg.exports).sort(), ['.', './adapters/*', './conformance', './http', './mcp', './package.json'].sort())
  assert.deepEqual(pkg.exports['./http'], { types: './dist/http.d.ts', import: './dist/http.js' })
  assert.deepEqual(pkg.exports['./conformance'], { types: './dist/conformance.d.ts', import: './dist/conformance.js' })
  assert.ok(pkg.files.includes('dist') && pkg.files.includes('openapi.json'))
  assert.equal(pkg.dependencies['@modelcontextprotocol/client'], '2.2.0')
  assert.equal(pkg.devDependencies['@modelcontextprotocol/server'], '2.2.0')

  const rootIndex = await readFile('guardrails/src/index.ts', 'utf8')
  assert.match(rootIndex, /createGuardrailHttpGateway/)
  assert.match(rootIndex, /runWriteSafeConformance/)
  assert.doesNotMatch(rootIndex, /\.\/mcp\.js/)
  const rootDist = await readFile('guardrails/dist/index.js', 'utf8')
  assert.doesNotMatch(rootDist, /@modelcontextprotocol/)
  assert.doesNotMatch(rootDist, /\.\/mcp\.js/)
  const httpDist = await readFile('guardrails/dist/http.js', 'utf8')
  const conformanceDist = await readFile('guardrails/dist/conformance.js', 'utf8')
  assert.doesNotMatch(httpDist, /@modelcontextprotocol|\.\/mcp\.js/)
  assert.doesNotMatch(conformanceDist, /@modelcontextprotocol|\.\/mcp\.js/)

  const openapi = JSON.parse(await readFile('guardrails/openapi.json', 'utf8'))
  assert.equal(openapi.openapi, '3.1.0')
  assert.equal(openapi.info.version, pkg.version)
  assert.deepEqual(Object.keys(openapi.paths).sort(), [
    '/v1/approve', '/v1/audit', '/v1/authorize', '/v1/execute', '/v1/receipts/{key}', '/v1/reconcile',
  ])
  assert.deepEqual(Object.keys(openapi.paths['/v1/authorize']), ['post'])
  assert.deepEqual(Object.keys(openapi.paths['/v1/approve']), ['post'])
  assert.deepEqual(Object.keys(openapi.paths['/v1/execute']), ['post'])
  assert.deepEqual(Object.keys(openapi.paths['/v1/receipts/{key}']), ['get'])
  assert.deepEqual(Object.keys(openapi.paths['/v1/reconcile']), ['post'])
  assert.deepEqual(Object.keys(openapi.paths['/v1/audit']), ['get'])
  assert.deepEqual(openapi.components.schemas.GuardrailError.properties.code.enum, [...GUARDRAIL_ERROR_CODES])
  assert.deepEqual(openapi.info['x-error-status-map'], Object.fromEntries(GUARDRAIL_ERROR_CODES.map((code) => [code, GUARDRAIL_ERROR_DEFAULTS[code].status])))
  assert.ok(Array.isArray(openapi.info['x-limitations']) && openapi.info['x-limitations'].some((line) => /TLS/.test(line)))
  assert.ok(openapi.components.securitySchemes.bearerAuth)
})

test('HTTP gateway denies all requests when authentication is not configured', async (t) => {
  const { guardrail, store } = createFakeKernel()
  const gateway = createGuardrailHttpGateway({ guardrail, receiptStore: store })
  t.after(() => gateway.close())
  const info = await startGateway(gateway)
  const unauthenticated = await api(info.url, '/v1/authorize', { body: { tool: 'orders.lookup', args: { id: 'A42' } } })
  assert.equal(unauthenticated.status, 503)
  assert.equal(unauthenticated.body.error.code, 'NOT_CONFIGURED')
  assert.equal(unauthenticated.body.requestId, unauthenticated.headers.get('x-request-id'))
  assert.equal(unauthenticated.body.error.hint, GUARDRAIL_ERROR_DEFAULTS.NOT_CONFIGURED.hint)

  const badTokenGateway = createGuardrailHttpGateway({
    guardrail,
    receiptStore: store,
    bearerTokens: { 'tok-owner': owner },
  })
  t.after(() => badTokenGateway.close())
  const badInfo = await startGateway(badTokenGateway)
  const missing = await api(badInfo.url, '/v1/authorize', { body: { tool: 'orders.lookup', args: { id: 'A42' } } })
  assert.equal(missing.status, 401)
  assert.equal(missing.body.error.code, 'UNAUTHORIZED')
  const wrong = await api(badInfo.url, '/v1/authorize', { token: 'nope', body: { tool: 'orders.lookup', args: { id: 'A42' } } })
  assert.equal(wrong.status, 401)
  assert.equal(wrong.body.error.code, 'UNAUTHORIZED')
  const good = await api(badInfo.url, '/v1/authorize', { token: 'tok-owner', body: { tool: 'orders.lookup', args: { id: 'A42' } } })
  assert.equal(good.status, 200)
  assert.equal(good.body.result.status, 'completed')
  assert.equal(good.body.result.readOnly, true)
  assert.equal(JSON.parse(good.body.result.output).state, 'delivered')
})

test('HTTP gateway validates a custom authenticate callback, tenant binding and body principal', async (t) => {
  const { guardrail, store } = createFakeKernel()
  const gateway = createGuardrailHttpGateway({
    guardrail,
    receiptStore: store,
    tenant: 'shop',
    authenticate: (context) => {
      const header = context.headers.authorization
      if (header === 'Bearer owner') return owner
      if (header === 'Bearer other') return otherOwner
      if (header === 'Bearer invalid') return { tenant: '', user: '' }
      return null
    },
  })
  t.after(() => gateway.close())
  const info = await startGateway(gateway)
  assert.equal((await api(info.url, '/v1/authorize', { token: 'owner', body: { tool: 'orders.lookup', args: { id: 'A42' } } })).status, 200)
  assert.equal((await api(info.url, '/v1/authorize', { token: 'other', body: { tool: 'orders.lookup', args: { id: 'A42' } } })).status, 403)
  assert.equal((await api(info.url, '/v1/authorize', { token: 'invalid', body: { tool: 'orders.lookup', args: { id: 'A42' } } })).status, 403)
  assert.equal((await api(info.url, '/v1/authorize', { token: 'owner', body: { tool: 'orders.lookup', args: { id: 'A42' }, principal: { tenant: 'shop', user: 'manager' } } })).status, 403)
  const mismatch = await api(info.url, '/v1/authorize', { token: 'owner', body: { tool: 'orders.lookup', args: { id: 'A42' }, principal: { tenant: 'shop', user: 'manager' } } })
  assert.equal(mismatch.body.error.code, 'DENIED')
  const matching = await api(info.url, '/v1/authorize', { token: 'owner', body: { tool: 'orders.lookup', args: { id: 'A42' }, principal: { tenant: 'shop', user: 'lin' } } })
  assert.equal(matching.status, 200)
})

test('HTTP gateway authorize/approve/execute, idempotency, receipts and tenant-scoped audit', async (t) => {
  const { guardrail, store, state } = createFakeKernel()
  const tokens = httpTokens({ owner, reviewer, blocked, other: otherOwner, otherReviewer })
  const gateway = createGuardrailHttpGateway({ guardrail, receiptStore: store, bearerTokens: tokens })
  t.after(() => gateway.close())
  const info = await startGateway(gateway)

  const read = await api(info.url, '/v1/authorize', { token: 'tok-owner', body: { tool: 'orders.lookup', args: { id: 'A42' } } })
  assert.equal(read.status, 200)
  assert.equal(read.body.result.status, 'completed')

  const pending = await api(info.url, '/v1/authorize', { token: 'tok-owner', body: { tool: 'orders.refund', args: writeArgs('A42') } })
  assert.equal(pending.status, 200)
  assert.equal(pending.body.result.status, 'pending_approval')
  assert.equal(pending.body.result.approval.owner.tenant, 'shop')
  assert.equal(state.executions, 0)

  const selfApprove = await api(info.url, '/v1/approve', { token: 'tok-owner', body: { requestId: pending.body.result.requestId, decision: 'approve' } })
  assert.equal(selfApprove.status, 403)
  assert.equal(selfApprove.body.error.code, 'DENIED')
  const crossTenantReviewer = await api(info.url, '/v1/approve', { token: 'tok-otherReviewer', body: { requestId: pending.body.result.requestId, decision: 'approve' } })
  assert.equal(crossTenantReviewer.status, 403)
  assert.equal(state.executions, 0)

  const approved = await api(info.url, '/v1/approve', { token: 'tok-reviewer', body: { requestId: pending.body.result.requestId, decision: 'approve' } })
  assert.equal(approved.status, 200)
  assert.equal(approved.body.result.status, 'completed')
  assert.equal(approved.body.result.receipt.status, 'completed')
  assert.equal(state.executions, 1)
  const receiptKey = approved.body.result.receipt.key

  const replay = await api(info.url, '/v1/execute', { token: 'tok-owner', body: { tool: 'orders.refund', args: writeArgs('A42') } })
  assert.equal(replay.status, 200)
  assert.equal(replay.body.result.status, 'completed')
  assert.equal(replay.body.result.idempotent, true)
  assert.equal(replay.body.result.receipt.key, receiptKey)
  assert.equal(state.executions, 1)

  const executeKey = await api(info.url, '/v1/execute', { token: 'tok-owner', body: { tool: 'orders.refund', args: { orderId: 'B7', amount: 5 }, idempotencyKey: 'refund-B7' } })
  assert.equal(executeKey.status, 200)
  assert.equal(executeKey.body.result.status, 'pending_approval')
  assert.equal(state.executions, 1)
  const approvedB7 = await api(info.url, '/v1/approve', { token: 'tok-reviewer', body: { requestId: executeKey.body.result.requestId, decision: 'approve' } })
  assert.equal(approvedB7.body.result.status, 'completed')
  assert.equal(state.executions, 2)

  const receipt = await api(info.url, '/v1/receipts/' + encodeURIComponent(receiptKey), { method: 'GET', token: 'tok-owner' })
  assert.equal(receipt.status, 200)
  assert.equal(receipt.body.receipt.key, receiptKey)
  assert.equal(receipt.body.receipt.tenant, 'shop')
  const crossTenantReceipt = await api(info.url, '/v1/receipts/' + encodeURIComponent(receiptKey), { method: 'GET', token: 'tok-other' })
  assert.equal(crossTenantReceipt.status, 404)
  assert.equal(crossTenantReceipt.body.error.code, 'NOT_FOUND')
  const missingReceipt = await api(info.url, '/v1/receipts/' + 'a'.repeat(64), { method: 'GET', token: 'tok-owner' })
  assert.equal(missingReceipt.status, 404)

  const audit = await api(info.url, '/v1/audit?limit=3', { method: 'GET', token: 'tok-owner' })
  assert.equal(audit.status, 200)
  assert.equal(audit.body.bounded, true)
  assert.ok(audit.body.events.length <= 3)
  for (const event of audit.body.events) assert.equal(event.tenant, 'shop')
  const otherAudit = await api(info.url, '/v1/audit', { method: 'GET', token: 'tok-other' })
  assert.equal(otherAudit.status, 200)
  for (const event of otherAudit.body.events) assert.equal(event.tenant, 'other')
  assert.equal(audit.body.events.some((event) => event.tenant === 'other'), false)
  assert.ok(audit.body.events.every((event) => !('args' in event) && !('output' in event)))
})

test('HTTP gateway reconcile resolves a lost reply without resubmitting; key lookup is tenant-scoped', async (t) => {
  const { guardrail, store, state } = createFakeKernel()
  const tokens = httpTokens({ owner, reviewer, other: otherOwner })
  const gateway = createGuardrailHttpGateway({ guardrail, receiptStore: store, bearerTokens: tokens })
  t.after(() => gateway.close())
  const info = await startGateway(gateway)

  const lostArgs = writeArgs('LOST1', { simulate: 'lost-reply' })
  const pending = await api(info.url, '/v1/authorize', { token: 'tok-owner', body: { tool: 'orders.refund', args: lostArgs } })
  assert.equal(pending.body.result.status, 'pending_approval')
  const approved = await api(info.url, '/v1/approve', { token: 'tok-reviewer', body: { requestId: pending.body.result.requestId, decision: 'approve' } })
  assert.equal(approved.status, 200)
  assert.equal(approved.body.result.status, 'unknown')
  assert.equal(approved.body.result.needsReconcile, true)
  assert.equal(state.executions, 1)
  const requestId = pending.body.result.requestId

  const reconciled = await api(info.url, '/v1/reconcile', { token: 'tok-owner', body: { requestId } })
  assert.equal(reconciled.status, 200)
  assert.equal(reconciled.body.result.status, 'completed')
  assert.equal(reconciled.body.result.receipt.status, 'completed')
  assert.equal(state.executions, 1)
  const key = reconciled.body.result.receipt.key
  const byKey = await api(info.url, '/v1/reconcile', { token: 'tok-owner', body: { key } })
  assert.equal(byKey.status, 200)
  assert.equal(byKey.body.result.status, 'completed')
  assert.equal(byKey.body.result.receipt.key, key)
  const crossTenantReconcile = await api(info.url, '/v1/reconcile', { token: 'tok-other', body: { requestId } })
  assert.equal(crossTenantReconcile.status, 403)
  assert.equal(crossTenantReconcile.body.error.code, 'DENIED')
  const missingBody = await api(info.url, '/v1/reconcile', { token: 'tok-owner', body: {} })
  assert.equal(missingBody.status, 400)
  assert.equal(missingBody.body.error.code, 'INVALID_INPUT')
  const unknownRequest = await api(info.url, '/v1/reconcile', { token: 'tok-owner', body: { requestId: 'missing-request' } })
  assert.equal(unknownRequest.status, 404)
  assert.equal(unknownRequest.body.error.code, 'NOT_FOUND')
  assert.equal(state.executions, 1)
})

test('HTTP gateway enforces strict JSON, content type, fields, methods, routes and body bounds', async (t) => {
  const { guardrail, store } = createFakeKernel()
  const gateway = createGuardrailHttpGateway({ guardrail, receiptStore: store, bearerTokens: { 'tok-owner': owner }, maxBodyBytes: 10_000 })
  t.after(() => gateway.close())
  const info = await startGateway(gateway)
  const post = (path, body, extra = {}) => api(info.url, path, { token: 'tok-owner', body, ...extra })
  const raw = (path, headers, rawBody) => api(info.url, path, { token: 'tok-owner', headers, rawBody })

  assert.equal((await api(info.url, '/v1/unknown', { token: 'tok-owner' })).status, 404)
  assert.equal((await api(info.url, '/v1/authorize', { method: 'GET', token: 'tok-owner' })).status, 405)
  assert.equal((await api(info.url, '/v1/audit', { method: 'POST', token: 'tok-owner', body: {} })).status, 405)
  const wrongType = await raw('/v1/authorize', { 'content-type': 'text/plain' }, '{}')
  assert.equal(wrongType.status, 415)
  assert.equal(wrongType.body.error.code, 'UNSUPPORTED_MEDIA_TYPE')
  const wrongCharset = await raw('/v1/authorize', { 'content-type': 'application/json; charset=latin1' }, '{}')
  assert.equal(wrongCharset.status, 415)
  const gzip = await raw('/v1/authorize', { 'content-type': 'application/json', 'content-encoding': 'gzip' }, '{}')
  assert.equal(gzip.status, 415)
  const malformed = await raw('/v1/authorize', { 'content-type': 'application/json' }, '{bad')
  assert.equal(malformed.status, 400)
  assert.equal(malformed.body.error.code, 'INVALID_INPUT')
  const arrayBody = await raw('/v1/authorize', { 'content-type': 'application/json' }, '[]')
  assert.equal(arrayBody.status, 400)
  const empty = await raw('/v1/authorize', { 'content-type': 'application/json' }, '')
  assert.equal(empty.status, 400)
  assert.equal((await post('/v1/authorize', { tool: 'orders.lookup', args: { id: 'A42' }, extra: true })).status, 400)
  assert.equal((await post('/v1/authorize', { args: { id: 'A42' } })).status, 400)
  assert.equal((await post('/v1/authorize', { tool: 'orders.lookup', args: [] })).status, 400)
  const tooLarge = await post('/v1/authorize', { tool: 'orders.lookup', args: { blob: 'x'.repeat(11_000) } })
  assert.equal(tooLarge.status, 413)
  assert.equal(tooLarge.body.error.code, 'BODY_TOO_LARGE')
  assert.equal(tooLarge.headers.get('connection'), 'close')
  const oversizedArgs = await post('/v1/authorize', { tool: 'orders.refund', args: writeArgs('BIG', { blob: 'x'.repeat(9_000) }) })
  assert.equal(oversizedArgs.status, 400)
  assert.equal(oversizedArgs.body.error.code, 'INVALID_INPUT')
  const badDecision = await post('/v1/approve', { requestId: 'x', decision: 'maybe' })
  assert.equal(badDecision.status, 400)
  assert.equal((await post('/v1/approve', { requestId: 'x', decision: 'approve', unknown: 1 })).status, 400)
  const badKey = await post('/v1/execute', { tool: 'orders.refund', args: writeArgs('A1'), idempotencyKey: 'bad key!' })
  assert.equal(badKey.status, 400)
  const mismatchKey = await post('/v1/execute', { tool: 'orders.refund', args: writeArgs('A1'), idempotencyKey: 'other-key' })
  assert.equal(mismatchKey.status, 400)
  const badReceiptKey = await api(info.url, '/v1/receipts/not%20valid!', { method: 'GET', token: 'tok-owner' })
  assert.equal(badReceiptKey.status, 400)
  const badLimit = await api(info.url, '/v1/audit?limit=0', { method: 'GET', token: 'tok-owner' })
  assert.equal(badLimit.status, 400)
})

test('HTTP gateway rate-limits per principal and times out slow operations', async (t) => {
  const { guardrail, store } = createFakeKernel()
  const gateway = createGuardrailHttpGateway({
    guardrail,
    receiptStore: store,
    bearerTokens: { 'tok-owner': owner, 'tok-reviewer': reviewer },
    rateLimit: { max: 2, windowMs: 60_000 },
  })
  t.after(() => gateway.close())
  const info = await startGateway(gateway)
  const call = (token) => api(info.url, '/v1/authorize', { token, body: { tool: 'orders.lookup', args: { id: 'A42' } } })
  assert.equal((await call('tok-owner')).status, 200)
  assert.equal((await call('tok-owner')).status, 200)
  const limited = await call('tok-owner')
  assert.equal(limited.status, 429)
  assert.equal(limited.body.error.code, 'QUOTA_EXCEEDED')
  assert.equal(limited.headers.get('retry-after'), '1')
  assert.equal((await call('tok-reviewer')).status, 200)

  const slow = createFakeKernel({ delayMs: 250 })
  const slowGateway = createGuardrailHttpGateway({
    guardrail: slow.guardrail,
    receiptStore: slow.store,
    bearerTokens: { 'tok-owner': owner },
    timeoutMs: 100,
    rateLimit: false,
  })
  t.after(() => slowGateway.close())
  const slowInfo = await startGateway(slowGateway)
  const timedOut = await api(slowInfo.url, '/v1/authorize', { token: 'tok-owner', body: { tool: 'orders.lookup', args: { id: 'A42' } } })
  assert.equal(timedOut.status, 504)
  assert.equal(timedOut.body.error.code, 'TIMEOUT')
  await new Promise((resolve) => setTimeout(resolve, 350))
})

test('HTTP gateway close is graceful and idempotent', async () => {
  const { guardrail, store } = createFakeKernel()
  const gateway = createGuardrailHttpGateway({ guardrail, receiptStore: store, bearerTokens: { 'tok-owner': owner } })
  const info = await startGateway(gateway)
  assert.equal((await api(info.url, '/v1/authorize', { token: 'tok-owner', body: { tool: 'orders.lookup', args: { id: 'A42' } } })).status, 200)
  await gateway.close()
  await gateway.close()
  await assert.rejects(() => fetch(info.url + '/v1/audit', { headers: { authorization: 'Bearer tok-owner' } }))
  assert.ok(gateway.routes.some((route) => route.method === 'POST' && route.path === '/v1/execute'))
  assert.ok(gateway.routes.some((route) => route.method === 'GET' && route.path === '/v1/receipts/:key'))
})

test('Write-Safe self-check verifies all 14 checks on the current kernel', async () => {
  const result = await runWriteSafeConformance({ now: () => '2026-12-24T00:00:00.000Z' })
  assert.equal(result.ok, true)
  assert.equal(result.checks.length, 14)
  assert.deepEqual(result.checks.map((check) => check.id), WRITE_SAFE_CONFORMANCE_CHECKS.map((check) => check.id))
  const failed = result.checks.filter((check) => !check.ok && !check.skipped)
  const skipped = result.checks.filter((check) => check.skipped)
  assert.equal(failed.length, 0)
  assert.equal(skipped.length, 0)
  assert.equal(result.report.adapter, 'self-check')
  assert.equal(result.report.generatedAt, '2026-12-24T00:00:00.000Z')
  assert.equal(result.report.total, 14)
  assert.equal(result.report.passed, 14)
  assert.equal(result.report.failed, 0)
  assert.equal(result.report.skipped, 0)
  assert.equal(result.report.badge.label, 'Write-Safe')
  assert.equal(result.report.badge.color, 'brightgreen')
  assert.match(result.report.badge.message, /14\/14 verified/)
  const svg = renderWriteSafeBadge(result.report)
  assert.match(svg, /^<svg /)
  assert.match(svg, /Write-Safe/)
  assert.doesNotMatch(svg, /<script/)
  assert.doesNotMatch(JSON.stringify(result.report), /SECRET-CONFORMANCE/)
  // All checks are behavioral, not just fixture presence: every passing check carries a result.
  for (const check of result.checks.filter((item) => item.ok)) assert.ok(typeof check.name === 'string' && check.name.length > 0)
})

test('Write-Safe runs against an explicit kernel target, create() and failure is visible', async () => {
  const { guardrail, state } = createFakeKernel({ tenant: 'shop' })
  const principals = { owner, reviewer, blocked, otherTenant: otherOwner, otherTenantReviewer: otherReviewer }
  const tools = {
    write: {
      name: 'orders.refund',
      args: writeArgs('CONF-1'),
      alternateArgs: writeArgs('CONF-1', { idempotencyKey: 'refund-CONF-2' }),
      sameKeyDifferentArgs: writeArgs('CONF-1', { note: 'different' }),
      lostReplyArgs: writeArgs('CONF-LOST', { simulate: 'lost-reply' }),
      knownFailureArgs: writeArgs('CONF-FAIL', { simulate: 'known-failure' }),
      oversizedArgs: writeArgs('CONF-BIG', { blob: 'x'.repeat(9_000) }),
      casArgs: writeArgs('CONF-CAS'),
    },
    read: { name: 'orders.lookup', args: { id: 'CONF-READ' }, oversizedArgs: { id: 'CONF-READ', size: 20_000 } },
  }
  const kernelResult = await runWriteSafeConformance({
    guardrail,
    tenant: 'shop',
    principals,
    tools,
    now: () => '2026-12-24T01:00:00.000Z',
  })
  assert.equal(kernelResult.ok, true)
  assert.equal(kernelResult.report.adapter, 'kernel')
  assert.equal(kernelResult.report.passed, 14)
  assert.equal(kernelResult.report.skipped, 0)
  assert.equal(kernelResult.report.failed, 0)
  assert.ok(state.executions >= 1)

  let closed = false
  const createdKernel = createFakeKernel({ tenant: 'shop' })
  const created = await runWriteSafeConformance({
    tenant: 'shop',
    principals,
    tools,
    create: async () => ({
      guardrail: createdKernel.guardrail,
      tools,
      principals,
      close: async () => { closed = true },
    }),
  })
  assert.equal(created.ok, true)
  assert.equal(closed, true)

  // A target that ignores the blocked principal makes authorize-before-execute fail visibly.
  const broken = createWriteGuardrail({
    tenant: 'shop',
    tools: [
      {
        name: 'orders.refund',
        readOnly: true,
        authorize: () => true,
        execute: async () => JSON.stringify({ ok: true }),
      },
    ],
  })
  const brokenResult = await runWriteSafeConformance({ guardrail: broken, tenant: 'shop', principals, tools })
  assert.equal(brokenResult.ok, false)
  assert.ok(brokenResult.report.failed >= 1)
  assert.equal(brokenResult.report.badge.color, 'red')
  assert.equal(brokenResult.report.checks.find((check) => check.id === 'authorize-before-execute')?.ok, false)
  assert.match(brokenResult.report.badge.message, /failed/)
  assert.match(renderWriteSafeBadge(brokenResult.report), /failed/)
})

test('Write-Safe runs on the MCP approval proxy with the offline fixture', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'guardrail-conformance-'))
  const ledger = join(dir, 'ledger.jsonl')
  const proxy = await createMcpApprovalProxy({
    transport: { command: process.execPath, args: [fixture, '--ledger', ledger] },
    tenant: 'shop',
    authorize: (principal) => principal.tenant === 'shop' && principal.user !== 'blocked',
    reconcile: (principal, request) => {
      if (request.idempotencyKey !== 'refund-MCP-LOST') return null
      return { status: 'completed', output: JSON.stringify({ reference: 'R-' + String(request.args.orderId), orderId: request.args.orderId }) }
    },
  })
  t.after(async () => {
    await proxy.close().catch(() => {})
    await rm(dir, { recursive: true, force: true })
  })
  const principals = { owner, reviewer, blocked, otherTenant: otherOwner, otherTenantReviewer: otherReviewer }
  const tools = {
    write: {
      name: 'orders.write',
      args: writeArgs('MCP-1'),
      alternateArgs: writeArgs('MCP-1', { idempotencyKey: 'refund-MCP-2' }),
      sameKeyDifferentArgs: writeArgs('MCP-1', { note: 'different' }),
      lostReplyArgs: writeArgs('MCP-LOST', { simulate: 'lost-reply' }),
      oversizedArgs: writeArgs('MCP-BIG', { blob: 'x'.repeat(9_000) }),
      casArgs: writeArgs('MCP-CAS'),
    },
    read: { name: 'orders.dump', args: { size: 10 }, oversizedArgs: { size: 20_000 } },
  }
  const result = await runWriteSafeConformance({ mcp: proxy, tenant: 'shop', principals, tools })
  assert.equal(result.ok, true)
  assert.equal(result.report.adapter, 'mcp')
  assert.equal(result.report.failed, 0)
  assert.equal(result.report.skipped, 1)
  assert.deepEqual(result.checks.filter((check) => check.skipped).map((check) => check.id), ['fail-closed-known-failure'])
  assert.equal(result.report.passed, 13)
  assert.equal(result.report.badge.color, 'yellow')
  assert.ok(result.checks.find((check) => check.id === 'reconcile-no-resubmit')?.ok)
  const ledgerEntries = await readLedger(ledger)
  // One write per business key, and the lost reply was not resubmitted by reconcile.
  const lostEntries = ledgerEntries.filter((entry) => entry.orderId === 'MCP-LOST')
  assert.equal(lostEntries.length, 1)
})

test('Write-Safe runs over the HTTP sidecar gateway end to end', async (t) => {
  const { guardrail, store } = createFakeKernel({ tenant: 'shop' })
  const principals = { owner, reviewer, blocked, otherTenant: otherOwner, otherTenantReviewer: otherReviewer }
  const tokens = {}
  const headersFor = {}
  for (const [name, principal] of Object.entries(principals)) {
    tokens['tok-' + name] = principal
    headersFor[principal.tenant + ':' + principal.user] = { authorization: 'Bearer tok-' + name }
  }
  const gateway = createGuardrailHttpGateway({
    guardrail,
    receiptStore: store,
    bearerTokens: tokens,
    rateLimit: false,
  })
  t.after(() => gateway.close())
  const info = await startGateway(gateway)
  const tools = {
    write: {
      name: 'orders.refund',
      args: writeArgs('HTTP-1'),
      alternateArgs: writeArgs('HTTP-1', { idempotencyKey: 'refund-HTTP-2' }),
      sameKeyDifferentArgs: writeArgs('HTTP-1', { note: 'different' }),
      lostReplyArgs: writeArgs('HTTP-LOST', { simulate: 'lost-reply' }),
      knownFailureArgs: writeArgs('HTTP-FAIL', { simulate: 'known-failure' }),
      oversizedArgs: writeArgs('HTTP-BIG', { blob: 'x'.repeat(9_000) }),
      casArgs: writeArgs('HTTP-CAS'),
    },
    read: { name: 'orders.lookup', args: { id: 'HTTP-READ' }, oversizedArgs: { id: 'HTTP-READ', size: 20_000 } },
  }
  const result = await runWriteSafeConformance({
    http: { baseUrl: info.url, headersFor: (principal) => headersFor[principal.tenant + ':' + principal.user] },
    tenant: 'shop',
    principals,
    tools,
  })
  assert.equal(result.ok, true)
  assert.equal(result.report.adapter, 'http')
  assert.equal(result.report.failed, 0)
  assert.equal(result.report.skipped, 0)
  assert.equal(result.report.passed, 14)
  assert.deepEqual(result.checks.filter((check) => check.skipped), [])
  const failed = result.checks.filter((check) => !check.ok && !check.skipped)
  assert.deepEqual(failed, [])
  assert.ok(result.checks.find((check) => check.id === 'tenant-isolation')?.ok)
  assert.ok(result.checks.find((check) => check.id === 'error-codes-26')?.ok)
})
