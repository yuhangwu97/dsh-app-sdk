import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'

const id = z.string().regex(/^[\w-]{1,64}$/)
const secret = z.string().regex(/^[!-~]{32,256}$/)
const endpoint = z.strictObject({ id, name: z.string().trim().min(1).max(80), app: id, secret })
const config = z.strictObject({
  sources: z.array(endpoint.extend({ user: id })).max(20).default([]),
  targets: z.array(endpoint.extend({
    url: z.string().max(2048).refine(value => {
      const u = URL.parse(value)
      return u?.protocol === 'https:' && !u.username && !u.password && !/[#\\\s]/.test(value)
    }),
  })).max(20).default([]),
})
export type StudioWebhooks = z.input<typeof config>
const version = z.int().positive()
export const webhookActions = [
  z.strictObject({ type: z.literal('webhookToggle'), version, id, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('webhookTest'), version, id }),
  z.strictObject({ type: z.literal('webhookRetry'), version, id }),
] as const
const item = z.strictObject({
  id, target: id, fingerprint: id, app: id, at: z.iso.datetime(), generation: z.int().nonnegative(),
  type: z.enum(['ping', 'run.ok', 'run.failed']),
  requestId: id.optional(), revision: version.optional(), code: id.optional(),
})
export const webhookData = z.strictObject({
  disabled: z.array(id).max(40), queue: z.array(item).max(100),
  evicted: z.int().nonnegative().default(0),
})
type State = z.output<typeof webhookData>
type Item = z.output<typeof item>
type Snapshot = { webhooks: State; policy: { paused: boolean } }
type Message = { tenant: string; endpoint: string; event: string; body: string }
export type StudioWebhookHeaders = {
  'x-dsh-time': string; 'x-dsh-event': string; 'x-dsh-signature': string
}
function denied(): never { throw new AppError('DENIED') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }
function mac(key: string, m: Message, timestamp: string) {
  if (![m.tenant, m.endpoint, m.event].every(v => id.safeParse(v).success) ||
      typeof m.body !== 'string' || !secret.safeParse(key).success) throw new AppError('INVALID_INPUT')
  return createHmac('sha256', key)
    .update(['v1', m.tenant, m.endpoint, m.event, timestamp, m.body].join('\n')).digest('hex')
}
export function signStudioWebhook(key: string, message: Message): StudioWebhookHeaders {
  const time = String(Math.floor(Date.now() / 1000))
  return { 'x-dsh-time': time, 'x-dsh-event': message.event, 'x-dsh-signature': 'v1=' + mac(key, message, time) }
}
export function verifyStudioWebhook(key: string, message: Omit<Message, 'event'>, headers: StudioWebhookHeaders) {
  try {
    const time = headers['x-dsh-time']
    const sig = headers['x-dsh-signature']
    if (typeof time !== 'string' || !/^\d{10}$/.test(time) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(time)) > 300 ||
      typeof sig !== 'string' || !/^v1=[0-9a-f]{64}$/.test(sig)) return false
    const expected = mac(key, { ...message, event: headers['x-dsh-event'] }, time)
    return timingSafeEqual(Buffer.from(expected), Buffer.from(sig.slice(3)))
  } catch { return false }
}
// Inbound source events: a running claim is short-lived so a crashed worker can be
// retried, a failed attempt is retryable, and a completed outcome is retained to
// make duplicate deliveries idempotent beyond the signature replay window.
const eventWindow = 610_000
const completedWindow = 24 * 60 * 60 * 1000
const eventCapacity = 512
const eventRecord = z.strictObject({
  id, state: z.enum(['running', 'failed', 'completed']), until: z.int().positive(),
  requestId: id.optional(), revision: version.optional(),
})
const eventRecords = z.array(eventRecord).max(eventCapacity)
type EventRecord = z.infer<typeof eventRecord>

const receipt = z.strictObject({
  id, generation: z.int().nonnegative(), attempts: version, lease: id, due: z.int().nonnegative(),
  status: z.enum(['sending', 'delivered', 'retry', 'failed']), http: z.int().optional(),
})
const receipts = z.array(receipt).max(100)
type Receipt = z.infer<typeof receipt>
const digest = (fields: string[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const same = (i: Item, r: Receipt) => i.id === r.id && i.generation === r.generation

export function webhookCenter(tenant: string, store: CheckpointStore, options?: StudioWebhooks,
  localReceiver = false) {
  const parsed = config.safeParse(options ?? {})
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const { sources, targets } = parsed.data
  const endpoints = [...sources, ...targets]
  if (new Set(endpoints.map(e => e.id)).size !== endpoints.length ||
      new Set(endpoints.map(e => e.secret)).size !== endpoints.length) throw new AppError('INVALID_INPUT')
  const ledger = 'studio.hooks.' + digest([tenant])
  const fingerprint = (t: typeof targets[number]) => digest([t.id, t.app, t.url])
  const target = (i: Item) => targets.find(t => fingerprint(t) === i.fingerprint)
  const read = async () => {
    const raw = await store.read(ledger)
    return { raw, rows: raw === null ? [] : receipts.parse(JSON.parse(raw)) }
  }
  function append(state: State, t: typeof targets[number], event: Pick<Item, 'type' | 'requestId' | 'revision' | 'code'>) {
    state.queue.unshift({ id: randomUUID(), target: t.id, app: t.app, fingerprint: fingerprint(t),
      at: new Date().toISOString(), generation: 0, ...event })
    if (state.queue.length > 100) { state.queue.pop(); state.evicted++ }
  }
  function enqueue(data: Snapshot, run: { app: string; status: string; revision: number; requestId: string; code?: string }) {
    if (data.policy.paused || !['ok', 'failed'].includes(run.status)) return
    for (const t of targets) if (t.app === run.app && !data.webhooks.disabled.includes(t.id))
      append(data.webhooks, t, { type: run.status === 'ok' ? 'run.ok' : 'run.failed',
        requestId: run.requestId, revision: run.revision, code: run.code })
  }
  async function view(state: State) {
    const { rows } = await read()
    return {
      endpoints: endpoints.map(({ id, name, app, ...other }) => ({ id, name, app,
        user: 'user' in other ? other.user : null, enabled: !state.disabled.includes(id) })),
      localReceiver, evicted: state.evicted,
      events: state.queue.map(i => {
        const r = rows.find(row => same(i, row))
        const { fingerprint: _, ...event } = i
        return { ...event, attempts: r?.attempts ?? 0, http: r?.http ?? null, due: r?.due ?? null,
          status: target(i) ? r?.status ?? 'pending' : 'orphan' }
      }),
    }
  }
  function change(state: State, cmd: z.infer<typeof webhookActions[number]>, failed?: string) {
    if (cmd.type === 'webhookToggle') {
      if (!endpoints.some(t => t.id === cmd.id)) denied()
      state.disabled = state.disabled.filter(id => endpoints.some(e => e.id === id) && id !== cmd.id)
      if (!cmd.enabled) state.disabled.push(cmd.id)
      return
    }
    if (cmd.type === 'webhookTest') {
      const t = targets.find(t => t.id === cmd.id) ?? denied()
      if (state.disabled.includes(t.id)) denied()
      append(state, t, { type: 'ping' })
      return
    }
    const i = state.queue.find(i => i.id === cmd.id) ?? conflict()
    if (!target(i) || state.disabled.includes(i.target) || failed !== i.id + ':' + i.generation) conflict()
    i.generation++
  }
  async function failed(id: string) {
    const row = (await read()).rows.find(r => r.id === id && r.status === 'failed') ?? conflict()
    return row.id + ':' + row.generation
  }
  // Separate delivery receipts keep transport retries from invalidating an editor's tenant revision.
  async function flush(load: () => Promise<{ data: Snapshot }>, signal?: AbortSignal) {
    if (!targets.length) return 0
    const { raw, rows } = await read()
    const { data } = await load()
    if (data.policy.paused) return 0
    const { queue, disabled } = data.webhooks
    const i = [...queue].reverse().find(i => {
      const row = rows.find(r => same(i, r))
      return !disabled.includes(i.target) && target(i) && (!row ||
        (['sending', 'retry'].includes(row.status) && row.due <= Date.now()))
    })
    if (!i) return 0
    const t = target(i)!
    const attempts = (rows.find(r => same(i, r))?.attempts ?? 0) + 1
    const claim: Receipt = { id: i.id, generation: i.generation, lease: randomUUID(),
      status: 'sending', attempts, due: Date.now() + 30000 }
    const next = [claim, ...rows.filter(r => r.id !== i.id && queue.some(e => same(e, r)))]
    signal?.throwIfAborted()
    if (!await store.compareAndSwap(ledger, raw, JSON.stringify(next))) return 0
    const fresh = (await load()).data
    if (fresh.policy.paused || fresh.webhooks.disabled.includes(t.id) ||
        !fresh.webhooks.queue.some(e => same(e, claim))) return 0
    const { fingerprint: _, generation: _generation, ...event } = i
    const body = JSON.stringify({ tenant, ...event })
    const message = { tenant, endpoint: t.id, event: i.id, body }
    const headers = signStudioWebhook(t.secret, message)
    let http: number | undefined
    try {
      signal?.throwIfAborted()
      if (localReceiver) http = verifyStudioWebhook(t.secret, message, headers) ? 204 : 403
      else {
        const timeout = AbortSignal.timeout(5000)
        const response = await fetch(t.url, { method: 'POST', redirect: 'manual', body,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          headers: { 'content-type': 'application/json', ...headers } })
        http = response.status
        await response.body?.cancel().catch(() => {})
      }
    } catch { /* Transport errors and URLs must stay private. */ }
    const delivered = http && http >= 200 && http < 300
    const retry = !delivered && attempts < 4 && (!http || http >= 500 || [408, 429].includes(http))
    for (let n = 0; n < 8; n++) {
      const latest = await read()
      const row = latest.rows.find(r => r.lease === claim.lease)
      if (!row) break
      row.status = delivered ? 'delivered' : retry ? 'retry' : 'failed'
      row.http = http
      row.due = retry ? Date.now() + [5000, 30000, 120000][attempts - 1] : 0
      if (await store.compareAndSwap(ledger, latest.raw, JSON.stringify(latest.rows))) break
    }
    return 1
  }

  // The signature is verified before the body is parsed or any idempotency state is
  // read. Source events never reserve an "accepted" slot before the run outcome.
  function verify(source: string, headers: StudioWebhookHeaders, body: string) {
    const s = sources.find(e => e.id === source) ?? denied()
    if (!verifyStudioWebhook(s.secret, { tenant, endpoint: source, body }, headers)) denied()
    const event = headers['x-dsh-event']
    const requestId = 'wh_' + digest([tenant, source, event]).slice(0, 48)
    return { app: s.app, user: s.user, requestId, event }
  }

  async function events(source: string) {
    const key = 'studio.webhooks.v2.' + digest([tenant, source])
    const raw = await store.read(key)
    let rows: EventRecord[]
    try {
      rows = raw === null ? [] : eventRecords.parse(JSON.parse(raw))
    } catch {
      throw new AppError('RUNTIME_FAILED')
    }
    const now = Date.now()
    return { key, raw, rows: rows.filter(row => row.until > now) }
  }

  function evictable(rows: EventRecord[]) {
    let index = -1
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].state === 'running') continue
      if (index === -1 || rows[i].until < rows[index].until) index = i
    }
    return index
  }

  /**
   * Claim one source event. A completed outcome is returned without dispatch; a
   * duplicate in flight conflicts; a failed attempt is retried. Expired rows are
   * pruned before capacity checks and the oldest finished row is evicted when full.
   */
  async function claim(source: string, event: string, requestId: string) {
    for (let n = 0; n < 8; n++) {
      const { key, raw, rows } = await events(source)
      const existing = rows.find(row => row.id === event)
      if (existing?.state === 'completed') {
        if (existing.requestId !== requestId || existing.revision === undefined) conflict()
        return { state: 'completed' as const, result: { requestId, revision: existing.revision } }
      }
      if (existing?.state === 'running') conflict()
      const now = Date.now()
      let next: EventRecord[]
      if (existing?.state === 'failed') {
        existing.state = 'running'
        existing.until = now + eventWindow
        next = rows
      } else {
        next = [...rows]
        if (next.length >= eventCapacity) {
          const index = evictable(next)
          if (index < 0) throw new AppError('TENANT_BUSY')
          next.splice(index, 1)
        }
        next.push({ id: event, state: 'running', until: now + eventWindow })
      }
      if (await store.compareAndSwap(key, raw, JSON.stringify(next))) return { state: 'claimed' as const }
    }
    throw new AppError('TENANT_BUSY')
  }

  // Persist a completed outcome so a duplicate delivery returns the same response
  // without re-running the app. If the running row expired during a long run, append
  // the outcome record instead of forgetting it.
  async function complete(source: string, event: string, response: { requestId: string; revision: number }) {
    for (let n = 0; n < 8; n++) {
      const { key, raw, rows } = await events(source)
      const existing = rows.find(row => row.id === event)
      const now = Date.now()
      if (existing?.state === 'completed') {
        if (existing.requestId === response.requestId && existing.revision === response.revision) return
        conflict()
      }
      let next: EventRecord[]
      if (existing?.state === 'running') {
        existing.state = 'completed'
        existing.until = now + completedWindow
        existing.requestId = response.requestId
        existing.revision = response.revision
        next = rows
      } else {
        next = [...rows]
        if (next.length >= eventCapacity) {
          const index = evictable(next)
          if (index < 0) throw new AppError('TENANT_BUSY')
          next.splice(index, 1)
        }
        next.push({ id: event, state: 'completed', until: now + completedWindow, ...response })
      }
      if (await store.compareAndSwap(key, raw, JSON.stringify(next))) return
    }
    throw new AppError('TENANT_BUSY')
  }

  // A failed attempt becomes retryable; a storage failure here leaves the running
  // claim to expire at eventWindow, so the sender can retry after that window.
  async function fail(source: string, event: string) {
    for (let n = 0; n < 8; n++) {
      const { key, raw, rows } = await events(source)
      const existing = rows.find(row => row.id === event && row.state === 'running')
      if (existing === undefined) return
      existing.state = 'failed'
      existing.until = Date.now() + eventWindow
      if (await store.compareAndSwap(key, raw, JSON.stringify(rows))) return
    }
  }
  return { enabled: endpoints.length > 0, enqueue, view, change, failed, flush, verify, claim, complete, fail }
}
