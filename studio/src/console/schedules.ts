import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { identity, type Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import type { EnterpriseConsole } from './console.js'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const name = z.string().trim().min(1).max(64).regex(/^[^\p{C}]+$/u)
const number = z.int().nonnegative()
const rule = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('interval'), minutes: z.int().min(1).max(10080) }),
  z.strictObject({
    kind: z.literal('daily'), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    zone: z.enum(['UTC', 'UTC+08:00']),
  }),
])
const fields = { name, app: id, user: id, input: z.string().trim().min(1).max(2000), rule }
const base = { scheduleVersion: number, version: z.int().positive().optional() }
const command = z.discriminatedUnion('type', [
  z.strictObject({ ...base, ...fields, type: z.literal('scheduleCreate') }),
  z.strictObject({ ...base, type: z.literal('schedulePause'), id }),
  z.strictObject({ ...base, type: z.literal('scheduleResume'), id }),
  z.strictObject({ ...base, type: z.literal('scheduleRemove'), id }),
  z.strictObject({ ...base, type: z.literal('scheduleRun'), id }),
  z.strictObject({ ...base, type: z.literal('scheduleResolve'), id, requestId: id }),
])
export type StudioScheduleCommand = z.input<typeof command>
const lastRun = z.strictObject({
  requestId: id, startedAt: number, finishedAt: number.optional(),
  status: z.enum(['running', 'ok', 'failed', 'unknown']),
  code: id.optional(), revision: number.optional(), approvalId: id.optional(),
})
const job = z.strictObject({
  ...fields, id, owner: id, enabled: z.boolean(), nextAt: number, last: lastRun.optional(),
})
const action = z.enum(['scheduleCreate', 'schedulePause', 'scheduleResume', 'scheduleRemove',
  'scheduleRun', 'scheduleResolve', 'tick', 'ok', 'failed'])
const audit = z.strictObject({
  action, at: number, actor: id.nullable(), id, name, user: id, app: id,
  requestId: id.optional(), code: id.optional(),
})
const storage = z.strictObject({
  tenant: id, version: number, jobs: z.array(job).max(64), events: z.array(audit).max(200),
})
type Data = z.output<typeof storage>
type Job = z.output<typeof job>
type Receipt = z.output<typeof lastRun>
type Snapshot = Awaited<ReturnType<EnterpriseConsole['view']>>
type Guard = () => Promise<void>
export interface StudioSchedulerOptions {
  console: EnterpriseConsole
  store: CheckpointStore
  /** Same per-member entitlement check as the employee service. Must honor cancellation. */
  allow: (who: Principal, app: string, signal: AbortSignal) => boolean | Promise<boolean>
  onError?: (error: AppError) => void | Promise<void>
}

function deny(): never { throw new AppError('DENIED') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }
function nextTime(rule: Job['rule'], now: number, previous?: number) {
  if (rule.kind === 'interval') {
    const period = rule.minutes * 60000
    if (previous == null) return now + period
    return previous > now ? previous : previous + (Math.floor((now - previous) / period) + 1) * period
  }
  const offset = rule.zone === 'UTC' ? 0 : 480
  const [hours, minutes] = rule.time.split(':').map(Number)
  const day = 86400000
  const today = Math.floor((now + offset * 60000) / day) * day + (hours * 60 + minutes - offset) * 60000
  return today > now ? today : today + day
}

// Never export raw upstream exceptions, inputs or model outputs in the event history.
function record(data: Data, row: Job, actor: string | null, op: z.output<typeof action>, run?: Receipt) {
  data.events.unshift({ id: row.id, name: row.name, app: row.app, user: row.user,
    actor, at: Date.now(), action: op, requestId: run?.requestId, code: run?.code })
  if (data.events.length > 200) data.events.pop()
}
const expired = (r: Receipt) => r.status === 'running' && Date.now() - r.startedAt >= 90000

/** One durable schedule partition per tenant. Construction never starts a timer. */
export function createStudioScheduler({ console: instance, store, allow, onError }: StudioSchedulerOptions) {
  const tenant = instance?.tenant
  if (!id.safeParse(tenant).success || typeof allow !== 'function' ||
      typeof instance?.runPublished !== 'function' || typeof instance?.view !== 'function' ||
      typeof store?.read !== 'function' || typeof store.compareAndSwap !== 'function')
    throw new AppError('INVALID_INPUT')
  if (store.tenant !== undefined && store.tenant !== tenant) deny()
  const key = 'schedules.v1.' + createHash('sha256').update(tenant).digest('hex')

  async function read() {
    const raw = await store.read(key)
    let data: Data
    try {
      data = raw === null ? { tenant, version: 0, jobs: [], events: [] } : storage.parse(JSON.parse(raw))
      if (data.tenant !== tenant || new Set(data.jobs.map(row => row.id)).size !== data.jobs.length) deny()
    } catch { throw new AppError('RUNTIME_FAILED') }
    return { raw, data }
  }
  async function save(raw: string | null, data: Data) {
    data.version++
    return (await store.compareAndSwap(key, raw, JSON.stringify(storage.parse(data)))) === true
  }
  async function admin(p: Principal, snapshot?: Snapshot) {
    if (p.tenant !== tenant) deny()
    const state = snapshot ?? await instance.view(p)
    if (state.tenant !== tenant || state.actor !== p.user || state.role !== 'admin') deny()
    return state
  }
  /** Only pass a snapshot freshly obtained by the trusted host for this same request. */
  async function view(who: Principal, snapshot?: Snapshot) {
    await admin(identity(who), snapshot)
    const { data } = await read()
    return { ...data, jobs: data.jobs.map(row => ({ ...row, needsReview: !!row.last && expired(row.last) })) }
  }
  async function permitted(row: Job, signal: AbortSignal) {
    signal.throwIfAborted()
    const state = await admin({ tenant, user: row.owner })
    if (state.policy.paused || !state.members.some(m => m.active && m.role === 'member' && m.id === row.user) ||
        !state.apps.some(a => a.enabled && a.id === row.app) ||
        !state.studio.installed.some(a => a.published && a.id === row.app)) deny()
    if ((await allow({ tenant, user: row.user }, row.app, signal)) !== true) deny()
    signal.throwIfAborted()
  }
  async function finish(row: Job, result: Receipt) {
    // A CAS conflict here retries only the metadata write, never the invocation.
    for (let attempt = 0; attempt < 8; attempt++) {
      const { raw, data } = await read()
      const fresh = data.jobs.find(j => j.id === row.id)
      if (!fresh || fresh.last?.requestId !== result.requestId || fresh.last.status !== 'running') conflict()
      fresh.last = result
      if (result.status !== 'ok') fresh.enabled = false
      if (fresh.enabled) fresh.nextAt = nextTime(fresh.rule, Date.now(), fresh.nextAt)
      record(data, fresh, null, result.status === 'ok' ? 'ok' : 'failed', result)
      if (await save(raw, data)) return
    }
    conflict()
  }
  async function dispatch(
    raw: string | null, data: Data, row: Job, caller: AbortSignal, manual?: Principal, guard?: Guard,
  ) {
    if (!row.enabled || row.last?.status === 'running') conflict()
    const signal = AbortSignal.any([caller, AbortSignal.timeout(60000)])
    const run: Receipt = { requestId: 'schedule_' + randomUUID(), startedAt: Date.now(), status: 'running' }
    row.last = run
    row.nextAt = nextTime(row.rule, run.startedAt, row.nextAt)
    record(data, row, manual?.user ?? null, manual ? 'scheduleRun' : 'tick', run)
    await guard?.()
    signal.throwIfAborted()
    // A worker crash leaves a visible claim. No lease takeover or implicit replay.
    if (!await save(raw, data)) {
      if (manual) conflict()
      return // Another worker won the claim or a newer action changed the schedule.
    }
    const authorize = async () => {
      await guard?.()
      if (manual) await admin(manual)
      await permitted(row, signal)
      const fresh = (await read()).data.jobs.find(j => j.id === row.id)
      return fresh?.enabled === true && fresh.last?.requestId === run.requestId && fresh.last.status === 'running'
    }
    try {
      const result = await instance.runPublished({ tenant, user: row.user },
        { id: row.app, requestId: run.requestId, input: row.input }, authorize, signal)
      run.status = 'ok'
      run.revision = result.revision
      if (result.approvalId) run.approvalId = result.approvalId
    } catch (error) {
      run.status = 'failed'
      run.code = signal.aborted ? 'ABORTED' : error instanceof AppError ? error.code : 'RUNTIME_FAILED'
    }
    run.finishedAt = Date.now()
    await finish(row, run)
    return run
  }

  async function manage(who: Principal, input: StudioScheduleCommand, guard?: Guard,
    signal: AbortSignal = AbortSignal.timeout(60000)) {
    const p = identity(who)
    const parsed = command.safeParse(input)
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    const cmd = parsed.data
    signal.throwIfAborted()
    await guard?.()
    const snapshot = await admin(p)
    const { raw, data } = await read()
    if (cmd.scheduleVersion !== data.version) conflict()
    if (['scheduleCreate', 'scheduleRun', 'scheduleResume'].includes(cmd.type)) {
      if (snapshot.policy.paused) deny()
      if (cmd.version !== undefined && cmd.version !== snapshot.version) conflict()
    }
    let row: Job
    if (cmd.type === 'scheduleCreate') {
      if (data.jobs.length >= 64) throw new AppError('QUOTA_EXCEEDED')
      row = { id: randomUUID(), owner: p.user, name: cmd.name, user: cmd.user, app: cmd.app,
        input: cmd.input, rule: cmd.rule, enabled: true, nextAt: nextTime(cmd.rule, Date.now()) }
      await permitted(row, signal)
      data.jobs.unshift(row)
    } else {
      row = data.jobs.find(j => j.id === cmd.id) ?? conflict()
      if (cmd.type === 'scheduleRun') {
        const last = await dispatch(raw, data, row, signal, p, guard) ?? conflict()
        await guard?.()
        await admin(p)
        return { id: row.id, last }
      }
      if (cmd.type === 'schedulePause') {
        if (!row.enabled) conflict()
        row.enabled = false
      } else if (cmd.type === 'scheduleResolve') {
        if (!row.last || row.last.requestId !== cmd.requestId || !expired(row.last)) conflict()
        row.enabled = false
        row.last.status = 'unknown'
      } else {
        if (row.last?.status === 'running') conflict()
        if (cmd.type === 'scheduleRemove') data.jobs.splice(data.jobs.indexOf(row), 1)
        else {
          if (row.enabled) conflict()
          row.owner = p.user
          await permitted(row, signal)
          row.enabled = true
          row.nextAt = nextTime(row.rule, Date.now())
        }
      }
    }
    record(data, row, p.user, cmd.type, cmd.type === 'scheduleResolve' ? row.last : undefined)
    await guard?.()
    await admin(p)
    signal.throwIfAborted()
    if (!await save(raw, data)) conflict()
    return { id: row.id, last: undefined }
  }

  async function tick(signal: AbortSignal = new AbortController().signal) {
    signal.throwIfAborted()
    const now = Date.now()
    const runs: Receipt[] = []
    const due = (await read()).data.jobs.filter(row => row.enabled && row.last?.status !== 'running' && row.nextAt <= now)
    for (const task of due.sort((a, b) => a.nextAt - b.nextAt)) {
      signal.throwIfAborted()
      const { raw, data } = await read()
      const row = data.jobs.find(j => j.id === task.id)
      if (!row?.enabled || row.last?.status === 'running' || row.nextAt !== task.nextAt) continue
      const run = await dispatch(raw, data, row, signal)
      if (run) runs.push(run)
    }
    return runs
  }
  let started = false
  function start(intervalMs = 15000) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 3600000) throw new AppError('INVALID_INPUT')
    if (started) conflict()
    started = true
    const controller = new AbortController()
    let pending: Promise<void> | undefined
    function poll() {
      if (pending || controller.signal.aborted) return
      pending = scan().finally(() => { pending = undefined })
    }
    async function scan() {
      try { await tick(controller.signal) }
      catch {
        if (!controller.signal.aborted) {
          try { await onError?.(new AppError('RUNTIME_FAILED')) } catch { /* keep the poller alive */ }
        }
      }
    }
    const timer = setInterval(poll, intervalMs)
    timer.unref()
    poll()
    let stopped: Promise<void> | undefined
    return () => {
      if (stopped) return stopped
      clearInterval(timer)
      controller.abort()
      stopped = (pending ?? Promise.resolve()).finally(() => { started = false })
      return stopped
    }
  }
  return Object.freeze({ tenant, view, manage, tick, start })
}
export type StudioScheduler = ReturnType<typeof createStudioScheduler>
