import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import type { TenantQuota } from '../governance/quota.js'
import { evidenceSchema, historyKnowledge, resultEvidence, verifyHistoryEvidence, type KnowledgeEvidence } from '../knowledge/evidence.js'
import { taskHttpHandler } from './http.js'
import { createCore as createApp } from './app-core.js'
import { createToolApprovals, type ApprovalStatus, type ToolApprovalResult } from '../orchestration/tool-approval.js'
import type { AppOutcome } from './app-events.js'
import type { ComposedConfig } from './composed.js'
import { createAppContext } from './production-context.js'
import {
  bounded, schedulerPolicy, taskLease, taskPump, type AppTaskRef, type AppTaskScheduler,
} from './production-scheduler.js'

export interface AppTaskOptions {
  /** Opt in to scanning and claiming scheduled rows, including after restart. */
  scheduler?: AppTaskScheduler
  name: string
  version: string
  store: CheckpointStore
  /** Optional separate admission budget for new queue entries. */
  submissionQuota?: TenantQuota
  /** Authorize the original resources and project a safe answer on each result read. */
  readResult?: (ref: Pick<AppTaskRef, 'owner' | 'taskId' | 'deliveryId'> & { runId?: string }, signal: AbortSignal) =>
    Promise<AppTaskProjection | null> | AppTaskProjection | null
}

type AppTaskProjection = {
  text: string
  /** Original query for strict knowledge sources that only support search. Kept out of the response. */
  query?: string
}

const id = z.string().max(256).regex(/\S/)
const text = z.string().max(65_536).regex(/\S/)
const request = z.strictObject({
  input: text.refine(v => !v.trimStart().startsWith('/')),
  thread: id.optional(),
  query: text.optional(),
}).refine(v => Buffer.byteLength(JSON.stringify(v)) <= 65_536)

const taskAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('start'), taskId: id, request }),
  z.strictObject({ action: z.enum(['status', 'cancel', 'result']), taskId: id }),
])

export type AppTaskRequest = z.infer<typeof request>

const envelope = z.strictObject({
  scope: z.hash('sha256'), version: id, fingerprint: z.hash('sha256'),
})
const job = z.strictObject({
  group: z.hash('sha256'), user: text, taskId: id, attempt: z.int().min(0).max(8),
  maxAttempts: z.int().min(1).max(8), due: z.int().nonnegative(),
})
const claim = job.extend({
  token: z.uuid(), retry: request.optional(), review: z.literal(true).optional(),
  delivering: z.literal(true).optional(), runId: z.uuid().optional(),
  knowledgeEvidence: evidenceSchema.optional(),
})
const saved = z.discriminatedUnion('status', [
  envelope.extend({ status: z.literal('queued'), request, job: job.optional() }),
  envelope.extend({ status: z.literal('running'), job: claim.optional() }),
  envelope.extend({ status: z.enum(['cancelled', 'failed']) }),
  envelope.extend({ status: z.literal('completed'), knowledgeEvidence: evidenceSchema.optional() }),
  envelope.extend({ status: z.literal('pending_approval'), runId: id }),
])
type Row = z.infer<typeof saved>

export interface AppTaskStatus {
  taskId: string
  /** Populated on scheduled, nonterminal rows only. */
  attempt?: number
  recovery?: 'review'
  status: Row['status']
  /** Reference for the separate, authenticated tool approval flow. */
  runId?: string
  /** After a decision, the owner's live view of the linked approval. */
  approvalStatus?: ToolApprovalResult['status']
}

export type AppTaskResult = AppTaskStatus & {
  /** Delivered only to the worker that won the claim. Never saved by this adapter. */
  result?: AppOutcome
}

function digest(parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function fingerprint(scope: string, { input, thread, query }: AppTaskRequest) {
  return digest([scope, input, thread, query])
}

function invalid(): never { throw new AppError('INVALID_INPUT', 'app task') }
function denied(): never { throw new AppError('DENIED') }

function decode(raw: string, scope: string, version: string) {
  try {
    if (Buffer.byteLength(raw) <= 70_000) {
      const row = saved.parse(JSON.parse(raw))
      if (row.scope === scope && row.version === version &&
          (row.status !== 'queued' || row.fingerprint === fingerprint(scope, row.request)) &&
          (row.status !== 'running' || !row.job?.retry || row.fingerprint === fingerprint(scope, row.job.retry))) return row
    }
  } catch {
    // Never include a damaged row or a validation error in a response.
  }
  return denied()
}

// Private bridge used only after the conversation has authenticated a distinct reviewer.
// The durable workflow independently verifies the actual reviewer and original tool inputs.
const approvalLinks = new WeakMap<object, (owner: Principal, id: string) => Promise<string | undefined>>()
export function taskApproval(tasks: object, owner: Principal, id: string) {
  return approvalLinks.get(tasks)?.(owner, id)
}

// Keep the authorized approval snapshot for the conversation projection only.
// The public task endpoint retains its existing terminal shape without a runId.
const turnApprovals = new WeakMap<AppTaskStatus, ApprovalStatus>()
export function taskProgressForTurn(status: AppTaskStatus) {
  return turnApprovals.get(status)
}

// A conversation can supply the persisted turn input as a candidate for query-only sources.
const turnResultReaders = new WeakMap<object,
  (session: string, taskId: string, signal: AbortSignal, query?: string) => Promise<{ text: string }>>()
export function taskResultForTurn(tasks: object, session: string, taskId: string, input: string, signal: AbortSignal) {
  const readResult = turnResultReaders.get(tasks)
  if (!readResult) denied()
  return readResult(session, taskId, signal, input)
}

/** One authenticated application per worker. Manual by default, with optional durable scheduling. */
export function createAppTasks(config: ComposedConfig, options: AppTaskOptions) {
  const { name, version, store, submissionQuota, readResult } = options
  const { tenant, authenticate, authorizeOperation, memory, knowledge } = config
  const historicalSource = historyKnowledge(knowledge)
  if ((readResult !== undefined && typeof readResult !== 'function') || !id.safeParse(name).success || !id.safeParse(version).success ||
      'mode' in config || 'preset' in config ||
      typeof authenticate !== 'function' || typeof store?.read !== 'function' ||
      typeof store.compareAndSwap !== 'function' ||
      (store.tenant !== undefined && store.tenant !== tenant) ||
      (submissionQuota !== undefined && (submissionQuota.tenant !== tenant ||
        typeof submissionQuota.consume !== 'function'))) invalid()

  const configHasActions = Boolean(config.tools?.length || config.plugins?.length || config.retain || config.approvals)
  const policy = options.scheduler === undefined ? undefined : schedulerPolicy(options.scheduler, store, !configHasActions)
  const runTimeout = Math.min(2_147_483_647, (config.timeoutMs ?? 60_000) + (policy?.callbackTimeoutMs ?? 0))
  const host = <T>(action: () => Promise<T>) => policy ? bounded(policy.callbackTimeoutMs, action) : action()

  function runEvidence(result: AppOutcome) {
    if (result.status !== 'completed' || !historicalSource) return
    const evidence = resultEvidence.get(result)
    if (!evidence) throw new AppError('INSUFFICIENT_EVIDENCE')
    return evidence
  }

  function persisted(row: Row) {
    const value = JSON.stringify(row)
    if (Buffer.byteLength(value) > 70_000) throw new AppError('INVALID_OUTPUT')
    return value
  }

  // Checkpoint adapters may attach SQL parameters (including queued input) to exceptions.
  async function read(key: string) {
    try {
      const raw = await host(() => store.read(key))
      if (raw === null || typeof raw === 'string') return raw
    } catch { /* Report only the stable error code. */ }
    throw new AppError('RUNTIME_FAILED')
  }

  async function swap(key: string, expected: string | null, next: string) {
    try {
      const changed = await host(() => store.compareAndSwap(key, expected, next))
      if (typeof changed === 'boolean') return changed
    } catch { /* A lost CAS reply must not authorize a second dispatch. */ }
    throw new AppError('RUNTIME_FAILED')
  }

  async function resolve(session: string, expected?: Principal) {
    try {
      const principal = await authenticate(session)
      if (!principal) denied()
      const who = identity(principal)
      if (who.tenant === tenant && (!expected || who.user === expected.user)) return who
    } catch {
      // Authentication failures are indistinguishable from revocation.
    }
    return denied()
  }

  // The gateway sees a private handle, never a caller-selected principal. Each gateway
  // session check also observes cancellation by another worker and any change of identity.
  const active = new Map<string, { controller: AbortController; verify(): Promise<Principal> }>()
  const app = createApp({ ...config, authenticate: key => active.get(key)?.verify() ?? null })
  // Workers authenticate with ephemeral claim handles. Owner reads instead use bind()'s
  // session guard and the same durable policy, without allocating a new model run or quota.
  const approvals = config.approvals && createToolApprovals({
    ...config.approvals, tools: config.tools?.flat() ?? [],
  })
  const context = createAppContext(config.context)
  const group = digest([tenant, name, version])

  async function bind(session: string, taskId: string) {
    if (!id.safeParse(taskId).success || typeof session !== 'string' || !session.trim()) invalid()
    const owner = await resolve(session)
    const scope = digest([tenant, name, owner.user, taskId])
    const key = 'app-task.v1.' + scope
    async function check() {
      if (authorizeOperation) {
        try {
          if (await authorizeOperation(owner, 'run') !== true) denied()
        } catch { denied() }
      }
      await resolve(session, owner)
    }
    await check()

    async function load() {
      const raw = await read(key)
      if (raw === null) denied()
      return { raw, row: decode(raw, scope, version) }
    }

    async function view(row: Row): Promise<AppTaskStatus> {
      await check()
      if ((row.status === 'queued' || row.status === 'running') && row.job) {
        const review = row.status === 'running' && row.job?.review
        return { taskId, status: row.status, attempt: row.job.attempt, ...(review && { recovery: 'review' as const }) }
      }
      if (row.status !== 'pending_approval') return { taskId, status: row.status }
      const { runId } = row
      // Keep the original link on disk so later reads always observe revocation. This
      // projection never executes the tool, delivers a second time or overwrites a receipt.
      if (!approvals) return { taskId, status: row.status, runId }
      let progress
      try {
        progress = await host(() => approvals.status(runId, owner, check))
      } catch (error) {
        throw new AppError(error instanceof AppError ? error.code : 'RUNTIME_FAILED')
      }
      const approvalStatus = progress.status
      const projected: AppTaskStatus = approvalStatus === 'pending_approval' ? { taskId, status: row.status, runId }
        : approvalStatus === 'running' ? { taskId, status: row.status, runId, approvalStatus }
        : { taskId, status: approvalStatus === 'completed' ? 'completed' : 'failed', approvalStatus }
      turnApprovals.set(projected, progress)
      return projected
    }

    return { key, scope, owner, check, load, view }
  }

  // A scheduled row carries its own routing and retry policy. Old rows have neither
  // and can only be claimed by the original manual resume path.
  async function dispatch(key: string, raw: string) {
    if (!policy || !/^app-task\.v1\.[a-f0-9]{64}$/.test(key)) return
    const scope = key.slice('app-task.v1.'.length)
    if (Buffer.byteLength(raw) > 70_000) throw new AppError('INVALID_INPUT')
    const row = decode(raw, scope, version)
    if ((row.status !== 'running' && row.status !== 'queued') || !row.job || row.job.group !== group) return
    const { user, taskId, due, attempt, maxAttempts } = row.job
    if (due > Date.now()) return
    if (scope !== digest([tenant, name, user, taskId]) || attempt > maxAttempts) denied()
    const owner = identity({ tenant, user })
    const ref: AppTaskRef = Object.freeze({ owner, taskId, deliveryId: scope,
      attempt: row.status === 'queued' ? attempt + 1 : attempt })
    const base = { scope, version, fingerprint: row.fingerprint }
    const failed = JSON.stringify({ ...base, status: 'failed' })
    const routing = { group, user, taskId, attempt: ref.attempt, maxAttempts }
    const canRetry = policy.replay && ref.attempt < Math.min(maxAttempts, policy.maxAttempts)
    const delay = Math.min(600_000, policy.backoffMs * 2 ** Math.max(0, ref.attempt - 1))
    const requeue = (input: AppTaskRequest) => JSON.stringify({
      ...base, status: 'queued', request: input, job: { ...routing, due: Date.now() + delay },
    })
    const token = randomUUID()
    let knowledgeEvidence: KnowledgeEvidence | undefined = row.status === 'running' ? row.job?.knowledgeEvidence : undefined
    const review = () => JSON.stringify({
      ...base, status: 'running', job: {
        ...routing, token, review: true, due: Date.now() + Math.max(delay, policy.pollMs), knowledgeEvidence,
      },
    })
    // Resolve a fresh owner session. It is never included in a checkpoint or event.
    const authorize = async () => {
      const session = await policy.session(ref)
      const binding = await bind(session, taskId)
      if (binding.key !== key) denied()
      return { session, check: binding.check }
    }

    if (row.status === 'running') {
      if (row.job?.review && !policy.reconcile) return
      // Fence the old worker before reading a receipt. Reconciliation never calls the model.
      const claimed = JSON.stringify({ ...row, job: { ...row.job, token, due: Date.now() + policy.leaseMs } })
      if (!await swap(key, raw, claimed)) return
      let receipt
      try {
        const { check } = await host(authorize)
        if (row.job?.runId) {
          await swap(key, claimed, JSON.stringify({ ...base, status: 'pending_approval', runId: row.job.runId }))
          return
        }
        receipt = await bounded(policy.callbackTimeoutMs, () => policy.reconcile?.(ref))
        await host(check)
      } catch (error) {
        // Keep the fenced row intact. Neither a lost receipt nor a revoked session authorizes replay.
        policy.report(error instanceof AppError ? error.code : 'RUNTIME_FAILED', ref)
        return
      }
      let next = review()
      if (receipt != null) {
        if (receipt.status === 'completed')
          next = persisted({ ...base, status: 'completed', knowledgeEvidence })
        else if (receipt.status === 'failed') next = failed
        else if (receipt.status === 'pending_approval' && z.uuid().safeParse(receipt.runId).success)
          next = JSON.stringify({ ...base, status: receipt.status, runId: receipt.runId })
        else throw new AppError('INVALID_OUTPUT')
      } else if (!row.job?.review && !row.job?.delivering && row.job?.retry && policy.replay) {
        next = canRetry ? requeue(row.job.retry) : failed
      } else if (!row.job?.review) policy.report('RUNTIME_FAILED', ref)
      await swap(key, claimed, next)
      return
    }

    if (attempt >= maxAttempts || (attempt > 0 && (!policy.replay || ref.attempt > policy.maxAttempts))) {
      await swap(key, raw, failed)
      return
    }
    const running = (until: number) => JSON.stringify({
      ...base, status: 'running',
      job: { ...routing, token, due: until, ...(policy.replay && { retry: row.request }) },
    })
    const deadline = Date.now() + policy.leaseMs
    const initial = running(deadline)
    if (!await swap(key, raw, initial)) return
    const controller = new AbortController()
    const lease = taskLease(policy, controller, initial, deadline, running, (prev, next) => swap(key, prev, next))
    let delivering = false
    let approvalId: string | undefined
    let authorized = false
    try {
      const { session, check } = await host(authorize)
      authorized = true
      async function verify() {
        const latest = await read(key)
        const state = latest && decode(latest, scope, version)
        if (!lease.valid() || !state || state.status !== 'running' || state.job?.token !== token) {
          controller.abort()
          denied()
        }
        return resolve(session, owner)
      }
      active.set(token, { controller, verify })
      const { input, query, thread } = row.request
      const result = await bounded(runTimeout, () => app.run(token, input, { query, thread, signal: controller.signal }))
      approvalId = result.status === 'pending_approval' ? result.runId : undefined
      const evidence = runEvidence(result)
      const next = result.status === 'completed' ? persisted({ ...base, status: 'completed', knowledgeEvidence: evidence })
        : JSON.stringify({ ...base, status: result.status, runId: approvalId })
      // A late cancellation must not erase a delivery receipt or an approval handoff.
      if (!await lease.transition(until => persisted({
        ...base, status: 'running', job: {
          ...routing, token, due: until, delivering: true, runId: approvalId, knowledgeEvidence: evidence,
        },
      }))) return
      delivering = true
      knowledgeEvidence = evidence
      if (evidence) await host(() => verifyHistoryEvidence(historicalSource, owner,
        [{ evidence, queries: [query ?? input] }], controller.signal))
      await host(check)
      await host(verify)
      if (!lease.valid()) return
      const replayQuery = evidence && !historicalSource?.reload ? Object.freeze({ query: query ?? input }) : undefined
      await bounded(policy.callbackTimeoutMs, () => replayQuery
        ? policy.deliver(ref, result, controller.signal, replayQuery)
        : policy.deliver(ref, result, controller.signal))
      await lease.finish(next)
    } catch (e) {
      const code = e instanceof AppError ? e.code : 'RUNTIME_FAILED'
      if (lease.valid()) {
        const transient = code === 'MODEL_UNAVAILABLE' || code === 'TENANT_BUSY' || code === 'ABORTED'
        const next = approvalId
          ? JSON.stringify({ ...base, status: 'pending_approval', runId: approvalId })
          : delivering || (authorized && !policy.replay && configHasActions)
            ? review() : canRetry && transient ? requeue(row.request) : failed
        await lease.finish(next)
        policy.report(code, ref)
      }
    } finally {
      controller.abort()
      await lease.stop()
      active.delete(token)
    }
  }

  const pump = policy && taskPump(store, policy, group, dispatch)
  let closed = false
  async function projectedResult(session: string, taskId: string, signal: AbortSignal, query?: string) {
    signal.throwIfAborted()
    const { owner, scope, load, view, check } = await bind(session, taskId)
    const { row } = await load()
    const state = await view(row)
    if (state.status !== 'completed') throw new AppError('REVISION_CONFLICT')
    if (!readResult) throw new AppError('NOT_CONFIGURED')
    const evidence = row.status === 'completed' ? row.knowledgeEvidence : undefined
    if (historicalSource && row.status === 'completed' && !evidence) throw new AppError('INSUFFICIENT_EVIDENCE')
    signal.throwIfAborted()
    const ref = { owner, taskId, deliveryId: scope, ...(row.status === 'pending_approval' && { runId: row.runId }) }
    let result
    try {
      result = await host(async () => readResult(ref, signal))
    } catch (error) {
      throw new AppError(signal.aborted ? 'ABORTED' : error instanceof AppError ? error.code : 'RUNTIME_FAILED')
    }
    if (!result) denied()
    const answer = text.safeParse(result.text)
    if (!answer.success) throw new AppError('INVALID_OUTPUT')
    if (row.status === 'pending_approval') {
      if ((await view(row)).status !== 'completed') denied()
    } else {
      if (evidence) await host(() => verifyHistoryEvidence(historicalSource, owner,
        [{ evidence, queries: [query, result.query] }], signal))
      await check()
    }
    signal.throwIfAborted()
    return { ...state, result: { text: answer.data } }
  }

  const api = {
    async result(session: string, taskId: string, signal = new AbortController().signal) {
      return (await projectedResult(session, taskId, signal)).result
    },

    /** Stop taking work and wait for current dispatches to settle. */
    async close() {
      closed = true
      await pump?.close()
    },

    async start(session: string, taskId: string, input: AppTaskRequest): Promise<AppTaskStatus> {
      if (closed) throw new AppError('ABORTED')
      const parsed = request.safeParse(input)
      if (!parsed.success || Boolean(parsed.data.thread) !== Boolean(memory) ||
          (parsed.data.query !== undefined && !knowledge)) invalid()
      const item = parsed.data
      context.check(item.input, item.query ?? (knowledge ? item.input : undefined))
      const { key, scope, owner, check, load, view } = await bind(session, taskId)
      const row: Row = { scope, version, fingerprint: fingerprint(scope, item), status: 'queued', request: item }
      if (policy) {
        if (!text.safeParse(owner.user).success) invalid()
        row.job = { group, user: owner.user, taskId, attempt: 0, maxAttempts: policy.maxAttempts, due: Date.now() }
        // Reserve space for the lease ID and delivery metadata.
        if (Buffer.byteLength(JSON.stringify(row)) > 69_800) invalid()
      }
      if (await read(key) === null) {
        await submissionQuota?.consume(owner)
        await check()
        if (await swap(key, null, JSON.stringify(row)) === true) {
          pump?.wake()
          return view(row)
        }
      }
      const current = await load()
      if (current.row.fingerprint !== row.fingerprint) throw new AppError('REVISION_CONFLICT')
      return view(current.row)
    },

    async status(session: string, taskId: string) {
      const { load, view } = await bind(session, taskId)
      return view((await load()).row)
    },

    async cancel(session: string, taskId: string): Promise<AppTaskStatus> {
      const { key, load, view, check } = await bind(session, taskId)
      // Renewals and transitions may race cancellation. Never overwrite a terminal receipt.
      for (let i = 0; i < 8; i++) {
        const { row, raw } = await load()
        if (row.status !== 'queued' && row.status !== 'running') return view(row)
        if (row.status === 'running' && (row.job?.review || row.job?.delivering)) return view(row)
        const cancelled: Row = { scope: row.scope, version, fingerprint: row.fingerprint, status: 'cancelled' }
        await check()
        if (await swap(key, raw, JSON.stringify(cancelled)) === true) {
          if (row.status === 'running' && row.job) active.get(row.job.token)?.controller.abort()
          else active.get(key)?.controller.abort()
          return view(cancelled)
        }
      }
      return view((await load()).row)
    },

    async resume(session: string, taskId: string): Promise<AppTaskResult> {
      const { key, scope, owner, load, view, check } = await bind(session, taskId)
      const { row, raw } = await load()
      if (row.status !== 'queued' || row.job) return view(row)
      const base = { scope, version, fingerprint: row.fingerprint }
      const running = JSON.stringify({ ...base, status: 'running' })
      await check()
      if (await swap(key, raw, running) !== true) return view((await load()).row)

      const controller = new AbortController()
      active.set(key, {
        controller,
        async verify() {
          if (await read(key) !== running) {
            controller.abort()
            denied()
          }
          return resolve(session, owner)
        },
      })
      const { input, thread, query } = row.request
      let result: AppOutcome
      let terminal: Row
      let encoded: string
      try {
        result = await app.run(key, input, { thread, query, signal: controller.signal })
        const evidence = runEvidence(result)
        terminal = result.status === 'pending_approval'
          ? { ...base, status: result.status, runId: result.runId }
          : { ...base, status: 'completed', knowledgeEvidence: evidence }
        encoded = persisted(terminal)
      } catch (error) {
        const failed: Row = { ...base, status: 'failed' }
        if (await swap(key, running, JSON.stringify(failed)) !== true)
          return view((await load()).row)
        throw new AppError(error instanceof AppError ? error.code : 'RUNTIME_FAILED')
      } finally {
        active.delete(key)
      }
      if (await swap(key, running, encoded) !== true)
        return view((await load()).row)
      return { ...await view(terminal), result }
    },
  }

  const handler = taskHttpHandler(async (session, body, signal) => {
    const parsed = taskAction.safeParse(body)
    if (!parsed.success) invalid()
    const { taskId, action } = parsed.data
    if (parsed.data.action === 'start') return api.start(session, taskId, parsed.data.request)
    if (action === 'status') return api.status(session, taskId)
    if (action === 'cancel') return api.cancel(session, taskId)
    return projectedResult(session, taskId, signal)
  })

  const service = { ...api, handler }
  turnResultReaders.set(service, async (session, taskId, signal, query) =>
    (await projectedResult(session, taskId, signal, query)).result)
  approvalLinks.set(service, async (owner, taskId) => {
    if (owner.tenant !== tenant) denied()
    const scope = digest([tenant, name, owner.user, taskId])
    const value = await read('app-task.v1.' + scope)
    const row = value && decode(value, scope, version)
    return row && row.status === 'pending_approval' ? row.runId : undefined
  })
  return service
}
