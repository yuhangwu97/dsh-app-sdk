import test from 'node:test'
import assert from 'node:assert/strict'
import { createResumableSse, formatResumableSseEvent, lastEventIdOf } from '../dist/gateway/index.js'

test('resumable SSE assigns monotonic ids and replays strictly after Last-Event-ID', () => {
  let now = 1000
  const hub = createResumableSse({ now: () => now, maxEvents: 5, ttlMs: 10_000, retryMs: 2000 })
  const first = hub.publish('shop', 'run-1', { event: 'text.delta', data: 'a' })
  const second = hub.publish('shop', 'run-1', { event: 'text.delta', data: 'b' })
  const third = hub.publish('shop', 'run-1', { event: 'run.finish', data: '{"ok":true}' })
  assert.deepEqual([first.id, second.id, third.id], ['1', '2', '3'])
  assert.equal(first.retry, 2000)
  assert.deepEqual(hub.replay('shop', 'run-1').events.map((event) => event.id), ['1', '2', '3'])
  assert.deepEqual(hub.replay('shop', 'run-1', '1').events.map((event) => event.id), ['2', '3'])
  assert.deepEqual(hub.replay('shop', 'run-1', '3').events, [])
  assert.equal(hub.replay('shop', 'run-1', '1').reset, false)
  assert.equal(hub.size('shop', 'run-1'), 3)
})

test('resume replays missed events then delivers live events with no duplicate or missing event', () => {
  const hub = createResumableSse({ maxEvents: 20, retryMs: 1000 })
  hub.publish('shop', 'run-2', { event: 'text.delta', data: '1' })
  hub.publish('shop', 'run-2', { event: 'text.delta', data: '2' })
  const live = []
  const resumed = hub.resume('shop', 'run-2', '1', (event) => { live.push(event.id) })
  assert.deepEqual(resumed.events.map((event) => event.id), ['2'])
  assert.equal(resumed.reset, false)
  const next = hub.publish('shop', 'run-2', { event: 'text.delta', data: '3' })
  assert.equal(next.id, '3')
  assert.deepEqual(live, ['3'])
  resumed.unsubscribe()
  hub.publish('shop', 'run-2', { event: 'text.delta', data: '4' })
  assert.deepEqual(live, ['3'], 'unsubscribed listeners receive no more events')
})

test('unknown or expired Last-Event-ID replays the retained buffer with reset; TTL and buffer are bounded', () => {
  let now = 1000
  const hub = createResumableSse({ now: () => now, maxEvents: 2, ttlMs: 1000 })
  const one = hub.publish('shop', 'run-3', { data: 'a' })
  const two = hub.publish('shop', 'run-3', { data: 'b' })
  const three = hub.publish('shop', 'run-3', { data: 'c' })
  assert.deepEqual([one.id, two.id, three.id], ['1', '2', '3'])
  assert.deepEqual(hub.replay('shop', 'run-3').events.map((event) => event.id), ['2', '3'])
  const unknown = hub.replay('shop', 'run-3', '0')
  assert.equal(unknown.reset, true)
  assert.deepEqual(unknown.events.map((event) => event.id), ['2', '3'])
  now = 2500
  assert.equal(hub.size('shop', 'run-3'), 0)
  const expired = hub.replay('shop', 'run-3', '3')
  assert.equal(expired.reset, true)
  assert.deepEqual(expired.events, [])
  const resumed = hub.resume('shop', 'run-3', '3', () => {})
  assert.equal(resumed.reset, true)
  assert.deepEqual(resumed.events, [])
  assert.equal(hub.publish('shop', 'run-3', { data: 'd' }).id, '4')
})

test('streams are tenant-scoped and publish validates tenants, streams and events', () => {
  let now = 5000
  const hub = createResumableSse({ now: () => now })
  hub.publish('shop', 'run-4', { event: 'text.delta', data: 'shop-data' })
  assert.deepEqual(hub.replay('other', 'run-4').events, [])
  assert.equal(hub.size('other', 'run-4'), 0)
  const live = []
  const resumed = hub.resume('other', 'run-4', undefined, (event) => { live.push(event) })
  assert.deepEqual(resumed.events, [])
  hub.publish('shop', 'run-4', { event: 'text.delta', data: 'more' })
  assert.deepEqual(live, [], 'another tenant listener never sees the shop stream')
  assert.deepEqual(hub.replay('shop', 'run-4').events.map((event) => event.data), ['shop-data', 'more'])
  assert.throws(() => hub.publish('bad\u0001tenant', 'run', { data: 'x' }), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => hub.publish('shop', '', { data: 'x' }), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => hub.publish('shop', 'run-4', { data: 1 }), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => hub.replay('shop', 'run-4', 'not-an-id'), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => createResumableSse({ maxEvents: 0 }), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => createResumableSse({ ttlMs: 0 }), (error) => error.code === 'INVALID_INPUT')
})

test('event formatting and Last-Event-ID header parsing are safe and bounded', () => {
  let now = 1000
  const hub = createResumableSse({ now: () => now, retryMs: 3000 })
  const event = hub.publish('shop', 'run-5', { event: 'text.delta', data: 'line1\nline2' })
  const text = formatResumableSseEvent(event)
  assert.equal(text, 'id: 1\nevent: text.delta\ndata: line1\ndata: line2\nretry: 3000\n\n')
  assert.equal(lastEventIdOf({ headers: { 'last-event-id': '2' } }), '2')
  assert.equal(lastEventIdOf({ headers: { 'Last-Event-ID': ['3'] } }), '3')
  assert.equal(lastEventIdOf({ headers: {} }), undefined)
  assert.equal(lastEventIdOf({ headers: { 'last-event-id': 'bad' } }), undefined)
  hub.close()
  assert.deepEqual(hub.replay('shop', 'run-5').events, [])
  assert.equal(hub.publish('shop', 'run-5', { data: 'after-close' }).id, '1')
})
