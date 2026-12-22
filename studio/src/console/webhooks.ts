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

  async function accept(source: string, headers: StudioWebhookHeaders, body: string) {
    const s = sources.find(e => e.id === source) ?? denied()
    if (!verifyStudioWebhook(s.secret, { tenant, endpoint: source, body }, headers)) denied()
    const event = headers['x-dsh-event']
    const requestId = 'wh_' + digest([tenant, source, event]).slice(0, 48)
    const inbox = 'studio.inbox.' + digest([tenant, source])
    for (let n = 0; n < 8; n++) {
      const raw = await store.read(inbox)
      const now = Date.now()
      const rows = raw === null ? [] : z.array(z.strictObject({ id, until: z.int() })).max(512)
        .parse(JSON.parse(raw)).filter(r => r.until > now)
      if (rows.some(r => r.id === event)) conflict()
      if (rows.length >= 512) throw new AppError('TENANT_BUSY')
      rows.push({ id: event, until: now + 610000 })
      if (await store.compareAndSwap(inbox, raw, JSON.stringify(rows))) return { app: s.app, user: s.user, requestId }
    }
    throw new AppError('TENANT_BUSY')
  }
  return { enabled: endpoints.length > 0, enqueue, view, change, failed, flush, accept }
}
