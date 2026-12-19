import { isDeepStrictEqual } from 'node:util'
import { AppError } from '../contracts/errors.js'
import type { Context } from '../contracts/principal.js'

type MaybePromise<T> = T | Promise<T>

export type ReceiptKey = Readonly<{ idempotencyKey: string; runId: string }>
export type ReceiptConnectorContext = Readonly<Context & ReceiptKey & { checkAccess(): Promise<void> }>
export type ReceiptResult<Output> = { status: 'completed'; output: Output } | { status: 'failed' } | null

export type ReceiptJournalRecord<Request, Output> = Readonly<{ request: Request } & (
  | { status: 'running' | 'failed' }
  | { status: 'completed'; output: Output }
)>

export interface ReceiptJournal<Request, Output> {
  /** Match both original keys. Give each adapter its own journal namespace. */
  read(key: ReceiptKey): MaybePromise<ReceiptJournalRecord<Request, Output> | null>
  /** Durable and atomic. Enforce any additional business uniqueness (such as a request ID)
   * on insert and compare the original record on update. Terminal records are immutable. */
  compareAndSwap(
    key: ReceiptKey,
    expected: ReceiptJournalRecord<Request, Output> | null,
    next: ReceiptJournalRecord<Request, Output>,
  ): MaybePromise<boolean>
}

export interface ReceiptConnectorAdapter<Input, Request, Prepared, Receipt, Output> {
  journal: ReceiptJournal<Request, Output>
  /** Resolve the exact approved request into an immutable, persistable snapshot. */
  request(input: Input, context: ReceiptConnectorContext): MaybePromise<Request | null>
  /** Read-only checks and transient input preparation. Throw if dispatch must be blocked. */
  preflight(request: Request, context: ReceiptConnectorContext): MaybePromise<Prepared>
  /** Submit once. Null means the result still needs reconciliation. */
  dispatch(request: Request, prepared: Prepared, context: ReceiptConnectorContext): MaybePromise<Receipt | null>
  /** Read authoritative state for the original request and key. Null leaves it running. */
  lookup(request: Request, context: ReceiptConnectorContext): MaybePromise<Receipt | null>
  /** Verify the receipt against the original request and key, then project the tool output. */
  verify(request: Request, receipt: Receipt, context: ReceiptConnectorContext): MaybePromise<Output>
  /** Resolve an unambiguously linked approved request after a crash before the journal claim. */
  findUnclaimed?(context: ReceiptConnectorContext): MaybePromise<Request | null>
}

async function checkAccess(context: ReceiptConnectorContext) {
  context.signal.throwIfAborted()
  await context.checkAccess()
  context.signal.throwIfAborted()
}

/** Adapt a durable write to the SDK tool approval execute/readReceipt contract. */
export function createReceiptConnector<Input, Request, Prepared, Receipt, Output>(
  adapter: ReceiptConnectorAdapter<Input, Request, Prepared, Receipt, Output>,
) {
  const { journal } = adapter
  type Record = ReceiptJournalRecord<Request, Output>

  function keyOf({ idempotencyKey, runId }: ReceiptConnectorContext): ReceiptKey {
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || typeof runId !== 'string' || !runId.trim())
      throw new AppError('INVALID_INPUT')
    return { idempotencyKey, runId }
  }

  function result(row: Record): ReceiptResult<Output> {
    if (row.status === 'completed') return { status: 'completed', output: row.output }
    return row.status === 'failed' ? { status: 'failed' } : null
  }

  async function replay(row: Record | null, request: Request, context: ReceiptConnectorContext): Promise<Output> {
    await checkAccess(context)
    if (!row || !isDeepStrictEqual(row.request, request))
      throw new AppError('REVISION_CONFLICT')
    if (row.status === 'completed') return row.output
    throw new AppError(row.status === 'running' ? 'MISSING_RECEIPT' : 'REVISION_CONFLICT')
  }

  async function complete(key: ReceiptKey, original: Record, receipt: Receipt, context: ReceiptConnectorContext) {
    const output = await adapter.verify(original.request, receipt, context)
    await checkAccess(context)
    const next = { status: 'completed', request: original.request, output } as const
    if (!(await journal.compareAndSwap(key, original, next))) {
      const current = await journal.read(key)
      if (current?.status !== 'completed' || !isDeepStrictEqual(current, next))
        throw new AppError('REVISION_CONFLICT')
    }
    await checkAccess(context)
    return output
  }

  return {
    async execute(input: Input, context: ReceiptConnectorContext): Promise<Output> {
      const key = keyOf(context)
      await checkAccess(context)
      const request = await adapter.request(input, context)
      if (request === null) throw new AppError('REVISION_CONFLICT')
      const previous = await journal.read(key)
      if (previous) return replay(previous, request, context)

      await checkAccess(context)
      let prepared: Prepared
      try {
        prepared = await adapter.preflight(request, context)
      } catch (error) {
        await checkAccess(context)
        if (!(await journal.compareAndSwap(key, null, { status: 'failed', request }))) {
          const current = await journal.read(key)
          if (current && current.status !== 'failed') return replay(current, request, context)
        }
        throw error
      }

      await checkAccess(context)
      const claim = { status: 'running', request } as const
      if (!(await journal.compareAndSwap(key, null, claim)))
        return replay(await journal.read(key), request, context)
      await checkAccess(context)
      context.signal.throwIfAborted()
      const receipt = await adapter.dispatch(request, prepared, context)
      // Durable approval keeps a thrown dispatch running until readReceipt resolves it.
      if (receipt === null) throw new AppError('MISSING_RECEIPT')
      return complete(key, claim, receipt, context)
    },

    async readReceipt(context: ReceiptConnectorContext): Promise<ReceiptResult<Output>> {
      const key = keyOf(context)
      await checkAccess(context)
      const original = await journal.read(key)
      if (!original) {
        const request = await adapter.findUnclaimed?.(context)
        await checkAccess(context)
        if (request == null) return null
        const failed = { status: 'failed', request } as const
        // Only a winning insert proves a future dispatch cannot take the same claim.
        if (await journal.compareAndSwap(key, null, failed)) {
          await checkAccess(context)
          return result(failed)
        }
        const current = await journal.read(key)
        await checkAccess(context)
        return current && isDeepStrictEqual(current.request, request) ? result(current) : null
      }

      await checkAccess(context)
      if (original.status !== 'running') return result(original)
      const receipt = await adapter.lookup(original.request, context)
      if (receipt === null) {
        const current = await journal.read(key)
        await checkAccess(context)
        return current?.status === 'completed' && isDeepStrictEqual(current.request, original.request)
          ? result(current) : null
      }
      return { status: 'completed', output: await complete(key, original, receipt, context) }
    },
  }
}
