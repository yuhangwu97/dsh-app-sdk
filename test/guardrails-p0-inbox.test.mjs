import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  GUARDRAIL_ERROR_CODES,
  GuardrailError,
  buildDingTalkPayload,
  buildEmailPayload,
  buildFeishuCard,
  buildSlackPayload,
  buildTeamsPayload,
  buildWeComPayload,
  createApprovalInbox,
  createFileInboxStore,
  createInboxChannel,
  createMemoryInboxStore,
} from '../guardrails/dist/index.js'
import { createMcpApprovalProxy } from '../guardrails/dist/mcp.js'

const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const reviewerA = { tenant: 'shop', user: 'a' }
const reviewerB = { tenant: 'shop', user: 'b' }
const director = { tenant: 'shop', user: 'dir', roles: ['director'] }
const otherOwner = { tenant: 'other', user: 'lin' }
const otherManager = { tenant: 'other', user: 'manager' }

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof GuardrailError, 'expected GuardrailError, got ' + String(error))
    assert.equal(error.code, code)
    return true
  })
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

function waitWithSignal(ms, signal) {
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(resolvePromise, ms)
    if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) }, { once: true })
  })
}

const defaultTools = [
  {
    name: 'orders.lookup', description: 'Read an order',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: true },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'orders.write', description: 'Write an order',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    annotations: { destructiveHint: true },
  },
]

/** Minimal offline Streamable-HTTP MCP fake: JSON-RPC over POST; GET SSE returns 405. */
function createFakeHttpMcp(options = {}) {
  const requests = []
  const tools = options.tools ?? defaultTools
  const onRequest = options.onRequest
  const onCall = options.onCall
  const fetchFn = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const headers = new Headers(init.headers ?? {})
    const body = init.body ? JSON.parse(String(init.body)) : null
    const record = { url, method: init.method ?? 'GET', headers, body, signal: init.signal }
    requests.push(record)
    if (onRequest) {
      const override = await onRequest(record, init)
      if (override) return override
    }
    if ((init.method ?? 'GET') === 'GET') return new Response('', { status: 405 })
    if (body?.method === 'initialize') {
      return jsonResponse({
        jsonrpc: '2.0', id: body.id,
        result: {
          protocolVersion: body.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-http-mcp', version: '1.0.0' },
        },
      }, 200, { 'mcp-session-id': 'sess-1' })
    }
    if (body?.method === 'notifications/initialized') return new Response(null, { status: 202, headers: { 'mcp-session-id': 'sess-1' } })
    if (body?.method === 'tools/list') return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { tools } }, 200, { 'mcp-session-id': 'sess-1' })
    if (body?.method === 'tools/call') {
      if (onCall) {
        const result = await onCall(record, init)
        if (result) return result
      }
      return jsonResponse({
        jsonrpc: '2.0', id: body.id,
        result: { content: [{ type: 'text', text: JSON.stringify({ tool: body.params.name, id: body.params.arguments?.id ?? body.params.arguments?.orderId ?? null }) }] },
      }, 200, { 'mcp-session-id': 'sess-1' })
    }
    return jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } })
  }
  return { fetch: fetchFn, requests }
}

async function startHttpProxy(t, options = {}) {
  const fake = createFakeHttpMcp(options.fake ?? {})
  const proxy = await createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: fake.fetch, ...(options.transport ?? {}) },
    tenant: 'shop',
    authorize: (principal) => ['lin', 'manager', 'a', 'b'].includes(principal.user),
    ...(options.proxy ?? {}),
  })
  t.after(async () => { await proxy.close().catch(() => {}) })
  return { proxy, fake, requests: fake.requests }
}

// ---------------------------------------------------------------------------
// Part A: MCP HTTP hardening
// ---------------------------------------------------------------------------

test('MCP HTTP transport validates URLs, blocks private/link-local/metadata SSRF and rejects header injection', async () => {
  const blocked = [
    'http://127.0.0.1:8080/mcp',
    'http://localhost:8080/mcp',
    'http://[::1]:8080/mcp',
    'http://10.0.0.1/mcp',
    'http://172.16.0.1/mcp',
    'http://192.168.1.1/mcp',
    'http://169.254.169.254/latest/meta-data',
    'http://metadata.google.internal/computeMetadata/v1',
    'http://0.0.0.0:8080/mcp',
    'http://[fd00::1]:8080/mcp',
    'http://[fe80::1]:8080/mcp',
  ]
  for (const url of blocked) {
    await rejectsWith(createMcpApprovalProxy({
      transport: { url, allowPrivate: false },
      authorize: () => true,
    }), 'INVALID_INPUT')
  }
  const bad = [
    { transport: { url: 'ftp://example.com/mcp' }, authorize: () => true },
    { transport: { url: 'http://user:pass@example.com/mcp' }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp#frag' }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', headers: { 'x-bad\r\nInjected': 'v' } }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', headers: { Host: 'evil' } }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', headers: { 'content-length': '1' } }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', headers: { 'mcp-session-id': 'x' } }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', oauth: { token: () => 't' }, headers: { authorization: 'Bearer x' } }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', redirect: 'manual' }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', timeoutMs: 5 }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', allowPrivate: 'yes' }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', headerProvider: 'x' }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', oauth: { token: 'x' } }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', fetch: 'x' }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp', extra: true }, authorize: () => true },
  ]
  for (const options of bad) await rejectsWith(createMcpApprovalProxy(options), 'INVALID_INPUT')

  // allowPrivate is an explicit opt-in; headers/OAuth/headerProvider are sent per request and never leaked.
  const fake = createFakeHttpMcp()
  const proxy = await createMcpApprovalProxy({
    transport: {
      url: 'http://127.0.0.1:8080/mcp',
      allowPrivate: true,
      headers: { 'x-tenant': 'shop' },
      headerProvider: () => ({ 'x-request-id': 'req-1' }),
      oauth: { token: () => 'secret-oauth-token' },
      fetch: fake.fetch,
    },
    tenant: 'shop',
    authorize: (principal) => ['lin', 'manager'].includes(principal.user),
  })
  try {
    const tools = await proxy.listTools()
    assert.deepEqual(tools.map((tool) => tool.name), ['orders.lookup', 'orders.write'])
    const read = await proxy.call(owner, 'orders.lookup', { id: 'A1' })
    assert.equal(read.status, 'completed')
    assert.ok(fake.requests.length >= 4)
    for (const request of fake.requests) {
      assert.equal(request.headers.get('authorization'), 'Bearer secret-oauth-token')
      assert.equal(request.headers.get('x-tenant'), 'shop')
      assert.equal(request.headers.get('x-request-id'), 'req-1')
    }
    const auditText = JSON.stringify(proxy.auditEvents())
    assert.equal(auditText.includes('secret-oauth-token'), false)
    assert.equal(auditText.includes('x-tenant'), false)
    assert.equal(auditText.includes('req-1'), false)
  } finally {
    await proxy.close()
  }
})

test('MCP HTTP redirects are rejected by default; follow revalidates targets, blocks private redirects and strips auth cross-origin', async () => {
  // Default 'error': a redirect fails closed without following.
  const blockedRedirect = createFakeHttpMcp({
    onRequest: (record) => record.body?.method === 'initialize' && record.url.endsWith('/mcp')
      ? new Response(null, { status: 307, headers: { location: 'http://127.0.0.1:9090/mcp' } })
      : null,
  })
  await rejectsWith(createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: blockedRedirect.fetch },
    authorize: () => true,
  }), 'DENIED')
  assert.equal(blockedRedirect.requests.length, 1)

  // Follow from public to private is revalidated and blocked.
  const privateRedirect = createFakeHttpMcp({
    onRequest: (record) => record.body?.method === 'initialize' && record.url.startsWith('http://93.184.216.34')
      ? new Response(null, { status: 307, headers: { location: 'http://127.0.0.1:9090/mcp' } })
      : null,
  })
  await rejectsWith(createMcpApprovalProxy({
    transport: { url: 'http://93.184.216.34:8080/mcp', redirect: 'follow', fetch: privateRedirect.fetch },
    authorize: () => true,
  }), 'DENIED')
  assert.equal(privateRedirect.requests.length, 1)

  // Cross-origin follow strips Authorization (and session id); the redirected endpoint receives no bearer token.
  let redirectOnce = true
  const crossOrigin = createFakeHttpMcp({
    onRequest: (record) => {
      if (record.body?.method === 'initialize' && record.url === 'http://127.0.0.1:8080/mcp' && redirectOnce) {
        redirectOnce = false
        return new Response(null, { status: 307, headers: { location: 'http://127.0.0.1:9090/mcp' } })
      }
      return null
    },
  })
  const proxy = await createMcpApprovalProxy({
    transport: {
      url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, redirect: 'follow',
      headers: { 'x-keep': 'yes', authorization: 'Bearer static-token' },
      fetch: crossOrigin.fetch,
    },
    authorize: () => true,
  })
  try {
    const initRequests = crossOrigin.requests.filter((request) => request.body?.method === 'initialize')
    assert.equal(initRequests.length, 2)
    assert.equal(initRequests[0].headers.get('authorization'), 'Bearer static-token')
    assert.equal(initRequests[1].url, 'http://127.0.0.1:9090/mcp')
    assert.equal(initRequests[1].headers.get('authorization'), null, 'cross-origin redirect must strip authorization')
    assert.equal(initRequests[1].headers.get('mcp-session-id'), null)
    assert.equal(initRequests[1].headers.get('x-keep'), 'yes')
  } finally {
    await proxy.close()
  }
})

test('MCP HTTP maps 401/403 to DENIED, 429 to TENANT_BUSY, other failures to fixed codes and timeouts to ABORTED', async () => {
  for (const status of [401, 403]) {
    const fake = createFakeHttpMcp({ onRequest: (record) => record.body?.method === 'initialize' ? new Response('denied', { status }) : null })
    await rejectsWith(createMcpApprovalProxy({ transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: fake.fetch }, authorize: () => true }), 'DENIED')
  }
  const limited = createFakeHttpMcp({ onRequest: (record) => record.body?.method === 'initialize' ? new Response('slow down', { status: 429 }) : null })
  await rejectsWith(createMcpApprovalProxy({ transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: limited.fetch }, authorize: () => true }), 'TENANT_BUSY')
  const serverError = createFakeHttpMcp({ onRequest: (record) => record.body?.method === 'initialize' ? new Response('boom', { status: 500 }) : null })
  await rejectsWith(createMcpApprovalProxy({ transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: serverError.fetch }, authorize: () => true }), 'NOT_CONFIGURED')

  // Tool-call 403/429/500 mapping.
  const call403 = createFakeHttpMcp({ onCall: (record) => record.body?.params?.name === 'orders.lookup' ? new Response('no', { status: 403 }) : null })
  const p403 = await createMcpApprovalProxy({ transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: call403.fetch }, authorize: () => true })
  await rejectsWith(p403.call(owner, 'orders.lookup', { id: 'A1' }), 'DENIED')
  await p403.close()
  const call429 = createFakeHttpMcp({ onCall: (record) => record.body?.params?.name === 'orders.lookup' ? new Response('busy', { status: 429 }) : null })
  const p429 = await createMcpApprovalProxy({ transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: call429.fetch }, authorize: () => true })
  await rejectsWith(p429.call(owner, 'orders.lookup', { id: 'A1' }), 'TENANT_BUSY')
  await p429.close()
  const call500 = createFakeHttpMcp({ onCall: (record) => record.body?.params?.name === 'orders.lookup' ? new Response('secret server error text', { status: 500 }) : null })
  const p500 = await createMcpApprovalProxy({ transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: call500.fetch }, authorize: () => true })
  await assert.rejects(p500.call(owner, 'orders.lookup', { id: 'A1' }), (error) => {
    assert.ok(error instanceof GuardrailError)
    assert.equal(error.code, 'TOOL_FAILED')
    assert.equal(error.message.includes('secret server error text'), false)
    return true
  })
  await p500.close()

  // Per-request timeout: a slow tool call aborts with ABORTED; no response text leaks.
  const slow = createFakeHttpMcp({
    onCall: async (record, init) => {
      if (record.body?.params?.name === 'orders.lookup') {
        await waitWithSignal(400, init.signal)
        return jsonResponse({ jsonrpc: '2.0', id: record.body.id, result: { content: [{ type: 'text', text: 'late' }] } })
      }
      return null
    },
  })
  const slowProxy = await createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: slow.fetch, timeoutMs: 100 },
    authorize: () => true,
  })
  await rejectsWith(slowProxy.call(owner, 'orders.lookup', { id: 'A1' }), 'ABORTED')
  await slowProxy.close()

  // OAuth token provider failure maps to NOT_CONFIGURED on connect without leaking provider details.
  await assert.rejects(createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: createFakeHttpMcp().fetch, oauth: { token: () => { throw new Error('token secret') } } },
    authorize: () => true,
  }), (error) => {
    assert.ok(error instanceof GuardrailError)
    assert.equal(error.code, 'NOT_CONFIGURED')
    assert.equal(error.message.includes('token secret'), false)
    return true
  })
})

test('MCP rate limiting is per-tenant/tool fixed-window + concurrency, fails TENANT_BUSY, releases in finally and audits denials', async (t) => {
  let clock = 0
  const audit = []
  const fake = createFakeHttpMcp()
  const proxy = await createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: fake.fetch },
    tenant: 'shop',
    authorize: () => true,
    audit: (event) => audit.push(event),
    rateLimit: { requestsPerMinute: 2, concurrency: 2, now: () => clock },
  })
  t.after(async () => { await proxy.close().catch(() => {}) })
  assert.equal((await proxy.call(owner, 'orders.lookup', { id: 'A1' })).status, 'completed')
  assert.equal((await proxy.call(owner, 'orders.lookup', { id: 'A2' })).status, 'completed')
  await rejectsWith(proxy.call(owner, 'orders.lookup', { id: 'A3' }), 'TENANT_BUSY')
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'TENANT_BUSY'))
  clock = 60_000
  assert.equal((await proxy.call(owner, 'orders.lookup', { id: 'A4' })).status, 'completed')

  // Concurrency: a second in-flight call for the same tenant/tool is rejected while the first is held.
  let release
  let started
  const startedPromise = new Promise((resolvePromise) => { started = resolvePromise })
  let hold = true
  const held = createFakeHttpMcp({
    onCall: async (record) => {
      if (record.body?.params?.name === 'orders.lookup' && hold) {
        hold = false
        started()
        await new Promise((resolvePromise) => { release = resolvePromise })
      }
      return null
    },
  })
  const concurrentProxy = await createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: held.fetch },
    tenant: 'shop',
    authorize: () => true,
    rateLimit: { requestsPerMinute: 10, concurrency: 1, now: () => 0 },
  })
  const first = concurrentProxy.call(owner, 'orders.lookup', { id: 'C1' })
  await startedPromise
  await rejectsWith(concurrentProxy.call(owner, 'orders.lookup', { id: 'C2' }), 'TENANT_BUSY')
  release()
  assert.equal((await first).status, 'completed')
  assert.equal((await concurrentProxy.call(owner, 'orders.lookup', { id: 'C3' })).status, 'completed')
  await concurrentProxy.close()

  // Per-tenant and per-tool isolation; maxTenants bounds the tracked tenant set.
  const multi = createFakeHttpMcp()
  const multiProxy = await createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: multi.fetch },
    authorize: () => true,
    rateLimit: { requestsPerMinute: 1, concurrency: 4, maxTenants: 2, now: () => 0 },
  })
  assert.equal((await multiProxy.call(owner, 'orders.lookup', { id: 'M1' })).status, 'completed')
  await rejectsWith(multiProxy.call(owner, 'orders.lookup', { id: 'M2' }), 'TENANT_BUSY')
  assert.equal((await multiProxy.call(owner, 'orders.write', { orderId: 'M3', idempotencyKey: 'refund-M3' })).status, 'pending_approval')
  assert.equal((await multiProxy.call(otherOwner, 'orders.lookup', { id: 'M4' })).status, 'completed')
  await rejectsWith(multiProxy.call(otherOwner, 'orders.lookup', { id: 'M5' }), 'TENANT_BUSY')
  await rejectsWith(multiProxy.call({ tenant: 'third', user: 'lin' }, 'orders.lookup', { id: 'M6' }), 'TENANT_BUSY')
  await multiProxy.close()
})

test('MCP onApproval hook is best-effort, receives the safe view, fires once per new request and integrates with the inbox', async (t) => {
  const seen = []
  const fake = createFakeHttpMcp()
  const proxy = await createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: fake.fetch },
    tenant: 'shop',
    authorize: () => true,
    onApproval: (view) => { seen.push(view) },
  })
  const args = { orderId: 'H1', idempotencyKey: 'refund-H1', token: 'secret-token' }
  const pending = await proxy.call(owner, 'orders.write', args)
  assert.equal(pending.status, 'pending_approval')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].requestId, pending.requestId)
  assert.match(seen[0].summary, /orders\.write/)
  assert.equal(JSON.stringify(seen[0]).includes('secret-token'), false)
  assert.equal(JSON.stringify(seen[0]).includes('"args"'), false)
  // A reused pending approval does not fire the hook again.
  const reuse = await proxy.call(owner, 'orders.write', args)
  assert.equal(reuse.reused, true)
  assert.equal(seen.length, 1)
  await proxy.close()

  // A throwing hook never fails approval.
  const throwing = await createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: createFakeHttpMcp().fetch },
    tenant: 'shop',
    authorize: () => true,
    onApproval: () => { throw new Error('hook failed') },
  })
  assert.equal((await throwing.call(owner, 'orders.write', { orderId: 'H2', idempotencyKey: 'refund-H2' })).status, 'pending_approval')
  await throwing.close()

  // Integration: MCP proxy → inbox.request(view).
  const inbox = await createApprovalInbox({ tenant: 'shop' })
  const wired = await createMcpApprovalProxy({
    transport: { url: 'http://127.0.0.1:8080/mcp', allowPrivate: true, fetch: createFakeHttpMcp().fetch },
    tenant: 'shop',
    authorize: () => true,
    // The host maps the safe ApprovalView to inbox reviewers/levels (MCP views carry no reviewer list).
    onApproval: (view) => inbox.request({ ...view, reviewers: ['manager'] }),
  })
  const wiredPending = await wired.call(owner, 'orders.write', { orderId: 'H3', idempotencyKey: 'refund-H3' })
  const inboxPending = await inbox.pending()
  assert.equal(inboxPending.length, 1)
  assert.equal(inboxPending[0].requestId, wiredPending.requestId)
  assert.equal(inboxPending[0].tool, 'orders.write')
  await wired.close()
  await inbox.close()
})

// ---------------------------------------------------------------------------
// Part B: approval inbox
// ---------------------------------------------------------------------------

test('inbox multi-level chain: SoD/owner cannot approve, distinct reviewers, reject, idempotent decisions and tenant isolation', async (t) => {
  let clock = 0
  const inbox = await createApprovalInbox({ tenant: 'shop', now: () => clock })
  t.after(async () => inbox.close())
  const request = await inbox.request({
    requestId: 'req-chain-1', tool: 'orders.refund', owner, summary: 'Refund order A1',
    levels: [
      { reviewers: ['a', 'b'], required: 2 },
      { reviewers: ['manager'], required: 1 },
    ],
  })
  assert.equal(request.status, 'pending')
  assert.equal(request.levelCount, 2)
  assert.equal(request.currentLevel, 1)

  // Owner cannot approve; owner may withdraw by rejecting.
  await rejectsWith(inbox.decide(owner, request.requestId, 'approve'), 'DENIED')
  // Ineligible user and cross-tenant reviewer cannot approve.
  await rejectsWith(inbox.decide({ tenant: 'shop', user: 'zoe' }, request.requestId, 'approve'), 'DENIED')
  await rejectsWith(inbox.decide(otherManager, request.requestId, 'approve'), 'DENIED')
  await rejectsWith(inbox.delegate(otherOwner, request.requestId, 'a'), 'DENIED')

  // First reviewer approves; a second approval from the same reviewer is idempotent; level 1 still needs one distinct reviewer.
  const first = await inbox.decide(reviewerA, request.requestId, 'approve', { comment: 'ok from a' })
  assert.equal(first.status, 'pending')
  assert.equal(first.currentLevel, 1)
  const again = await inbox.decide(reviewerA, request.requestId, 'approve')
  assert.equal(again.idempotent, true)
  assert.equal(again.approvals.length, 1)
  const second = await inbox.decide(reviewerB, request.requestId, 'approve')
  assert.equal(second.status, 'pending')
  assert.equal(second.currentLevel, 2)
  assert.equal(second.approvals.length, 2)
  // A reviewer who approved level 1 cannot approve level 2 (distinct reviewer rule).
  await rejectsWith(inbox.decide(reviewerA, request.requestId, 'approve'), 'DENIED')
  // Manager completes level 2 → approved; replay is idempotent; conflicting reject is rejected.
  const approved = await inbox.decide(manager, request.requestId, 'approve')
  assert.equal(approved.status, 'approved')
  assert.equal(approved.decision.decision, 'approve')
  assert.equal(approved.decision.by.user, 'manager')
  assert.equal((await inbox.decide(manager, request.requestId, 'approve')).idempotent, true)
  await rejectsWith(inbox.decide(manager, request.requestId, 'reject'), 'INVALID_INPUT')
  assert.equal((await inbox.pending()).length, 0)

  // Reject at any level rejects the request; replay idempotent; no further approvals.
  const rejectable = await inbox.request({
    requestId: 'req-chain-2', tool: 'orders.refund', owner,
    levels: [{ reviewers: ['a', 'b'], required: 2 }, { reviewers: ['manager'], required: 1 }],
  })
  await inbox.decide(reviewerA, rejectable.requestId, 'approve')
  const rejected = await inbox.decide(reviewerB, rejectable.requestId, 'reject', { comment: 'amount mismatch' })
  assert.equal(rejected.status, 'rejected')
  assert.equal(rejected.decision.decision, 'reject')
  assert.equal((await inbox.decide(reviewerB, rejectable.requestId, 'reject')).idempotent, true)
  await rejectsWith(inbox.decide(manager, rejectable.requestId, 'approve'), 'INVALID_INPUT')

  // Owner rejection (withdraw) is allowed and terminal.
  const withdraw = await inbox.request({ requestId: 'req-chain-3', tool: 'orders.refund', owner, reviewers: ['a'] })
  const withdrawn = await inbox.decide(owner, withdraw.requestId, 'reject', { comment: 'no longer needed' })
  assert.equal(withdrawn.status, 'rejected')
  assert.equal(withdrawn.decision.by.user, owner.user)

  // Tenant isolation: another tenant cannot get or see the shop request.
  assert.throws(() => inbox.get(request.requestId, otherManager), (error) => error instanceof GuardrailError && error.code === 'DENIED')
  await rejectsWith(inbox.pending(otherManager), 'DENIED')
  // Comments are stored in the view but never in the audit event allowlist.
  const audit = inbox.auditEvents()
  const auditText = JSON.stringify(audit)
  assert.equal(auditText.includes('ok from a'), false)
  assert.equal(auditText.includes('amount mismatch'), false)
  assert.equal(auditText.includes('no longer needed'), false)
  assert.equal(auditText.includes('Refund order A1'), false)
  assert.ok(audit.some((event) => event.type === 'decision' && event.decision === 'approve'))
  assert.ok(audit.some((event) => event.type === 'decision' && event.decision === 'reject'))
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'DENIED'))
})

test('inbox delegation: same tenant, no self/requester, no re-delegation, current-level only, no widening', async (t) => {
  const inbox = await createApprovalInbox({ tenant: 'shop', now: () => 0 })
  t.after(async () => inbox.close())
  const request = await inbox.request({
    requestId: 'req-deleg-1', tool: 'orders.refund', owner,
    levels: [{ reviewers: ['a'], required: 1 }, { reviewers: ['b'], required: 1 }],
  })
  // Owner, ineligible user, self-delegation, requester target and other-tenant target are denied.
  await rejectsWith(inbox.delegate(owner, request.requestId, 'd'), 'DENIED')
  await rejectsWith(inbox.delegate(manager, request.requestId, 'd'), 'DENIED')
  await rejectsWith(inbox.delegate(reviewerA, request.requestId, 'a'), 'DENIED')
  await rejectsWith(inbox.delegate(reviewerA, request.requestId, owner), 'DENIED')
  await rejectsWith(inbox.delegate(reviewerA, request.requestId, { tenant: 'other', user: 'd' }), 'DENIED')
  await rejectsWith(inbox.delegate(reviewerA, request.requestId, { user: 'd', tenant: 'shop', extra: 1 }), 'INVALID_INPUT')
  await rejectsWith(inbox.delegate(reviewerA, request.requestId, ''), 'INVALID_INPUT')

  // Original reviewer a delegates to d for level 1 only.
  const delegated = await inbox.delegate(reviewerA, request.requestId, 'd')
  assert.deepEqual(delegated.levels[0].delegated, ['d'])
  assert.equal(delegated.levels[1].delegated.length, 0)
  // A delegatee cannot re-delegate (no chain / no widening).
  await rejectsWith(inbox.delegate({ tenant: 'shop', user: 'd' }, request.requestId, 'e'), 'DENIED')
  // d can approve level 1; d cannot approve level 2 after the level advances.
  const approvedLevel1 = await inbox.decide({ tenant: 'shop', user: 'd' }, request.requestId, 'approve')
  assert.equal(approvedLevel1.currentLevel, 2)
  await rejectsWith(inbox.decide({ tenant: 'shop', user: 'd' }, request.requestId, 'approve'), 'DENIED')
  // Delegation does not carry to level 2; original reviewer b completes it.
  const done = await inbox.decide(reviewerB, request.requestId, 'approve')
  assert.equal(done.status, 'approved')
  // Duplicate delegation is idempotent; delegation after final state fails closed.
  const second = await inbox.request({ requestId: 'req-deleg-2', tool: 'orders.refund', owner, reviewers: ['a', 'b'], required: 2 })
  await inbox.delegate(reviewerA, second.requestId, 'd')
  const duplicate = await inbox.delegate(reviewerA, second.requestId, 'd')
  assert.equal(duplicate.idempotent, true)
  await inbox.decide(reviewerB, second.requestId, 'approve')
  await inbox.decide({ tenant: 'shop', user: 'd' }, second.requestId, 'approve')
  await rejectsWith(inbox.delegate(reviewerA, second.requestId, 'e'), 'INVALID_INPUT')
})

test('inbox reminders, escalation, tick and timeout are deterministic, idempotent and channel-notified', async (t) => {
  let clock = 0
  const sent = []
  const channel = createInboxChannel('slack', { send: (payload, context) => sent.push({ payload, context }) })
  const inbox = await createApprovalInbox({
    tenant: 'shop',
    now: () => clock,
    channels: [channel],
    reminderMs: 1000,
    escalation: { afterMs: 1500, to: ['esc'], role: 'director' },
    timeoutMs: 3000,
  })
  t.after(async () => inbox.close())
  const request = await inbox.request({
    requestId: 'req-time-1', tool: 'orders.refund', owner, summary: 'Refund order T1',
    reviewers: ['a', 'b'], required: 2,
  })
  assert.equal(sent.length, 1, 'request notification sent')
  assert.equal(sent[0].context.event, 'requested')
  assert.equal(sent[0].payload.blocks[0].type, 'header')
  assert.equal(JSON.stringify(sent[0].payload).includes('Refund order T1'), true)
  assert.equal(JSON.stringify(sent[0].payload).includes('"args"'), false)

  clock = 500
  assert.deepEqual(await inbox.tick(), { reminded: [], escalated: [], expired: [] })
  clock = 1000
  assert.deepEqual(await inbox.tick(), { reminded: [request.requestId], escalated: [], expired: [] })
  assert.equal(sent.at(-1).context.event, 'reminder')
  assert.equal(sent.filter((item) => item.context.event === 'reminder').length, 1)
  // Repeated tick at the same time does not duplicate the reminder.
  clock = 1000
  assert.deepEqual(await inbox.tick(), { reminded: [], escalated: [], expired: [] })

  clock = 1500
  const escalated = await inbox.tick()
  assert.ok(escalated.escalated.includes(request.requestId))
  assert.equal(sent.at(-1).context.event, 'escalated')
  const afterEscalate = inbox.get(request.requestId)
  assert.equal(afterEscalate.escalated, true)
  assert.ok(afterEscalate.levels[0].reviewers.includes('esc'))
  assert.ok(afterEscalate.levels[0].roles.includes('director'))
  // Escalation is once per level; repeated tick does not add duplicate targets or notifications.
  clock = 1500
  assert.deepEqual((await inbox.tick()).escalated, [])
  const escalatedCount = sent.filter((item) => item.context.event === 'escalated').length
  assert.equal(escalatedCount, 1)

  clock = 2000
  assert.ok((await inbox.tick()).reminded.includes(request.requestId))
  assert.equal(sent.filter((item) => item.context.event === 'reminder').length, 2)

  // Manual remind / escalate are idempotent-ish and manual expire ends the request; tick then expires it once.
  const manual = await inbox.request({
    requestId: 'req-time-2', tool: 'orders.refund', owner, reviewers: ['a'], reminderMs: 5000,
  })
  const beforeRemind = sent.length
  await inbox.remind(manual.requestId)
  assert.equal(sent.length, beforeRemind + 1)
  assert.equal(sent.at(-1).context.event, 'reminder')
  const beforeManualEscalate = sent.length
  await inbox.escalate(manual.requestId, { to: ['esc2'] })
  assert.equal(sent.length, beforeManualEscalate + 1)
  assert.equal(sent.at(-1).context.event, 'escalated')
  const expired = await inbox.expire(manual.requestId)
  assert.equal(expired.status, 'expired')
  await rejectsWith(inbox.decide(reviewerA, manual.requestId, 'approve'), 'INVALID_INPUT')
  assert.equal((await inbox.tick()).expired.includes(manual.requestId), false)
  assert.equal((await inbox.pending()).some((item) => item.requestId === manual.requestId), false)

  // Timeout via tick: request expires and can no longer be approved.
  clock = 3000
  assert.ok((await inbox.tick()).expired.includes(request.requestId))
  assert.equal(inbox.get(request.requestId).status, 'expired')
  await rejectsWith(inbox.decide({ tenant: 'shop', user: 'esc' }, request.requestId, 'approve'), 'INVALID_INPUT')
  assert.equal((await inbox.tick()).expired.includes(request.requestId), false)
  // Audit has no summary/comment/args/secrets; bounded.
  const audit = inbox.auditEvents()
  const text = JSON.stringify(audit)
  assert.equal(text.includes('Refund order T1'), false)
  assert.equal(text.includes('Refund order T2'), false)
  assert.equal(text.includes('"comment"'), false)
  assert.ok(audit.some((event) => event.type === 'reminder'))
  assert.ok(audit.some((event) => event.type === 'escalate'))
  assert.ok(audit.some((event) => event.type === 'expire'))
  assert.ok(audit.some((event) => event.type === 'channel' && event.status === 'sent'))
})

test('inbox channels: structural payloads for Feishu/DingTalk/WeCom/Slack/Teams/Email and fake-fetch webhook delivery', async (t) => {
  const payload = {
    event: 'requested', requestId: 'req-ch-1', tool: 'orders.refund', tenant: 'shop',
    summary: 'Refund order C1', level: 1, levelCount: 2,
    expiresAt: '2026-12-24T00:00:00.000Z', createdAt: '2026-12-24T00:00:00.000Z', status: 'pending',
  }
  assert.equal(buildFeishuCard(payload).msg_type, 'interactive')
  assert.equal(buildFeishuCard(payload).card.header.title.content.includes('orders.refund'), true)
  assert.equal(buildDingTalkPayload(payload).msgtype, 'actionCard')
  assert.equal(buildWeComPayload(payload).msgtype, 'markdown')
  assert.equal(Array.isArray(buildSlackPayload(payload).blocks), true)
  assert.equal(buildTeamsPayload(payload).attachments[0].contentType, 'application/vnd.microsoft.card.adaptive')
  assert.equal(buildEmailPayload(payload).subject.includes('orders.refund'), true)
  for (const built of [buildFeishuCard(payload), buildDingTalkPayload(payload), buildWeComPayload(payload), buildSlackPayload(payload), buildTeamsPayload(payload), buildEmailPayload(payload)]) {
    const text = JSON.stringify(built)
    assert.equal(text.includes('Refund order C1'), true)
    assert.equal(text.includes('"args"'), false)
    assert.equal(text.includes('secret-token'), false)
  }
  await rejectsWith(Promise.resolve().then(() => createInboxChannel('unknown', { send: () => {} })), 'INVALID_INPUT')
  await rejectsWith(Promise.resolve().then(() => createInboxChannel('email', {})), 'INVALID_INPUT')

  const captured = []
  const channels = ['feishu', 'dingtalk', 'wecom', 'slack', 'teams', 'email'].map((kind) =>
    createInboxChannel(kind, { send: (built, context) => captured.push({ kind, built, context }) }),
  )
  const inbox = await createApprovalInbox({ tenant: 'shop', channels })
  const request = await inbox.request({ requestId: 'req-ch-2', tool: 'orders.refund', owner, summary: 'Refund order C2', reviewers: ['a'] })
  assert.equal(captured.length, 6)
  assert.deepEqual(captured.map((item) => item.context.event), Array(6).fill('requested'))
  for (const item of captured) {
    const text = JSON.stringify(item.built)
    assert.equal(text.includes('req-ch-2'), true)
    assert.equal(text.includes('orders.refund'), true)
    assert.equal(text.includes('Refund order C2'), true)
    assert.equal(text.includes('"args"'), false)
  }
  await inbox.close()

  // Webhook channel via fake fetch; headers sent; failure is best-effort and audited without secrets/URL.
  const webhookRequests = []
  const fakeFetch = async (url, init = {}) => {
    webhookRequests.push({ url, headers: new Headers(init.headers ?? {}), body: JSON.parse(String(init.body)) })
    if (String(url).includes('fail')) return new Response('nope', { status: 500 })
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const webhookInbox = await createApprovalInbox({
    tenant: 'shop',
    fetch: fakeFetch,
    webhook: { slack: 'https://hooks.slack.test/services/secret-webhook-id' },
  })
  await webhookInbox.request({ requestId: 'req-ch-3', tool: 'orders.refund', owner, summary: 'Refund order C3', reviewers: ['a'] })
  assert.equal(webhookRequests.length, 1)
  assert.equal(webhookRequests[0].url, 'https://hooks.slack.test/services/secret-webhook-id')
  assert.equal(webhookRequests[0].headers.get('content-type'), 'application/json')
  assert.equal(Array.isArray(webhookRequests[0].body.blocks), true)
  const audit = webhookInbox.auditEvents()
  const auditText = JSON.stringify(audit)
  assert.equal(auditText.includes('secret-webhook-id'), false)
  assert.equal(auditText.includes('Refund order C3'), false)
  assert.ok(audit.some((event) => event.type === 'channel' && event.status === 'sent'))
  await webhookInbox.request({ requestId: 'req-ch-4', tool: 'orders.refund', owner, summary: 'Refund order C4', reviewers: ['a'] })
  const failedInbox = await createApprovalInbox({
    tenant: 'shop',
    fetch: async () => new Response('nope', { status: 500 }),
    webhook: { teams: 'https://hooks.teams.test/fail' },
  })
  assert.equal((await failedInbox.request({ requestId: 'req-ch-5', tool: 'orders.refund', owner, summary: 'Refund order C5', reviewers: ['a'] })).status, 'pending')
  const failedAudit = failedInbox.auditEvents()
  assert.ok(failedAudit.some((event) => event.type === 'channel' && event.status === 'failed' && event.code === 'TOOL_FAILED'))
  assert.equal(JSON.stringify(failedAudit).includes('hooks.teams.test'), false)
  const custom = await createApprovalInbox({ tenant: 'shop', channels: [createInboxChannel('email', { send: () => { throw new GuardrailError('NOT_CONFIGURED') } })] })
  assert.equal((await custom.request({ requestId: 'req-ch-6', tool: 'orders.refund', owner, reviewers: ['a'] })).status, 'pending')
  assert.ok(custom.auditEvents().some((event) => event.type === 'channel' && event.status === 'failed' && event.code === 'NOT_CONFIGURED'))
  // Unknown channel selection and duplicate channel ids fail closed.
  const select = await createApprovalInbox({ tenant: 'shop', channels: [createInboxChannel('slack', { send: () => {} })] })
  await rejectsWith(select.request({ requestId: 'req-ch-7', tool: 'orders.refund', owner, reviewers: ['a'] }, { channel: 'missing' }), 'INVALID_INPUT')
  await rejectsWith(Promise.resolve().then(() => createApprovalInbox({ tenant: 'shop', channels: [createInboxChannel('slack', { send: () => {} }), createInboxChannel('slack', { send: () => {} })] })), 'INVALID_INPUT')
  await rejectsWith(Promise.resolve().then(() => createInboxChannel('slack', { webhookUrl: 'http://user:pass@hooks.slack.test/x' })), 'INVALID_INPUT')
})

test('inbox memory/file stores, persistence, request idempotency, bounds, audit allowlist and tenant isolation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'guardrail-inbox-'))
  t.after(async () => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'inbox.json')
  const store = createFileInboxStore(file)
  const first = await createApprovalInbox({ tenant: 'shop', store, now: () => 1000, maxApprovals: 2, maxAuditEvents: 5 })
  const request = await first.request({ requestId: 'req-store-1', tool: 'orders.refund', owner, summary: 'Refund order S1', reviewers: ['a', 'b'], required: 2 })
  // Duplicate requestId with same owner/tool is idempotent; conflicting owner is denied.
  const duplicate = await first.request({ requestId: 'req-store-1', tool: 'orders.refund', owner, summary: 'Refund order S1', reviewers: ['a', 'b'], required: 2 })
  assert.equal(duplicate.idempotent, true)
  await rejectsWith(first.request({ requestId: 'req-store-1', tool: 'orders.refund', owner: { tenant: 'shop', user: 'zoe' }, reviewers: ['a'] }), 'DENIED')

  await first.decide(reviewerA, request.requestId, 'approve', { comment: 'stored comment' })
  // Reopen from the file: pending approval and audit survive; file mode is 0600.
  const reopened = await createApprovalInbox({ tenant: 'shop', store: createFileInboxStore(file), now: () => 2000 })
  const restored = reopened.get(request.requestId)
  assert.equal(restored.status, 'pending')
  assert.equal(restored.approvals.length, 1)
  assert.equal(restored.approvals[0].comment, 'stored comment')
  assert.ok(reopened.auditEvents().some((event) => event.type === 'decision' && event.decision === 'approve'))
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  // The reopened inbox can continue the chain to approved; state persists again.
  const done = await reopened.decide(reviewerB, request.requestId, 'approve')
  assert.equal(done.status, 'approved')
  const again = await createApprovalInbox({ tenant: 'shop', store: createFileInboxStore(file) })
  assert.equal(again.get(request.requestId).status, 'approved')
  // Bounded approvals: maxApprovals 2 on the first inbox.
  await first.request({ requestId: 'req-store-2', tool: 'orders.refund', owner, reviewers: ['a'] })
  await rejectsWith(first.request({ requestId: 'req-store-3', tool: 'orders.refund', owner, reviewers: ['a'] }), 'TENANT_BUSY')
  // Audit allowlist and no summary/comment/args/secrets; comment only in the view.
  const audit = again.auditEvents()
  const allowed = new Set(['type', 'at', 'tenant', 'user', 'tool', 'requestId', 'level', 'decision', 'status', 'code', 'channel', 'event'])
  for (const event of audit) assert.deepEqual(Object.keys(event).filter((key) => !allowed.has(key)), [])
  const text = JSON.stringify(audit)
  assert.equal(text.includes('Refund order S1'), false)
  assert.equal(text.includes('stored comment'), false)
  assert.equal(text.includes('"args"'), false)
  assert.equal(text.includes('"summary"'), false)
  // Memory store roundtrip and corrupt-file failure.
  const mem = createMemoryInboxStore()
  const memInbox = await createApprovalInbox({ tenant: 'shop', store: mem })
  await memInbox.request({ requestId: 'req-store-4', tool: 'orders.refund', owner, reviewers: ['a'] })
  const memAgain = await createApprovalInbox({ tenant: 'shop', store: mem })
  assert.equal(memAgain.get('req-store-4').status, 'pending')
  await writeFile(file, '{"version":2,"requests":{},"audit":[]}\n')
  await rejectsWith(createApprovalInbox({ tenant: 'shop', store: createFileInboxStore(file) }), 'INVALID_OUTPUT')
  // maxAuditEvents bounds the in-memory audit log.
  const bounded = await createApprovalInbox({ tenant: 'shop', maxAuditEvents: 2 })
  await bounded.request({ requestId: 'req-store-5', tool: 'orders.refund', owner, reviewers: ['a'] })
  await bounded.remind('req-store-5')
  await bounded.remind('req-store-5')
  assert.ok(bounded.auditEvents().length <= 2)
  // Config validation fails closed.
  await rejectsWith(Promise.resolve().then(() => createApprovalInbox({ tenant: 'shop', maxApprovals: 0 })), 'INVALID_INPUT')
  await rejectsWith(Promise.resolve().then(() => createApprovalInbox({ tenant: 'shop', store: {} })), 'INVALID_INPUT')
  await rejectsWith(Promise.resolve().then(() => createApprovalInbox({ tenant: 'shop', unknown: true })), 'INVALID_INPUT')
  await rejectsWith(Promise.resolve().then(() => createApprovalInbox({ tenant: 'shop', escalation: {} })), 'INVALID_INPUT')
  // Error code contract remains 26 names (no 27th code).
  assert.equal(GUARDRAIL_ERROR_CODES.length, 26)
  assert.equal(GUARDRAIL_ERROR_CODES.includes('CAPABILITY_UNAVAILABLE'), false)
})
