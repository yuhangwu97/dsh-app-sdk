import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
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
}

export type ApprovalStatus = ToolApprovalResult | { runId: string; status: 'pending_approval' }

const identifier = z.string().max(256).regex(/\S/)
const envelope = z.strictObject({ user: identifier, tool: identifier, row: z.string() })
const reviewSpec = z.strictObject({
  decision: z.enum(['approve', 'reject', 'reconcile']),
  signal: z.instanceof(AbortSignal).optional(),
})
type Guard = () => Promise<void>

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'tool approval')
}

/** Bind one host application's tools. Never take an owner or a replacement payload from a reviewer. */
export function createToolApprovals({
  name, version, store, tools, router,
}: ToolApprovalOptions & { tools: readonly BusinessTool[] }) {
  if (!identifier.safeParse(name).success || !identifier.safeParse(version).success ||
      typeof store?.read !== 'function' || typeof store.compareAndSwap !== 'function' ||
      !Array.isArray(tools) || new Set(tools.map(t => t.name)).size !== tools.length) invalid()

  const inventory = tools.map(tool => ({ ...tool }))
  const policies = new Map<string, NonNullable<ReturnType<typeof approvalPolicy>>>()
  for (const tool of inventory) {
    const policy = approvalPolicy(tool)
    if (policy) {
      if (policy.name !== tool.name) invalid()
      policies.set(tool.name, policy)
    } else if (tool.requiresApproval) invalid()
  }

  function key(tenant: string, runId: string) {
    if (store.tenant !== undefined && store.tenant !== tenant) throw new AppError('DENIED')
    return 'tool-approval.v1.' + createHash('sha256')
      .update(JSON.stringify([tenant, name, runId])).digest('hex')
  }

  function workflow(
    owner: Principal, tool: string, runId: string, checkAccess: Guard, reviewer?: Principal,
  ) {
    const policy = policies.get(tool)
    if (!policy) throw new AppError('DENIED')
    const slot = key(owner.tenant, runId)
    // Store the routing information and durable claim in a single atomic record. The durable
    // layer independently verifies its owner, name, version, run ID and plan on every load.
    const wrap = (row: string) => JSON.stringify({ user: owner.user, tool, row })
    const bound: CheckpointStore = {
      tenant: owner.tenant,
      async read() {
        const raw = await store.read(slot)
        if (raw === null) return null
        const { row } = unpack(raw)
        if (wrap(row) !== raw) throw new AppError('DENIED')
        return row
      },
      compareAndSwap(_key, expected, next) {
        return store.compareAndSwap(slot, expected === null ? null : wrap(expected), wrap(next))
      },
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
    }).step('dispatch', policy.execute, {
      reconcileOnError: true,
      readReceipt: policy.readReceipt,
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
    let finalized = false
    const scoped = inventory.map((tool): BusinessTool => {
      const policy = policies.get(tool.name)
      if (router?.plan && tool.name === 'replenishStock') {
        const plan = router.plan
        return { ...tool, async invoke(args, context) {
          if (requiredTools.some(name => name !== tool.name && !completed.has(name)))
            throw new AppError('MISSING_RECEIPT')
          const result = await plan(args, context)
          if (typeof result === 'string') {
            completed.add(tool.name)
            return result
          }
          draft ??= result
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
          // Interrupt the model turn before a receipt, text or any further tool can be produced.
          // Only the outer host scope may persist this draft after rechecking session access.
          draft ??= { owner, input, tool: tool.name }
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
        const policy = policies.get(tool)!
        await checkAccess()
        await policy.check(owner, input)
        const message = policy.message(input)
        if (typeof message !== 'string' || !message.trim() || message.length > 2048) invalid()
        const runId = randomUUID()
        await workflow(owner, tool, runId, checkAccess).start(runId, input, owner)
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
    const { tool, user } = unpack(await store.read(key(owner.tenant, runId)))
    if (user !== owner.user) throw new AppError('DENIED')
    const state = await workflow(owner, tool, runId, checkAccess).status(runId, owner)
    await checkAccess()
    return { runId, status: state.status === 'pending' ? 'pending_approval'
      : state.status === 'ready' ? 'running' : state.status }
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
    const { tool, user } = unpack(await store.read(key(reviewer.tenant, runId)))
    if (reviewer.user === user) throw new AppError('DENIED')
    const owner = identity({ tenant: reviewer.tenant, user })
    const flow = workflow(owner, tool, runId, checkAccess, reviewer)
    let state = await flow.status(runId, owner)
    if (state.status === 'pending') {
      if (decision === 'reconcile') return invalid()
      state = await flow.review(runId, owner, { reviewer, decision, step: 'review' }, signal)
    } else if (decision === 'reconcile') {
      if (state.status === 'running')
        state = await flow.reconcile(runId, owner, { step: state.step, attempt: state.attempt }, signal)
    } else if ((decision === 'reject') !== (state.status === 'rejected')) {
      return invalid()
    } else if (state.status === 'ready') {
      // Review was committed but the process stopped before taking the execution claim.
      state = await flow.resume(runId, owner, signal)
    }
    signal?.throwIfAborted()
    if (state.status === 'pending' || state.status === 'ready') return invalid()
    return { runId, status: state.status }
  }

  return { scope, resume, status }
}
