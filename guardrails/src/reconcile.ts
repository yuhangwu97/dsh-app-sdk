import { GuardrailError, type GuardrailErrorCode } from './errors.js'
import { fail, isPlainObject, MAX_OUTPUT_BYTES, measureOutput } from './internal.js'
import type { GuardrailPrincipal, ReconcileResult, WriteGuardrail } from './kernel.js'
import type { Receipt, ReceiptStore } from './stores.js'

/** One host-supplied pending/unknown receipt plus the arguments needed for a read-only reconcile. */
export interface ReconcilePendingItem {
  key: string
  tool: string
  /** Read-only lookup arguments; never stored by the worker or written to a receipt. */
  args?: Record<string, unknown>
  tenant?: string
  requestId?: string
  receipt?: Receipt
}

export type ReconcileWorkerOutcome = { status: 'completed'; output: unknown } | { status: 'failed' } | null | undefined

/** Host read-only reconcile callback; it must never execute/resubmit the write. Default is null. */
export type ReconcileHostCallback = (
  tool: string,
  args: Record<string, unknown> | undefined,
  key: string,
  receipt: Receipt,
) => ReconcileWorkerOutcome | Promise<ReconcileWorkerOutcome>

export interface ReconcileWorkerResult {
  key: string
  tool: string
  status: 'completed' | 'failed' | 'pending'
  receipt?: Receipt
  attempts: number
  code?: GuardrailErrorCode
  nextAttemptAt?: string
  exhausted?: boolean
}

export interface ReconcileWorkerPending {
  key: string
  tool: string
  attempts: number
  nextAttemptAt?: string
  exhausted: boolean
}

export interface ReconcileWorkerOptions {
  /** In-memory guardrail mode: scan its `unknown` requests and call `guardrail.reconcile`. */
  guardrail?: WriteGuardrail
  /** Store mode: CAS target for pending receipts; requires `pending` or store list support. */
  receiptStore?: ReceiptStore
  /** Tenant scope; store mode requires it for `listPending`/`list` and always filters items. */
  tenant?: string
  now?: () => number
  /** Host read-only reconcile callback (store mode). Default returns null, leaving receipts pending. */
  reconcile?: ReconcileHostCallback
  /** Host pending/unknown list with arguments (store mode); overrides store listing. */
  pending?: () => readonly ReconcilePendingItem[] | Promise<readonly ReconcilePendingItem[]>
  /** Best-effort result observer; errors are ignored and never fail a batch. */
  onResult?: (result: ReconcileWorkerResult) => void | Promise<void>
  maxBatch?: number
  maxAttempts?: number
  /** Base backoff for null/unknown results; doubles per attempt, default 30 000 ms. */
  retryMs?: number
}

export interface ReconcileWorker {
  /** Process one bounded batch. Host-called; no timers are started. */
  runOnce(): Promise<ReconcileWorkerResult[]>
  /** In-memory attempt/backoff view for keys this worker has tried. */
  pending(): ReconcileWorkerPending[]
  /** Stop future batches; runOnce returns [] and pending() remains inspectable. */
  close(): void
}

interface Attempt {
  key: string
  tool: string
  attempts: number
  nextAt?: number
}

const MAX_TENANT = 256

function boundedToken(value: unknown, detail: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    fail('INVALID_INPUT', detail)
  return value
}

function boundedArgs(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid reconcile arguments')
  return value
}

function resultOf(error: unknown): GuardrailErrorCode {
  return error instanceof GuardrailError ? (error.code as GuardrailErrorCode) : 'RUNTIME_FAILED'
}

/**
 * Host-invoked reconcile worker for guardrail receipts whose outcome is unknown.
 *
 * It only reads and CAS-updates receipts; it never imports or calls MCP execute/tools,
 * and its host callback is read-only by contract. `reconcile` defaults to null, so an
 * unconfirmed outcome stays `pending` (never guessed, never resubmitted). Each null or
 * failed attempt increments an in-memory attempt count and sets exponential backoff
 * (`retryMs * 2^(attempts-1)`); once `maxAttempts` is reached the key is reported as
 * exhausted and skipped until the host intervenes. Attempt/backoff state is
 * process-local by design (the receipt remains the durable state), so a restart
 * resets attempts. Batch size, tenant scope and result observer are bounded/best-effort.
 * No timers are created; the host calls `runOnce()` from its scheduler/worker loop.
 */
export function createReconcileWorker(options: ReconcileWorkerOptions): ReconcileWorker {
  const rawOptions: unknown = options
  if (!isPlainObject(rawOptions)) fail('INVALID_INPUT', 'Invalid reconcile worker options')
  for (const key of Object.keys(rawOptions)) {
    if (!['guardrail', 'receiptStore', 'tenant', 'now', 'reconcile', 'pending', 'onResult', 'maxBatch', 'maxAttempts', 'retryMs'].includes(key))
      fail('INVALID_INPUT', 'Invalid reconcile worker options')
  }
  const guardrail = options.guardrail
  const receiptStore = options.receiptStore
  const reconcile = options.reconcile
  const pending = options.pending
  const onResult = options.onResult
  if (guardrail !== undefined && (typeof guardrail !== 'object' || typeof guardrail.reconcile !== 'function' || typeof guardrail.approvals !== 'function'))
    fail('INVALID_INPUT', 'Invalid reconcile worker guardrail')
  if (receiptStore !== undefined && (typeof receiptStore !== 'object' || typeof receiptStore.read !== 'function' || typeof receiptStore.compareAndSwap !== 'function'))
    fail('INVALID_INPUT', 'Invalid reconcile worker receipt store')
  if (reconcile !== undefined && typeof reconcile !== 'function') fail('INVALID_INPUT', 'Invalid reconcile callback')
  if (pending !== undefined && typeof pending !== 'function') fail('INVALID_INPUT', 'Invalid reconcile pending list')
  if (onResult !== undefined && typeof onResult !== 'function') fail('INVALID_INPUT', 'Invalid reconcile result observer')
  const tenant = options.tenant === undefined ? undefined : boundedToken(options.tenant, 'Invalid reconcile worker tenant', MAX_TENANT)
  const now = options.now ?? Date.now
  if (typeof now !== 'function') fail('INVALID_INPUT', 'Invalid reconcile worker clock')
  const maxBatch = options.maxBatch ?? 50
  if (!Number.isInteger(maxBatch) || maxBatch < 1 || maxBatch > 500) fail('INVALID_INPUT', 'Invalid reconcile worker maxBatch')
  const maxAttempts = options.maxAttempts ?? 5
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) fail('INVALID_INPUT', 'Invalid reconcile worker maxAttempts')
  const retryMs = options.retryMs ?? 30_000
  if (!Number.isInteger(retryMs) || retryMs < 0 || retryMs > 86_400_000) fail('INVALID_INPUT', 'Invalid reconcile worker retryMs')
  const storeMode = receiptStore !== undefined
  const guardrailMode = guardrail !== undefined && !storeMode && pending === undefined && reconcile === undefined
  if (!storeMode && !guardrailMode)
    fail('INVALID_INPUT', 'Reconcile worker requires a guardrail or receiptStore')
  if (storeMode && pending === undefined && typeof receiptStore!.listPending !== 'function' && typeof receiptStore!.list !== 'function')
    fail('INVALID_INPUT', 'Reconcile worker receipt store cannot list pending receipts')
  if (storeMode && pending === undefined && tenant === undefined)
    fail('INVALID_INPUT', 'Reconcile worker listing requires a tenant')

  const attempts = new Map<string, Attempt>()
  let closed = false

  async function observe(result: ReconcileWorkerResult): Promise<void> {
    if (!onResult) return
    try {
      await onResult({ ...result, ...(result.receipt && { receipt: { ...result.receipt } }) })
    } catch {
      /* Observer is best-effort; it must not break a reconcile batch. */
    }
  }

  function backoff(current: Attempt, at: number, attemptsNow: number): Attempt {
    const next = { ...current, attempts: attemptsNow }
    if (attemptsNow < maxAttempts) next.nextAt = at + retryMs * 2 ** Math.min(attemptsNow - 1, 10)
    return next
  }

  async function storeItem(item: ReconcilePendingItem, at: number): Promise<ReconcileWorkerResult | null> {
    const key = boundedToken(item.key, 'Invalid reconcile pending key')
    const tool = boundedToken(item.tool, 'Invalid reconcile pending tool', 128)
    const args = boundedArgs(item.args)
    if (item.tenant !== undefined && options.tenant !== undefined && item.tenant !== options.tenant) return null
    if (item.tenant !== undefined) boundedToken(item.tenant, 'Invalid reconcile pending tenant', MAX_TENANT)
    const store = receiptStore!
    let receipt = await store.read(key)
    if (!receipt) return null
    if (tenant !== undefined && receipt.tenant !== tenant) return null
    if (receipt.status !== 'pending') return null
    const prior = attempts.get(key)
    if (prior && prior.attempts >= maxAttempts) {
      const exhausted: ReconcileWorkerResult = { key, tool, status: 'pending', receipt, attempts: prior.attempts, exhausted: true }
      await observe(exhausted)
      return exhausted
    }
    if (prior?.nextAt !== undefined && at < prior.nextAt) return null
    const attemptsNow = (prior?.attempts ?? 0) + 1
    let outcome: ReconcileWorkerOutcome
    try {
      outcome = reconcile ? await reconcile(tool, args, key, receipt) : null
    } catch (error) {
      const next = backoff({ key, tool, attempts: attemptsNow }, at, attemptsNow)
      attempts.set(key, next)
      const result: ReconcileWorkerResult = {
        key, tool, status: 'pending', receipt, attempts: attemptsNow, code: resultOf(error),
        ...(next.nextAt !== undefined && { nextAttemptAt: new Date(next.nextAt).toISOString() }),
        ...(attemptsNow >= maxAttempts && { exhausted: true }),
      }
      await observe(result)
      return result
    }
    if (outcome === null || outcome === undefined) {
      const next = backoff({ key, tool, attempts: attemptsNow }, at, attemptsNow)
      attempts.set(key, next)
      const result: ReconcileWorkerResult = {
        key, tool, status: 'pending', receipt, attempts: attemptsNow,
        ...(next.nextAt !== undefined && { nextAttemptAt: new Date(next.nextAt).toISOString() }),
        ...(attemptsNow >= maxAttempts && { exhausted: true }),
      }
      await observe(result)
      return result
    }
    if (!isPlainObject(outcome) || (outcome.status !== 'completed' && outcome.status !== 'failed')) {
      const next = backoff({ key, tool, attempts: attemptsNow }, at, attemptsNow)
      attempts.set(key, next)
      const result: ReconcileWorkerResult = {
        key, tool, status: 'pending', receipt, attempts: attemptsNow, code: 'INVALID_OUTPUT',
        ...(next.nextAt !== undefined && { nextAttemptAt: new Date(next.nextAt).toISOString() }),
        ...(attemptsNow >= maxAttempts && { exhausted: true }),
      }
      await observe(result)
      return result
    }
    let output: unknown = null
    if (outcome.status === 'completed') {
      if ((outcome as { output?: unknown }).output === undefined) {
        const next = backoff({ key, tool, attempts: attemptsNow }, at, attemptsNow)
        attempts.set(key, next)
        const result: ReconcileWorkerResult = {
          key, tool, status: 'pending', receipt, attempts: attemptsNow, code: 'INVALID_OUTPUT',
          ...(next.nextAt !== undefined && { nextAttemptAt: new Date(next.nextAt).toISOString() }),
          ...(attemptsNow >= maxAttempts && { exhausted: true }),
        }
        await observe(result)
        return result
      }
      try {
        output = (outcome as { output: unknown }).output
        measureOutput(output, MAX_OUTPUT_BYTES)
      } catch (error) {
        const next = backoff({ key, tool, attempts: attemptsNow }, at, attemptsNow)
        attempts.set(key, next)
        const result: ReconcileWorkerResult = {
          key, tool, status: 'pending', receipt, attempts: attemptsNow, code: resultOf(error),
          ...(next.nextAt !== undefined && { nextAttemptAt: new Date(next.nextAt).toISOString() }),
          ...(attemptsNow >= maxAttempts && { exhausted: true }),
        }
        await observe(result)
        return result
      }
    }
    // CAS retry: reconcile is read-only, so retrying a lost revision is safe. If the
    // receipt changed status meanwhile, report the winner instead of overwriting it.
    let current = receipt
    for (let round = 0; round < 2; round++) {
      const nextReceipt: Receipt = {
        ...current,
        status: outcome.status,
        output,
        updatedAt: new Date(at).toISOString(),
        revision: current.revision,
      }
      let saved: Receipt | false
      try {
        saved = await store.compareAndSwap(key, current, nextReceipt)
      } catch (error) {
        const next = backoff({ key, tool, attempts: attemptsNow }, at, attemptsNow)
        attempts.set(key, next)
        const result: ReconcileWorkerResult = {
          key, tool, status: 'pending', receipt: current, attempts: attemptsNow, code: resultOf(error),
          ...(next.nextAt !== undefined && { nextAttemptAt: new Date(next.nextAt).toISOString() }),
          ...(attemptsNow >= maxAttempts && { exhausted: true }),
        }
        await observe(result)
        return result
      }
      if (saved !== false) {
        attempts.delete(key)
        const result: ReconcileWorkerResult = { key, tool, status: outcome.status, receipt: saved, attempts: attemptsNow }
        await observe(result)
        return result
      }
      const raced = await store.read(key)
      if (!raced) break
      if (raced.status !== 'pending') {
        attempts.delete(key)
        const result: ReconcileWorkerResult = {
          key, tool, status: raced.status === 'completed' ? 'completed' : 'failed', receipt: raced, attempts: attemptsNow,
        }
        await observe(result)
        return result
      }
      current = raced
    }
    const next = backoff({ key, tool, attempts: attemptsNow }, at, attemptsNow)
    attempts.set(key, next)
    const result: ReconcileWorkerResult = {
      key, tool, status: 'pending', receipt: current, attempts: attemptsNow, code: 'REVISION_CONFLICT',
      ...(next.nextAt !== undefined && { nextAttemptAt: new Date(next.nextAt).toISOString() }),
      ...(attemptsNow >= maxAttempts && { exhausted: true }),
    }
    await observe(result)
    return result
  }

  async function guardrailItem(view: ReturnType<WriteGuardrail['approvals']>[number], at: number): Promise<ReconcileWorkerResult | null> {
    if (tenant !== undefined && view.owner.tenant !== tenant) return null
    const key = view.requestId
    const prior = attempts.get(key)
    if (prior && prior.attempts >= maxAttempts) {
      const result: ReconcileWorkerResult = { key, tool: view.tool, status: 'pending', attempts: prior.attempts, exhausted: true }
      await observe(result)
      return result
    }
    if (prior?.nextAt !== undefined && at < prior.nextAt) return null
    const attemptsNow = (prior?.attempts ?? 0) + 1
    let reconciled: GuardrailReconcileLike
    try {
      reconciled = await guardrail!.reconcile(view.owner, view.requestId)
    } catch (error) {
      const next = backoff({ key, tool: view.tool, attempts: attemptsNow }, at, attemptsNow)
      attempts.set(key, next)
      const result: ReconcileWorkerResult = {
        key, tool: view.tool, status: 'pending', attempts: attemptsNow, code: resultOf(error),
        ...(next.nextAt !== undefined && { nextAttemptAt: new Date(next.nextAt).toISOString() }),
        ...(attemptsNow >= maxAttempts && { exhausted: true }),
      }
      await observe(result)
      return result
    }
    if (reconciled.status === 'pending') {
      const next = backoff({ key, tool: view.tool, attempts: attemptsNow }, at, attemptsNow)
      attempts.set(key, next)
      const result: ReconcileWorkerResult = {
        key, tool: view.tool, status: 'pending', attempts: attemptsNow,
        ...(reconciled.receipt && { receipt: reconciled.receipt }),
        ...(next.nextAt !== undefined && { nextAttemptAt: new Date(next.nextAt).toISOString() }),
        ...(attemptsNow >= maxAttempts && { exhausted: true }),
      }
      await observe(result)
      return result
    }
    attempts.delete(key)
    const result: ReconcileWorkerResult = {
      key: reconciled.receipt?.key ?? key,
      tool: reconciled.tool,
      status: reconciled.status,
      receipt: reconciled.receipt,
      attempts: attemptsNow,
    }
    await observe(result)
    return result
  }

  return {
    async runOnce() {
      if (closed) return []
      const at = now()
      if (!Number.isFinite(at)) throw new GuardrailError('RUNTIME_FAILED')
      const results: ReconcileWorkerResult[] = []
      if (guardrailMode) {
        const views = guardrail!.approvals().filter((view) => view.status === 'unknown')
        for (const view of views.slice(0, maxBatch)) {
          if (closed) break
          const result = await guardrailItem(view, at)
          if (result) results.push(result)
        }
        return results
      }
      let items: ReconcilePendingItem[]
      if (pending) {
        const raw = await pending()
        if (!Array.isArray(raw)) fail('INVALID_INPUT', 'Invalid reconcile pending list')
        items = raw as ReconcilePendingItem[]
      } else {
        const store = receiptStore!
        const rows = store.listPending
          ? await store.listPending({ tenant: tenant!, limit: maxBatch })
          : await store.list!({ tenant: tenant!, status: 'pending', limit: maxBatch })
        items = rows.map((receipt) => ({ key: receipt.key, tool: receipt.tool, tenant: receipt.tenant, requestId: receipt.requestId, receipt }))
      }
      if (!Array.isArray(items)) fail('INVALID_INPUT', 'Invalid reconcile pending list')
      for (const item of items.slice(0, maxBatch)) {
        if (closed) break
        if (!isPlainObject(item)) fail('INVALID_INPUT', 'Invalid reconcile pending item')
        const result = await storeItem(item, at)
        if (result) results.push(result)
      }
      return results
    },
    pending() {
      return [...attempts.values()]
        .map((attempt) => ({
          key: attempt.key,
          tool: attempt.tool,
          attempts: attempt.attempts,
          exhausted: attempt.attempts >= maxAttempts,
          ...(attempt.nextAt !== undefined && { nextAttemptAt: new Date(attempt.nextAt).toISOString() }),
        }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    },
    close() {
      closed = true
    },
  }
}

type GuardrailReconcileLike = Awaited<ReturnType<WriteGuardrail['reconcile']>>
