import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError, FailedReceipt } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import type { Review } from './checkpoint.js'

type MaybePromise<T> = T | Promise<T>
interface Scope {
  name: string
  version: string
  runId: string
  owner: Principal
}
type Action = 'start' | 'status' | 'result' | 'review' | 'resume' | 'retry' | 'execute' | 'reconcile'
export interface DurableOptions {
  name: string
  version: string
  store: CheckpointStore
  authorize: (access: Scope & { action: Action; step?: string }) => MaybePromise<boolean>
  /** Optional resource check for status reads before a reviewer has made a decision. */
  authorizePending?: (value: unknown, access: Scope & { step: string }) => MaybePromise<boolean>
}

export interface DurableContext extends Scope {
  principal: Principal
  step: string
  attempt: number
  idempotencyKey: string
  signal: AbortSignal
  checkAccess(): Promise<void>
}

export type DurableProgress = { step: string; attempt: number } & (
  | { status: 'ready' | 'pending' | 'running' | 'rejected' | 'completed' }
  | { status: 'failed'; retryable: boolean }
)

type StepOptions<N> = {
  idempotent?: boolean
  /** Keep uncertain failures running until explicit receipt reconciliation. */
  reconcileOnError?: boolean
  /** Read authoritative downstream state. Return null while the outcome is uncertain. */
  readReceipt?: (ctx: DurableContext) => MaybePromise<
    { status: 'completed'; output: N } | { status: 'failed' } | null
  >
  /** Optional caller-supplied idempotency key overriding the per-run default. */
  idempotencyKey?: string
}

export interface DurableWorkflow<I, O> {
  step<N>(
    name: string,
    execute: (value: O, ctx: DurableContext) => MaybePromise<N>,
    options?: StepOptions<N>,
  ): DurableWorkflow<I, N>
  approval(
    name: string,
    authorize: (value: O, review: Scope & Review & { step: string }) => MaybePromise<boolean>,
  ): DurableWorkflow<I, O>
  start(runId: string, input: I, owner: Principal, signal?: AbortSignal): Promise<DurableProgress>
  resume(runId: string, owner: Principal, signal?: AbortSignal): Promise<DurableProgress>
  review(
    runId: string,
    owner: Principal,
    review: Review & { step: string },
    signal?: AbortSignal,
  ): Promise<DurableProgress>
  retry(
    runId: string,
    owner: Principal,
    failed: { step: string; attempt: number },
    signal?: AbortSignal,
  ): Promise<DurableProgress>
  reconcile(
    runId: string,
    owner: Principal,
    claim: { step: string; attempt: number },
    signal?: AbortSignal,
  ): Promise<DurableProgress>
  status(runId: string, owner: Principal): Promise<DurableProgress>
  result(runId: string, owner: Principal): Promise<O>
}

type Node =
  | {
      name: string
      kind: 'step'
      idempotent: boolean
      reconcileOnError: boolean
      idempotencyKey?: string
      readReceipt?: StepOptions<unknown>['readReceipt']
      run: (value: unknown, ctx: DurableContext) => unknown
    }
  | {
      name: string
      kind: 'approval'
      allow: (value: unknown, review: Scope & Review & { step: string }) => MaybePromise<boolean>
    }

const id = z.string().max(256).regex(/\S/)
const stepName = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
const person = z.strictObject({ tenant: id, user: id })
const value = z.json().refine((data) => Buffer.byteLength(JSON.stringify(data)) <= 65_536)
const reviewSpec = z.strictObject({
  step: stepName,
  reviewer: person,
  decision: z.enum(['approve', 'reject']),
})
const attemptSpec = z.strictObject({ step: stepName, attempt: z.int().positive() })
const receiptSpec = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('completed'), output: z.unknown() }),
  z.strictObject({ status: z.literal('failed') }),
])
const record = z.strictObject({
  name: id,
  version: id,
  runId: id,
  owner: person,
  plan: z.hash('sha256'),
  index: z.int().nonnegative(),
  attempt: z.int().nonnegative(),
  status: z.enum(['ready', 'pending', 'running', 'failed', 'rejected', 'completed']),
  state: value,
  reviews: z.array(reviewSpec.extend({ state: value })).max(32),
})
type Row = z.infer<typeof record>
type Saved = { raw: string; row: Row }

function hash(parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'invalid durable workflow or transition')
}

// A step may not silently lose fields or change types when saved and reloaded.
function snapshot(data: unknown): Row['state'] {
  try {
    const copy = JSON.parse(JSON.stringify(data))
    if (value.safeParse(copy).success && isDeepStrictEqual(copy, data)) return copy
  } catch {
    /* Never return parser diagnostics or business data. */
  }
  return invalid()
}

function decode(raw: string): Row {
  try {
    if (Buffer.byteLength(raw) <= 3_000_000) {
      const row = JSON.parse(raw)
      if (record.safeParse(row).success) return row
    }
  } catch {
    /* The store may contain malformed or private data. */
  }
  throw new AppError('RUNTIME_FAILED', 'invalid durable record')
}

function validateCursor(row: Row, nodes: Node[]) {
  const current = nodes[row.index]
  const gate = row.status === 'pending' || row.status === 'rejected'
  const started = row.status !== 'ready' && !gate
  const gates = nodes
    .slice(0, row.index + Number(row.status === 'rejected'))
    .filter((n) => n.kind === 'approval')
  if (
    !current ||
    gate !== (current.kind === 'approval') ||
    started !== row.attempt > 0 ||
    (current.kind === 'step' && row.attempt > 1 && !current.idempotent) ||
    (row.status === 'completed' && row.index !== nodes.length - 1) ||
    gates.length !== row.reviews.length ||
    row.reviews.some(
      (r, i) =>
        r.step !== gates[i].name ||
        r.reviewer.tenant !== row.owner.tenant ||
        r.decision !== (row.status === 'rejected' && i === gates.length - 1 ? 'reject' : 'approve'),
    )
  )
    throw new AppError('RUNTIME_FAILED', 'invalid durable cursor')
  // Until the next successful step the value must match the most recent approval.
  if (
    row.status !== 'completed' &&
    nodes[row.index - 1]?.kind === 'approval' &&
    !isDeepStrictEqual(row.reviews.at(-1)?.state, row.state)
  )
    throw new AppError('RUNTIME_FAILED', 'invalid durable state')
}

/** A linear workflow. Finalization always compares the exact persisted claim. */
export function durableWorkflow<I>(options: DurableOptions): DurableWorkflow<I, I> {
  const { name, version, store, authorize, authorizePending } = options
  if (
    !id.safeParse(name).success ||
    !id.safeParse(version).success ||
    !store ||
    typeof authorize !== 'function' ||
    (authorizePending !== undefined && typeof authorizePending !== 'function')
  )
    invalid()

  function chain<O>(nodes: Node[]): DurableWorkflow<I, O> {
    // Preserve the digest of existing definitions. Bind any stricter recovery policy to the run.
    const plan = hash(
      nodes.map((n) =>
        n.kind === 'step' && n.reconcileOnError
          ? [n.name, n.kind, n.idempotent, 'reconcileOnError']
          : [n.name, n.kind, n.kind === 'step' && n.idempotent],
      ),
    )
    function add<N>(node: Node): DurableWorkflow<I, N> {
      if (
        !stepName.safeParse(node.name).success ||
        nodes.length >= 32 ||
        nodes.some((n) => n.name === node.name)
      )
        invalid()
      return chain([...nodes, node])
    }

    function open(
      runId: string,
      who: Principal,
      action: Action,
      signal = new AbortController().signal,
      target?: string,
    ) {
      const owner = identity(who)
      if (store.tenant !== undefined && owner.tenant !== store.tenant) throw new AppError('DENIED')
      if (
        !person.safeParse(owner).success ||
        !id.safeParse(runId).success ||
        nodes.at(-1)?.kind !== 'step'
      )
        invalid()
      const scope = { name, version, runId, owner }
      // A changed version or owner cannot create another claim under the same run ID.
      const key = 'durable.v1.' + hash([owner.tenant, name, runId])

      async function check(operation: Action, current?: string) {
        // Targeted permissions belong to the requested step, even after advancing.
        const step = operation === action ? (target ?? current) : current
        signal.throwIfAborted()
        if ((await authorize({ ...scope, action: operation, step })) !== true)
          throw new AppError('DENIED')
        signal.throwIfAborted()
      }

      async function access(row: Row, operation = action) {
        const step = nodes[row.index].name
        await check(operation, step)
        if (operation === 'status' && row.status === 'pending' && authorizePending) {
          if ((await authorizePending(structuredClone(row.state), { ...scope, step })) !== true)
            throw new AppError('DENIED')
          await check(operation, step)
        }
        // Recheck prior decisions against the original reviewed snapshots, even after restart.
        for (const review of row.reviews) {
          const gate = nodes.find((n) => n.name === review.step)
          const { reviewer, decision } = review
          if (
            gate?.kind !== 'approval' ||
            (await gate.allow(structuredClone(review.state), {
              ...scope,
              step: gate.name,
              reviewer: identity(reviewer),
              decision,
            })) !== true
          )
            throw new AppError('DENIED')
        }
        if (row.reviews.length) await check(operation, step)
      }

      async function load(): Promise<Saved> {
        await check(action)
        const raw = await store.read(key)
        if (raw === null) throw new AppError('DENIED')
        const row = decode(raw)
        if (
          row.name !== name ||
          row.version !== version ||
          row.runId !== runId ||
          row.plan !== plan ||
          row.owner.tenant !== owner.tenant ||
          row.owner.user !== owner.user
        )
          throw new AppError('DENIED')
        validateCursor(row, nodes)
        await access(row)
        return { raw, row }
      }

      async function save(expected: string | null, row: Row, finalizing = false): Promise<Saved> {
        const raw = JSON.stringify(row)
        signal.throwIfAborted()
        if (!(await store.compareAndSwap(key, expected, raw))) {
          if (finalizing) throw new AppError('RUNTIME_FAILED', 'durable finalization conflict')
          invalid()
        }
        return { raw, row }
      }

      function progress(row: Row): DurableProgress {
        const node = nodes[row.index]
        const cursor = { step: node.name, attempt: row.attempt }
        return row.status === 'failed'
          ? { ...cursor, status: 'failed', retryable: node.kind === 'step' && node.idempotent }
          : { ...cursor, status: row.status }
      }

      function next(index: number, state: Row['state'], reviews: Row['reviews']): Row {
        return {
          ...scope,
          plan,
          index,
          state,
          reviews,
          attempt: 0,
          status: nodes[index].kind === 'approval' ? 'pending' : 'ready',
        }
      }

      function context(claim: Row, checkAccess: () => Promise<void>): DurableContext {
        const node = nodes[claim.index]
        const step = node.name
        return {
          ...scope,
          step,
          principal: owner,
          attempt: claim.attempt,
          signal,
          checkAccess,
          idempotencyKey:
            (node.kind === 'step' && node.idempotencyKey) ||
            hash([owner.tenant, name, version, runId, owner.user, step]),
        }
      }

      function completed(row: Row, state: Row['state']): Row {
        return row.index + 1 === nodes.length
          ? { ...row, status: 'completed', state }
          : next(row.index + 1, state, row.reviews)
      }

      async function advance(saved: Saved): Promise<DurableProgress> {
        while (saved.row.status === 'ready') {
          const row = saved.row
          const node = nodes[row.index]
          if (node.kind !== 'step') return invalid()
          const attempt = row.attempt + 1
          if (!Number.isSafeInteger(attempt)) return invalid()
          const checkAccess = () => access(row, 'execute')
          await checkAccess()
          const claim = await save(saved.raw, { ...row, status: 'running', attempt })
          await checkAccess()
          let result: Row
          const execution = context(claim.row, checkAccess)
          try {
            const state = snapshot(await node.run(structuredClone(row.state), execution))
            result = completed(claim.row, state)
          } catch (error) {
            if (node.reconcileOnError) {
              // A nested connector may have used the same execution context. Only
              // this step's own readReceipt can confirm its journal reached failed.
              let confirmed = false
              if (FailedReceipt.matches(error, execution) && node.readReceipt) {
                await checkAccess()
                try {
                  const receipt = receiptSpec.safeParse(await node.readReceipt(context(claim.row, checkAccess)))
                  confirmed = receipt.success && receipt.data.status === 'failed'
                } catch { /* Unknown outcomes keep the original execution claim. */ }
              }
              if (!confirmed) {
                await checkAccess()
                saved = claim
                break
              }
            }
            result = { ...claim.row, status: 'failed' }
          }
          // Cancellation, access loss or an uncertain result write leaves the claim in place.
          await checkAccess()
          saved = await save(claim.raw, result, true)
        }
        await access(saved.row)
        return progress(saved.row)
      }

      return { access, advance, check, completed, context, load, next, progress, save }
    }

    return {
      step<N>(
        name: string,
        run: (value: O, ctx: DurableContext) => MaybePromise<N>,
        opts: StepOptions<N> = {},
      ) {
        const parsed = z
          .strictObject({
            idempotent: z.boolean().optional(),
            reconcileOnError: z.boolean().optional(),
            readReceipt: z.unknown().optional(),
            idempotencyKey: id.optional(),
          })
          .safeParse(opts)
        if (
          typeof run !== 'function' ||
          !parsed.success ||
          (parsed.data.reconcileOnError && opts.readReceipt === undefined) ||
          (opts.readReceipt !== undefined && typeof opts.readReceipt !== 'function')
        )
          return invalid()
        return add<N>({
          name,
          kind: 'step',
          idempotent: parsed.data.idempotent === true,
          reconcileOnError: parsed.data.reconcileOnError === true,
          ...(parsed.data.idempotencyKey !== undefined && { idempotencyKey: parsed.data.idempotencyKey }),
          readReceipt: opts.readReceipt,
          run: (data, ctx) => run(data as O, ctx),
        })
      },
      approval(name, allow) {
        if (typeof allow !== 'function') return invalid()
        return add<O>({ name, kind: 'approval', allow: (data, ctx) => allow(data as O, ctx) })
      },
      async start(runId, input, who, signal) {
        const run = open(runId, who, 'start', signal)
        const row = run.next(0, snapshot(input), [])
        await run.check('start', nodes[0].name)
        return run.advance(await run.save(null, row))
      },
      async status(runId, who) {
        const run = open(runId, who, 'status')
        return run.progress((await run.load()).row)
      },
      async result(runId, who) {
        const { row } = await open(runId, who, 'result').load()
        if (row.status !== 'completed') return invalid()
        return row.state as O
      },
      async resume(runId, who, signal) {
        const run = open(runId, who, 'resume', signal)
        return run.advance(await run.load())
      },
      async review(runId, who, review, signal) {
        const parsed = reviewSpec.safeParse(review)
        if (!parsed.success) return invalid()
        const run = open(runId, who, 'review', signal, parsed.data.step)
        if (parsed.data.reviewer.tenant !== who.tenant) throw new AppError('DENIED')
        const { raw, row } = await run.load()
        if (row.status !== 'pending' || parsed.data.step !== nodes[row.index].name) return invalid()
        const reviews = [...row.reviews, { ...parsed.data, state: row.state }]
        const updated: Row =
          parsed.data.decision === 'reject'
            ? { ...row, status: 'rejected', reviews }
            : run.next(row.index + 1, row.state, reviews)
        await run.access(updated)
        return run.advance(await run.save(raw, updated))
      },
      async reconcile(runId, who, claim, signal) {
        const parsed = attemptSpec.safeParse(claim)
        if (!parsed.success) return invalid()
        const run = open(runId, who, 'reconcile', signal, parsed.data.step)
        const { raw, row } = await run.load()
        const node = nodes[row.index]
        if (
          row.status !== 'running' ||
          node.kind !== 'step' ||
          node.name !== parsed.data.step ||
          row.attempt !== parsed.data.attempt
        )
          return invalid()
        if (!node.readReceipt) throw new AppError('NOT_CONFIGURED')
        const checkAccess = async () => {
          await run.access(row, 'execute')
          await run.check('reconcile')
        }
        await checkAccess()
        let receipt
        try {
          receipt = await node.readReceipt(run.context(row, checkAccess))
        } catch {
          await checkAccess()
          throw new AppError('RUNTIME_FAILED', 'receipt lookup failed')
        }
        await checkAccess()
        if (receipt === null) return run.progress(row)
        const verified = receiptSpec.safeParse(receipt)
        if (!verified.success) return invalid()
        const result: Row =
          verified.data.status === 'completed'
            ? run.completed(row, snapshot(verified.data.output))
            : { ...row, status: 'failed' }
        // The original worker may still finish. Only one CAS wins. Never dispatch the next step.
        await run.save(raw, result)
        await run.access(result)
        return run.progress(result)
      },
      async retry(runId, who, failed, signal) {
        const parsed = attemptSpec.safeParse(failed)
        if (!parsed.success) return invalid()
        const run = open(runId, who, 'retry', signal, parsed.data.step)
        const { raw, row } = await run.load()
        const node = nodes[row.index]
        if (
          row.status !== 'failed' ||
          node.kind !== 'step' ||
          !node.idempotent ||
          parsed.data.step !== node.name ||
          parsed.data.attempt !== row.attempt
        )
          return invalid()
        return run.advance({ raw, row: { ...row, status: 'ready' } })
      },
    }
  }
  return chain([])
}
