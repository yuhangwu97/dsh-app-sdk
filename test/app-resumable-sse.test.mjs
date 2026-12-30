import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { createResumableSse } from '@yuhangwu97/dsh-app-sdk/gateway'

const tenant = 'shop'
const session = 'resumable-session'
const principal = { tenant, user: 'lin' }
const authenticate = (token) => (token === session ? principal : null)

function loopback(server) {
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return 'http://127.0.0.1:' + address.port
}

function parseSseFrames(text) {
  if (!text.trim()) return []
  return text
    .trim()
    .split('\n\n')
    .map((block) => {
      const frame = { id: undefined, event: undefined, data: undefined, retry: undefined }
      const dataLines = []
      for (const line of block.split('\n')) {
        if (line.startsWith('id: ')) frame.id = line.slice(4)
        else if (line.startsWith('event: ')) frame.event = line.slice(7)
        else if (line.startsWith('data: ')) dataLines.push(line.slice(6))
        else if (line.startsWith('retry: ')) frame.retry = Number(line.slice(7))
      }
      frame.data = dataLines.length ? JSON.parse(dataLines.join('\n')) : undefined
      return frame
    })
}

test('default /v1/app SSE remains 100% backward-compatible when resumableSse is not enabled', async () => {
  const app = await createApp({
    tenant,
    authenticate,
    model: { script: () => 'plain reply' },
  })
  const server = await app.listen(0)
  try {
    const res = await fetch(loopback(server) + '/v1/app', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + session,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify({ input: 'hello' }),
    })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-dsh-stream-id'), null)
    const frames = parseSseFrames(await res.text())
    assert.equal(frames.length, 2)
    assert.equal(frames[0].id, undefined)
    assert.equal(frames[0].retry, undefined)
    assert.equal(frames[0].event, 'status')
    assert.deepEqual(frames[0].data, { status: 'processing' })
    assert.equal(frames[1].id, undefined)
    assert.equal(frames[1].event, 'response')
    assert.equal(frames[1].data.text, 'plain reply')

    const getRes = await fetch(loopback(server) + '/v1/app', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + session, accept: 'text/event-stream' },
    })
    assert.equal(getRes.status, 405)
    assert.equal(getRes.headers.get('allow'), 'POST')
  } finally {
    await app.close()
  }
})

test('opt-in resumableSse emits monotonic ids, echoes X-DSH-Stream-Id, and replays via POST or GET without re-running', async () => {
  let modelCalls = 0
  const lookup = tool({
    name: 'lookup_order',
    description: 'Look up an order',
    input: z.strictObject({ id: z.string() }),
    output: z.strictObject({ id: z.string(), status: z.string() }),
    authorize: () => true,
    execute: async ({ id }) => ({ id, status: 'shipped' }),
  })
  const app = await createApp({
    tenant,
    authenticate,
    tools: [lookup],
    resumableSse: { maxEvents: 50, ttlMs: 60_000, retryMs: 2500 },
    model: {
      script(_request, turn) {
        modelCalls++
        if (turn === 0) return { tool: 'lookup_order', args: { id: 'A41' } }
        return 'Order A41 is shipped.'
      },
    },
  })
  const server = await app.listen(0)
  try {
    // Non-SSE JSON still works unchanged
    const jsonRes = await fetch(loopback(server) + '/v1/app', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
      body: JSON.stringify({ input: 'json check' }),
    })
    assert.equal(jsonRes.status, 200)
    assert.equal((await jsonRes.json()).text, 'Order A41 is shipped.')
    const callsAfterJson = modelCalls

    // Start resumable SSE stream
    const sseRes = await fetch(loopback(server) + '/v1/app', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + session,
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'x-dsh-stream-id': 'stream-order-1',
      },
      body: JSON.stringify({ input: 'check A41' }),
    })
    assert.equal(sseRes.status, 200)
    assert.equal(sseRes.headers.get('x-dsh-stream-id'), 'stream-order-1')
    const frames = parseSseFrames(await sseRes.text())
    assert.ok(frames.length >= 3, 'expected status, progress, and response frames')
    const ids = frames.map((f) => Number(f.id))
    assert.deepEqual(ids, frames.map((_, i) => i + 1), 'ids must be strictly monotonic starting at 1')
    for (const f of frames) assert.equal(f.retry, 2500)
    assert.equal(frames[0].event, 'status')
    assert.equal(frames.at(-1).event, 'response')
    assert.equal(frames.at(-1).data.text, 'Order A41 is shipped.')
    const callsAfterStream = modelCalls
    assert.ok(callsAfterStream > callsAfterJson)

    // Replay strictly after id=1 via POST with Last-Event-ID (must NOT re-run model)
    const postReplay = await fetch(loopback(server) + '/v1/app', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + session,
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'x-dsh-stream-id': 'stream-order-1',
        'last-event-id': '1',
      },
      body: JSON.stringify({ input: 'check A41' }),
    })
    assert.equal(postReplay.status, 200)
    assert.equal(postReplay.headers.get('x-dsh-stream-id'), 'stream-order-1')
    const postReplayed = parseSseFrames(await postReplay.text())
    assert.deepEqual(
      postReplayed.map((f) => f.id),
      frames.slice(1).map((f) => f.id),
    )
    assert.equal(modelCalls, callsAfterStream, 'POST resume with Last-Event-ID must not re-run model')

    // Replay strictly after id=2 via GET ?stream=...
    const getReplay = await fetch(loopback(server) + '/v1/app?stream=stream-order-1', {
      method: 'GET',
      headers: {
        authorization: 'Bearer ' + session,
        accept: 'text/event-stream',
        'last-event-id': '2',
      },
    })
    assert.equal(getReplay.status, 200)
    const getReplayed = parseSseFrames(await getReplay.text())
    assert.deepEqual(
      getReplayed.map((f) => f.id),
      frames.slice(2).map((f) => f.id),
    )
    assert.equal(modelCalls, callsAfterStream)
  } finally {
    await app.close()
  }
})

test('Last-Event-ID performs replay-then-live while a run is in flight with no gap or duplicate', async () => {
  let releaseTool
  const toolStarted = new Promise((resolve) => {
    releaseTool = undefined
    const gate = new Promise((r) => {
      releaseTool = r
    })
    resolve(gate)
  })
  let notifyToolRunning
  const toolRunning = new Promise((resolve) => {
    notifyToolRunning = resolve
  })
  const slowTool = tool({
    name: 'slow_step',
    description: 'Slow step',
    input: z.strictObject({ step: z.string() }),
    output: z.strictObject({ step: z.string(), ok: z.boolean() }),
    authorize: () => true,
    execute: async ({ step }) => {
      notifyToolRunning()
      await (await toolStarted)
      return { step, ok: true }
    },
  })
  const app = await createApp({
    tenant,
    authenticate,
    tools: [slowTool],
    resumableSse: true,
    model: {
      script(_request, turn) {
        if (turn === 0) return { tool: 'slow_step', args: { step: 'one' } }
        return 'all done'
      },
    },
  })
  const server = await app.listen(0)
  try {
    // Start in-flight stream
    const primaryPromise = fetch(loopback(server) + '/v1/app', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + session,
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'x-dsh-stream-id': 'live-stream-1',
      },
      body: JSON.stringify({ input: 'run slow step' }),
    }).then((r) => r.text())

    // Wait until tool has started (so status + tool.start are published, but response is not yet)
    await toolRunning

    // Attach a resuming subscriber from Last-Event-ID: 1 while run is still in flight
    const resumedPromise = fetch(loopback(server) + '/v1/app?stream=live-stream-1', {
      method: 'GET',
      headers: {
        authorization: 'Bearer ' + session,
        accept: 'text/event-stream',
        'last-event-id': '1',
      },
    }).then((r) => {
      assert.equal(r.status, 200)
      return r.text()
    })

    // Give subscriber a tick to attach, then release the slow tool
    await new Promise((r) => setTimeout(r, 30))
    releaseTool()

    const [primaryText, resumedText] = await Promise.all([primaryPromise, resumedPromise])
    const primaryFrames = parseSseFrames(primaryText)
    const resumedFrames = parseSseFrames(resumedText)
    assert.ok(primaryFrames.length >= 3)
    assert.deepEqual(
      resumedFrames.map((f) => [f.id, f.event]),
      primaryFrames.slice(1).map((f) => [f.id, f.event]),
      'resumed client must see exact replay-then-live sequence after id=1',
    )
    assert.equal(resumedFrames.at(-1).event, 'response')
    assert.equal(resumedFrames.at(-1).data.text, 'all done')
  } finally {
    await app.close()
  }
})

test('unknown or expired Last-Event-ID emits reset event followed by retained events', async () => {
  let now = 1000
  const hub = createResumableSse({ now: () => now, maxEvents: 2, ttlMs: 5_000, retryMs: 1500 })
  const app = await createApp({
    tenant,
    authenticate,
    resumableSse: hub,
    model: { script: () => 'final answer' },
  })
  const server = await app.listen(0)
  try {
    // Publish 3 events on a buffer of maxEvents=2 so id=1 is evicted
    hub.publish(tenant, 'evicted-stream', { event: 'status', data: JSON.stringify({ status: 'processing' }) })
    hub.publish(tenant, 'evicted-stream', { event: 'progress', data: JSON.stringify({ type: 'knowledge.search' }) })
    hub.publish(tenant, 'evicted-stream', { event: 'response', data: JSON.stringify({ status: 'completed', text: 'ok' }) })

    const res = await fetch(loopback(server) + '/v1/app?stream=evicted-stream', {
      method: 'GET',
      headers: {
        authorization: 'Bearer ' + session,
        accept: 'text/event-stream',
        'last-event-id': '1',
      },
    })
    assert.equal(res.status, 200)
    const frames = parseSseFrames(await res.text())
    assert.equal(frames[0].event, 'reset')
    assert.equal(frames[0].data.lastEventId, '1')
    assert.deepEqual(
      frames.slice(1).map((f) => [f.id, f.event]),
      [
        ['2', 'progress'],
        ['3', 'response'],
      ],
    )

    // Advance clock past TTL so all events expire, then resume and publish a live response
    now = 10_000
    const expiredPromise = fetch(loopback(server) + '/v1/app?stream=evicted-stream', {
      method: 'GET',
      headers: {
        authorization: 'Bearer ' + session,
        accept: 'text/event-stream',
        'last-event-id': '3',
      },
    }).then((r) => {
      assert.equal(r.status, 200)
      return r.text()
    })
    await new Promise((r) => setTimeout(r, 30))
    hub.publish(tenant, 'evicted-stream', { event: 'response', data: JSON.stringify({ status: 'completed', text: 'after-expiry' }) })
    const expiredFrames = parseSseFrames(await expiredPromise)
    assert.equal(expiredFrames[0].event, 'reset')
    assert.equal(expiredFrames[0].data.lastEventId, '3')
    assert.equal(expiredFrames[1].id, '4')
    assert.equal(expiredFrames[1].event, 'response')
    assert.equal(expiredFrames[1].data.text, 'after-expiry')
  } finally {
    await app.close()
  }
  // Caller-owned hub is not closed by app.close()
  assert.equal(hub.size(tenant, 'evicted-stream'), 1)
  hub.close()
})

test('strictly enforces authentication, authorization, and tenant isolation before replaying any events', async () => {
  const sharedHub = createResumableSse({ maxEvents: 20 })
  let allowOp = true
  const appShop = await createApp({
    tenant: 'shop',
    authenticate: (token) => {
      if (token === 'shop-token') return { tenant: 'shop', user: 'alice' }
      if (token === 'other-token') return { tenant: 'other', user: 'bob' }
      return null
    },
    authorizeOperation: () => allowOp,
    resumableSse: sharedHub,
    model: { script: () => 'shop secret' },
  })
  const appOther = await createApp({
    tenant: 'other',
    authenticate: (token) => (token === 'other-token' ? { tenant: 'other', user: 'bob' } : null),
    resumableSse: sharedHub,
    model: { script: () => 'other reply' },
  })
  const shopServer = await appShop.listen(0)
  const otherServer = await appOther.listen(0)
  try {
    // Seed a completed stream under tenant 'shop'
    const seed = await fetch(loopback(shopServer) + '/v1/app', {
      method: 'POST',
      headers: {
        authorization: 'Bearer shop-token',
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'x-dsh-stream-id': 'shared-id',
      },
      body: JSON.stringify({ input: 'secret' }),
    })
    assert.equal(seed.status, 200)
    assert.match(await seed.text(), /shop secret/)

    // 1. Missing bearer token -> 401 UNAUTHORIZED (both GET and POST)
    const unauthGet = await fetch(loopback(shopServer) + '/v1/app?stream=shared-id', {
      method: 'GET',
      headers: { accept: 'text/event-stream', 'last-event-id': '1' },
    })
    assert.equal(unauthGet.status, 401)
    assert.equal(unauthGet.headers.get('www-authenticate'), 'Bearer')

    const unauthPost = await fetch(loopback(shopServer) + '/v1/app', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', 'x-dsh-stream-id': 'shared-id', 'last-event-id': '1' },
      body: JSON.stringify({ input: 'secret' }),
    })
    assert.equal(unauthPost.status, 401)

    // 2. Invalid token -> 403 DENIED before any SSE header or replay
    const badToken = await fetch(loopback(shopServer) + '/v1/app?stream=shared-id', {
      method: 'GET',
      headers: { authorization: 'Bearer bogus', accept: 'text/event-stream', 'last-event-id': '1' },
    })
    assert.equal(badToken.status, 403)
    assert.deepEqual(await badToken.json(), { error: { code: 'DENIED' } })

    // 3. Wrong-tenant token on shopServer -> 403 DENIED
    const crossTenantOnShop = await fetch(loopback(shopServer) + '/v1/app?stream=shared-id', {
      method: 'GET',
      headers: { authorization: 'Bearer other-token', accept: 'text/event-stream', 'last-event-id': '1' },
    })
    assert.equal(crossTenantOnShop.status, 403)
    assert.deepEqual(await crossTenantOnShop.json(), { error: { code: 'DENIED' } })

    // 4. authorizeOperation denies -> 403 DENIED
    allowOp = false
    const deniedOp = await fetch(loopback(shopServer) + '/v1/app?stream=shared-id', {
      method: 'GET',
      headers: { authorization: 'Bearer shop-token', accept: 'text/event-stream', 'last-event-id': '1' },
    })
    assert.equal(deniedOp.status, 403)
    assert.deepEqual(await deniedOp.json(), { error: { code: 'DENIED' } })
    allowOp = true

    // 5. Tenant 'other' on appOther sharing the exact same hub and streamId CANNOT see 'shop' events
    const otherPromise = fetch(loopback(otherServer) + '/v1/app?stream=shared-id', {
      method: 'GET',
      headers: { authorization: 'Bearer other-token', accept: 'text/event-stream', 'last-event-id': '1' },
    }).then((r) => r.text())
    await new Promise((r) => setTimeout(r, 30))
    sharedHub.publish('other', 'shared-id', {
      event: 'response',
      data: JSON.stringify({ status: 'completed', text: 'only-other' }),
    })
    const otherText = await otherPromise
    assert.doesNotMatch(otherText, /shop secret/)
    const otherFrames = parseSseFrames(otherText)
    assert.equal(otherFrames[0].event, 'reset')
    assert.equal(otherFrames[1].data.text, 'only-other')
  } finally {
    await appShop.close()
    await appOther.close()
    sharedHub.close()
  }
})

test('rejects invalid resumableSse config, malformed Last-Event-ID, and malformed stream headers/query', async () => {
  await assert.rejects(
    createApp({ tenant, authenticate, model: { script: () => 'x' }, resumableSse: { maxEvents: 0 } }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    createApp({ tenant, authenticate, model: { script: () => 'x' }, resumableSse: { unknown: 1 } }),
    { code: 'INVALID_INPUT' },
  )

  const app = await createApp({
    tenant,
    authenticate,
    resumableSse: true,
    model: { script: () => 'ok' },
  })
  const server = await app.listen(0)
  try {
    // Malformed Last-Event-ID
    const badId = await fetch(loopback(server) + '/v1/app?stream=s1', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + session, accept: 'text/event-stream', 'last-event-id': 'not-a-number' },
    })
    assert.equal(badId.status, 400)
    assert.deepEqual(await badId.json(), { error: { code: 'INVALID_INPUT' } })

    // Missing stream id on GET
    const missingStream = await fetch(loopback(server) + '/v1/app', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + session, accept: 'text/event-stream' },
    })
    assert.equal(missingStream.status, 400)

    // Unknown query param on GET (e.g. tenant spoofing attempt)
    const extraQuery = await fetch(loopback(server) + '/v1/app?stream=s1&tenant=other', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + session, accept: 'text/event-stream' },
    })
    assert.equal(extraQuery.status, 400)

    // Mismatched query stream vs X-DSH-Stream-Id header
    const mismatch = await fetch(loopback(server) + '/v1/app?stream=s1', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + session, accept: 'text/event-stream', 'x-dsh-stream-id': 's2' },
    })
    assert.equal(mismatch.status, 400)

    // Missing Accept: text/event-stream on GET
    const noAccept = await fetch(loopback(server) + '/v1/app?stream=s1', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + session, accept: 'application/json' },
    })
    assert.equal(noAccept.status, 400)

    // Unsupported method -> 405 with Allow: GET, POST
    const putRes = await fetch(loopback(server) + '/v1/app', {
      method: 'PUT',
      headers: { authorization: 'Bearer ' + session },
    })
    assert.equal(putRes.status, 405)
    assert.equal(putRes.headers.get('allow'), 'GET, POST')
  } finally {
    await app.close()
  }
})
