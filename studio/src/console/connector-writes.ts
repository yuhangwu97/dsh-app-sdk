import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { safeMappingKey, sensitiveMappingKey } from '@yuhangwu97/dsh-app-sdk/internal/connectors/openapi.js'
import {
  createReceiptConnector, type ReceiptConnectorContext, type ReceiptJournalRecord, type ReceiptKey,
} from '@yuhangwu97/dsh-app-sdk/internal/connectors/receipt-connector.js'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { identity, type Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import { createToolApprovals, type ToolReview } from '@yuhangwu97/dsh-app-sdk/internal/orchestration/tool-approval.js'
import { tool } from '@yuhangwu97/dsh-app-sdk/internal/runtime/tool.js'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
// Preserve the exact approved JSON. Only the projected business arguments and result
// belong here, never the configured headers, a credential or the HTTP response body.
function businessData(value: string) {
  try {
    const data = JSON.parse(value, (key, item) => {
      if (key && (!safeMappingKey(key) || sensitiveMappingKey(key))) throw Error()
      return item
    })
    return !!data && typeof data === 'object' && !Array.isArray(data)
  } catch { return false }
}
const payload = z.string().max(2000).refine(businessData)
const output = z.string().max(16000).refine(businessData)
const request = z.strictObject({
  user: id, app: id, id, revision: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/),
  release: z.int().positive(), requestId: id, input: payload,
  keyBinding: z.hash('sha256').optional(), parent: id.optional(),
})
export type WriteRequest = z.infer<typeof request>
const checkpoint = z.strictObject({ key: z.string().max(256), value: z.string().max(65536) })
const proof = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['running', 'failed']), idempotencyKey: z.hash('sha256') }),
  z.strictObject({ status: z.literal('completed'), idempotencyKey: z.hash('sha256'), output }),
])
const order = z.strictObject({
  request, runId: z.uuid(), createdAt: z.int().nonnegative(), checkpoint,
  status: z.enum(['pending_approval', 'running', 'rejected', 'completed', 'failed']),
  reviewer: id.optional(), canResume: z.literal(true).optional(), proof: proof.optional(),
})
type Order = z.infer<typeof order>
export type WriteView = WriteRequest & {
  runId: string; createdAt: number; status: Order['status']; reviewer?: string
  canResume?: boolean; idempotencyKey?: string; output?: string
}
type Guard = () => Promise<void>
type Decision = ToolReview['decision']
type Receipt = ReceiptKey & ({ output: string } | { failed: true })
type Journal = ReceiptJournalRecord<WriteRequest, string>
type Send = (request: WriteRequest, ctx: ReceiptConnectorContext) => Promise<Receipt | null>
type Options = {
  tenant: string; store: CheckpointStore
  /** Verify published release, connector revision, owner and reviewer on fresh state.
   * A rejection checks the administrator only so a revoked request can be closed. */
  check(request: WriteRequest, reviewer?: Principal, decision?: Decision): Promise<void>
  dispatch: Send
  lookup: Send
}

const capacity = 128
const inbox = z.array(order).max(capacity)
function invalid(): never { throw new AppError('INVALID_INPUT') }
function denied(): never { throw new AppError('DENIED') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }
function hash(...values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}
function decode<T>(schema: z.ZodType<T>, raw: string): T {
  try { return schema.parse(JSON.parse(raw)) }
  catch { throw new AppError('RUNTIME_FAILED') }
}
function terminal(row: Order) {
  return row.status !== 'pending_approval' && row.status !== 'running'
}
function project(row: Order): WriteView {
  const { request, runId, status, createdAt, reviewer, canResume, proof } = row
  const { keyBinding: _, ...business } = request
  return { ...business, runId, createdAt, status, ...(reviewer && { reviewer }),
    ...(canResume && { canResume }), ...(proof && { idempotencyKey: proof.idempotencyKey }),
    ...(status === 'completed' && proof?.status === 'completed' && { output: proof.output }) }
}

/** One tenant, with one immutable order per application, employee and caller request ID.
 * The SDK checkpoint, decision and receipt claim share a CAS. No background dispatch. */
export function connectorWrites(options: Options) {
  const { tenant, store } = options
  if (!id.safeParse(tenant).success || (store.tenant !== undefined && store.tenant !== tenant)) denied()
  const key = 'studio.connector-writes.v1.' + hash(tenant)
  type Ref = Pick<WriteRequest, 'app' | 'user' | 'requestId'>
  const archive = (ref: Ref) => key + '.' + hash(ref.app, ref.user, ref.requestId)
  const matches = (ref: Ref) => (row: Order) => row.request.app === ref.app &&
    row.request.user === ref.user && row.request.requestId === ref.requestId

  async function readInbox() {
    const raw = await store.read(key)
    return { raw, rows: raw === null ? [] : decode(inbox, raw) }
  }
  async function read(ref: Ref, rows: Order[]) {
    const active = rows.find(matches(ref))
    if (active) return active
    const raw = await store.read(archive(ref))
    if (raw === null) return
    const saved = decode(order, raw)
    if (!terminal(saved) || !matches(ref)(saved)) denied()
    return saved
  }
  async function update<T>(check: Guard, apply: (rows: Order[]) => T | Promise<T>): Promise<T> {
    // Retry only the local comparison, never a network call or approval decision.
    for (let attempt = 0; attempt < 8; attempt++) {
      const { raw, rows } = await readInbox()
      const result = await apply(rows)
      await check()
      const next = JSON.stringify(rows)
      if (raw === next || await store.compareAndSwap(key, raw, next)) return result
    }
    throw new AppError('TENANT_BUSY')
  }
  async function publishDraft(draft: Order, check: Guard) {
    return update(check, async rows => {
      const existing = await read(draft.request, rows)
      if (existing) {
        if (!isDeepStrictEqual(existing.request, draft.request)) conflict()
        return existing
      }
      if (rows.length >= capacity) {
        // Archive immutable terminal rows before dropping their inbox references. A
        // failed CAS is harmless. A later duplicate can still read the original.
        const last = rows.findLastIndex(terminal)
        if (last < 0) throw new AppError('QUOTA_EXCEEDED')
        const [closed] = rows.splice(last, 1)
        const target = archive(closed.request)
        const value = JSON.stringify(closed)
        if (!await store.compareAndSwap(target, null, value) && await store.read(target) !== value) conflict()
      }
      rows.unshift(draft)
      return draft
    })
  }

  function bind(data: WriteRequest, guard?: Guard, signal?: AbortSignal,
    review?: { actor: Principal; decision: Decision; runId: string }) {
    const owner = identity({ tenant, user: data.user })
    const check = async () => {
      signal?.throwIfAborted()
      await guard?.()
      await options.check(data, review?.actor, review?.decision)
      signal?.throwIfAborted()
    }
    function find(rows: Order[]) {
      const row = rows.find(matches(data))
      if (!review || !row || row.runId !== review.runId || !isDeepStrictEqual(row.request, data)) denied()
      return row
    }
    // Stage the SDK's opaque initial checkpoint until finalize returns its run ID.
    // Only publishDraft can expose it, in the same commit as the request ID claim.
    let staged: Order['checkpoint'] | undefined
    const bound: CheckpointStore = {
      tenant,
      async read(slot) {
        if (!review) return null
        const row = find((await readInbox()).rows)
        if (row.checkpoint.key !== slot) denied()
        return row.checkpoint.value
      },
      async compareAndSwap(slot, expected, next) {
        const saved = checkpoint.safeParse({ key: slot, value: next })
        if (!saved.success) invalid()
        if (!review) {
          if (expected !== null || staged) return false
          staged = saved.data
          return true
        }
        const { actor, decision } = review
        return update(check, rows => {
          const row = find(rows)
          if (row.checkpoint.key !== slot || row.checkpoint.value !== expected || terminal(row)) return false
          if (row.reviewer && row.reviewer !== actor.user) denied()
          // The SDK persists a decision, then claims execution, then commits a
          // terminal receipt. A reconciliation must never claim a ready step.
          if (row.status === 'pending_approval') {
            if (decision === 'reconcile') conflict()
            row.reviewer = actor.user
            row.status = decision === 'approve' ? 'running' : 'rejected'
            if (decision === 'approve') row.canResume = true
          } else if (row.canResume) {
            if (decision !== 'approve') conflict()
            delete row.canResume
          } else {
            if (!row.proof || row.proof.status === 'running' || decision === 'reject') conflict()
            row.status = row.proof.status
          }
          row.checkpoint = saved.data
          return true
        })
      },
    }
    function journalRow(row: Order, key: ReceiptKey): Journal | null {
      if (!review || row.runId !== key.runId || row.reviewer !== review.actor.user ||
          row.canResume || row.status === 'pending_approval' || row.status === 'rejected') denied()
      if (!row.proof) return null
      if (row.proof.idempotencyKey !== key.idempotencyKey) denied()
      const { idempotencyKey: _, ...value } = row.proof
      return { ...value, request: row.request }
    }
    const receipts = createReceiptConnector<{ input: string }, WriteRequest, void, Receipt, string>({
      journal: {
        async read(key) { return journalRow(find((await readInbox()).rows), key) },
        compareAndSwap(key, expected, next) {
          return update(check, rows => {
            const row = find(rows)
            if (!isDeepStrictEqual(journalRow(row, key), expected) || terminal(row) ||
                !isDeepStrictEqual(next.request, data) || (expected && expected.status !== 'running')) return false
            const { request: _, ...status } = next
            row.proof = proof.parse({ ...status, idempotencyKey: key.idempotencyKey })
            return true
          })
        },
      },
      request: args => args.input === data.input ? data : null,
      preflight: check,
      dispatch(original, _, ctx) {
        if (review?.decision !== 'approve') denied()
        return options.dispatch(original, ctx)
      },
      lookup(original, ctx) {
        if (review?.decision !== 'reconcile') denied()
        return options.lookup(original, ctx)
      },
      // The execution claim may have been saved just before a process exit. A
      // missing journal claim proves dispatch did not start iff this insert wins.
      findUnclaimed: () => data,
      verifyFailure(original, receipt, ctx) {
        if (!('failed' in receipt)) return null
        if (!isDeepStrictEqual(original, data) || receipt.runId !== ctx.runId ||
            receipt.idempotencyKey !== ctx.idempotencyKey) denied()
        return { runId: receipt.runId, idempotencyKey: receipt.idempotencyKey }
      },
      verify(original, receipt, ctx) {
        if (!('output' in receipt) || receipt.runId !== ctx.runId || receipt.idempotencyKey !== ctx.idempotencyKey ||
            !isDeepStrictEqual(original, data) || !output.safeParse(receipt.output).success)
          throw new AppError('INVALID_OUTPUT')
        return receipt.output
      },
    })
    const write = tool({
      name: 'connector_write', description: '提交企业业务操作，须由另一位管理员审批',
      input: z.object({ input: payload }), output,
      authorize: (who, args) => who.tenant === tenant && who.user === owner.user && args.input === data.input,
      approval: {
        required: true, message: data.id + ' · ' + data.requestId,
        reviewer: (who, _, context) => who.tenant === tenant && who.user !== owner.user &&
          who.user === review?.actor.user && context.runId === review.runId &&
          context.decision === (review.decision === 'reject' ? 'reject' : 'approve'),
      },
      execute: receipts.execute, readReceipt: receipts.readReceipt,
    })
    const approvals = createToolApprovals({
      name: 'studio-connector-' + data.id, version: hash(data), store: bound, tools: [write],
    })
    return { approvals, check, owner, staged: () => staged }
  }

  async function submit(input: WriteRequest, guard?: Guard, signal?: AbortSignal): Promise<WriteView> {
    const parsed = request.safeParse(input)
    if (!parsed.success) invalid()
    const data = parsed.data
    const { approvals, check, owner, staged } = bind(data, guard, signal)
    await check()
    const existing = await read(data, (await readInbox()).rows)
    if (existing) {
      if (!isDeepStrictEqual(existing.request, data)) conflict()
      await check()
      return project(existing)
    }
    const scope = approvals.scope()
    try {
      await scope.tools[0].invoke({ input: data.input }, {
        principal: owner, checkAccess: check, signal: signal ?? new AbortController().signal,
      })
    } catch (error) {
      // The SDK deliberately interrupts a tool call at its approval boundary.
      if (!(error instanceof AppError && error.code === 'TOOL_FAILED' && scope.pending())) throw error
    }
    const pending = await scope.finalize(check)
    const saved = staged()
    if (!saved) conflict()
    const row = await publishDraft({ request: data, runId: pending.runId, status: pending.status,
      createdAt: Date.now(), checkpoint: saved }, check)
    await check()
    return project(row)
  }

  async function review(who: Principal, runId: string, decision: Decision, guard?: Guard,
    signal?: AbortSignal, parent?: string): Promise<WriteView> {
    const actor = identity(who)
    if (actor.tenant !== tenant || !id.safeParse(actor.user).success) denied()
    if (!z.uuid().safeParse(runId).success || !['approve', 'reject', 'reconcile'].includes(decision)) invalid()
    await guard?.()
    const row = (await readInbox()).rows.find(entry => entry.runId === runId)
    if (!row || row.request.parent !== parent || row.request.user === actor.user || (row.reviewer && actor.user !== row.reviewer)) denied()
    if (terminal(row) || (decision === 'reconcile' ? row.status !== 'running' || row.canResume
      : row.status !== 'pending_approval' && !(decision === 'approve' && row.canResume))) conflict()
    const { approvals, check } = bind(row.request, guard, signal, { actor, decision, runId })
    const outcome = await approvals.resume(runId, actor, { decision, signal }, check)
    const saved = await read(row.request, (await readInbox()).rows)
    await check()
    if (!saved || saved.runId !== runId || saved.status !== outcome.status) conflict()
    return project(saved)
  }

  async function status(who: Principal, app: string, requestId: string, guard?: Guard): Promise<WriteView> {
    const owner = identity(who)
    if (owner.tenant !== tenant || !id.safeParse(app).success || !id.safeParse(requestId).success) denied()
    await guard?.()
    const row = await read({ user: owner.user, app, requestId }, (await readInbox()).rows)
    if (!row) denied()
    await options.check(row.request)
    await guard?.()
    return project(row)
  }

  // Internal, read-only access for regression after the caller has rechecked
  // application grants and pinned releases. A closed order can migrate out
  // of the bounded inbox, but it can never change its original parent.
  async function history(scope: string) {
    if (scope !== tenant) denied()
    const { rows } = await readInbox()
    return async (ref: Ref & { parent: string; reviewer: string; runId: string }) => {
      const row = await read(ref, rows)
      if (!row || !ref.parent || row.request.parent !== ref.parent || row.reviewer !== ref.reviewer ||
          row.runId !== ref.runId || !row.proof || row.proof.status !== row.status ||
          !(row.status === 'completed' || row.status === 'failed')) denied()
      return project(row)
    }
  }

  return { submit, review, status, history, async view() { return (await readInbox()).rows.map(project) } }
}
