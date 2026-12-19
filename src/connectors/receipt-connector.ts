import { isDeepStrictEqual } from 'node:util'
import { AppError, FailedReceipt } from '../contracts/errors.js'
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
  /** For a verified, irrevocable failure of this request, project the two original keys
   * from the receipt. Return null to proceed to success verification. Throw on uncertainty. */
  verifyFailure?(request: Request, receipt: Receipt, context: ReceiptConnectorContext): MaybePromise<ReceiptKey | null>
  /** Verify the receipt against the original request and key, then project the tool output. */
  verify(request: Request, receipt: Receipt, context: ReceiptConnectorContext): MaybePromise<Output>
  /** Resolve an unambiguously linked approved request after a crash before the
   * journal claim. Return null unless the original executor is known to have
   * stopped. An in-flight preflight has no journal row yet either. */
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

  async function settle(key: ReceiptKey, original: Record, receipt: Receipt, context: ReceiptConnectorContext) {
    await checkAccess(context)
    const { request } = original
    // Receipts are opaque. Existing adapters may use status fields as business data.
    const failure = adapter.verifyFailure ? await adapter.verifyFailure(request, receipt, context) : null
    if (failure !== null && !isDeepStrictEqual(failure, key)) throw new AppError('INVALID_OUTPUT')
    const next = failure !== null
      ? { status: 'failed', request } as const
      : { status: 'completed', request, output: await adapter.verify(request, receipt, context) } as const
    await checkAccess(context)
    if (await journal.compareAndSwap(key, original, next) !== true) {
      const current = await journal.read(key)
      if (!isDeepStrictEqual(current, next)) throw new AppError('REVISION_CONFLICT')
    }
    await checkAccess(context)
    return next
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
        if (await journal.compareAndSwap(key, null, { status: 'failed', request }) !== true) {
          const current = await journal.read(key)
          if (current && (current.status !== 'failed' || !isDeepStrictEqual(current.request, request)))
            return replay(current, request, context)
        }
        throw error
      }

      await checkAccess(context)
      const claim = { status: 'running', request } as const
      if (await journal.compareAndSwap(key, null, claim) !== true)
        return replay(await journal.read(key), request, context)
      await checkAccess(context)
      context.signal.throwIfAborted()
      const receipt = await adapter.dispatch(request, prepared, context)
      if (receipt === null) throw new AppError('MISSING_RECEIPT')
      const settled = await settle(key, claim, receipt, context)
      if (settled.status === 'failed') throw new FailedReceipt(context)
      return settled.output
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
        if (await journal.compareAndSwap(key, null, failed) === true) {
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
        return current && isDeepStrictEqual(current.request, original.request) ? result(current) : null
      }
      return result(await settle(key, original, receipt, context))
    },
  }
}

/** Only a terminal response carries evidence. Both other states retain the
 * original claim and can only be resolved by looking up that same operation. */
export type BusinessReceipt<Receipt, Failure = Receipt> =
  | Readonly<{ status: 'processing' }>
  | Readonly<{ status: 'unknown' }>
  | Readonly<ReceiptKey & { binding: string } & (
      | { status: 'completed'; receipt: Receipt }
      | { status: 'failed_final'; receipt: Failure }
    )>

export interface BusinessReceiptConnectorAdapter<Input, Request, Prepared, Receipt, Output, Failure = Receipt>
  extends Pick<ReceiptConnectorAdapter<Input, Request, Prepared, Receipt, Output>,
    'journal' | 'request' | 'preflight' | 'verify' | 'findUnclaimed'> {
  /** Stable identity of the approved business object, operation and version.
   * Derive it solely from the original persisted request. */
  binding(request: Request): string
  /** Send once using the original two keys. Normalize the provider's response
   * into a BusinessReceipt without inferring a terminal outcome on timeout. */
  dispatch(request: Request, prepared: Prepared, context: ReceiptConnectorContext):
    MaybePromise<BusinessReceipt<Receipt, Failure>>
  /** Read-only recovery by the same keys and business object. Never resubmit. */
  lookup(request: Request, context: ReceiptConnectorContext): MaybePromise<BusinessReceipt<Receipt, Failure>>
  /** Return true only for an authoritative, irrevocable refusal of this write. */
  verifyFailure(request: Request, receipt: Failure, context: ReceiptConnectorContext): MaybePromise<boolean>
}

/** Standard provider envelope on top of the existing journal and approval API.
 * Request snapshots are plain, persistable data. Keep live clients in the adapter. */
export function createBusinessReceiptConnector<Input, Request, Prepared, Receipt, Output, Failure = Receipt>(
  adapter: BusinessReceiptConnectorAdapter<Input, Request, Prepared, Receipt, Output, Failure>,
) {
  type Response = BusinessReceipt<Receipt, Failure>
  type Terminal = Extract<Response, ReceiptKey>
  if (!adapter || [adapter.journal?.read, adapter.journal?.compareAndSwap, adapter.request,
    adapter.binding, adapter.preflight, adapter.dispatch, adapter.lookup, adapter.verify,
    adapter.verifyFailure].some(method => typeof method !== 'function') ||
    (adapter.findUnclaimed !== undefined && typeof adapter.findUnclaimed !== 'function'))
    throw new AppError('INVALID_INPUT')

  function bindingOf(request: Request) {
    const binding = adapter.binding(structuredClone(request))
    if (typeof binding !== 'string' || !binding.trim()) throw new AppError('INVALID_INPUT')
    return binding
  }

  function snapshot(request: Request | null) {
    if (request === null) return null
    const original = structuredClone(request)
    bindingOf(original)
    return original
  }

  async function receive(
    request: Request, { idempotencyKey, runId }: ReceiptKey, send: (copy: Request) => MaybePromise<Response>,
  ): Promise<Terminal | null> {
    // Keep the original claim isolated from any changes made by provider code.
    const binding = bindingOf(request)
    // Copy the provider's own fields once, before the next access check.
    const result = { ...await send(structuredClone(request)) }
    if (result.status === 'processing' || result.status === 'unknown') return null
    if ((result.status !== 'completed' && result.status !== 'failed_final') ||
        result.runId !== runId || result.idempotencyKey !== idempotencyKey ||
        result.binding !== binding || result.receipt == null)
      throw new AppError('INVALID_OUTPUT')
    return result
  }

  return createReceiptConnector<Input, Request, Prepared, Terminal, Output>({
    journal: adapter.journal,
    async request(input, context) { return snapshot(await adapter.request(input, context)) },
    async findUnclaimed(context) { return adapter.findUnclaimed ? snapshot(await adapter.findUnclaimed(context)) : null },
    preflight(request, context) { return adapter.preflight(structuredClone(request), context) },
    dispatch(request, prepared, context) {
      return receive(request, context, copy => adapter.dispatch(copy, prepared, context))
    },
    lookup(request, context) {
      return receive(request, context, copy => adapter.lookup(copy, context))
    },
    async verifyFailure(request, result, context) {
      if (result.status === 'completed') return null
      if (await adapter.verifyFailure(structuredClone(request), result.receipt, context) !== true)
        throw new AppError('INVALID_OUTPUT')
      return { idempotencyKey: result.idempotencyKey, runId: result.runId }
    },
    verify(request, result, context) {
      if (result.status !== 'completed') throw new AppError('INVALID_OUTPUT')
      return adapter.verify(structuredClone(request), result.receipt, context)
    },
  })
}
