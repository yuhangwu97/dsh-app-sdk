import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createHttpHandler, createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { createOtelTraceSink, createPrometheusCollector } from '../dist/governance/otel.js'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

async function listen(handler) {
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

function baseUrl(server, path) {
  return 'http://127.0.0.1:' + server.address().port + path
}

const dummyGateway = {
  async run() {
    return {
      text: 'ok',
      receipts: [],
      executedTools: [],
      modelCalls: 1,
      usage: null,
      runtimeStatus: 'completed',
    }
  },
  async search() {
    return []
  },
  async ask() {
    return { answer: 'ok', citations: [{ id: 'doc#1', revision: '1' }] }
  },
}

test('operational routes are disabled by default and X-Request-Id is always attached', async () => {
  await using server = await listen(createHttpHandler(dummyGateway))

  for (const route of ['/healthz', '/readyz', '/metrics']) {
    const res = await fetch(baseUrl(server, route))
    assert.equal(res.status, 404)
    assert.deepEqual(await res.json(), { error: { code: 'NOT_FOUND' } })
    assert.match(res.headers.get('x-request-id') ?? '', UUID_V4)
  }

  // Safe incoming X-Request-Id is echoed verbatim
  const echoed = await fetch(baseUrl(server, '/v1/search'), {
    method: 'POST',
    headers: {
      authorization: 'Bearer tok',
      'content-type': 'application/json',
      'x-request-id': 'req_trace-01:abc/2.0',
    },
    body: JSON.stringify({ query: 'returns' }),
  })
  assert.equal(echoed.status, 200)
  assert.equal(echoed.headers.get('x-request-id'), 'req_trace-01:abc/2.0')

  // Unsafe or oversized incoming X-Request-Id is replaced by a fresh UUIDv4
  for (const badId of ['bad id with spaces', '<script>alert(1)</script>', 'x'.repeat(129)]) {
    const res = await fetch(baseUrl(server, '/v1/search'), {
      method: 'POST',
      headers: {
        authorization: 'Bearer tok',
        'content-type': 'application/json',
        'x-request-id': badId,
      },
      body: JSON.stringify({ query: 'returns' }),
    })
    assert.equal(res.status, 200)
    const header = res.headers.get('x-request-id') ?? ''
    assert.notEqual(header, badId)
    assert.match(header, UUID_V4)
  }
})

test('healthz and readyz probes support sync/async checks, strict timeouts and zero error leakage', async () => {
  let liveState = true
  let readyState = true
  await using server = await listen(
    createHttpHandler(dummyGateway, {
      healthChecks: {
        live: () => liveState,
        ready: async () => readyState,
        timeoutMs: 50,
      },
    }),
  )

  const okLive = await fetch(baseUrl(server, '/healthz'), {
    headers: { 'x-request-id': 'probe-live-1' },
  })
  assert.equal(okLive.status, 200)
  assert.equal(okLive.headers.get('x-request-id'), 'probe-live-1')
  assert.match(okLive.headers.get('cache-control') ?? '', /no-store/)
  assert.deepEqual(await okLive.json(), { status: 'ok' })

  const okReady = await fetch(baseUrl(server, '/readyz'))
  assert.equal(okReady.status, 200)
  assert.deepEqual(await okReady.json(), { status: 'ready' })

  liveState = false
  readyState = false
  const badLive = await fetch(baseUrl(server, '/healthz'))
  assert.equal(badLive.status, 503)
  assert.deepEqual(await badLive.json(), { status: 'unhealthy' })

  const badReady = await fetch(baseUrl(server, '/readyz'))
  assert.equal(badReady.status, 503)
  assert.deepEqual(await badReady.json(), { status: 'not_ready' })

  // Non-GET and query strings are rejected cleanly
  const badMethod = await fetch(baseUrl(server, '/healthz'), { method: 'POST' })
  assert.equal(badMethod.status, 405)
  assert.equal(badMethod.headers.get('allow'), 'GET')
  assert.equal((await fetch(baseUrl(server, '/readyz?verbose=1'))).status, 404)

  // Throwing and hanging probes never leak error details or hang
  await using failing = await listen(
    createHttpHandler(dummyGateway, {
      healthChecks: {
        live() {
          throw new Error('postgres://admin:supersecret@db.internal:5432/prod')
        },
        ready() {
          return new Promise(() => {
            // intentionally never resolves
          })
        },
        timeoutMs: 40,
      },
    }),
  )
  const threw = await fetch(baseUrl(failing, '/healthz'))
  assert.equal(threw.status, 503)
  const threwText = await threw.text()
  assert.doesNotMatch(threwText, /supersecret|postgres|db\.internal/)
  assert.deepEqual(JSON.parse(threwText), { status: 'unhealthy' })

  const timedOut = await fetch(baseUrl(failing, '/readyz'))
  assert.equal(timedOut.status, 503)
  assert.deepEqual(await timedOut.json(), { status: 'not_ready' })

  // Empty healthChecks object defaults both probes to healthy
  await using defaults = await listen(createHttpHandler(dummyGateway, { healthChecks: {} }))
  assert.equal((await fetch(baseUrl(defaults, '/healthz'))).status, 200)
  assert.equal((await fetch(baseUrl(defaults, '/readyz'))).status, 200)
})

test('metrics endpoint supports open mode, timing-safe Bearer auth, and fails closed on errors', async () => {
  // Open metrics without metricsToken
  await using openServer = await listen(
    createHttpHandler(dummyGateway, {
      metrics: () => '# TYPE test_counter counter\ntest_counter 1\n',
    }),
  )
  const openRes = await fetch(baseUrl(openServer, '/metrics'))
  assert.equal(openRes.status, 200)
  assert.equal(openRes.headers.get('content-type'), 'text/plain; version=0.0.4; charset=utf-8')
  assert.equal(await openRes.text(), '# TYPE test_counter counter\ntest_counter 1\n')

  const badMethod = await fetch(baseUrl(openServer, '/metrics'), { method: 'POST' })
  assert.equal(badMethod.status, 405)
  assert.equal(badMethod.headers.get('allow'), 'GET')

  // Protected metrics with Bearer metricsToken
  const secretToken = 'metrics_secret_token_ABC123'
  await using authedServer = await listen(
    createHttpHandler(dummyGateway, {
      metrics: async () => 'dsh_gateway_requests_total{operation="run",status="succeeded"} 4\n',
      metricsToken: secretToken,
    }),
  )

  const noAuth = await fetch(baseUrl(authedServer, '/metrics'))
  assert.equal(noAuth.status, 401)
  assert.equal(noAuth.headers.get('www-authenticate'), 'Bearer')
  assert.deepEqual(await noAuth.json(), { error: { code: 'UNAUTHORIZED' } })

  const badScheme = await fetch(baseUrl(authedServer, '/metrics'), {
    headers: { authorization: 'Basic dXNlcjpwYXNz' },
  })
  assert.equal(badScheme.status, 401)

  // Wrong tokens (same length & different length) return 403 DENIED
  for (const wrong of ['short', 'metrics_secret_token_ABC124', secretToken + 'extra']) {
    const res = await fetch(baseUrl(authedServer, '/metrics'), {
      headers: { authorization: `Bearer ${wrong}` },
    })
    assert.equal(res.status, 403)
    assert.deepEqual(await res.json(), { error: { code: 'DENIED' } })
  }

  const ok = await fetch(baseUrl(authedServer, '/metrics'), {
    headers: { authorization: `Bearer ${secretToken}` },
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('content-type'), 'text/plain; version=0.0.4; charset=utf-8')
  assert.match(await ok.text(), /dsh_gateway_requests_total/)

  // Throwing metrics callback leaks nothing
  await using brokenMetrics = await listen(
    createHttpHandler(dummyGateway, {
      metrics() {
        throw new Error('internal-secret-stack-info')
      },
    }),
  )
  const broken = await fetch(baseUrl(brokenMetrics, '/metrics'))
  assert.equal(broken.status, 500)
  const brokenText = await broken.text()
  assert.doesNotMatch(brokenText, /internal-secret/)
  assert.deepEqual(JSON.parse(brokenText), { error: { code: 'RUNTIME_FAILED' } })

  // Configuration validation
  assert.throws(
    () => createHttpHandler(dummyGateway, { metricsToken: 'orphan-token' }),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(
    () => createHttpHandler(dummyGateway, { metrics: () => '', metricsToken: 'bad token' }),
    { code: 'INVALID_INPUT' },
  )
})

test('createOtelTraceSink produces PII-free OTLP/JSON v1 resource spans with nested operations', async () => {
  const payloads = []
  const sink = createOtelTraceSink({
    serviceName: 'support-gateway',
    serviceVersion: '1.2.3',
    environment: 'production',
    resourceAttributes: { 'cloud.region': 'cn-hangzhou', 'host.workers': 4 },
    rates: { inputPerMillion: 1, outputPerMillion: 2, cachedInputPerMillion: 0.5 },
    now: () => 1_700_000_000_000,
    export: (payload) => {
      payloads.push(payload)
    },
  })

  // Include extra untrusted properties to verify strict PII-free projection
  const pollutedTrace = {
    traceId: '550e8400-e29b-41d4-a716-446655440000',
    spanId: '11112222-3333-4444-5555-666677778888',
    parentSpanId: 'aaaa1111-bbbb-2222-cccc-333344445555',
    role: 'specialist',
    specialist: 'order_helper',
    status: 'succeeded',
    durationMs: 120,
    modelCalls: 2,
    usage: {
      inputTokens: 1000,
      outputTokens: 500,
      totalTokens: 1500,
      cacheReadTokens: 200,
      secretPrompt: 'USER_SSN_123_45_6789',
    },
    prompt: 'PRIVATE_USER_PROMPT',
    user: 'alice@example.com',
    operations: [
      {
        kind: 'model',
        offsetMs: 5,
        durationMs: 40,
        status: 'succeeded',
        messages: ['SECRET_MESSAGE'],
      },
      {
        kind: 'tool',
        tool: 'lookup_order',
        offsetMs: 50,
        durationMs: 30,
        status: 'succeeded',
        args: { orderSecret: 'SENSITIVE_TOOL_ARGS' },
      },
      {
        kind: 'tool',
        tool: 'unsafe tool; DROP TABLE',
        offsetMs: 85,
        durationMs: 10,
        status: 'failed',
      },
    ],
  }

  sink(pollutedTrace)
  await sink.flush()

  assert.equal(payloads.length, 1)
  const serialized = JSON.stringify(payloads[0])
  assert.doesNotMatch(
    serialized,
    /USER_SSN|PRIVATE_USER_PROMPT|alice@example\.com|SECRET_MESSAGE|SENSITIVE_TOOL_ARGS|DROP TABLE/,
  )

  const rs = payloads[0].resourceSpans[0]
  assert.ok(rs)
  const resAttrs = Object.fromEntries(rs.resource.attributes.map((a) => [a.key, a.value]))
  assert.deepEqual(resAttrs['service.name'], { stringValue: 'support-gateway' })
  assert.deepEqual(resAttrs['service.version'], { stringValue: '1.2.3' })
  assert.deepEqual(resAttrs['deployment.environment'], { stringValue: 'production' })
  assert.deepEqual(resAttrs['cloud.region'], { stringValue: 'cn-hangzhou' })
  assert.deepEqual(resAttrs['host.workers'], { intValue: '4' })

  const spans = rs.scopeSpans[0].spans
  assert.equal(spans.length, 4)

  const [root, opModel, opTool, opUnsafeTool] = spans
  assert.equal(root.traceId, '550e8400e29b41d4a716446655440000')
  assert.match(root.spanId, /^[0-9a-f]{16}$/)
  assert.match(root.parentSpanId, /^[0-9a-f]{16}$/)
  assert.equal(root.name, 'dsh.specialist.order_helper')
  assert.equal(root.status.code, 1)
  assert.equal(
    BigInt(root.endTimeUnixNano) - BigInt(root.startTimeUnixNano),
    120_000_000n,
  )

  const rootAttrs = Object.fromEntries(root.attributes.map((a) => [a.key, a.value]))
  assert.deepEqual(rootAttrs['dsh.role'], { stringValue: 'specialist' })
  assert.deepEqual(rootAttrs['dsh.specialist'], { stringValue: 'order_helper' })
  assert.deepEqual(rootAttrs['dsh.model_calls'], { intValue: '2' })
  assert.deepEqual(rootAttrs['gen_ai.usage.input_tokens'], { intValue: '1000' })
  assert.deepEqual(rootAttrs['gen_ai.usage.output_tokens'], { intValue: '500' })
  assert.deepEqual(rootAttrs['gen_ai.usage.cache_read_input_tokens'], { intValue: '200' })
  assert.equal(typeof rootAttrs['dsh.usage.estimated_cost'].doubleValue, 'number')

  // Child operation spans link to root span
  assert.equal(opModel.parentSpanId, root.spanId)
  assert.equal(opModel.traceId, root.traceId)
  assert.equal(opModel.name, 'dsh.op.model')
  assert.equal(opModel.kind, 3)

  assert.equal(opTool.parentSpanId, root.spanId)
  assert.equal(opTool.name, 'dsh.op.tool.lookup_order')
  assert.equal(opTool.kind, 1)

  assert.equal(opUnsafeTool.name, 'dsh.op.tool')
  assert.equal(opUnsafeTool.status.code, 2)
  assert.equal(opUnsafeTool.status.message, 'failed')
})

test('createOtelTraceSink enforces HTTPS/loopback guard, batching over HTTP, bounded queue and error isolation', async () => {
  // Rejects non-HTTPS non-loopback and embedded credentials
  assert.throws(
    () => createOtelTraceSink({ endpoint: 'http://otel.example.com/v1/traces' }),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(
    () => createOtelTraceSink({ endpoint: 'https://user:pass@otel.example.com/v1/traces' }),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(() => createOtelTraceSink({}), { code: 'INVALID_INPUT' })

  // Batched loopback HTTP OTLP export
  const received = []
  await using collector = await listen(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    received.push({
      url: req.url,
      contentType: req.headers['content-type'],
      auth: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
    })
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
  })

  const sink = createOtelTraceSink({
    endpoint: baseUrl(collector, '/v1/traces'),
    headers: { Authorization: 'Bearer otlp-key' },
    maxQueueSize: 4,
    maxBatchSize: 2,
    flushIntervalMs: 0,
  })

  const makeTrace = (id) => ({
    traceId: id,
    spanId: id + '-span',
    role: 'agent',
    status: 'succeeded',
    durationMs: 10,
    modelCalls: 1,
    usage: null,
    operations: [],
  })

  sink(makeTrace('t1'))
  assert.equal(sink.pending, 1)
  sink(makeTrace('t2')) // hits maxBatchSize=2 and triggers flush
  await sink.flush()
  assert.equal(sink.pending, 0)
  assert.equal(received.length, 1)
  assert.equal(received[0].url, '/v1/traces')
  assert.equal(received[0].contentType, 'application/json')
  assert.equal(received[0].auth, 'Bearer otlp-key')
  assert.equal(received[0].body.resourceSpans[0].scopeSpans[0].spans.length, 2)
  await sink.shutdown()

  // Bounded queue drops excess spans without throwing
  const slowSink = createOtelTraceSink({
    export: () => {},
    maxQueueSize: 2,
    maxBatchSize: 2,
    flushIntervalMs: 60_000,
  })
  // One trace with 1 root + 2 ops = 3 spans > maxQueueSize(2) -> dropped
  slowSink({
    ...makeTrace('oversized'),
    operations: [
      { kind: 'model', offsetMs: 0, durationMs: 5, status: 'succeeded' },
      { kind: 'tool', tool: 'search', offsetMs: 5, durationMs: 5, status: 'succeeded' },
    ],
  })
  assert.equal(slowSink.pending, 0)
  assert.equal(slowSink.dropped, 3)
  await slowSink.shutdown()

  // Export errors are isolated and reported via onError
  const errors = []
  const faulty = createOtelTraceSink({
    export: async () => {
      throw new Error('sink-down')
    },
    onError: (err) => errors.push(err),
  })
  faulty(makeTrace('t3'))
  await faulty.flush()
  assert.equal(errors.length, 1)
  assert.match(String(errors[0]), /sink-down/)
})

test('createPrometheusCollector renders valid Prometheus 0.0.4 counters and cumulative histograms', () => {
  const collector = createPrometheusCollector({
    durationBuckets: [10, 50, 100],
    defaultLabels: { service: 'dsh"api\\1\nline' },
  })

  // Empty output still emits valid HELP/TYPE headers and trailing newline
  const initial = collector.render()
  assert.match(initial, /^# HELP dsh_gateway_requests_total/m)
  assert.match(initial, /^# TYPE dsh_gateway_requests_total counter$/m)
  assert.match(initial, /^# TYPE dsh_gateway_request_duration_ms histogram$/m)
  assert.match(initial, /^# TYPE dsh_agent_tokens_total counter$/m)
  assert.match(initial, /^# TYPE dsh_agent_model_calls_total counter$/m)
  assert.ok(initial.endsWith('\n'))

  collector.recordGatewayEvent({
    requestId: 'r1',
    operation: 'run',
    status: 'succeeded',
    durationMs: 8,
  })
  collector.recordGatewayEvent({
    requestId: 'r2',
    operation: 'run',
    status: 'succeeded',
    durationMs: 42,
  })
  collector.recordGatewayEvent({
    requestId: 'r3',
    operation: 'run',
    status: 'denied',
    durationMs: 120,
  })
  collector.recordTrace({
    traceId: 't1',
    spanId: 's1',
    role: 'agent',
    status: 'succeeded',
    durationMs: 42,
    modelCalls: 2,
    usage: { inputTokens: 120, outputTokens: 80, totalTokens: 200, cacheReadTokens: 30 },
    operations: [],
  })
  collector.recordTrace({
    traceId: 't2',
    spanId: 's2',
    role: 'agent',
    status: 'failed',
    durationMs: 15,
    modelCalls: 1,
    usage: null,
    operations: [],
  })

  const text = collector.render()
  const svc = 'service="dsh\\"api\\\\1\\nline"'
  // Counters
  assert.ok(text.includes(`dsh_gateway_requests_total{${svc},operation="run",status="succeeded"} 2\n`))
  assert.ok(text.includes(`dsh_gateway_requests_total{${svc},operation="run",status="denied"} 1\n`))
  // Cumulative histogram buckets for 8ms, 42ms, 120ms -> le=10: 1, le=50: 2, le=100: 2, le=+Inf: 3
  assert.ok(
    text.includes(`dsh_gateway_request_duration_ms_bucket{${svc},operation="run",le="10"} 1\n`),
  )
  assert.ok(
    text.includes(`dsh_gateway_request_duration_ms_bucket{${svc},operation="run",le="50"} 2\n`),
  )
  assert.ok(
    text.includes(`dsh_gateway_request_duration_ms_bucket{${svc},operation="run",le="100"} 2\n`),
  )
  assert.ok(
    text.includes(`dsh_gateway_request_duration_ms_bucket{${svc},operation="run",le="+Inf"} 3\n`),
  )
  assert.ok(text.includes(`dsh_gateway_request_duration_ms_sum{${svc},operation="run"} 170\n`))
  assert.ok(text.includes(`dsh_gateway_request_duration_ms_count{${svc},operation="run"} 3\n`))
  // Tokens & model calls
  assert.ok(text.includes(`dsh_agent_tokens_total{${svc},role="agent",type="input"} 120\n`))
  assert.ok(text.includes(`dsh_agent_tokens_total{${svc},role="agent",type="output"} 80\n`))
  assert.ok(text.includes(`dsh_agent_tokens_total{${svc},role="agent",type="cache_read"} 30\n`))
  assert.ok(
    text.includes(`dsh_agent_model_calls_total{${svc},role="agent",status="succeeded"} 2\n`),
  )
  assert.ok(text.includes(`dsh_agent_model_calls_total{${svc},role="agent",status="failed"} 1\n`))

  collector.reset()
  assert.doesNotMatch(collector.render(), /operation="run"/)

  // Invalid config checks
  assert.throws(() => createPrometheusCollector({ durationBuckets: [50, 10] }), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => createPrometheusCollector({ defaultLabels: { le: '10' } }), {
    code: 'INVALID_INPUT',
  })
})

test('end-to-end gateway + OTel sink + Prometheus collector + HTTP probes', async () => {
  const otlpPayloads = []
  const metrics = createPrometheusCollector()
  const otelSink = createOtelTraceSink({
    serviceName: 'e2e-agent',
    export: (payload) => otlpPayloads.push(payload),
  })

  const gateway = createTenantGateway({
    authenticate: (token) => (token === 'demo-tok' ? { tenant: 'tenant-a', user: 'u1' } : null),
    tenants: [
      {
        tenant: 'tenant-a',
        onAudit: (event) => metrics.recordGatewayEvent(event),
        agent: {
          model: { script: () => 'hello world' },
          onTrace: (trace) => {
            metrics.recordTrace(trace)
            otelSink(trace)
          },
        },
      },
    ],
  })

  await using server = await listen(
    createHttpHandler(gateway, {
      healthChecks: { live: () => true, ready: () => true },
      metrics: () => metrics.render(),
      metricsToken: 'scrape-secret',
    }),
  )

  const runRes = await fetch(baseUrl(server, '/v1/run'), {
    method: 'POST',
    headers: {
      authorization: 'Bearer demo-tok',
      'content-type': 'application/json',
      'x-request-id': 'corr-e2e-42',
    },
    body: JSON.stringify({ input: 'hi' }),
  })
  assert.equal(runRes.status, 200)
  assert.equal(runRes.headers.get('x-request-id'), 'corr-e2e-42')
  assert.equal((await runRes.json()).text, 'hello world')

  await otelSink.flush()
  assert.equal(otlpPayloads.length, 1)
  assert.equal(otlpPayloads[0].resourceSpans[0].scopeSpans[0].spans[0].name, 'dsh.agent')

  const scrape = await fetch(baseUrl(server, '/metrics'), {
    headers: { authorization: 'Bearer scrape-secret' },
  })
  assert.equal(scrape.status, 200)
  const body = await scrape.text()
  assert.match(body, /dsh_gateway_requests_total\{operation="run",status="succeeded"\} 1/)
  assert.match(body, /dsh_agent_model_calls_total\{role="agent",status="succeeded"\} 1/)
})
