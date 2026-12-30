import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError, FailedReceipt } from '../contracts/errors.js'
import { identity, type Context, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import type { BusinessTool } from '../contracts/tool.js'
import type { PendingApproval } from '../contracts/client-events.js'
import { approvalPolicy } from '../runtime/tool.js'
import { durableWorkflow } from './durable.js'

export type { PendingApproval } from '../contracts/client-events.js'

export interface ApprovalDraft {
  owner: Principal; tool: string; input: unknown
  summary?: string; requestId?: string
}

/** Optional host integration. Approval scopes still interrupt a model turn before any write. */
export interface ApprovalRouter {
  receipt?(runId: string, who: Principal, check: Guard): Promise<string | undefined>
  handles(name: string): boolean
  /** Model-facing planning tool and its private, router-owned write operations. Required with `plan`. */
  planRoute?: { readonly trigger: string; readonly targets: readonly string[] }
  plan?(input: unknown, context: Context): Promise<ApprovalDraft | string>
  submit(draft: ApprovalDraft, check: Guard): Promise<PendingApproval>
  status(runId: string, owner: Principal, check: Guard): Promise<ApprovalStatus | undefined>
  resume(runId: string, actor: Principal, review: ToolReview, check: Guard): Promise<ToolApprovalResult | undefined>
}
export type ToolApprovalOptions = { name: string; version: string; store: CheckpointStore; router?: ApprovalRouter }
export type ToolReview = { decision: 'approve' | 'reject' | 'reconcile'; signal?: AbortSignal }
export type ToolApprovalResult = {
  runId: string
  status: 'completed' | 'running' | 'failed' | 'rejected'
  /** Approved but unclaimed. Only the original reviewer may resume it. */
  canResume?: boolean
}

export type ApprovalStatus = ToolApprovalResult | { runId: string; status: 'pending_approval' }

const identifier = z.string().max(256).regex(/\S/)
const envelope = z.strictObject({
  user: identifier,
  tool: identifier,
  row: z.string(),
  idempotencyKey: z.hash('sha256').optional(),
})
const bizRecord = z.strictObject({
  runId: identifier,
  status: z.enum(['running', 'completed', 'failed']),
})
const reviewSpec = z.strictObject({
  decision: z.enum(['approve', 'reject', 'reconcile']),
  signal: z.instanceof(AbortSignal).optional(),
})
type Guard = () => Promise<void>
type ReviewAttempt = { reviewer: Principal; conflict: AppError; revision?: string }

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'tool approval')
}

function bindPlan(router: ApprovalRouter | undefined, tools: readonly BusinessTool[]) {
  const route = router?.planRoute
  if (!router || (router.plan === undefined && route === undefined)) return
  if (typeof router.plan !== 'function') invalid()
  // The legacy implicit planner trigger was removed: a plan callback requires an explicit planRoute.
  if (route === undefined) invalid()
  const plan = router.plan.bind(router)

  const validName = (value: string) => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value)
  if (!route || !validName(route.trigger) || !Array.isArray(route.targets) || !route.targets.length ||
      !tools.some(tool => tool.name === route.trigger && !tool.requiresApproval && !approvalPolicy(tool))) invalid()
  const targets = new Set<string>(route.targets)
  if (targets.size !== route.targets.length || tools.some(tool => targets.has(tool.name))) invalid()
  for (const name of targets) if (!validName(name) || router.handles(name) !== true) invalid()
  return { trigger: route.trigger, targets, plan }
}

/** Bind one host application's tools. Never take an owner or a replacement payload from a reviewer. */
export function createToolApprovals({
  name, version, store, tools, router,
}: ToolApprovalOptions & { tools: readonly BusinessTool[] }) {
  if (!identifier.safeParse(name).success || !identifier.safeParse(version).success ||
      typeof store?.read !== 'function' || typeof store.compareAndSwap !== 'function' ||
      !Array.isArray(tools) || new Set(tools.map(t => t.name)).size !== tools.length) invalid()

  const inventory = tools.map(tool => ({ ...tool }))
  const planning = bindPlan(router, inventory)
  const policies = new Map<string, NonNullable<ReturnType<typeof approvalPolicy>>>()
  for (const tool of inventory) {
    const policy = approvalPolicy(tool)
    if (policy) {
      if (policy.name !== tool.name || typeof policy.required !== 'function') invalid()
      policies.set(tool.name, policy)
    } else if (tool.requiresApproval) invalid()
  }

  function key(tenant: string, runId: string) {
    if (store.tenant !== undefined && store.tenant !== tenant) throw new AppError('DENIED')
    return 'tool-approval.v1.' + createHash('sha256')
      .update(JSON.stringify([tenant, name, runId])).digest('hex')
  }

  function bizKey(tenant: string, idempotencyKey: string) {
    if (store.tenant !== undefined && store.tenant !== tenant) throw new AppError('DENIED')
    return 'tool-approval-biz.v1.' + idempotencyKey
  }

  async function readBiz(slot: string) {
    const raw = await store.read(slot)
    if (raw === null) return null
    try {
      if (Buffer.byteLength(raw) <= 1024) {
        return { raw, row: bizRecord.parse(JSON.parse(raw)) }
      }
    } catch {
      // Never return parser details or stored identifiers to the caller.
    }
    throw new AppError('DENIED')
  }

  function workflow(
    owner: Principal,
    tool: string,
    runId: string,
    checkAccess: Guard,
    attempt?: ReviewAttempt,
    idempotencyKey?: string,
  ) {
    const reviewer = attempt?.reviewer
    const policy = policies.get(tool)
    if (!policy) throw new AppError('DENIED')
    const slot = key(owner.tenant, runId)
    // Store the routing information and durable claim in a single atomic record. The durable
    // layer independently verifies its owner, name, version, run ID and plan on every load.
    const wrap = (row: string) => JSON.stringify({
      user: owner.user,
      tool,
      ...(idempotencyKey !== undefined && { idempotencyKey }),
      row,
    })
    const bound: CheckpointStore = {
      tenant: owner.tenant,
      async read() {
        const raw = await store.read(slot)
        if (raw === null) return null
        const { row } = unpack(raw)
        if (wrap(row) !== raw) throw new AppError('DENIED')
        // status() and the selected command load independently. A concurrent decision
        // or settlement between those reads makes the selected command stale.
        if (attempt) {
          if (attempt.revision !== undefined && attempt.revision !== row) throw attempt.conflict
          attempt.revision = row
        }
        return row
      },
      async compareAndSwap(_key, expected, next) {
        const saved = await store.compareAndSwap(slot, expected === null ? null : wrap(expected), wrap(next))
        if (attempt) {
          if (saved === false) throw attempt.conflict
          attempt.revision = next
        }
        return saved
      },
    }
    type DispatchContext = Parameters<typeof policy.execute>[1]
    const bizSlot = idempotencyKey !== undefined ? bizKey(owner.tenant, idempotencyKey) : undefined
    const executeStep = !bizSlot
      ? policy.execute
      : async (input: unknown, ctx: DispatchContext): Promise<true> => {
          async function runExecute(claimedRaw: string): Promise<true> {
            try {
              await policy!.execute(input, ctx)
            } catch (error) {
              if (FailedReceipt.matches(error, ctx)) {
                await store
                  .compareAndSwap(bizSlot!, claimedRaw, JSON.stringify({ runId, status: 'failed' }))
                  .catch(() => false)
              }
              throw error
            }
            const completedRaw = JSON.stringify({ runId, status: 'completed' })
            if (!(await store.compareAndSwap(bizSlot!, claimedRaw, completedRaw))) {
              const current = await readBiz(bizSlot!)
              if (current?.row.status !== 'completed') throw new AppError('RUNTIME_FAILED')
            }
            return true
          }

          await ctx.checkAccess()
          const existing = await readBiz(bizSlot)
          if (existing) {
            if (existing.row.status === 'completed') return true
            if (existing.row.status === 'running' && existing.row.runId !== runId) {
              const receipt = await policy!.readReceipt(ctx)
              await ctx.checkAccess()
              if (receipt?.status === 'completed') {
                const completedRaw = JSON.stringify({ runId: existing.row.runId, status: 'completed' })
                if (!(await store.compareAndSwap(bizSlot, existing.raw, completedRaw))) {
                  const current = await readBiz(bizSlot)
                  if (current?.row.status !== 'completed') throw new AppError('RUNTIME_FAILED')
                }
                return true
              }
              if (receipt?.status !== 'failed') throw new AppError('RUNTIME_FAILED')
            }
            if (existing.row.status === 'running' && existing.row.runId === runId) {
              return runExecute(existing.raw)
            }
            const claimedRaw = JSON.stringify({ runId, status: 'running' })
            if (!(await store.compareAndSwap(bizSlot, existing.raw, claimedRaw)))
              throw new AppError('RUNTIME_FAILED')
            return runExecute(claimedRaw)
          }
          const claimedRaw = JSON.stringify({ runId, status: 'running' })
          if (!(await store.compareAndSwap(bizSlot, null, claimedRaw)))
            throw new AppError('RUNTIME_FAILED')
          return runExecute(claimedRaw)
        }
    const readStepReceipt = !bizSlot
      ? policy.readReceipt
      : async (ctx: DispatchContext) => {
          const receipt = await policy!.readReceipt(ctx)
          if (receipt?.status === 'completed') {
            const existing = await readBiz(bizSlot)
            if (!existing || existing.row.status !== 'completed') {
              await store
                .compareAndSwap(
                  bizSlot,
                  existing ? existing.raw : null,
                  JSON.stringify({ runId: existing?.row.runId ?? runId, status: 'completed' }),
                )
                .catch(() => false)
            }
            return receipt
          }
          if (receipt?.status === 'failed') {
            const existing = await readBiz(bizSlot)
            if (existing && existing.row.status === 'running' && existing.row.runId === runId) {
              await store
                .compareAndSwap(
                  bizSlot,
                  existing.raw,
                  JSON.stringify({ runId, status: 'failed' }),
                )
                .catch(() => false)
            }
            return receipt
          }
          const existing = await readBiz(bizSlot)
          if (existing?.row.status === 'completed') {
            await ctx.checkAccess()
            return { status: 'completed' as const, output: true as const }
          }
          return null
        }

    return durableWorkflow<unknown>({
      name: createHash('sha256').update(JSON.stringify(['tool', name, tool])).digest('hex'),
      version, store: bound,
      authorizePending: async input => {
        await policy.check(owner, input)
        return true
      },
      authorize: async () => {
        await checkAccess()
        return true
      },
    }).approval('review', async (input, review) => {
      // Owner status reads verify the original signed-in reviewer from the checkpoint.
      // Decisions and reconciliation additionally require that reviewer's current session.
      const original = review.reviewer
      if (original.tenant !== owner.tenant || original.user === owner.user ||
          (reviewer && (reviewer.tenant !== original.tenant || reviewer.user !== original.user))) return false
      await policy.check(owner, input)
      return policy.reviewer(original, input, { owner, runId, decision: review.decision })
    }).step('dispatch', executeStep, {
      reconcileOnError: true,
      readReceipt: readStepReceipt,
      ...(idempotencyKey !== undefined && { idempotencyKey }),
    })
  }

  function unpack(raw: string | null) {
    try {
      if (raw !== null && Buffer.byteLength(raw) <= 3_000_000)
        return envelope.parse(JSON.parse(raw))
    } catch {
      // Never return parser details, user IDs or stored arguments to the caller.
    }
    throw new AppError('DENIED')
  }

  function scope(requiredTools: readonly string[] = []) {
    const completed = new Set<string>()
    let draft: ApprovalDraft | undefined
    let draftKey: string | undefined
    let finalized = false
    const scoped = inventory.map((tool): BusinessTool => {
      const policy = policies.get(tool.name)
      if (planning && tool.name === planning.trigger) {
        return { ...tool, async invoke(args, context) {
          context.signal.throwIfAborted()
          const owner = identity(context.principal)
          if (requiredTools.some(name => name !== tool.name && !completed.has(name)))
            throw new AppError('MISSING_RECEIPT')
          const result = await planning.plan(args, context)
          context.signal.throwIfAborted()
          if (typeof result === 'string') {
            completed.add(tool.name)
            return result
          }
          const proposed = structuredClone(result)
          if (!proposed || proposed.owner?.tenant !== owner.tenant || proposed.owner.user !== owner.user ||
              (planning.targets && !planning.targets.has(proposed.tool))) throw new AppError('DENIED')
          draft ??= { ...proposed, owner }
          throw new AppError('TOOL_FAILED')
        } }
      }
      if (!policy) {
        if (!requiredTools.includes(tool.name)) return tool
        return {
          ...tool,
          async invoke(args, context) {
            const result = await tool.invoke(args, context)
            completed.add(tool.name)
            return result
          },
        }
      }
      return {
        ...tool,
        async invoke(args, context) {
          context.signal.throwIfAborted()
          const owner = identity(context.principal)
          // A paused turn must not bypass the application's prerequisite tool receipts.
          if (requiredTools.some(name => name !== tool.name && !completed.has(name)))
            throw new AppError('MISSING_RECEIPT')
          const input = policy.prepare ? await policy.prepare(owner, structuredClone(args)) : structuredClone(args)
          await policy.check(owner, input)
          await context.checkAccess?.()
          context.signal.throwIfAborted()
          // Evaluate the approval predicate on the prepared snapshot before any draft exists.
          // A suspended gate never re-evaluates it: recovery always executes the approved snapshot.
          const needsApproval = await policy.required(input)
          context.signal.throwIfAborted()
          if (!needsApproval) {
            // Conditional approval: below the predicate threshold the write executes directly,
            // without a durable record or suspension, using a deterministic idempotency key.
            if (!policy.executeDirect) throw new AppError('NOT_CONFIGURED', 'approval')
            const { runId, idempotencyKey } = await policy.directKeys(owner, name, tool.name, input)
            const execution = {
              ...context,
              principal: owner,
              runId,
              idempotencyKey,
              checkAccess: async () => { await context.checkAccess?.() },
            }
            const output = await policy.executeDirect(input, execution)
            context.signal.throwIfAborted()
            completed.add(tool.name)
            return output
          }
          // Interrupt the model turn before a receipt, text or any further tool can be produced.
          // Only the outer host scope may persist this draft after rechecking session access.
          const resolvedKey = policy.businessKey
            ? await policy.businessKey(owner, name, tool.name, input)
            : undefined
          context.signal.throwIfAborted()
          if (!draft) {
            draft = { owner, input, tool: tool.name }
            draftKey = resolvedKey
          }
          throw new AppError('TOOL_FAILED')
        },
      }
    })
    return {
      tools: scoped,
      pending: () => draft !== undefined,
      async finalize(checkAccess: Guard): Promise<PendingApproval> {
        if (!draft || finalized) return invalid()
        finalized = true
        if (router?.handles(draft.tool)) return router.submit(draft, checkAccess)
        const { owner, input, tool } = draft
        const policy = policies.get(tool)
        if (!policy) throw new AppError('DENIED')
        await checkAccess()
        await policy.check(owner, input)
        const message = policy.message(input)
        if (typeof message !== 'string' || !message.trim() || message.length > 2048) invalid()
        const runId = randomUUID()
        await workflow(owner, tool, runId, checkAccess, undefined, draftKey).start(runId, input, owner)
        return { status: 'pending_approval', runId, approval: { tool, message } }
      },
    }
  }

  /** Read only the owner's progress. Never resume a ready claim or reconcile a running one. */
  async function status(runId: string, who: Principal, checkAccess: Guard): Promise<ApprovalStatus> {
    if (!z.uuid().safeParse(runId).success) invalid()
    const owner = identity(who)
    await checkAccess()
    const routed = await router?.status(runId, owner, checkAccess)
    if (routed) return routed
    const { tool, user, idempotencyKey } = unpack(await store.read(key(owner.tenant, runId)))
    if (user !== owner.user) throw new AppError('DENIED')
    const state = await workflow(owner, tool, runId, checkAccess, undefined, idempotencyKey).status(runId, owner)
    await checkAccess()
    if (state.status === 'ready') return { runId, status: 'running', canResume: true }
    return { runId, status: state.status === 'pending' ? 'pending_approval' : state.status }
  }

  async function resume(
    runId: string, who: Principal, review: ToolReview, checkAccess: Guard,
  ): Promise<ToolApprovalResult> {
    if (!z.uuid().safeParse(runId).success || !reviewSpec.safeParse(review).success) invalid()
    const { decision, signal } = review
    const reviewer = identity(who)
    signal?.throwIfAborted()
    await checkAccess()
    const routed = await router?.resume(runId, reviewer, review, checkAccess)
    if (routed) return routed
    const { tool, user, idempotencyKey } = unpack(await store.read(key(reviewer.tenant, runId)))
    if (reviewer.user === user) throw new AppError('DENIED')
    const owner = identity({ tenant: reviewer.tenant, user })
    const attempt: ReviewAttempt = { reviewer, conflict: new AppError('REVISION_CONFLICT') }
    const flow = workflow(owner, tool, runId, checkAccess, attempt, idempotencyKey)
    let state = await flow.status(runId, owner)
    let stale = false
    try {
      if (state.status === 'pending') {
        if (decision === 'reconcile') return invalid()
        state = await flow.review(runId, owner, { reviewer, decision, step: 'review' }, signal)
      } else if (state.status === 'ready' && decision !== 'reject') {
        // Only a committed, unclaimed approval can start a dispatch.
        state = await flow.resume(runId, owner, signal)
      } else if (state.status === 'running' && decision === 'reconcile') {
        state = await flow.reconcile(runId, owner, { step: state.step, attempt: state.attempt }, signal)
      }
    } catch (error) {
      // Only this invocation's own stale read or lost CAS permits recovery. Never
      // retry the command or reinterpret storage, authorization or receipt errors.
      if (error !== attempt.conflict) throw error
      stale = true
    }
    // A concurrent host can also settle while dispatch or lookup returns no receipt.
    if (stale || state.status === 'running') {
      signal?.throwIfAborted()
      const previous = attempt.revision
      attempt.revision = undefined
      state = await flow.status(runId, owner)
      if (stale && previous === attempt.revision) throw attempt.conflict
    }
    signal?.throwIfAborted()
    if (state.status === 'pending' ||
        (decision !== 'reconcile' && (decision === 'reject') !== (state.status === 'rejected'))) return invalid()
    if (state.status === 'ready') return { runId, status: 'running', canResume: true }
    return { runId, status: state.status }
  }

  return { scope, resume, status }
}
