import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import { studioWorker } from './worker.js'

const day = 86400000
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const task = z.object({
  id, owner: id, revision: z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/),
  intervalMs: z.int().min(10000).max(day),
})
const time = z.int().nonnegative()
const entry = z.strictObject({
  ...task.shape, failures: z.int().min(0).max(12), nextAt: time,
  claim: z.uuid().optional(), lastAt: time.optional(), code: id.optional(),
})
const unique = (rows: { id: string }[]) => new Set(rows.map(row => row.id)).size === rows.length
// The tenant can have up to 48 connector watches and 24 pending trial cleanups.
const tasks = z.array(task).max(72).refine(unique)
const journal = z.strictObject({ tenant: id, rows: z.array(entry).max(72).refine(unique) })
type Task = z.infer<typeof task>
type Entry = z.infer<typeof entry>
type Directory = (owner: Principal, signal: AbortSignal) => boolean | Promise<boolean>
type Options = {
  tenant: string
  store: CheckpointStore
  /** Return enabled watches only. A reconfiguration must change its revision. */
  pending(): Promise<readonly Task[]>
  /** Check active grants and call guard before each staging GET and before saving. */
  execute(task: Task, guard: () => Promise<void>, signal: AbortSignal): Promise<unknown>
}

const matches = (a: Task, b: Task) => a.id === b.id && a.owner === b.owner &&
  a.revision === b.revision && a.intervalMs === b.intervalMs
const busy = (rows: Entry[], now: number) => rows.some(row => row.claim && row.nextAt > now)

/** Schedule read-only probes and opt-in receipt reconciliation for isolated
 * test creations. The SDK scheduler's published invocation would
 * run the app as an employee. This worker never dispatches a published run.
 * The checkpoint contains timing and fencing metadata only. */
export function connectorWatch({ tenant, store, pending, execute }: Options) {
  if (store.tenant !== undefined && store.tenant !== tenant) throw new AppError('DENIED')
  const key = 'studio.connector-watch.v1.' + createHash('sha256').update(tenant).digest('hex')
  let directory: Directory | undefined

  async function enabled() {
    const parsed = tasks.safeParse(await pending())
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    return parsed.data
  }
  async function read() {
    const raw = await store.read(key)
    try {
      const data = raw === null ? { tenant, rows: [] } : journal.parse(JSON.parse(raw))
      if (data.tenant !== tenant) throw Error()
      return { raw, rows: data.rows }
    } catch { throw new AppError('RUNTIME_FAILED') }
  }
  async function view() {
    const { rows } = await read()
    const now = Date.now()
    return new Map(rows.map(({ id, revision, claim, failures, nextAt, lastAt, code }) =>
      [id, { revision, running: !!claim && nextAt > now, failures, nextAt, lastAt, code }]))
  }
  async function save(raw: string | null, rows: Entry[]) {
    return store.compareAndSwap(key, raw, JSON.stringify(journal.parse({ tenant, rows })))
  }

  // Serialize probes per tenant, including across replicas. Never retry the
  // actual GET on a lost CAS. A dead worker's slot expires after its deadline.
  async function claim(job: Task, signal: AbortSignal) {
    const { raw, rows } = await read()
    const live = await enabled()
    const now = Date.now()
    if (!live.some(row => matches(row, job)) || busy(rows, now)) return
    const previous = rows.find(row => matches(row, job))
    if (previous && previous.nextAt > now) return
    const lease: Entry = { ...job, failures: previous?.failures ?? 0, code: previous?.code,
      lastAt: previous?.lastAt, nextAt: now + 65000, claim: randomUUID() }
    const keep = rows.filter(row => row.id !== job.id && live.some(item => matches(row, item)))
    signal.throwIfAborted()
    if (await save(raw, [...keep, lease])) return lease
  }
  async function finish(lease: Entry, code?: string) {
    const { raw, rows } = await read()
    const row = rows.find(row => row.claim === lease.claim)
    if (!row || row.nextAt <= Date.now()) return
    delete row.claim
    row.code = code
    row.failures = code ? Math.min(12, row.failures + 1) : 0
    row.lastAt = Date.now()
    row.nextAt = row.lastAt + Math.min(day, row.intervalMs * 2 ** row.failures)
    // A newer claim supersedes this result, including when resuming a stalled process.
    await save(raw, rows)
  }
  async function dispatch(job: Task, parent: AbortSignal, allow?: Directory) {
    const lease = await claim(job, parent)
    if (!lease) return false
    const signal = AbortSignal.any([parent, AbortSignal.timeout(55000)])
    const guard = async () => {
      signal.throwIfAborted()
      if (allow && await allow({ tenant, user: job.owner }, signal) !== true) throw new AppError('DENIED')
      if (!(await enabled()).some(row => matches(row, job)) ||
          !(await read()).rows.some(row => row.claim === lease.claim && row.nextAt > Date.now()))
        throw new AppError('REVISION_CONFLICT')
      signal.throwIfAborted()
    }
    let code: string | undefined
    try {
      await guard()
      await execute(job, guard, signal)
      signal.throwIfAborted()
    } catch (error) {
      code = signal.aborted ? 'ABORTED' : error instanceof AppError ? error.code : 'RUNTIME_FAILED'
    }
    await finish(lease, code)
    return true
  }
  async function tick(signal = new AbortController().signal, allow?: Directory) {
    signal.throwIfAborted()
    const live = await enabled()
    if (!live.length) return 0
    const { rows } = await read()
    const now = Date.now()
    if (busy(rows, now)) return 0
    const due = (job: Task) => rows.find(row => matches(row, job))?.nextAt ?? 0
    const ready = live.filter(job => due(job) <= now).sort((a, b) => due(a) - due(b))
    let count = 0
    for (const job of ready.slice(0, 3)) {
      signal.throwIfAborted()
      if (await dispatch(job, signal, directory ?? allow)) count++
    }
    return count
  }
  const poll = studioWorker(tick)
  function start(onError?: (error: AppError) => void | Promise<void>, allow?: Directory) {
    const stop = poll(5000, onError, allow)
    directory = allow
    return stop
  }
  return { tick, start, view }
}
