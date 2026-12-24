import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { AppError } from '@yuhangwu97/dsh-app-sdk'
import {
  assertConnectorContract,
  businessTools,
  createConnectorSandbox,
  createGraphQLTools,
  createInboundWebhook,
  createOAuthTokenProvider,
  createPaginator,
  defineConnector,
  idempotencyKey,
  paginate,
  runConnectorContractTests,
} from '@yuhangwu97/dsh-app-sdk/connectors'

const owner = { tenant: 'demo', user: 'employee' }
const manager = { tenant: 'demo', user: 'manager' }

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function sign(secret, timestamp, raw) {
  return 'sha256=' + createHmac('sha256', secret).update(String(timestamp) + '.').update(raw).digest('hex')
}

// ---------------------------------------------------------------------------
// GraphQL -> tools
// ---------------------------------------------------------------------------

const ref = (name) => ({ kind: 'SCALAR', name })
const nonNull = (ofType) => ({ kind: 'NON_NULL', ofType })
const list = (ofType) => ({ kind: 'LIST', ofType })
const inputRef = (name) => ({ kind: 'INPUT_OBJECT', name })
const objectRef = (name) => ({ kind: 'OBJECT', name })

const graphqlSchema = {
  queryType: { name: 'Query' },
  mutationType: { name: 'Mutation' },
  types: [
    {
      kind: 'OBJECT', name: 'Query',
      fields: [
        { name: 'order', description: 'Read an order', args: [{ name: 'id', type: nonNull(ref('ID')) }], type: objectRef('Order') },
        { name: 'orders', description: 'List orders', args: [{ name: 'status', type: ref('OrderStatus') }], type: list(objectRef('Order')) },
        { name: 'search', description: 'Search orders', args: [{ name: 'filter', type: inputRef('OrderFilter') }], type: list(objectRef('Order')) },
      ],
    },
    {
      kind: 'OBJECT', name: 'Mutation',
      fields: [
        { name: 'createOrder', description: 'Create an order', args: [{ name: 'input', type: nonNull(inputRef('CreateOrderInput')) }], type: objectRef('Order') },
      ],
    },
    {
      kind: 'OBJECT', name: 'Order',
      fields: [
        { name: 'id', type: nonNull(ref('ID')) },
        { name: 'status', type: ref('String') },
        { name: 'amount', type: ref('Float') },
        { name: 'customer', type: objectRef('Customer') },
      ],
    },
    { kind: 'OBJECT', name: 'Customer', fields: [{ name: 'name', type: ref('String') }] },
    {
      kind: 'INPUT_OBJECT', name: 'CreateOrderInput',
      inputFields: [
        { name: 'orderId', type: nonNull(ref('ID')) },
        { name: 'amount', type: nonNull(ref('Float')) },
        { name: 'note', type: ref('String') },
      ],
    },
    {
      kind: 'INPUT_OBJECT', name: 'OrderFilter',
      inputFields: [
        { name: 'status', type: ref('OrderStatus') },
        { name: 'limit', type: ref('Int') },
      ],
    },
    { kind: 'ENUM', name: 'OrderStatus', enumValues: [{ name: 'OPEN' }, { name: 'SHIPPED' }] },
    { kind: 'SCALAR', name: 'ID' }, { kind: 'SCALAR', name: 'String' }, { kind: 'SCALAR', name: 'Float' }, { kind: 'SCALAR', name: 'Int' },
  ],
}

function graphqlFetch(calls) {
  return async (url, init = {}) => {
    const body = JSON.parse(String(init.body))
    calls.push({ url, headers: new Headers(init.headers ?? {}), body, init })
    if (body.query.includes('__schema')) return json({ data: { __schema: graphqlSchema } })
    if (body.query.startsWith('mutation')) return json({ data: { createOrder: { id: 'C-' + body.variables.input.orderId, status: 'CREATED', amount: body.variables.input.amount } } })
    if (body.query.includes('orders')) return json({ data: { orders: [{ id: 'O-1', status: 'OPEN', amount: 1 }, { id: 'O-2', status: 'SHIPPED', amount: 2 }] } })
    if (body.query.includes('search')) return json({ data: { search: [{ id: 'O-3', status: 'OPEN', amount: 3 }] } })
    if (body.query.includes('order')) return json({ data: { order: { id: body.variables.id, status: 'SHIPPED', amount: 12.5 } } })
    return json({ errors: [{ message: 'boom' }] })
  }
}

test('GraphQL introspection maps query/mutation fields to SDK tools with readOnly and approval flags', async () => {
  const calls = []
  const tools = await createGraphQLTools({
    endpoint: 'http://127.0.0.1:8080/graphql',
    tenant: 'demo',
    token: () => 'gql-secret-token',
    fetch: graphqlFetch(calls),
    authorize: (who, field) => who.tenant === 'demo' && field !== 'orders',
    reviewer: (_who, field) => field === 'createOrder',
  })
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['createOrder', 'order', 'orders', 'search'])
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))
  assert.equal(byName.order.readOnly, true)
  assert.equal(byName.order.requiresApproval, undefined)
  assert.deepEqual(byName.order.graphql, { operation: 'query', field: 'order' })
  assert.equal(byName.createOrder.readOnly, false)
  assert.equal(byName.createOrder.requiresApproval, true)
  assert.deepEqual(byName.createOrder.graphql, { operation: 'mutation', field: 'createOrder' })
  // Introspection used the injected fetch + bearer token; no secrets in tools/descriptors.
  assert.equal(calls[0].url, 'http://127.0.0.1:8080/graphql')
  assert.equal(calls[0].headers.get('authorization'), 'Bearer gql-secret-token')
  assert.equal(calls[0].body.query.includes('__schema'), true)
  assert.equal(JSON.stringify(tools.map((tool) => ({ name: tool.name, description: tool.description }))).includes('gql-secret-token'), false)

  // Query execution: variables, authorization, output, selection of scalar fields only.
  const context = { principal: owner, signal: new AbortController().signal }
  const result = JSON.parse(await byName.order.invoke({ id: 'A1' }, context))
  assert.deepEqual(result, { id: 'A1', status: 'SHIPPED', amount: 12.5 })
  const call = calls.at(-1)
  assert.equal(call.body.variables.id, 'A1')
  assert.match(call.body.query, /^query \(\$id: ID!\) \{ order \(id: \$id\) \{ id status amount \} \}$/)
  // Enum + nested input object + list return mapping.
  const searched = JSON.parse(await byName.search.invoke({ filter: { status: 'SHIPPED', limit: 5 } }, context))
  assert.deepEqual(searched, [{ id: 'O-3', status: 'OPEN', amount: 3 }])
  assert.match(calls.at(-1).body.query, /search \(filter: \$filter\)/)
  assert.deepEqual(calls.at(-1).body.variables, { filter: { status: 'SHIPPED', limit: 5 } })
  // Authorization deny and invalid arguments fail closed without fetching.
  const before = calls.length
  await assert.rejects(byName.orders.invoke({ status: 'OPEN' }, context), (error) => error.code === 'DENIED')
  await assert.rejects(byName.order.invoke({ id: 42 }, context), (error) => error.code === 'INVALID_INPUT')
  await assert.rejects(byName.order.invoke({ id: 'A1', extra: true }, context), (error) => error.code === 'INVALID_INPUT')
  assert.equal(calls.length, before)
})

test('GraphQL mutations require host approval; missing reviewer, remote endpoint, header injection and errors fail closed', async () => {
  const calls = []
  const options = {
    endpoint: 'http://127.0.0.1:8080/graphql', tenant: 'demo',
    fetch: graphqlFetch(calls), authorize: () => true,
  }
  // Any exposed mutation requires a reviewer: no automatic approval/direct write.
  await assert.rejects(createGraphQLTools(options), (error) => error.code === 'INVALID_INPUT')
  const tools = await createGraphQLTools({ ...options, reviewer: () => true })
  const mutation = tools.find((tool) => tool.name === 'createOrder')
  assert.equal(mutation.requiresApproval, true)
  const before = calls.length
  await assert.rejects(
    mutation.invoke({ input: { orderId: 'O1', amount: 5 } }, { principal: owner, signal: new AbortController().signal }),
    (error) => error.code === 'NOT_CONFIGURED' && error.detail === 'approval',
  )
  assert.equal(calls.length, before, 'approval-gated mutation must not execute directly')

  // Remote endpoint is blocked unless allowRemote; unsafe headers/URLs rejected; include filters tools.
  await assert.rejects(createGraphQLTools({ ...options, endpoint: 'https://gql.example.test/graphql', reviewer: () => true }), (error) => error.code === 'INVALID_INPUT')
  const remoteCalls = []
  const remote = await createGraphQLTools({
    ...options, endpoint: 'https://gql.example.test/graphql', allowRemote: true,
    headers: { 'x-api-key': 'header-secret' }, include: ['order'],
    fetch: graphqlFetch(remoteCalls), reviewer: () => true,
  })
  assert.deepEqual(remote.map((tool) => tool.name), ['order'])
  assert.equal(remoteCalls[0].headers.get('x-api-key'), 'header-secret')
  assert.equal(remoteCalls[0].headers.get('authorization'), null)
  await assert.rejects(createGraphQLTools({ ...options, headers: { 'x-bad\r\nInjected': 'v' }, reviewer: () => true }), (error) => error.code === 'INVALID_INPUT')
  await assert.rejects(createGraphQLTools({ ...options, headers: { Host: 'evil' }, reviewer: () => true }), (error) => error.code === 'INVALID_INPUT')
  await assert.rejects(createGraphQLTools({ ...options, endpoint: 'http://user:pass@127.0.0.1/graphql', reviewer: () => true }), (error) => error.code === 'INVALID_INPUT')

  // GraphQL errors and malformed responses map to fixed TOOL_FAILED/INVALID_OUTPUT without details.
  const failing = await createGraphQLTools({
    endpoint: 'http://127.0.0.1:8080/graphql', tenant: 'demo', authorize: () => true, reviewer: () => true,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body))
      if (body.query.includes('__schema')) return json({ data: { __schema: graphqlSchema } })
      return json({ errors: [{ message: 'private database error', extensions: { secret: 's3cr3t' } }] })
    },
  })
  await assert.rejects(failing.find((tool) => tool.name === 'order').invoke({ id: 'A1' }, { principal: owner, signal: new AbortController().signal }), (error) => {
    assert.ok(error instanceof AppError)
    assert.equal(error.code, 'TOOL_FAILED')
    assert.equal(JSON.stringify(error).includes('private database error'), false)
    assert.equal(JSON.stringify(error).includes('s3cr3t'), false)
    return true
  })
})

// ---------------------------------------------------------------------------
// Inbound webhooks
// ---------------------------------------------------------------------------

const WEBHOOK_SECRET = 'whsec_test_secret_0123456789'
const WEBHOOK_NOW = 1_800_000_000_000

function signedWebhookRequest(payload, options = {}) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const timestamp = options.timestamp ?? Math.floor((options.now ?? WEBHOOK_NOW) / 1000)
  const signature = options.signature ?? sign(options.secret ?? WEBHOOK_SECRET, timestamp, raw)
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-timestamp': String(timestamp),
      'x-webhook-signature': signature,
      ...(options.id !== undefined ? { 'x-webhook-id': options.id } : {}),
      ...(options.headers ?? {}),
    },
    body: raw,
    ...(options.url !== undefined && { url: options.url }),
  }
}

test('inbound webhook verifies HMAC/timestamp, dedupes events and maps handler errors without secrets', async () => {
  const events = []
  let failNext = false
  let secretCalls = 0
  const webhook = createInboundWebhook({
    secret: () => { secretCalls += 1; return WEBHOOK_SECRET },
    now: () => WEBHOOK_NOW,
    toleranceMs: 300_000,
    maxBodyBytes: 1024,
    onEvent: async (event) => {
      events.push(event)
      if (failNext) {
        failNext = false
        throw new AppError('TOOL_FAILED', 'private handler detail')
      }
    },
  })
  const payload = { id: 'evt-1', type: 'order.paid', orderId: 'A1', secret: 'payload-secret' }
  const ok = await webhook.handle(signedWebhookRequest(payload), undefined)
  assert.deepEqual(ok, { status: 200, body: { ok: true, duplicate: false } })
  assert.equal(events.length, 1)
  assert.equal(events[0].id, 'evt-1')
  assert.equal(events[0].type, 'order.paid')
  assert.deepEqual(events[0].payload, payload)
  assert.equal(events[0].tenant, 'local')
  assert.equal(events[0].receivedAt, new Date(WEBHOOK_NOW).toISOString())
  assert.equal(secretCalls, 1)

  // Duplicate event id: accepted, handler not called again.
  const duplicate = await webhook.handle(signedWebhookRequest(payload, { headers: { 'x-webhook-id': 'evt-1' } }))
  assert.deepEqual(duplicate, { status: 200, body: { ok: true, duplicate: true } })
  assert.equal(events.length, 1)

  // Invalid signature, stale/future timestamp, missing headers → 401 without echoing the secret.
  const badSignature = await webhook.handle(signedWebhookRequest({ ...payload, id: 'evt-bad' }, { signature: 'sha256=' + '0'.repeat(64) }))
  assert.equal(badSignature.status, 401)
  assert.equal(JSON.stringify(badSignature).includes(WEBHOOK_SECRET), false)
  const stale = await webhook.handle(signedWebhookRequest({ ...payload, id: 'evt-stale' }, { timestamp: Math.floor(WEBHOOK_NOW / 1000) - 301 }))
  assert.equal(stale.status, 401)
  const future = await webhook.handle(signedWebhookRequest({ ...payload, id: 'evt-future' }, { timestamp: Math.floor(WEBHOOK_NOW / 1000) + 301 }))
  assert.equal(future.status, 401)
  const missing = await webhook.handle({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'evt-missing' }) })
  assert.equal(missing.status, 401)

  // Strict input checks.
  assert.equal((await webhook.handle(signedWebhookRequest('{not json', { id: 'evt-json' }))).status, 400)
  assert.equal((await webhook.handle(signedWebhookRequest({ id: '' }))).status, 400)
  assert.equal((await webhook.handle({ ...signedWebhookRequest({ id: 'evt-ct' }), headers: { 'content-type': 'text/plain', 'x-webhook-timestamp': String(Math.floor(WEBHOOK_NOW / 1000)), 'x-webhook-signature': sign(WEBHOOK_SECRET, Math.floor(WEBHOOK_NOW / 1000), JSON.stringify({ id: 'evt-ct' })) } })).status, 415)
  const big = 'x'.repeat(2048)
  const bigResponse = await webhook.handle(signedWebhookRequest({ id: 'evt-big', data: big }))
  assert.equal(bigResponse.status, 413)
  assert.equal(bigResponse.body.error, 'BODY_TOO_LARGE')
  assert.equal((await webhook.handle({ ...signedWebhookRequest({ id: 'evt-method' }), method: 'GET' })).status, 405)
  assert.equal((await webhook.handle(signedWebhookRequest({ id: 'evt-path' }, { url: '/other' }))).status, 404)

  // Handler failure: 500 fixed code, no private detail, dedupe removed so a retry can run.
  failNext = true
  const failed = await webhook.handle(signedWebhookRequest({ ...payload, id: 'evt-fail' }))
  assert.deepEqual(failed, { status: 500, body: { error: 'TOOL_FAILED' } })
  assert.equal(JSON.stringify(failed).includes('private handler detail'), false)
  assert.equal(events.filter((event) => event.id === 'evt-fail').length, 1)
  const retried = await webhook.handle(signedWebhookRequest({ ...payload, id: 'evt-fail' }))
  assert.deepEqual(retried, { status: 200, body: { ok: true, duplicate: false } })
  assert.equal(events.filter((event) => event.id === 'evt-fail').length, 2)
  // A throw from the secret callback fails closed with 401 and no secret.
  const secretFail = createInboundWebhook({ secret: () => { throw new Error('vault unavailable') }, now: () => WEBHOOK_NOW, onEvent: () => {} })
  const secretFailed = await secretFail.handle(signedWebhookRequest({ id: 'evt-secret' }))
  assert.equal(secretFailed.status, 401)
  assert.equal(JSON.stringify(secretFailed).includes('vault unavailable'), false)
})

test('inbound webhook loopback HTTP handler verifies signed requests, rejects unsigned/bad and dedupes', async (t) => {
  const events = []
  const webhook = createInboundWebhook({
    path: '/hooks/orders',
    secret: WEBHOOK_SECRET,
    now: () => WEBHOOK_NOW,
    onEvent: (event) => { events.push(event.id) },
  })
  const live = await webhook.listen(0, '127.0.0.1')
  t.after(async () => { await live.close() })
  assert.equal(live.url.endsWith('/hooks/orders'), true)
  const raw = JSON.stringify({ id: 'http-1', type: 'order.paid', orderId: 'A1' })
  const timestamp = Math.floor(WEBHOOK_NOW / 1000)
  const send = (signature, body = raw) => fetch(live.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-timestamp': String(timestamp),
      'x-webhook-signature': signature,
    },
    body,
  })
  const signed = await send(sign(WEBHOOK_SECRET, timestamp, raw))
  assert.equal(signed.status, 200)
  assert.deepEqual(await signed.json(), { ok: true, duplicate: false })
  assert.deepEqual(events, ['http-1'])
  const duplicate = await send(sign(WEBHOOK_SECRET, timestamp, raw))
  assert.equal(duplicate.status, 200)
  assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true })
  assert.deepEqual(events, ['http-1'])
  const invalid = await send('sha256=' + '1'.repeat(64))
  assert.equal(invalid.status, 401)
  const unsigned = await fetch(live.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw })
  assert.equal(unsigned.status, 401)
  const wrongPath = await fetch(live.url.replace('/hooks/orders', '/hooks/other'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw })
  assert.equal(wrongPath.status, 404)
  assert.equal((await fetch(live.url, { method: 'GET' })).status, 405)
  assert.equal(events.length, 1)
})

// ---------------------------------------------------------------------------
// OAuth refresh provider
// ---------------------------------------------------------------------------

function oauthFetch(script, calls) {
  let index = 0
  return async (url, init = {}) => {
    const body = new URLSearchParams(String(init.body))
    calls.push({ url, headers: new Headers(init.headers ?? {}), body: Object.fromEntries(body) })
    const step = script[Math.min(index, script.length - 1)]
    index += 1
    if (typeof step === 'function') return step(url, init)
    return json(step.body, step.status ?? 200)
  }
}

test('OAuth provider refreshes before expiry, persists state, rotates tokens and never leaks tokens in errors', async () => {
  let clock = 1_000_000
  const calls = []
  const saved = []
  const announced = []
  const provider = await createOAuthTokenProvider({
    tokenEndpoint: 'https://oauth.example.test/token',
    allowRemote: true,
    clientId: 'client-1',
    clientSecret: 'client-secret-1',
    refreshToken: 'refresh-1',
    accessToken: 'old-access',
    expiresAt: 1_005_000, // within 60s skew → refresh on first use
    scope: 'orders.read',
    now: () => clock,
    skewMs: 60_000,
    fetch: oauthFetch([{ body: { access_token: 'access-2', refresh_token: 'refresh-2', token_type: 'Bearer', expires_in: 3600 } }], calls),
    store: { load: async () => null, save: async (state) => { saved.push(state) } },
    onToken: (state) => { announced.push(state.accessToken) },
  })
  const first = await provider.getToken()
  assert.equal(first.accessToken, 'access-2')
  assert.equal(first.refreshToken, 'refresh-2')
  assert.equal(first.tokenType, 'Bearer')
  assert.equal(first.expiresAt, 1_000_000 + 3600 * 1000)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://oauth.example.test/token')
  assert.equal(calls[0].headers.get('content-type'), 'application/x-www-form-urlencoded')
  assert.equal(calls[0].headers.get('authorization'), 'Basic ' + Buffer.from('client-1:client-secret-1').toString('base64'))
  assert.deepEqual(calls[0].body, { grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: 'client-1', scope: 'orders.read', client_secret: 'client-secret-1' })
  assert.equal(saved.length, 1)
  assert.equal(saved[0].accessToken, 'access-2')
  assert.deepEqual(announced, ['access-2'])

  // Cached while fresh; token() is HttpConnectorPolicy-compatible.
  clock += 1000
  assert.equal(await provider.token(owner), 'access-2')
  assert.equal((await provider.getToken()).accessToken, 'access-2')
  assert.equal(calls.length, 1)

  // Re-enter the skew window → refresh again using the rotated refresh token.
  clock = first.expiresAt - 30_000
  const refreshed = await provider.refresh()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.refresh_token, 'refresh-2')
  assert.equal(refreshed.accessToken, 'access-2')
  // invalidate() forces the next getToken to refresh; token values never appear in error messages.
  provider.invalidate()
  assert.equal(provider.state().accessToken, '')
  const failing = await createOAuthTokenProvider({
    tokenEndpoint: 'https://oauth.example.test/token', allowRemote: true, clientId: 'client-1', refreshToken: 'refresh-secret-xyz',
    accessToken: 'access-secret-xyz', expiresAt: 0, now: () => 1_000_000,
    fetch: async () => json({ error: 'invalid_grant', error_description: 'refresh-secret-xyz is bad' }, 400),
  })
  await assert.rejects(failing.getToken(), (error) => {
    assert.ok(error instanceof AppError)
    assert.equal(error.code, 'DENIED')
    assert.equal(JSON.stringify({ message: error.message, code: error.code, detail: error.detail }).includes('refresh-secret-xyz'), false)
    assert.equal(JSON.stringify({ message: error.message, code: error.code, detail: error.detail }).includes('access-secret-xyz'), false)
    return true
  })
})

test('OAuth refresh is single-flight, retries 401/invalid_grant once, and fails closed on expiry/abort/network', async () => {
  let clock = 1_000_000
  // Single-flight: three concurrent getToken calls → one token request.
  let release
  const gate = new Promise((resolvePromise) => { release = resolvePromise })
  const calls = []
  const single = await createOAuthTokenProvider({
    tokenEndpoint: 'https://oauth.example.test/token', allowRemote: true, clientId: 'client-1',
    refreshToken: 'refresh-1', accessToken: 'expired', expiresAt: 0, now: () => clock,
    fetch: async (url, init) => {
      calls.push({ url, body: Object.fromEntries(new URLSearchParams(String(init.body))) })
      await gate
      return json({ access_token: 'access-single', refresh_token: 'refresh-1', expires_in: 60 })
    },
  })
  const pending = Promise.all([single.getToken(), single.getToken(), single.token(owner), single.getToken()])
  await new Promise((resolvePromise) => setImmediate(resolvePromise))
  assert.equal(calls.length, 1, 'concurrent refreshes must single-flight')
  release()
  const results = await pending
  assert.equal(results[0].accessToken, 'access-single')
  assert.equal(results[2], 'access-single')
  assert.equal(calls.length, 1)

  // Retry on 401 then success (two token requests); token never leaks.
  const retryCalls = []
  const retrying = await createOAuthTokenProvider({
    tokenEndpoint: 'https://oauth.example.test/token', allowRemote: true, clientId: 'client-1',
    refreshToken: 'refresh-r', accessToken: '', expiresAt: 0, now: () => clock,
    maxRefreshAttempts: 2,
    fetch: oauthFetch([
      { status: 401, body: { error: 'invalid_token', error_description: 'refresh-r revoked?' } },
      { body: { access_token: 'access-retry', refresh_token: 'refresh-r2', expires_in: 120 } },
    ], retryCalls),
  })
  const retried = await retrying.getToken()
  assert.equal(retried.accessToken, 'access-retry')
  assert.equal(retryCalls.length, 2)
  assert.equal(JSON.stringify(retryCalls).includes('refresh-r'), true) // request body is expected to carry the refresh token
  // Retry exhaustion → DENIED, with no token in the error.
  const deniedCalls = []
  const denied = await createOAuthTokenProvider({
    tokenEndpoint: 'https://oauth.example.test/token', allowRemote: true, clientId: 'client-1',
    refreshToken: 'refresh-deny-secret', accessToken: '', expiresAt: 0, now: () => clock,
    maxRefreshAttempts: 2,
    fetch: oauthFetch([
      { status: 400, body: { error: 'invalid_grant' } },
      { status: 400, body: { error: 'invalid_grant' } },
    ], deniedCalls),
  })
  await assert.rejects(denied.getToken(), (error) => error.code === 'DENIED' && !JSON.stringify(error).includes('refresh-deny-secret'))
  assert.equal(deniedCalls.length, 2)

  // Expired refresh token fails before any fetch; network failure → TOOL_FAILED; aborted → ABORTED.
  let fetched = 0
  const expired = await createOAuthTokenProvider({
    tokenEndpoint: 'https://oauth.example.test/token', allowRemote: true, clientId: 'client-1',
    refreshToken: 'refresh-exp', refreshTokenExpiresAt: 1_000_000, accessToken: '', expiresAt: 0, now: () => clock,
    fetch: async () => { fetched += 1; return json({ access_token: 'never' }) },
  })
  await assert.rejects(expired.getToken(), (error) => error.code === 'DENIED')
  assert.equal(fetched, 0)
  const network = await createOAuthTokenProvider({
    tokenEndpoint: 'https://oauth.example.test/token', allowRemote: true, clientId: 'client-1',
    refreshToken: 'refresh-net', accessToken: '', expiresAt: 0, now: () => clock,
    fetch: async () => { throw new Error('network secret detail') },
  })
  await assert.rejects(network.getToken(), (error) => error.code === 'TOOL_FAILED' && !JSON.stringify(error).includes('network secret detail'))
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(retrying.getToken(aborted.signal), (error) => error.code === 'ABORTED')
  // Remote endpoints are blocked unless allowRemote is set; credential-shaped endpoints rejected.
  await assert.rejects(createOAuthTokenProvider({
    tokenEndpoint: 'https://oauth.example.test/token', clientId: 'client-1', refreshToken: 'r', accessToken: '', expiresAt: 0,
  }), (error) => error.code === 'INVALID_INPUT')
  await assert.rejects(createOAuthTokenProvider({
    tokenEndpoint: 'https://user:pass@oauth.example.test/token', allowRemote: true, clientId: 'client-1', refreshToken: 'r', accessToken: '', expiresAt: 0,
  }), (error) => error.code === 'INVALID_INPUT')
})

// ---------------------------------------------------------------------------
// Pagination and idempotency helpers
// ---------------------------------------------------------------------------

test('cursor pagination collects bounded pages, detects cursor loops and supports streaming next()/reset()', async () => {
  const cursors = []
  const pages = [
    { items: [{ id: 1 }, { id: 2 }], nextCursor: 'c2' },
    { items: [{ id: 3 }, { id: 4 }], nextCursor: 'c3' },
    { items: [{ id: 5 }], nextCursor: null },
  ]
  const fetchPage = async (request) => {
    cursors.push(request.cursor)
    if (request.cursor === undefined) return pages[0]
    if (request.cursor === 'c2') return pages[1]
    if (request.cursor === 'c3') return pages[2]
    return { items: [], nextCursor: null }
  }
  const all = await paginate({ fetch: fetchPage, mode: 'cursor' })
  assert.deepEqual(cursors, [undefined, 'c2', 'c3'])
  assert.deepEqual(all.items.map((item) => item.id), [1, 2, 3, 4, 5])
  assert.equal(all.pages, 3)
  assert.equal(all.truncated, false)

  const limited = await paginate({ fetch: fetchPage, mode: 'cursor', maxPages: 2 })
  assert.equal(limited.pages, 2)
  assert.equal(limited.truncated, true)
  assert.deepEqual(limited.items.map((item) => item.id), [1, 2, 3, 4])
  assert.equal(limited.nextCursor, 'c3')

  const maxItems = await paginate({ fetch: fetchPage, mode: 'cursor', maxItems: 3 })
  assert.deepEqual(maxItems.items.map((item) => item.id), [1, 2, 3])
  assert.equal(maxItems.pages, 2)
  assert.equal(maxItems.truncated, true)

  // Step-by-step paginator with reset.
  const step = createPaginator({ fetch: fetchPage, mode: 'cursor' })
  const first = await step.next()
  assert.deepEqual(first.items.map((item) => item.id), [1, 2])
  assert.equal(first.done, false)
  const second = await step.next()
  assert.equal(second.done, false)
  step.reset()
  assert.deepEqual((await step.next()).items.map((item) => item.id), [1, 2])
  assert.deepEqual((await step.collect()).items.map((item) => item.id), [1, 2, 3, 4, 5])

  // Cursor loop and malformed pages fail closed; fetch/abort errors map to fixed codes.
  await assert.rejects(paginate({ fetch: async () => ({ items: [1], nextCursor: 'same' }), mode: 'cursor', start: 'same' }), (error) => error.code === 'INVALID_OUTPUT')
  await assert.rejects(paginate({ fetch: async () => ({ items: [1], nextCursor: 'c1' }) }), (error) => error.code === 'INVALID_OUTPUT')
  await assert.rejects(paginate({ fetch: async () => ({ items: 'bad' }) }), (error) => error.code === 'INVALID_OUTPUT')
  await assert.rejects(paginate({ fetch: async () => { throw new Error('secret upstream detail') } }), (error) => error.code === 'TOOL_FAILED' && !JSON.stringify(error).includes('secret upstream detail'))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(paginate({ fetch: async () => ({ items: [] }), signal: controller.signal }), (error) => error.code === 'ABORTED')
  assert.throws(() => createPaginator({ fetch: async () => ({ items: [] }), maxPages: 0 }), (error) => error.code === 'INVALID_INPUT')
})

test('page/offset pagination follow nextPage/hasMore/total and idempotencyKey is deterministic', async () => {
  const pageCalls = []
  const pageResult = await paginate({
    mode: 'page',
    fetch: async (request) => {
      pageCalls.push(request.page)
      if (request.page === 1) return { items: ['a'], hasMore: true }
      if (request.page === 2) return { items: ['b'], nextPage: 4 }
      return { items: ['d'] }
    },
  })
  assert.deepEqual(pageCalls, [1, 2, 4])
  assert.deepEqual(pageResult.items, ['a', 'b', 'd'])
  assert.equal(pageResult.pages, 3)

  const offsetCalls = []
  const offsetResult = await paginate({
    mode: 'offset',
    fetch: async (request) => {
      offsetCalls.push(request.offset)
      if (request.offset === 0) return { items: ['a', 'b'], total: 5 }
      if (request.offset === 2) return { items: ['c', 'd'], total: 5 }
      return { items: ['e'], total: 5 }
    },
  })
  assert.deepEqual(offsetCalls, [0, 2, 4])
  assert.deepEqual(offsetResult.items, ['a', 'b', 'c', 'd', 'e'])
  const offsetExplicit = await paginate({
    mode: 'offset',
    fetch: async (request) => request.offset === 0 ? { items: ['a'], nextOffset: 10 } : { items: ['z'], hasMore: false },
  })
  assert.deepEqual(offsetExplicit.items, ['a', 'z'])
  await assert.rejects(paginate({ mode: 'page', fetch: async () => ({ items: ['a'], nextPage: 1 }) }), (error) => error.code === 'INVALID_OUTPUT')
  await assert.rejects(paginate({ mode: 'offset', fetch: async () => ({ items: ['a'], nextOffset: 0 }) }), (error) => error.code === 'INVALID_OUTPUT')

  const key1 = idempotencyKey('demo', 'requestLeave', 'leave-42')
  const key2 = idempotencyKey('demo', 'requestLeave', 'leave-42')
  assert.match(key1, /^[0-9a-f]{64}$/)
  assert.equal(key1, key2)
  assert.notEqual(key1, idempotencyKey('other', 'requestLeave', 'leave-42'))
  assert.notEqual(key1, idempotencyKey('demo', 'requestPurchase', 'leave-42'))
  assert.notEqual(key1, idempotencyKey('demo', 'requestLeave', 'leave-43'))
  assert.throws(() => idempotencyKey('', 'op', 'key'), (error) => error.code === 'INVALID_INPUT')
})

// ---------------------------------------------------------------------------
// Connector contract tests and sandbox
// ---------------------------------------------------------------------------

function validOperations(options = {}) {
  const calls = []
  const ops = {
    getEmployee: {
      authorize: (who, input) => who.tenant === 'demo' && typeof input.employeeId === 'string',
      async read(input) {
        calls.push({ operation: 'getEmployee', input })
        return { employeeId: input.employeeId, departmentId: 'D1', status: 'active' }
      },
    },
    requestLeave: {
      authorize: (who, input) => who.tenant === 'demo' && typeof input.leaveId === 'string',
      reviewer: (who) => who.tenant === 'demo' && who.user === 'manager',
      async execute(input, context) {
        calls.push({ operation: 'requestLeave', input, idempotencyKey: context.idempotencyKey })
        return { reference: 'L-' + input.leaveId }
      },
      async readReceipt() {
        return { status: 'completed', output: { reference: 'L-1' } }
      },
    },
    ...(options.extra ?? {}),
  }
  return { ops, calls }
}

test('connector contract validates read/write shape, approval flags, receipts and rejects malformed bindings', () => {
  const { ops } = validOperations()
  const report = runConnectorContractTests(ops)
  assert.equal(report.ok, true)
  assert.equal(report.checks.every((entry) => entry.ok), true)
  assert.ok(report.checks.some((entry) => entry.name === 'tool-bindings' && entry.ok))
  assert.ok(report.checks.some((entry) => entry.name === 'approval-flags' && entry.ok))
  assert.ok(report.checks.some((entry) => entry.name === 'write-receipts' && entry.ok))
  assert.equal(assertConnectorContract(ops).ok, true)

  // defineConnector output satisfies the same structural contract (no network calls).
  const defined = defineConnector({
    baseURL: 'http://127.0.0.1:8080',
    token: () => 'token-1',
    authorize: () => true,
    reviewer: () => true,
    operations: {
      requestPurchase: { path: '/procurement/requestPurchase', receiptPath: '/procurement/requestPurchase/receipts/{idempotencyKey}' },
    },
  })
  const definedReport = runConnectorContractTests(defined)
  assert.equal(definedReport.ok, true)
  assert.equal(definedReport.checks.every((entry) => entry.ok), true)

  // Unknown operation, missing/extra functions, wrong read/write shape and invalid approval metadata fail.
  const { ops: missingReviewer } = validOperations()
  delete missingReviewer.requestLeave.reviewer
  const r1 = runConnectorContractTests(missingReviewer)
  assert.equal(r1.ok, false)
  assert.equal(r1.checks.find((entry) => entry.name === 'operation-shape').ok, false)

  const r2 = runConnectorContractTests({ ...validOperations().ops, notAnOperation: { authorize: () => true, read: async () => ({}) } })
  assert.equal(r2.ok, false)
  assert.equal(r2.checks.find((entry) => entry.name === 'known-operations').ok, false)

  const r3 = runConnectorContractTests({ ...validOperations().ops, getEmployee: { authorize: () => true, read: async () => ({}), execute: async () => ({}) } })
  assert.equal(r3.ok, false)
  assert.equal(r3.checks.find((entry) => entry.name === 'operation-shape').ok, false)

  const { ops: extraKey } = validOperations()
  extraKey.requestLeave.extra = () => true
  assert.equal(runConnectorContractTests(extraKey).ok, false)
  assert.throws(() => assertConnectorContract(missingReviewer), (error) => error.code === 'INVALID_INPUT')
  assert.equal(runConnectorContractTests({}).ok, false)
  assert.equal(runConnectorContractTests({}).checks.find((entry) => entry.name === 'operations-non-empty').ok, false)
  // Non-enumerable approval metadata: valid passes; enumerable/invalid fails.
  const { ops: withMeta } = validOperations()
  const metadata = { required: true, idempotencyKey: (input) => input.leaveId }
  Object.defineProperty(withMeta, '__dshBusinessApproval', { value: metadata, enumerable: false })
  assert.equal(runConnectorContractTests(withMeta).ok, true)
  const { ops: badMeta } = validOperations()
  Object.defineProperty(badMeta, '__dshBusinessApproval', { value: { required: 'yes' }, enumerable: false })
  assert.equal(runConnectorContractTests(badMeta).ok, false)
  assert.equal(runConnectorContractTests(badMeta).checks.find((entry) => entry.name === 'approval-metadata').ok, false)
})

test('connector sandbox calls read/write/authorize/reviewer/receipt with deterministic host context and records calls', async () => {
  const { ops, calls } = validOperations()
  const sandbox = createConnectorSandbox(ops, { tenant: 'demo' })
  assert.equal(sandbox.tenant, 'demo')
  assert.deepEqual(sandbox.principal, { tenant: 'demo', user: 'sandbox' })
  assert.equal(await sandbox.authorize('getEmployee', { employeeId: 'E1' }), true)
  assert.equal(await sandbox.authorize('getEmployee', { employeeId: 'E1' }), true)
  const read = await sandbox.read('getEmployee', { employeeId: 'E1' })
  assert.deepEqual(read, { employeeId: 'E1', departmentId: 'D1', status: 'active' })
  assert.equal(await sandbox.reviewer('requestLeave', { leaveId: 'L1' }), false, 'sandbox user is not the configured manager')
  const written = await sandbox.execute('requestLeave', { leaveId: 'L1' })
  assert.deepEqual(written, { reference: 'L-L1' })
  const receipt = await sandbox.readReceipt('requestLeave')
  assert.deepEqual(receipt, { status: 'completed', output: { reference: 'L-1' } })
  assert.equal(calls[0].operation, 'getEmployee')
  assert.match(calls[1].idempotencyKey, /^[0-9a-f]{64}$/)
  assert.equal(sandbox.calls.filter((call) => call.kind === 'authorize').length, 2)
  assert.equal(sandbox.calls.filter((call) => call.kind === 'read').length, 1)
  assert.equal(sandbox.calls.filter((call) => call.kind === 'write').length, 1)
  assert.equal(sandbox.calls.filter((call) => call.kind === 'receipt').length, 1)
  // Reviewer configured as manager can approve via a manager principal sandbox.
  const managerSandbox = createConnectorSandbox(ops, { tenant: 'demo', principal: manager })
  assert.equal(await managerSandbox.reviewer('requestLeave', { leaveId: 'L1' }), true)
  // Invalid operations reject before any call; invalid sandbox options reject.
  assert.throws(() => createConnectorSandbox({ ...validOperations().ops, nope: { authorize: () => true, read: async () => ({}) } }), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => createConnectorSandbox(ops, { unknown: true }), (error) => error.code === 'INVALID_INPUT')
  await assert.rejects(sandbox.execute('getEmployee', { employeeId: 'E1' }), (error) => error.code === 'INVALID_INPUT')
  // businessTools wraps the same operations with approval on writes only.
  const tools = businessTools({ tenant: 'demo', operations: ops })
  assert.equal(tools.find((tool) => tool.name === 'requestLeave').requiresApproval, true)
  assert.equal(tools.find((tool) => tool.name === 'getEmployee').requiresApproval, undefined)
})
