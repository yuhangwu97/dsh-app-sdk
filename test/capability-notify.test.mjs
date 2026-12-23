import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHmac } from 'node:crypto'
import { AppError } from '@yuhangwu97/dsh-app-sdk'
import {
  NOTIFY_ENV_NAMES,
  NOTIFY_EVENT_TYPES,
  createNotifier,
  normalizeNotifyEvent,
  notificationEvents,
  notificationId,
  notify,
  notifyChannel,
  verifyNotifySignature,
} from '../dist/connectors/notify.js'

async function loopback(t, handler) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    let body
    try {
      body = raw ? JSON.parse(raw) : undefined
    } catch {
      body = undefined
    }
    const record = { method: req.method, url: req.url, headers: req.headers, raw, body, req }
    requests.push(record)
    try {
      await handler(record, res, requests.length - 1)
    } catch {
      try {
        res.destroy()
      } catch {}
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    if (server.listening) server.close()
    server.closeAllConnections()
  })
  return { url: 'http://127.0.0.1:' + server.address().port, requests, server }
}

function jsonReply(res, status, body) {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(body === undefined ? '' : JSON.stringify(body))
}

function event(extra = {}) {
  return {
    id: 'evt-001',
    type: 'approval.pending',
    tenant: 'shop',
    app: 'returns',
    subject: 'Approval needed',
    text: 'Approve refund R-1.',
    url: 'https://app.example.org/approvals/1',
    at: '2026-01-02T03:04:05.000Z',
    data: { runId: 'run-1', amount: 42 },
    ...extra,
  }
}

async function withEnv(values, action) {
  const previous = {}
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await action()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test('signed webhook posts an id/event envelope with HMAC headers that verify', async (t) => {
  const { url, requests } = await loopback(t, (_record, res) => jsonReply(res, 200, { ok: true }))
  const secret = 'super-secret-webhook-key'
  const notifier = createNotifier({
    tenant: 'shop',
    channels: [
      {
        kind: 'webhook',
        name: 'primary',
        url: url + '/hook?token=hook-url-token',
        secret,
        allowPrivate: true,
        headers: { 'x-custom-header': 'custom-value' },
      },
    ],
  })
  const input = event()
  const result = await notifier.send(input)
  assert.equal(result.ok, true)
  assert.equal(result.id, 'evt-001')
  assert.deepEqual(result.event, input)
  assert.deepEqual(result.results, [
    { channel: 'primary', kind: 'webhook', ok: true, status: 200, attempts: 1 },
  ])
  assert.equal(requests.length, 1)
  const sent = requests[0]
  assert.equal(sent.method, 'POST')
  assert.equal(sent.url, '/hook?token=hook-url-token')
  assert.match(sent.headers['content-type'], /^application\/json/)
  assert.equal(sent.headers['x-custom-header'], 'custom-value')
  assert.equal(sent.headers['x-dsh-event-id'], 'evt-001')
  assert.match(sent.headers['x-dsh-timestamp'], /^\d{10,12}$/)
  assert.match(sent.headers['x-dsh-signature'], /^sha256=[0-9a-f]{64}$/)
  assert.deepEqual(sent.body, { id: 'evt-001', event: input })

  // Signature is HMAC-SHA256 over `${timestamp}.${rawBody}`, hex encoded.
  const timestamp = sent.headers['x-dsh-timestamp']
  const expected = 'sha256=' + createHmac('sha256', secret).update(timestamp + '.' + sent.raw).digest('hex')
  assert.equal(sent.headers['x-dsh-signature'], expected)
  assert.equal(verifyNotifySignature(sent.headers, sent.raw, secret), true)
  assert.equal(
    verifyNotifySignature(
      new Headers({ 'x-dsh-timestamp': timestamp, 'x-dsh-signature': expected }),
      sent.raw,
      secret,
    ),
    true,
  )
  assert.equal(verifyNotifySignature(sent.headers, Buffer.from(sent.raw), secret), true)

  // Tampering, wrong secrets, stale timestamps and missing headers are rejected.
  assert.equal(verifyNotifySignature(sent.headers, sent.raw.replace('R-1', 'R-2'), secret), false)
  assert.equal(
    verifyNotifySignature({ ...sent.headers, 'x-dsh-signature': 'sha256=' + '0'.repeat(64) }, sent.raw, secret),
    false,
  )
  assert.equal(verifyNotifySignature(sent.headers, sent.raw, 'wrong-secret'), false)
  assert.equal(verifyNotifySignature(sent.headers, sent.raw, secret, { now: Date.now() + 10 * 60 * 1000 }), false)
  assert.equal(verifyNotifySignature(sent.headers, sent.raw, secret, { now: Number(timestamp) * 1000 + 1000, toleranceMs: 500 }), false)
  assert.equal(verifyNotifySignature(sent.headers, sent.raw, secret, { now: Number(timestamp) * 1000 + 1000, toleranceMs: 5000 }), true)
  assert.equal(verifyNotifySignature({ 'x-dsh-timestamp': timestamp }, sent.raw, secret), false)
  assert.equal(
    verifyNotifySignature({ ...sent.headers, 'x-dsh-timestamp': 'not-a-number' }, sent.raw, secret),
    false,
  )
  assert.equal(verifyNotifySignature(null, sent.raw, secret), false)
  assert.throws(() => verifyNotifySignature(sent.headers, 42, secret), { code: 'INVALID_INPUT' })
  assert.throws(() => verifyNotifySignature(sent.headers, sent.raw, ''), { code: 'INVALID_INPUT' })
  assert.throws(() => verifyNotifySignature(sent.headers, sent.raw, secret, { extra: true }), { code: 'INVALID_INPUT' })

  // Secrets and the outbound URL never appear in results or in the event payload.
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(secret), false)
  assert.equal(serialized.includes('hook-url-token'), false)
  assert.equal(sent.raw.includes(secret), false)
  assert.equal(sent.raw.includes('hook-url-token'), false)
})

test('webhooks without a secret send stable event ids, no signature headers and support helpers', async (t) => {
  const { url, requests } = await loopback(t, (_record, res) => {
    res.writeHead(204)
    res.end()
  })
  const notifier = createNotifier({
    channels: [{ kind: 'webhook', url: url + '/plain', allowPrivate: true }],
  })
  const draft = { tenant: 'shop', subject: 'Run done', text: 'Order A41 shipped.' }
  const built = notificationEvents.runCompleted(draft)
  assert.equal(built.type, 'run.completed')
  assert.match(built.id, /^ntf_[0-9a-f]{32}$/)
  assert.ok(Number.isFinite(Date.parse(built.at)))
  assert.equal(notificationId(built), built.id)
  assert.deepEqual(normalizeNotifyEvent(built), built)
  assert.equal(notificationEvents.runCompleted(draft).id, built.id)
  assert.notEqual(notificationEvents.runCompleted({ ...draft, text: 'Other.' }).id, built.id)
  assert.equal(notificationEvents.system({ ...draft, id: 'explicit-id' }).id, 'explicit-id')

  const first = await notifier.send(built)
  assert.equal(first.ok, true)
  assert.deepEqual(first.results, [
    { channel: 'webhook-1', kind: 'webhook', ok: true, status: 204, attempts: 1 },
  ])
  const sent = requests[0]
  assert.equal(sent.headers['x-dsh-event-id'], built.id)
  assert.equal(sent.headers['x-dsh-timestamp'], undefined)
  assert.equal(sent.headers['x-dsh-signature'], undefined)
  assert.deepEqual(sent.body, { id: built.id, event: built })

  // Re-sending the same event keeps the same id for receiver-side dedupe.
  await notifier.send(built)
  assert.equal(requests[1].body.id, built.id)

  const single = notifyChannel({ kind: 'webhook', url: url + '/single', allowPrivate: true })
  assert.deepEqual({ name: single.name, kind: single.kind }, { name: 'webhook', kind: 'webhook' })
  const singleResult = await single.send(built)
  assert.equal(singleResult.ok, true)
  assert.equal(singleResult.channel, 'webhook')

  const oneShot = await notify(built, {
    channels: [{ kind: 'webhook', name: 'oneshot', url: url + '/oneshot', allowPrivate: true }],
  })
  assert.equal(oneShot.ok, true)
  assert.equal(oneShot.results[0].channel, 'oneshot')
})

test('Feishu card and text payloads include links, notes and the optional custom-bot signature', async (t) => {
  const { url, requests } = await loopback(t, (_record, res) => jsonReply(res, 200, { code: 0, msg: 'success' }))
  const endpoint = url + '/open-apis/bot/v2/hook/hook-token'
  const card = createNotifier({
    channels: [{ kind: 'feishu', name: 'feishu-card', endpoint, allowPrivate: true }],
  })
  const input = event({
    id: 'evt-card',
    type: 'run.failed',
    subject: 'Run failed',
    text: '**Order A41** failed.',
    url: 'https://app.example.org/runs/1',
  })
  const result = await card.send(input)
  assert.equal(result.ok, true)
  assert.deepEqual(result.results, [
    { channel: 'feishu-card', kind: 'feishu', ok: true, status: 200, attempts: 1 },
  ])
  let sent = requests[0]
  assert.equal(sent.method, 'POST')
  assert.equal(sent.url, '/open-apis/bot/v2/hook/hook-token')
  assert.match(sent.headers['content-type'], /^application\/json/)
  assert.equal(sent.body.msg_type, 'interactive')
  assert.deepEqual(sent.body.card.config, { wide_screen_mode: true })
  assert.deepEqual(sent.body.card.header, {
    title: { tag: 'plain_text', content: 'Run failed' },
    template: 'blue',
  })
  assert.deepEqual(sent.body.card.elements.find((entry) => entry.tag === 'div').text, {
    tag: 'lark_md',
    content: '**Order A41** failed.',
  })
  const action = sent.body.card.elements.find((entry) => entry.tag === 'action')
  assert.equal(action.actions[0].tag, 'button')
  assert.equal(action.actions[0].type, 'primary')
  assert.equal(action.actions[0].url, 'https://app.example.org/runs/1')
  const note = sent.body.card.elements.find((entry) => entry.tag === 'note')
  assert.match(note.elements[0].content, /run\.failed · shop · returns · evt-card/)
  assert.equal(sent.body.timestamp, undefined)
  assert.equal(sent.body.sign, undefined)

  // A card without a link has no action button.
  const plain = createNotifier({
    channels: [{ kind: 'feishu', name: 'feishu-plain', endpoint, allowPrivate: true }],
  })
  await plain.send(event({ id: 'evt-nolink', url: undefined }))
  sent = requests[1]
  assert.equal(sent.body.card.elements.some((entry) => entry.tag === 'action'), false)

  // Text format sends msg_type text with subject and body.
  const text = createNotifier({
    channels: [{ kind: 'feishu', name: 'feishu-text', endpoint, allowPrivate: true, format: 'text' }],
  })
  const textInput = event({ id: 'evt-text', subject: 'Heads up', text: 'Order A41 shipped.', url: undefined })
  await text.send(textInput)
  sent = requests[2]
  assert.deepEqual(sent.body, { msg_type: 'text', content: { text: 'Heads up\nOrder A41 shipped.' } })

  // Signed custom bot: timestamp + base64 HMAC-SHA256(timestamp + "\n" + secret, "").
  const secret = 'feishu-secret-value'
  const signed = createNotifier({
    channels: [{ kind: 'feishu', name: 'feishu-signed', endpoint, allowPrivate: true, secret, format: 'text' }],
  })
  const signedResult = await signed.send(textInput)
  assert.equal(signedResult.ok, true)
  sent = requests[3]
  assert.match(sent.body.timestamp, /^\d{10,12}$/)
  const expected = createHmac('sha256', sent.body.timestamp + '\n' + secret).update('').digest('base64')
  assert.equal(sent.body.sign, expected)
  assert.equal(sent.raw.includes(secret), false)
  assert.equal(JSON.stringify(signedResult).includes(secret), false)

  // Feishu application errors in a 200 response and malformed payloads fail the channel.
  for (const [label, reply] of [
    ['business code', (res) => jsonReply(res, 200, { code: 9499, msg: 'private provider text' })],
    ['legacy StatusCode', (res) => jsonReply(res, 200, { StatusCode: 19021, StatusMessage: 'private' })],
    ['non-object', (res) => jsonReply(res, 200, [])],
    ['malformed json', (res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('not json')
    }],
    ['oversized response', (res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('x'.repeat(64 * 1024 + 1))
    }],
  ]) {
    const bad = await loopback(t, (_record, res) => reply(res))
    const failing = createNotifier({
      channels: [{ kind: 'feishu', name: 'feishu-fail', endpoint: bad.url + '/open-apis/bot/v2/hook/hook-token', allowPrivate: true }],
    })
    const failed = await failing.send(textInput)
    assert.equal(failed.ok, false, label)
    assert.deepEqual(
      failed.results,
      [{ channel: 'feishu-fail', kind: 'feishu', ok: false, status: 200, error: 'TOOL_FAILED', attempts: 1 }],
      label,
    )
    assert.equal(JSON.stringify(failed).includes('private'), false, label)
    assert.equal(JSON.stringify(failed).includes('provider'), false, label)
  }
})

test('webhook failures retry only safe statuses and map timeout and abort to ABORTED', async (t) => {
  const secret = 'retry-secret'
  const flaky = await loopback(t, (_record, res, index) => {
    if (index === 0) return jsonReply(res, 503, { message: 'private upstream text' })
    if (index === 1) return jsonReply(res, 429, { message: 'private rate limit' })
    jsonReply(res, 200, { ok: true })
  })
  const retrying = createNotifier({
    retries: 2,
    channels: [{ kind: 'webhook', name: 'flaky', url: flaky.url + '/flaky', secret, allowPrivate: true }],
  })
  const retried = await retrying.send(event({ id: 'evt-retry' }))
  assert.equal(retried.ok, true)
  assert.deepEqual(retried.results, [
    { channel: 'flaky', kind: 'webhook', ok: true, status: 200, attempts: 3 },
  ])
  assert.equal(flaky.requests.length, 3)
  for (const request of flaky.requests) {
    assert.equal(request.body.id, 'evt-retry')
    assert.equal(verifyNotifySignature(request.headers, request.raw, secret), true)
  }
  assert.equal(JSON.stringify(retried).includes('private'), false)

  // 4xx other than 429 is not retried.
  const rejected = await loopback(t, (_record, res) => jsonReply(res, 400, { error: 'private' }))
  const noRetry = createNotifier({
    retries: 2,
    channels: [{ kind: 'webhook', name: 'rejected', url: rejected.url + '/rejected', secret, allowPrivate: true }],
  })
  const rejectedResult = await noRetry.send(event({ id: 'evt-reject' }))
  assert.equal(rejectedResult.ok, false)
  assert.deepEqual(rejectedResult.results, [
    { channel: 'rejected', kind: 'webhook', ok: false, status: 400, error: 'TOOL_FAILED', attempts: 1 },
  ])
  assert.equal(rejected.requests.length, 1)
  assert.equal(JSON.stringify(rejectedResult).includes(secret), false)
  assert.equal(JSON.stringify(rejectedResult).includes('private'), false)

  // 5xx is not retried when retries is 0 (the default).
  const failed = await loopback(t, (_record, res) => jsonReply(res, 500, { message: 'upstream secret' }))
  const single = await createNotifier({
    channels: [{ kind: 'webhook', name: 'failed', url: failed.url + '/failed', secret, allowPrivate: true }],
  }).send(event())
  assert.equal(single.ok, false)
  assert.deepEqual(single.results, [
    { channel: 'failed', kind: 'webhook', ok: false, status: 500, error: 'TOOL_FAILED', attempts: 1 },
  ])
  assert.equal(JSON.stringify(single).includes(secret), false)
  assert.equal(JSON.stringify(single).includes('upstream secret'), false)

  // Timeout maps to ABORTED with no status and no URL in the result.
  const slow = await loopback(t, async (_record, res) => {
    await new Promise((resolve) => setTimeout(resolve, 250))
    jsonReply(res, 200, { ok: true })
  })
  const timed = await createNotifier({
    timeoutMs: 40,
    channels: [{ kind: 'webhook', name: 'slow', url: slow.url + '/slow', allowPrivate: true }],
  }).send(event())
  assert.equal(timed.ok, false)
  assert.deepEqual(timed.results, [
    { channel: 'slow', kind: 'webhook', ok: false, error: 'ABORTED', attempts: 1 },
  ])
  assert.equal(JSON.stringify(timed).includes(slow.url), false)

  // A pre-aborted caller signal rejects before any request is sent.
  const pre = new AbortController()
  pre.abort()
  const preServer = await loopback(t, (_record, res) => jsonReply(res, 200, { ok: true }))
  const preNotifier = createNotifier({
    channels: [{ kind: 'webhook', name: 'pre', url: preServer.url + '/pre', allowPrivate: true }],
  })
  await assert.rejects(preNotifier.send(event(), { signal: pre.signal }), { code: 'ABORTED' })
  assert.equal(preServer.requests.length, 0)

  // An abort during the request is captured per channel and never retried.
  let arrived
  const reached = new Promise((resolve) => {
    arrived = resolve
  })
  const hanging = await loopback(t, async (record) => {
    arrived()
    await new Promise((resolve) => {
      record.req.on('close', resolve)
      setTimeout(resolve, 500)
    })
  })
  const controller = new AbortController()
  const abortNotifier = createNotifier({
    retries: 2,
    timeoutMs: 5000,
    channels: [{ kind: 'webhook', name: 'abort', url: hanging.url + '/abort', allowPrivate: true }],
  })
  const pending = abortNotifier.send(event(), { signal: controller.signal })
  await reached
  controller.abort()
  const abortedResult = await pending
  assert.equal(abortedResult.ok, false)
  assert.deepEqual(abortedResult.results, [
    { channel: 'abort', kind: 'webhook', ok: false, error: 'ABORTED', attempts: 1 },
  ])
  assert.equal(hanging.requests.length, 1)
})

test('multi-channel sends capture partial failures and share one stable event id', async (t) => {
  const okServer = await loopback(t, (_record, res) => jsonReply(res, 200, { ok: true }))
  const failServer = await loopback(t, (_record, res) => jsonReply(res, 502, { error: 'private' }))
  const feishuServer = await loopback(t, (_record, res) => jsonReply(res, 200, { code: 0 }))
  const notifier = createNotifier({
    channels: [
      { kind: 'webhook', name: 'ok-hook', url: okServer.url + '/ok', secret: 's1', allowPrivate: true },
      { kind: 'webhook', name: 'bad-hook', url: failServer.url + '/bad', secret: 's2', allowPrivate: true },
      {
        kind: 'feishu',
        name: 'ok-feishu',
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/hook-token',
        endpoint: feishuServer.url + '/open-apis/bot/v2/hook/hook-token',
        allowPrivate: true,
        format: 'text',
      },
    ],
    concurrency: 2,
  })
  assert.deepEqual(notifier.channels, [
    { name: 'ok-hook', kind: 'webhook' },
    { name: 'bad-hook', kind: 'webhook' },
    { name: 'ok-feishu', kind: 'feishu' },
  ])
  const result = await notifier.send(event({ id: 'evt-multi' }))
  assert.equal(result.ok, false)
  assert.equal(result.id, 'evt-multi')
  assert.deepEqual(result.results, [
    { channel: 'ok-hook', kind: 'webhook', ok: true, status: 200, attempts: 1 },
    { channel: 'bad-hook', kind: 'webhook', ok: false, status: 502, error: 'TOOL_FAILED', attempts: 1 },
    { channel: 'ok-feishu', kind: 'feishu', ok: true, status: 200, attempts: 1 },
  ])
  assert.equal(okServer.requests.length, 1)
  assert.equal(failServer.requests.length, 1)
  assert.equal(feishuServer.requests.length, 1)
  assert.equal(okServer.requests[0].body.id, 'evt-multi')
  assert.equal(failServer.requests[0].body.id, 'evt-multi')
  assert.equal(okServer.requests[0].body.event.data.amount, 42)
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(okServer.url), false)
  assert.equal(serialized.includes('s1'), false)
  assert.equal(serialized.includes('s2'), false)

  // Notifier-level tenant binding rejects other tenants before any channel runs.
  const bound = createNotifier({
    tenant: 'shop',
    channels: [{ kind: 'webhook', name: 'bound', url: okServer.url + '/bound', allowPrivate: true }],
  })
  await assert.rejects(bound.send(event({ tenant: 'other' })), { code: 'DENIED' })
  assert.equal(okServer.requests.length, 1)
})

test('SSRF, allowHosts, URL and configuration guards fail closed', async (t) => {
  const blocked = [
    'http://127.0.0.1:1/hook',
    'http://localhost:1/hook',
    'http://[::1]:1/hook',
    'http://10.0.0.1/hook',
    'http://172.16.0.1/hook',
    'http://192.168.1.1/hook',
    'http://169.254.169.254/latest/meta-data',
    'http://[::ffff:127.0.0.1]:1/hook',
    'http://0.0.0.0:1/hook',
    'http://metadata.google.internal/latest',
    'http://internal.example.local/hook',
    'http://intranet/hook',
  ]
  for (const url of blocked) {
    assert.throws(
      () => createNotifier({ channels: [{ kind: 'webhook', url, secret: 'secret-value' }] }),
      (error) => {
        assert.ok(error instanceof AppError)
        assert.equal(error.code, 'DENIED')
        assert.equal(error.message.includes('secret-value'), false)
        assert.equal(error.message.includes('127.0.0.1'), false)
        assert.equal(error.message.includes('hook'), false)
        return true
      },
      url,
    )
  }
  assert.throws(
    () => createNotifier({ channels: [{ kind: 'feishu', endpoint: 'http://127.0.0.1:1/open-apis/bot/v2/hook/hook-token' }] }),
    { code: 'DENIED' },
  )
  const allowed = createNotifier({
    channels: [{ kind: 'feishu', endpoint: 'http://127.0.0.1:1/open-apis/bot/v2/hook/hook-token', allowPrivate: true }],
  })
  assert.equal(allowed.channels[0].kind, 'feishu')

  // allowHosts narrows outbound targets and never bypasses the private-address block.
  const loop = await loopback(t, (_record, res) => jsonReply(res, 200, { ok: true }))
  const restricted = createNotifier({
    allowHosts: ['127.0.0.1'],
    channels: [{ kind: 'webhook', name: 'ok', url: loop.url + '/ok', allowPrivate: true }],
  })
  assert.equal((await restricted.send(event())).ok, true)
  assert.throws(
    () => createNotifier({
      allowHosts: ['hooks.example.org'],
      channels: [{ kind: 'webhook', url: loop.url + '/deny', allowPrivate: true }],
    }),
    { code: 'DENIED' },
  )
  assert.throws(
    () => createNotifier({
      allowHosts: ['hooks.example.org'],
      channels: [{ kind: 'webhook', url: loop.url + '/deny' }],
    }),
    { code: 'DENIED' },
  )
  assert.throws(
    () => createNotifier({
      allowHosts: ['*'],
      channels: [{ kind: 'webhook', url: loop.url + '/deny', allowPrivate: true }],
    }),
    { code: 'INVALID_INPUT' },
  )

  // URL syntax, schemes, credentials and fragments are invalid.
  for (const url of [
    'ftp://127.0.0.1/hook',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'http://user:pass@127.0.0.1:1/hook',
    'not a url',
    'http://127.0.0.1:1/hook#frag',
    'http://127.0.0.1:1/hook\n',
    'http://',
    'https://',
  ]) {
    assert.throws(
      () => createNotifier({ channels: [{ kind: 'webhook', url, allowPrivate: true }] }),
      { code: 'INVALID_INPUT' },
      url,
    )
  }
  for (const url of [
    'https://evil.example/open-apis/bot/v2/hook/hook-token',
    'https://open.feishu.cn/open-apis/bot/v2/hook/',
    'https://open.feishu.cn/other',
    'https://user:pass@open.feishu.cn/open-apis/bot/v2/hook/hook-token',
    'http://open.feishu.cn/open-apis/bot/v2/hook/hook-token',
    'https://open.feishu.cn/open-apis/bot/v2/hook/hook-token?x=1',
  ]) {
    assert.throws(
      () => createNotifier({ channels: [{ kind: 'feishu', webhookUrl: url }] }),
      { code: 'INVALID_INPUT' },
      url,
    )
  }
  assert.throws(
    () => createNotifier({ channels: [{ kind: 'feishu', webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/hook-token' }], allowHosts: ['hooks.example.org'] }),
    { code: 'DENIED' },
  )

  // Missing URLs are NOT_CONFIGURED; environment fallbacks are read at configuration.
  await withEnv(
    { NOTIFY_WEBHOOK_URL: undefined, NOTIFY_WEBHOOK_SECRET: undefined, FEISHU_WEBHOOK_URL: undefined, FEISHU_WEBHOOK_SECRET: undefined },
    async () => {
      assert.throws(() => createNotifier({ channels: [{ kind: 'webhook' }] }), { code: 'NOT_CONFIGURED' })
      assert.throws(() => createNotifier({ channels: [{ kind: 'feishu' }] }), { code: 'NOT_CONFIGURED' })
    },
  )
  await withEnv(
    {
      NOTIFY_WEBHOOK_URL: loop.url + '/env-hook',
      NOTIFY_WEBHOOK_SECRET: 'env-webhook-secret',
      FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/env-hook',
      FEISHU_WEBHOOK_SECRET: 'env-feishu-secret',
    },
    async () => {
      const webhookEnv = createNotifier({
        channels: [{ kind: 'webhook', name: 'env-hook', allowPrivate: true }],
      })
      const envResult = await webhookEnv.send(event({ id: 'evt-env' }))
      assert.equal(envResult.ok, true)
      const sent = loop.requests.at(-1)
      assert.equal(sent.url, '/env-hook')
      assert.equal(verifyNotifySignature(sent.headers, sent.raw, 'env-webhook-secret'), true)
      assert.equal(JSON.stringify(envResult).includes('env-webhook-secret'), false)
      const feishuEnv = createNotifier({ channels: [{ kind: 'feishu', name: 'env-feishu' }] })
      assert.equal(feishuEnv.channels[0].kind, 'feishu')
    },
  )
  await withEnv({ NOTIFY_WEBHOOK_SECRET: undefined, NOTIFY_WEBHOOK_URL: undefined }, async () => {
    const unsigned = createNotifier({
      channels: [{ kind: 'webhook', name: 'unsigned', allowPrivate: true, url: loop.url + '/unsigned' }],
    })
    const result = await unsigned.send(event({ id: 'evt-unsigned' }))
    assert.equal(result.ok, true)
    assert.equal(loop.requests.at(-1).headers['x-dsh-signature'], undefined)
  })

  // Channel, header and option shapes are validated.
  for (const channel of [
    { kind: 'sms', url: loop.url },
    { kind: 'webhook', url: loop.url, unknown: true },
    { kind: 'webhook', url: loop.url, allowPrivate: 'yes' },
    { kind: 'webhook', url: loop.url, secret: '' },
    { kind: 'webhook', url: loop.url, secret: 42 },
    { kind: 'webhook', url: loop.url, headers: [] },
    { kind: 'webhook', url: loop.url, headers: { 'x-bad': 'a\nb' } },
    { kind: 'webhook', url: loop.url, headers: { 'x-dsh-signature': 'x' } },
    { kind: 'webhook', url: loop.url, headers: { 'x-dsh-timestamp': 'x' } },
    { kind: 'webhook', url: loop.url, headers: { 'content-type': 'text/plain' } },
    { kind: 'webhook', url: loop.url, headers: { cookie: 'a=b' } },
    { kind: 'webhook', url: loop.url, name: 'bad name' },
    { kind: 'feishu', webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/hook-token', format: 'html' },
    { kind: 'feishu', webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/hook-token', secret: '' },
  ]) {
    assert.throws(() => createNotifier({ channels: [channel] }), { code: 'INVALID_INPUT' }, JSON.stringify(channel))
  }
  const validChannel = { kind: 'webhook', url: loop.url, allowPrivate: true }
  for (const options of [
    { channels: [], timeoutMs: 1000 },
    { channels: 'nope' },
    { channels: [validChannel], timeoutMs: 0 },
    { channels: [validChannel], timeoutMs: 60001 },
    { channels: [validChannel], retries: 4 },
    { channels: [validChannel], retries: -1 },
    { channels: [validChannel], concurrency: 0 },
    { channels: [validChannel], concurrency: 17 },
    { channels: [validChannel], tenant: '' },
    { channels: [validChannel], allowPrivate: 'yes' },
    { channels: [validChannel], unknown: true },
    { channels: [{ ...validChannel, name: 'same' }, { ...validChannel, name: 'same' }] },
  ]) {
    assert.throws(() => createNotifier(options), { code: 'INVALID_INPUT' }, JSON.stringify(options))
  }
  assert.throws(
    () => notifyChannel(validChannel, { concurrency: 1 }),
    { code: 'INVALID_INPUT' },
  )
  const loopNotifier = createNotifier({ channels: [validChannel] })
  await assert.rejects(loopNotifier.send(event(), { extra: true }), { code: 'INVALID_INPUT' })
  await assert.rejects(loopNotifier.send(event(), { signal: 'nope' }), { code: 'INVALID_INPUT' })
})

test('notification events are bounded, validated and deterministically identified', async (t) => {
  const base = event()
  const normalized = normalizeNotifyEvent(base)
  assert.equal(normalized.id, 'evt-001')
  assert.equal(normalized.at, '2026-01-02T03:04:05.000Z')
  assert.deepEqual(normalizeNotifyEvent(normalized), normalized)
  assert.equal(notificationId(base), 'evt-001')

  const builders = {
    approvalPending: 'approval.pending',
    questionPending: 'question.pending',
    runCompleted: 'run.completed',
    runFailed: 'run.failed',
    capabilityInstalled: 'capability.installed',
    system: 'system',
  }
  for (const [builder, type] of Object.entries(builders)) {
    const built = notificationEvents[builder]({ tenant: 'shop', subject: 'Subject', text: 'Body.' })
    assert.equal(built.type, type)
    assert.match(built.id, /^ntf_[0-9a-f]{32}$/)
    assert.ok(Number.isFinite(Date.parse(built.at)))
    assert.equal(notificationId(built), built.id)
    assert.deepEqual(normalizeNotifyEvent(built), built)
  }
  assert.deepEqual([...NOTIFY_EVENT_TYPES], [
    'approval.pending',
    'question.pending',
    'run.completed',
    'run.failed',
    'capability.installed',
    'system',
  ])
  assert.equal(NOTIFY_ENV_NAMES.webhookSecret, 'NOTIFY_WEBHOOK_SECRET')
  assert.equal(NOTIFY_ENV_NAMES.feishuWebhookUrl, 'FEISHU_WEBHOOK_URL')
  const custom = normalizeNotifyEvent({ ...base, type: 'custom.event', id: 'custom-1' })
  assert.equal(custom.type, 'custom.event')
  assert.equal(custom.id, 'custom-1')

  const invalid = [
    null,
    [],
    'text',
    { ...base, extra: true },
    { ...base, type: '' },
    { ...base, type: 'Bad Type' },
    { ...base, tenant: '' },
    { ...base, tenant: 'a'.repeat(129) },
    { ...base, app: ' ' },
    { ...base, app: 'a'.repeat(129) },
    { ...base, subject: '' },
    { ...base, subject: 'a\nb' },
    { ...base, subject: 'a'.repeat(257) },
    { ...base, text: '   ' },
    { ...base, text: 'a'.repeat(4097) },
    { ...base, text: 'bad\u0000text' },
    { ...base, url: 'javascript:alert(1)' },
    { ...base, url: 'https://user:pass@example.org/x' },
    { ...base, url: 'relative/path' },
    { ...base, url: 'https://example.org/' + 'a'.repeat(2049) },
    { ...base, at: 'not-a-date' },
    { ...base, id: 'bad id' },
    { ...base, data: [] },
    { ...base, data: { fn: () => {} } },
    { ...base, data: { blob: 'x'.repeat(9 * 1024) } },
    { ...base, data: { a: 1 }, extra: true },
  ]
  for (const bad of invalid) {
    assert.throws(() => normalizeNotifyEvent(bad), { code: 'INVALID_INPUT' }, JSON.stringify(bad))
  }
  // Max-size text is accepted but one byte over is rejected.
  const large = notificationEvents.runCompleted({ tenant: 'shop', subject: 'Large', text: 'x'.repeat(4096), data: { ok: true } })
  assert.equal(large.text.length, 4096)
  assert.throws(
    () => notificationEvents.runCompleted({ tenant: 'shop', subject: 'Large', text: 'x'.repeat(4097) }),
    { code: 'INVALID_INPUT' },
  )

  // Invalid or mismatched events never reach a channel.
  const { url, requests } = await loopback(t, (_record, res) => jsonReply(res, 200, { ok: true }))
  const notifier = createNotifier({
    tenant: 'shop',
    channels: [{ kind: 'webhook', name: 'hook', url: url + '/hook', allowPrivate: true }],
  })
  for (const bad of [
    { ...base, text: 'x'.repeat(4097) },
    { ...base, extra: true },
    null,
  ]) {
    await assert.rejects(notifier.send(bad), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(notifier.send({ ...base, tenant: 'other' }), { code: 'DENIED' })
  assert.equal(requests.length, 0)
})
