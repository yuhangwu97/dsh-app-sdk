import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'

export type { CheckpointStore } from '../contracts/storage.js'

export function memoryCheckpointStore(): CheckpointStore {
  const rows = new Map<string, string>()
  return {
    async scanApprovals(prefix, after, limit) {
      return [...rows.keys()].filter(k => k.startsWith(prefix) && k > after).sort().slice(0, limit)
    },
    async scanTasks(after, limit, group) {
      const marker = '"group":"' + group + '"'
      return [...rows.keys()].filter(key =>
        key.startsWith('app-task.v1.') && key > after && rows.get(key)!.includes(marker))
        .sort().slice(0, limit).map(key => ({ key, value: rows.get(key)! }))
    },
    async read(key) {
      return rows.get(key) ?? null
    },
    async compareAndSwap(key, expected, next) {
      if ((rows.get(key) ?? null) !== expected) return false
      rows.set(key, next)
      return true
    },
  }
}

export interface Review {
  reviewer: Principal
  decision: 'approve' | 'reject'
}

interface Scope {
  name: string
  version: string
  runId: string
  owner: Principal
}

export interface ApprovalOptions<State, Output> {
  name: string
  version: string
  store: CheckpointStore
  authorize: (review: Scope & Review & { state: State }) => boolean | Promise<boolean>
  execute: (
    state: State,
    context: Scope & { reviewer: Principal; idempotencyKey: string },
  ) => Output | Promise<Output>
}

export type CheckpointResult<State, Output> =
  | { status: 'pending'; state: State }
  | { status: 'running' | 'failed' | 'rejected' }
  | { status: 'completed'; output: Output }

type Row<S, O> = Scope & { state: S } & (
    | { status: 'pending' }
    | (Review & ({ status: 'running' | 'failed' | 'rejected' } | { status: 'completed'; output: O }))
  )

const identifier = z.string().regex(/\S/)
const principal = z.strictObject({ tenant: identifier, user: identifier })
const stored = z.strictObject({
  name: identifier,
  version: identifier,
  runId: identifier,
  owner: principal,
  state: z.json(),
})
const approvedRow = stored.extend({ reviewer: principal, decision: z.literal('approve') })
const rowSchema = z
  .discriminatedUnion('status', [
    stored.extend({ status: z.literal('pending') }),
    stored.extend({ status: z.literal('rejected'), reviewer: principal, decision: z.literal('reject') }),
    approvedRow.extend({ status: z.enum(['running', 'failed']) }),
    approvedRow.extend({ status: z.literal('completed'), output: z.json() }),
  ])
  .refine((row) => row.status === 'pending' || row.owner.tenant === row.reviewer.tenant)

// Validate the envelope without rewriting opaque application state or results.
function parseRow<S, O>(raw: string): Row<S, O> {
  try {
    const row: unknown = JSON.parse(raw)
    if (rowSchema.safeParse(row).success) return row as Row<S, O>
  } catch {
    /* Parser diagnostics can include private data. */
  }
  throw new AppError('RUNTIME_FAILED', 'invalid checkpoint record')
}

function text(value: string) {
  if (typeof value !== 'string' || !value.trim())
    throw new AppError('INVALID_INPUT', 'checkpoint identifier')
  return value
}

// Reject lossy conversions, e.g. Date, NaN, undefined properties and sparse arrays.
function snapshot<T>(value: T): T {
  try {
    const copy = JSON.parse(JSON.stringify(value))
    if (isDeepStrictEqual(copy, value)) return copy
  } catch {
    /* Cycles, BigInt and non-JSON root values are not valid state. */
  }
  throw new AppError('INVALID_INPUT', 'checkpoint requires plain JSON')
}

function view<S, O>(row: Row<S, O>): CheckpointResult<S, O> {
  if (row.status === 'pending') return { status: 'pending', state: row.state }
  if (row.status === 'completed') return { status: 'completed', output: row.output }
  return { status: row.status }
}

/** One named gate. The application authenticates owner and reviewer before calling. */
export function approvalCheckpoint<State, Output>(options: ApprovalOptions<State, Output>) {
  const { name, version, store, authorize, execute } = options
  text(name)
  text(version)

  function scope(runId: string, who: Principal): Scope {
    if (store.tenant !== undefined && store.tenant !== who?.tenant) throw new AppError('DENIED')
    return { name, version, runId: text(runId), owner: identity(who) }
  }

  // Reusing a run under a different user or version must not create a second claim.
  function key(s: Scope) {
    return JSON.stringify([s.owner.tenant, name, s.runId])
  }

  async function load(s: Scope) {
    const raw = await store.read(key(s))
    if (raw === null) throw new AppError('DENIED')
    const row = parseRow<State, Output>(raw)
    if (
      row.name !== name ||
      row.version !== version ||
      row.runId !== s.runId ||
      row.owner.tenant !== s.owner.tenant ||
      row.owner.user !== s.owner.user
    )
      throw new AppError('DENIED')
    return { raw, row }
  }

  return {
    async pause(runId: string, state: State, who: Principal): Promise<CheckpointResult<State, Output>> {
      const s = scope(runId, who)
      const saved = snapshot(state)
      const next = JSON.stringify({ ...s, status: 'pending', state: saved })
      if (!(await store.compareAndSwap(key(s), null, next)))
        throw new AppError('INVALID_INPUT', 'checkpoint already exists')
      return { status: 'pending', state: saved }
    },

    async status(runId: string, who: Principal): Promise<CheckpointResult<State, Output>> {
      return view((await load(scope(runId, who))).row)
    },

    async resume(
      runId: string,
      who: Principal,
      review: Review,
    ): Promise<CheckpointResult<State, Output>> {
      const s = scope(runId, who)
      const reviewer = identity(review?.reviewer)
      const decision = review.decision
      if (reviewer.tenant !== s.owner.tenant) throw new AppError('DENIED')
      if (decision !== 'approve' && decision !== 'reject') throw new AppError('INVALID_INPUT')
      const { raw, row } = await load(s)
      const approved = await authorize({ ...s, reviewer, decision, state: structuredClone(row.state) })
      if (approved !== true) throw new AppError('DENIED')

      function replay(current: Row<State, Output>) {
        if (
          current.status === 'pending' ||
          current.reviewer.user !== reviewer.user ||
          current.reviewer.tenant !== reviewer.tenant ||
          current.decision !== decision
        )
          throw new AppError('DENIED')
        return view(current)
      }
      if (row.status !== 'pending') return replay(row)

      const claim = { ...s, state: row.state, reviewer, decision }
      const claimed = JSON.stringify({
        ...claim,
        status: decision === 'reject' ? 'rejected' : 'running',
      })
      if (!(await store.compareAndSwap(key(s), raw, claimed))) return replay((await load(s)).row)
      if (decision === 'reject') return { status: 'rejected' }

      const idempotencyKey = createHash('sha256').update(JSON.stringify(s)).digest('hex')
      let result: CheckpointResult<State, Output>
      try {
        const output = await execute(structuredClone(row.state), { ...s, reviewer, idempotencyKey })
        result = { status: 'completed', output: snapshot(output) }
      } catch {
        // An external effect may have succeeded. Do not retry or persist raw exception data.
        result = { status: 'failed' }
      }
      if (!(await store.compareAndSwap(key(s), claimed, JSON.stringify({ ...claim, ...result }))))
        throw new AppError('RUNTIME_FAILED', 'checkpoint finalization conflict')
      return result
    },
  }
}
