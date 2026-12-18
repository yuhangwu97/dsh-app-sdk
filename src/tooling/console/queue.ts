import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { identity, type Principal } from '../../contracts/principal.js'
import type { CheckpointStore } from '../../contracts/storage.js'
import type { EnterpriseConsole } from './console.js'
import { input } from './invocation.js'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const count = z.int().nonnegative()
const spec = z.strictObject({
  key: digest, concurrency: z.int().min(1).max(8).default(2),
  maxAttempts: z.int().min(1).max(6).default(3),
})
export type StudioQueueConfig = z.input<typeof spec>
const status = z.enum(['waiting', 'running', 'retry', 'done', 'dead', 'review', 'cancelled', 'resolved'])
const command = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('enqueue'), id, app: id, user: id, input,
    delaySeconds: z.int().min(0).max(604800).default(0), version: count.optional() }),
  z.strictObject({ type: z.literal('queueRetry'), id, queueVersion: count, version: count.optional() }),
  z.strictObject({ type: z.literal('queueCancel'), id, queueVersion: count, version: count.optional() }),
  z.strictObject({ type: z.literal('queueResolve'), id, queueVersion: count, version: count.optional(), reference: id }),
])
export type StudioQueueCommand = z.input<typeof command>
const job = z.strictObject({
  id, owner: id, user: id, app: id, revision: count, requestId: id,
  scope: digest, fingerprint: digest, body: z.string().max(17000).optional(),
  status, attempts: count, cycle: count, createdAt: count, updatedAt: count, due: count,
  claim: id.optional(), code: id.optional(), approvalId: id.optional(), reference: id.optional(),
})
const entry = z.strictObject({
  id, requestId: id, app: id, at: count, actor: id.nullable(), status, code: id.optional(), reference: id.optional(),
})
const capacity = 256
const schema = z.strictObject({ tenant: id, version: count, jobs: z.array(job).max(capacity + 100), events: z.array(entry).max(500) })
type Data = z.infer<typeof schema>
type Job = z.infer<typeof job>
type Guard = () => Promise<void>
export interface StudioQueueOptions {
  console: EnterpriseConsole
  store: CheckpointStore
  config: StudioQueueConfig
  allow: (member: Principal, app: string, signal: AbortSignal) => boolean | Promise<boolean>
  onError?: (error: AppError) => void | Promise<void>
}

function denied(): never { throw new AppError('DENIED') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }
function summary(row: Job) {
  const { body, scope, claim, fingerprint, ...safe } = row
  return safe
}
function record(data: Data, row: Job, actor: string | null) {
  row.updatedAt = Date.now()
  data.events.unshift({ id: row.id, app: row.app, requestId: row.requestId, at: row.updatedAt,
    status: row.status, actor, code: row.code, reference: row.reference })
  if (data.events.length > 500) data.events.pop()
}
const terminal = (row: Job) => ['done', 'cancelled', 'resolved'].includes(row.status)
const digestOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** A bounded tenant partition. The checkpoint journal fences execution across workers. */
export function createStudioQueue({ console: instance, store, allow, config, onError }: StudioQueueOptions) {
  const tenant = instance?.tenant
  const parsed = spec.safeParse(config)
  if (!parsed.success || !id.safeParse(tenant).success || typeof allow !== 'function' ||
      typeof store?.read !== 'function' || typeof store.compareAndSwap !== 'function') throw new AppError('INVALID_INPUT')
  if (store.tenant !== undefined && store.tenant !== tenant) denied()
  if (!instance.recoveryEnabled) throw new AppError('NOT_CONFIGURED')
  const { concurrency, maxAttempts } = parsed.data
  const key = createHmac('sha256', Buffer.from(parsed.data.key, 'hex')).update('studio.queue.v1.' + tenant).digest()
  const partition = 'studio.queue.v1.' + digestOf(tenant)
  function seal(value: string, aad: string) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(aad))
    const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString('base64')
  }
  function open(row: Job) {
    try {
      const bytes = Buffer.from(row.body!, 'base64')
      const decoder = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 })
      decoder.setAAD(Buffer.from(row.requestId + row.scope))
      decoder.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decoder.update(bytes.subarray(28)), decoder.final()]).toString('utf8')
    } catch { throw new AppError('NOT_CONFIGURED') }
  }
  async function read() {
    const raw = await store.read(partition)
    try {
      const data: Data = raw === null ? { tenant, version: 0, jobs: [], events: [] } : schema.parse(JSON.parse(raw))
      if (data.tenant !== tenant || new Set(data.jobs.map(j => j.id)).size !== data.jobs.length) denied()
      return { raw, data }
    } catch { throw new AppError('RUNTIME_FAILED') }
  }
  // Keep the hot partition bounded without losing producer idempotency. Archive
  // only immutable terminal rows (no input), before the CAS that evicts them.
  const archiveKey = (jobId: string) => partition + '.receipt.' + digestOf(jobId)
  async function archived(jobId: string) {
    const raw = await store.read(archiveKey(jobId))
    if (raw === null) return
    const row = job.parse(JSON.parse(raw))
    if (!terminal(row) || row.id !== jobId || row.body) throw new AppError('RUNTIME_FAILED')
    return row
  }
  async function compact(data: Data) {
    const inactive = data.jobs.filter(terminal).sort((a, b) => b.updatedAt - a.updatedAt)
    const remove = new Set(inactive.slice(100))
    for (const row of remove) {
      if (!await store.compareAndSwap(archiveKey(row.id), null, JSON.stringify(row))) {
        const existing = await archived(row.id)
        if (existing?.requestId !== row.requestId) throw new AppError('RUNTIME_FAILED')
      }
    }
    data.jobs = data.jobs.filter(row => !remove.has(row))
  }
  async function save(raw: string | null, data: Data) {
    data.version++
    return (await store.compareAndSwap(partition, raw, JSON.stringify(schema.parse(data)))) === true
  }
  async function admin(p: Principal) {
    if (p.tenant !== tenant) denied()
    const state = await instance.view(p)
    if (state.tenant !== tenant || state.actor !== p.user || state.role !== 'admin') denied()
    return state
  }
  async function view(who: Principal) {
    const p = identity(who)
    await admin(p)
    const { data } = await read()
    await admin(p)
    return { tenant, version: data.version, capacity, concurrency, maxAttempts,
      jobs: data.jobs.map(summary), events: data.events }
  }
  async function scope(owner: string, user: string, app: string, signal: AbortSignal) {
    const member = { tenant, user }
    signal.throwIfAborted()
    const target = await instance.queueScope({ tenant, user: owner }, member, app)
    if (await allow(member, app, signal) !== true) denied()
    signal.throwIfAborted()
    return target
  }
  async function manage(who: Principal, value: StudioQueueCommand, guard?: Guard,
    signal: AbortSignal = AbortSignal.timeout(15000)) {
    const p = identity(who)
    const parsed = command.safeParse(value)
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    const cmd = parsed.data
    await guard?.()
    const state = await admin(p)
    const fingerprint = createHmac('sha256', key).update(JSON.stringify([p.user, { ...cmd, version: undefined }])).digest('hex')
    for (let n = 0; n < 8; n++) {
      const { data, raw } = await read()
      const previous = data.jobs.find(j => j.id === cmd.id) ??
        (cmd.type === 'enqueue' ? await archived(cmd.id) : undefined)
      let row: Job
      if (cmd.type === 'enqueue') {
        if (previous) {
          if (previous.fingerprint !== fingerprint) conflict()
          await guard?.()
          return summary(previous)
        }
        if (cmd.version !== undefined && cmd.version !== state.version) conflict()
        const now = Date.now()
        if (data.jobs.filter(j => !terminal(j)).length >= capacity) throw new AppError('QUOTA_EXCEEDED')
        const target = await scope(p.user, cmd.user, cmd.app, signal)
        const requestId = 'job_' + randomUUID()
        row = { id: cmd.id, requestId, owner: p.user, user: cmd.user, app: cmd.app, revision: target.revision,
          body: seal(cmd.input, requestId + target.fingerprint), fingerprint, scope: target.fingerprint,
          createdAt: now, updatedAt: now, due: now + cmd.delaySeconds * 1000,
          attempts: 0, cycle: 0, status: 'waiting' }
        data.jobs.unshift(row)
      } else {
        if (!previous || data.version !== cmd.queueVersion) conflict()
        row = previous
        if (cmd.type === 'queueRetry') {
          if (row.status !== 'dead' || !row.body) conflict()
          if ((await scope(row.owner, row.user, row.app, signal)).fingerprint !== row.scope) denied()
          row.status = 'waiting'
          row.cycle = 0
          row.due = Date.now()
          delete row.code
        } else if (cmd.type === 'queueCancel') {
          if (!['waiting', 'retry'].includes(row.status)) conflict()
          row.status = 'cancelled'
          delete row.body
        } else {
          if (!['dead', 'review'].includes(row.status)) conflict()
          row.reference = cmd.reference
          row.status = 'resolved'
          delete row.body
        }
      }
      record(data, row, p.user)
      if (terminal(row)) await compact(data)
      await guard?.()
      await admin(p)
      signal.throwIfAborted()
      if (await save(raw, data)) return summary(row)
      if (cmd.type !== 'enqueue') conflict()
    }
    throw new AppError('TENANT_BUSY')
  }

  // Claims expire after the execution deadline. A takeover consults the execution
  // journal before dispatch. It never assumes a missing response means no effect.
  async function claim(signal: AbortSignal) {
    for (let n = 0; n < 8; n++) {
      signal.throwIfAborted()
      const { data, raw } = await read()
      const now = Date.now()
      const row = data.jobs.filter(j => ['waiting', 'retry', 'running'].includes(j.status) && j.due <= now)
        .sort((a, b) => a.due - b.due || a.createdAt - b.createdAt)[0]
      if (!row) return
      row.claim = randomUUID()
      row.status = 'running'
      row.attempts++
      row.cycle++
      row.due = now + 90000
      delete row.code
      record(data, row, null)
      if (await save(raw, data)) return row
    }
    throw new AppError('TENANT_BUSY')
  }
  async function finish(job: Job, status: Job['status'], code?: string, approvalId?: string) {
    for (let i = 0; i < 12; i++) {
      const { data, raw } = await read()
      const row = data.jobs.find(j => j.id === job.id && j.claim === job.claim)
      if (!row) conflict()
      delete row.claim
      row.status = status
      row.code = code
      row.approvalId = approvalId
      row.due = status === 'retry' ? Date.now() + Math.min(300000, 5000 * 2 ** (row.cycle - 1)) : 0
      if (terminal(row)) delete row.body
      record(data, row, null)
      if (terminal(row)) await compact(data)
      if (await save(raw, data)) return summary(row)
    }
    throw new AppError('TENANT_BUSY')
  }
  async function dispatch(job: Job, caller: AbortSignal) {
    const signal = AbortSignal.any([caller, AbortSignal.timeout(60000)])
    const member = { tenant, user: job.user }
    const invoke = (checkpoint: 'start' | 'status' | 'resume') => {
      // A timed-out dispatch may still have committed. Give the read-only
      // reconciliation its own short deadline and revalidate all permissions.
      const deadline = checkpoint === 'status' ? AbortSignal.timeout(5000) : signal
      const authorize = async () => {
        if ((await scope(job.owner, job.user, job.app, deadline)).fingerprint !== job.scope) denied()
        return (await read()).data.jobs.some(j => j.id === job.id && j.claim === job.claim && j.due > Date.now())
      }
      return instance.runPublished(member, { id: job.app, requestId: job.requestId, input: open(job), checkpoint },
        authorize, deadline, 'queue.' + job.fingerprint)
    }
    const inspect = async () => {
      try { return (await invoke('status')).checkpoint?.status }
      catch (error) {
        if (error instanceof AppError && error.code === 'REVISION_CONFLICT') return 'absent'
        throw error
      }
    }
    let dispatched = false
    let approvalId: string | undefined
    try {
      const previous = job.attempts === 1 ? 'absent' : await inspect()
      if (previous === 'complete') return finish(job, 'done')
      if (previous !== 'absent' && previous !== 'ready') return finish(job, 'review', 'REVISION_CONFLICT')
      if (job.cycle > maxAttempts) return finish(job, 'dead', 'ABORTED')
      dispatched = true
      const run = await invoke(previous === 'ready' ? 'resume' : 'start')
      approvalId = run.approvalId ?? undefined
    } catch (error) {
      const code = signal.aborted ? 'ABORTED' : error instanceof AppError ? error.code : 'RUNTIME_FAILED'
      if (!dispatched) return finish(job, 'review', code)
      let state
      try { state = await inspect() }
      catch { return finish(job, 'review', code) }
      if (state === 'complete') return finish(job, 'done')
      if (state !== 'ready' && state !== 'absent') return finish(job, 'review', code)
      const transient = ['TENANT_BUSY', 'MODEL_LIMIT', 'MODEL_UNAVAILABLE', 'REVISION_CONFLICT'].includes(code)
      return finish(job, transient && job.cycle < maxAttempts ? 'retry' : 'dead', code)
    }
    return finish(job, 'done', undefined, approvalId)
  }
  async function tick(signal: AbortSignal = new AbortController().signal) {
    const jobs: Job[] = []
    // Claim serially within this worker to avoid creating contention on an idle partition.
    let interrupted = false
    try {
      for (let i = 0; i < concurrency; i++) {
        const row = await claim(signal)
        if (!row) break
        jobs.push(row)
      }
    } catch { interrupted = true }
    const results = await Promise.allSettled(jobs.map(row => dispatch(row, signal)))
    if (interrupted) throw new AppError('RUNTIME_FAILED')
    return results.map(r => {
      if (r.status === 'rejected') throw new AppError('RUNTIME_FAILED')
      return r.value
    })
  }
  let started = false
  function start(intervalMs = 2000) {
    if (started) conflict()
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 500 || intervalMs > 60000) throw new AppError('INVALID_INPUT')
    started = true
    let pending: Promise<unknown> | undefined
    const controller = new AbortController()
    function poll() {
      if (pending || controller.signal.aborted) return
      pending = tick(controller.signal).catch(async () => {
        if (!controller.signal.aborted) try { await onError?.(new AppError('RUNTIME_FAILED')) } catch {}
      }).finally(() => { pending = undefined })
    }
    const timer = setInterval(poll, intervalMs)
    timer.unref()
    poll()
    let stopped: Promise<void> | undefined
    return () => {
      if (stopped) return stopped
      clearInterval(timer)
      controller.abort()
      stopped = (pending ?? Promise.resolve()).then(() => { started = false })
      return stopped
    }
  }
  return Object.freeze({ tenant, view, manage, tick, start })
}
export type StudioQueue = ReturnType<typeof createStudioQueue>
