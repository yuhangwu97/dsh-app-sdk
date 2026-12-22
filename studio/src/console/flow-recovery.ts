import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import { studioWorker } from './worker.js'

type Guard = () => Promise<void>
type ReviewerCheck = (who: Principal, signal: AbortSignal) => boolean | Promise<boolean>
type Task = { id: string; reviewer: string; signers?: string[]; version: number }
type Options = {
  tenant: string
  store: CheckpointStore
  /** Only approved, resumable, explicitly opted-in requests in a running tenant. */
  pending(): Promise<Task[]>
  /** Must revalidate the owner, reviewers, pinned releases and live grants at every dispatch. */
  execute(actor: Principal, id: string, version: number, guard: Guard, signal: AbortSignal, background?: boolean): Promise<number>
}

const maxAttempts = 5
const leaseMs = 65000
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const entry = z.strictObject({
  id, attempts: z.int().min(0).max(maxAttempts), nextAt: z.int().nonnegative(),
  claim: z.uuid().optional(), manual: z.boolean(), code: id.optional(),
})
const journal = z.strictObject({
  tenant: id,
  rows: z.array(entry).max(5000).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
})
type Entry = z.infer<typeof entry>
function summary(row: Entry, now: number) {
  const running = !!row.claim && row.nextAt > now
  const manual = !running && (row.manual || row.attempts >= maxAttempts)
  return { attempts: row.attempts, running, manual, nextAt: manual ? 0 : row.nextAt,
    ...(row.code && { code: row.code }) }
}

/** Only recovery metadata lives here. The original approval and each SDK child
 * receipt remain authoritative. Never enqueue another published invocation. */
export function flowRecovery({ tenant, store, pending, execute }: Options) {
  if (store.tenant !== undefined && store.tenant !== tenant) throw new AppError('DENIED')
  // A manual takeover must respect the same directory as the background worker.
  let directory: ReviewerCheck | undefined
  const key = 'studio.flow-recovery.v1.' + createHash('sha256').update(tenant).digest('hex')
  async function read() {
    const raw = await store.read(key)
    try {
      const data = raw === null ? { tenant, rows: [] } : journal.parse(JSON.parse(raw))
      if (data.tenant !== tenant) throw Error()
      return { raw, rows: data.rows }
    } catch { throw new AppError('RUNTIME_FAILED') }
  }

  // The retry loop only rewrites local metadata. It never repeats a dispatch.
  async function change(task: string, edit: (previous?: Entry) => Entry | null | undefined) {
    for (let n = 0; n < 8; n++) {
      const { raw, rows } = await read()
      const index = rows.findIndex(row => row.id === task)
      const next = edit(rows[index])
      if (next === undefined) return
      if (index >= 0) rows.splice(index, 1)
      if (next) rows.push(next)
      if (await store.compareAndSwap(key, raw, JSON.stringify(journal.parse({ tenant, rows })))) return next
    }
    throw new AppError('TENANT_BUSY')
  }
  async function view() {
    const { rows } = await read()
    const now = Date.now()
    return new Map(rows.map(row => [row.id, summary(row, now)]))
  }

  async function dispatch(task: Task, background: boolean, caller?: AbortSignal, guard?: Guard, allowReviewer?: ReviewerCheck) {
    const signal = AbortSignal.any([AbortSignal.timeout(55000), ...(caller ? [caller] : [])])
    await guard?.()
    signal.throwIfAborted()
    const leased = await change(task.id, previous => {
      const now = Date.now()
      if (previous) {
        const state = summary(previous, now)
        if (state.running || (background && (state.manual || state.nextAt > now))) return
      }
      // Charge on claim. A crash, unavailable database or failed final CAS
      // cannot silently reset the attempt limit.
      return { id: task.id, claim: randomUUID(), nextAt: now + leaseMs,
        attempts: (previous?.attempts ?? 0) + (background ? 1 : 0), manual: false }
    })
    if (!leased) return
    const fence = async () => {
      await guard?.()
      signal.throwIfAborted()
      // The host can drop a reviewer independently of the tenant's local role.
      // Never keep an administrator's bearer token to impersonate a live session.
      if (allowReviewer) for (const user of [...(task.signers ?? []), task.reviewer]) {
        if (await allowReviewer({ tenant, user }, signal) !== true) throw new AppError('DENIED')
        signal.throwIfAborted()
      }
      const live = (await read()).rows.find(row => row.id === task.id)
      if (live?.claim !== leased.claim || Date.now() >= leased.nextAt) throw new AppError('REVISION_CONFLICT')
      signal.throwIfAborted()
    }
    let code: string | undefined
    try {
      await fence()
      const version = await execute({ tenant, user: task.reviewer }, task.id, task.version, fence, signal, background)
      if ((await pending()).some(row => row.id === task.id)) code = 'MISSING_RECEIPT'
      return version
    } catch (error) {
      code = signal.aborted ? 'ABORTED' : error instanceof AppError ? error.code : 'RUNTIME_FAILED'
      if (!background) throw error
      return task.version
    } finally {
      await change(task.id, current => {
        if (current?.claim !== leased.claim) return
        if (!code) return null
        const manual = leased.attempts >= maxAttempts ||
          ['DENIED', 'INVALID_INPUT', 'INVALID_OUTPUT', 'NOT_CONFIGURED'].includes(code)
        return { id: task.id, attempts: leased.attempts, manual, code,
          nextAt: manual ? 0 : Date.now() + 5000 * 2 ** leased.attempts }
      })
    }
  }

  // A manual continuation can take over a deferred or exhausted request, but
  // never steal an active lease. No polling or retry is enabled for legacy orders.
  async function run(actor: Principal, id: string, version: number, guard?: Guard, signal = AbortSignal.timeout(55000)) {
    if (actor.tenant !== tenant) throw new AppError('DENIED')
    const task = (await pending()).find(row => row.id === id)
    if (!task) return execute(actor, id, version, guard ?? (async () => {}), signal)
    if (task.reviewer !== actor.user) throw new AppError('DENIED')
    if (task.version !== version) throw new AppError('REVISION_CONFLICT')
    const result = await dispatch(task, false, signal, guard, directory)
    if (result === undefined) throw new AppError('REVISION_CONFLICT')
    return result
  }

  async function tick(signal = new AbortController().signal, allowReviewer?: ReviewerCheck) {
    signal.throwIfAborted()
    const tasks = await pending()
    if (!tasks.length) return 0
    const index = await view()
    const now = Date.now()
    const due = tasks.filter(task => {
      const row = index.get(task.id)
      return !row || (!row.manual && !row.running && row.nextAt <= now)
    }).sort((a, b) => (index.get(a.id)?.nextAt ?? 0) - (index.get(b.id)?.nextAt ?? 0))
    let count = 0
    for (const candidate of due.slice(0, 4)) {
      signal.throwIfAborted()
      // Every completed stage advances the tenant version, including for
      // other requests in this poll. Never reuse the initial version.
      const task = (await pending()).find(row => row.id === candidate.id && row.reviewer === candidate.reviewer)
      if (!task) continue
      if (await dispatch(task, true, signal, undefined, allowReviewer ?? directory) !== undefined) count++
    }
    return count
  }

  const poll = studioWorker(tick)
  function start(onError?: (error: AppError) => void | Promise<void>, allowReviewer?: ReviewerCheck) {
    const stop = poll(2000, onError, allowReviewer)
    directory = allowReviewer
    return stop
  }
  return { run, tick, start, view }
}
