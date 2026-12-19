import { z } from 'zod'
import { AppError, type Code } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import type { AppOutcome } from './app-events.js'

export interface AppTaskRef {
  readonly owner: Principal
  readonly taskId: string
  /** Stable over retries. Use as the unique key of the host's delivery receipt. */
  readonly deliveryId: string
  readonly attempt: number
}

export type AppTaskReceipt =
  | { status: 'completed' | 'failed' }
  | { status: 'pending_approval'; runId: string }
  | null

type Awaitable<T> = T | Promise<T>
export interface AppTaskScheduler {
  session(ref: AppTaskRef): Awaitable<string>
  /** Save the optional search-only query privately alongside the receipt. Never add it to logs or events. */
  deliver(ref: AppTaskRef, result: AppOutcome, signal: AbortSignal, knowledge?: Readonly<{ query: string }>): Awaitable<void>
  /** Read an authoritative receipt. Never initiate another external action here. */
  reconcile?(ref: AppTaskRef): Awaitable<AppTaskReceipt>
  onError?(code: Code, ref?: AppTaskRef): void
  /** Only for side-effect-free applications and idempotent delivery. */
  replay?: 'read-only'
  maxAttempts?: number
  backoffMs?: number
  pollMs?: number
  leaseMs?: number
  concurrency?: number
  callbackTimeoutMs?: number
}

const fn = <T>() => z.custom<T>(value => typeof value === 'function')
const policy = z.strictObject({
  session: fn<AppTaskScheduler['session']>(),
  deliver: fn<AppTaskScheduler['deliver']>(),
  reconcile: fn<NonNullable<AppTaskScheduler['reconcile']>>().optional(),
  onError: fn<NonNullable<AppTaskScheduler['onError']>>().optional(),
  replay: z.literal('read-only').optional(),
  maxAttempts: z.int().min(1).max(8).optional(),
  backoffMs: z.int().min(100).max(600_000).default(1000),
  pollMs: z.int().min(50).max(60_000).default(1000),
  leaseMs: z.int().min(1000).max(3_600_000).default(30_000),
  callbackTimeoutMs: z.int().min(100).max(600_000).default(15_000),
  concurrency: z.int().min(1).max(64).default(1),
})

export function schedulerPolicy(input: AppTaskScheduler, store: CheckpointStore, canReplay: boolean) {
  const parsed = policy.safeParse(input)
  if (!parsed.success || typeof store.scanTasks !== 'function' ||
      (parsed.data.replay && !canReplay) || (!parsed.data.replay && (parsed.data.maxAttempts ?? 1) > 1))
    throw new AppError('INVALID_INPUT', 'scheduler')
  const { onError, maxAttempts, replay } = parsed.data
  return {
    ...parsed.data,
    maxAttempts: maxAttempts ?? (replay ? 3 : 1),
    report(code: Code, ref?: AppTaskRef) {
      try { void Promise.resolve(onError?.(code, ref)).catch(() => {}) } catch { /* Metrics only. */ }
    },
  }
}

// Stop waiting on a stalled host. A timed-out write may still have committed.
export async function bounded<T>(ms: number, action: () => Awaitable<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AppError('ABORTED')), ms)
  })
  try { return await Promise.race([expired, action()]) }
  finally { clearTimeout(timer) }
}

type Policy = ReturnType<typeof schedulerPolicy>

/** One bounded page per poll. Workers never share a mutable cursor or overlap polls. */
export function taskPump(
  store: CheckpointStore, policy: Policy, group: string, handle: (key: string, raw: string) => Promise<void>,
) {
  const active = new Map<string, Promise<void>>()
  let cursor = ''
  let closed = false
  let wake = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let batch: Promise<void> | undefined
  async function poll() {
    const page = await bounded(policy.callbackTimeoutMs, () => store.scanTasks!(cursor, 64, group))
    if (!Array.isArray(page) || page.length > 64 || page.some((row, i) =>
      typeof row?.key !== 'string' || row.key <= (i ? page[i - 1].key : cursor) ||
      typeof row.value !== 'string')) throw new AppError('RUNTIME_FAILED')
    // Do not wait for the slowest job before scanning for work in free slots.
    for (const { key, value } of page) {
      if (active.has(key)) continue
      if (active.size >= policy.concurrency) await Promise.race(active.values())
      if (closed) break
      const task = handle(key, value)
        .catch(e => policy.report(e instanceof AppError ? e.code : 'RUNTIME_FAILED'))
        .finally(() => active.delete(key))
      active.set(key, task)
    }
    cursor = page.length === 64 ? page[63].key : ''
  }
  function schedule(ms: number) {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      batch = poll().catch(() => { cursor = ''; policy.report('RUNTIME_FAILED') }).finally(() => {
        batch = undefined
        schedule(wake || cursor ? 0 : policy.pollMs)
        wake = false
      })
    }, ms)
  }
  schedule(0)
  return {
    wake() {
      if (batch) wake = true
      else schedule(0)
    },
    async close() {
      closed = true
      clearTimeout(timer)
      await batch
      await Promise.all(active.values())
    },
  }
}

/** A lost CAS or an elapsed lease fences this execution, including its final write. */
export function taskLease(
  policy: Policy, controller: AbortController, initial: string, deadline: number,
  renew: (until: number) => string, swap: (expected: string, next: string) => Promise<boolean>,
) {
  let current = initial
  let stopped = false
  let pending: Promise<void> | undefined
  function valid() { return !controller.signal.aborted && Date.now() < deadline }
  function heartbeat() {
    if (stopped || pending) return
    if (!valid()) return controller.abort()
    pending = (async () => {
      const until = Date.now() + policy.leaseMs
      const next = renew(until)
      if (!await swap(current, next) || !valid()) return controller.abort()
      current = next
      deadline = until
    })().catch(() => controller.abort()).finally(() => { pending = undefined })
  }
  let pulse = setInterval(heartbeat, Math.floor(policy.leaseMs / 3))
  async function stop() {
    stopped = true
    clearInterval(pulse)
    await pending
  }
  return {
    valid, stop,
    // Publish a non-cancellable delivery phase before invoking any host sink.
    async transition(phase: (until: number) => string) {
      await stop()
      const until = Date.now() + policy.leaseMs
      const next = phase(until)
      if (!valid() || !await swap(current, next) || !valid()) return false
      current = next
      deadline = until
      renew = phase
      stopped = false
      pulse = setInterval(heartbeat, Math.floor(policy.leaseMs / 3))
      return true
    },
    async finish(next: string) {
      await stop()
      return valid() && await swap(current, next)
    },
  }
}
