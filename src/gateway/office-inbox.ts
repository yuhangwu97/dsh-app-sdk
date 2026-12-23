import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { idInput } from '../connectors/base.js'
import { AppError } from '../contracts/errors.js'
import type { InboxDecision, InboxEvent, InboxFilter, InboxItem, InboxPage } from '../contracts/inbox.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import type { EnterpriseIdentity } from '../governance/office-identity.js'
import { durableWorkflow, type DurableProgress } from '../orchestration/durable.js'
import type { ApprovalDraft, ApprovalRouter, ToolApprovalOptions } from '../orchestration/tool-approval.js'
import { approvalPolicy } from '../runtime/tool.js'
import type { ComposedConfig } from './composed.js'
import { inboxHttpHandler } from './http.js'
import type { stockPlanner, StockRequest, StockNotice } from './replenishment.js'

const name = z.string().max(256).regex(/\S/)
const roles = z.array(name).min(1).max(16)
const rule = z.strictObject({ reviewers: roles, upToCents: z.int().nonnegative().optional() })
const routes = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/), z.union([roles, z.array(rule).min(1).max(16)]))
const options = z.strictObject({
  routes, remindAfterMs: z.int().positive().optional(),
  receiptAttempts: z.int().min(0).max(5).optional(),
})
export type InboxOptions = z.input<typeof options>
type Guard = () => Promise<void>
type Actor = { who: Principal; check: Guard; signal: AbortSignal }
type Planner = ReturnType<typeof stockPlanner>

function invalid(): never { throw new AppError('INVALID_INPUT', 'inbox') }
function denied(): never { throw new AppError('DENIED') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }
function hash(...values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}
function requestKey(...values: unknown[]) {
  const h = hash(...values)
  return [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16), 'a' + h.slice(17, 20), h.slice(20, 32)].join('-')
}
/** Canonical JSON with recursively sorted keys for deterministic auto approval ids. */
function stable(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  const record = value as Record<string, unknown>
  return '{' + Object.keys(record).sort()
    .map(key => JSON.stringify(key) + ':' + stable(record[key])).join(',') + '}'
}

/** First matching amount band wins. An uncovered amount cannot silently skip review. */
export function defineApproval(config: InboxOptions): InboxOptions {
  const parsed = options.safeParse(config)
  if (!parsed.success || !Object.keys(parsed.data.routes).length) invalid()
  for (const route of Object.values(parsed.data.routes)) {
    let cap = -1
    for (const band of route) if (typeof band !== 'string') {
      if ((band.upToCents ?? Infinity) <= cap) invalid()
      cap = band.upToCents ?? Infinity
    }
  }
  return parsed.data
}

const revisionInput = z.string().max(128).regex(/\S/).optional()
const reviewBody = z.strictObject({
  decision: z.enum(['approve','reject','reconcile']), comment: z.string().max(2048).regex(/\S/).optional(),
  expectedRevision: revisionInput,
})
const filterBody = z.strictObject({
  view: z.enum(['pending','mine','handled']).optional(), cursor: z.uuid().optional(), limit: z.int().min(1).max(100).optional(),
})
const event = z.strictObject({
  user: name, action: z.enum(['approve','reject','assign','withdraw','reconcile']), at: z.int().nonnegative(),
  comment: reviewBody.shape.comment, role: name.optional(), assignee: name.optional(),
})
const schema = z.strictObject({
  owner: z.strictObject({ tenant: name, user: name }), tool: name, input: z.record(name, z.union([z.string(),z.number()])),
  summary: z.string().max(1024).optional(), runId: z.uuid(), createdAt: z.int().nonnegative(),
  history: z.array(event).max(128), stages: roles, row: z.string(),
})
type Order = z.infer<typeof schema>
type Policy = NonNullable<ReturnType<typeof approvalPolicy>>

export function createOfficeInbox(config: ComposedConfig, approval: ToolApprovalOptions, directory: EnterpriseIdentity,
  settings: InboxOptions, tools: BusinessTool[], planner?: Planner) {
  const { routes, remindAfterMs = 86400000, receiptAttempts = 1 } = defineApproval(settings)
  const { tenant, authenticate, authorizeOperation } = config
  const { store, name: app, version } = approval
  if (!directory?.member || typeof store.scanApprovals !== 'function') invalid()
  const prefix = 'office.v1.' + hash(tenant, app) + '.'
  const policies = new Map<string, Policy>()
  for (const tool of tools) {
    if (!tool.requiresApproval) continue
    const policy = approvalPolicy(tool)
    if (!policy || !Object.hasOwn(routes, tool.name)) invalid()
    policies.set(tool.name, policy)
  }
  if (Object.keys(routes).some(k => !policies.has(k))) invalid()

  function stages(tool: string, input: Record<string, string | number>) {
    const route = routes[tool]
    if (!route) denied()
    if (typeof route[0] === 'string') return route as string[]
    const amount = input.amountCents ?? input.maxTotalCents
    for (const band of route as z.infer<typeof rule>[]) {
      if (band.upToCents === undefined || (typeof amount === 'number' && amount <= band.upToCents))
        return band.reviewers
    }
    return denied()
  }

  async function actor(session: string, signal = new AbortController().signal): Promise<Actor> {
    const resolve = async () => {
      signal.throwIfAborted()
      if (typeof session !== 'string' || !session.trim()) denied()
      const value = await Promise.resolve().then(() => authenticate(session)).catch(denied)
      if (!value || value.tenant !== tenant) denied()
      return identity(value)
    }
    const who = await resolve()
    async function check() {
      if (authorizeOperation && await authorizeOperation(who, 'run') !== true) denied()
      await directory.member(who)
      if ((await resolve()).user !== who.user) denied()
    }
    await check()
    return { who, check, signal }
  }

  function decode(raw: string, runId: string): Order {
    try {
      if (Buffer.byteLength(raw) <= 3_000_000) {
        const order = schema.parse(JSON.parse(raw))
        if (order.runId === runId && order.owner.tenant === tenant && policies.has(order.tool) &&
          isDeepStrictEqual(order.stages, stages(order.tool, order.input))) return order
      }
    } catch { /* Do not expose stored arguments or directory errors. */ }
    return denied()
  }

  // The routing data, audit history and durable claim share one CAS. A stale approval can
  // never update a different stage, even after reassignment, withdrawal or a process restart.
  function open(order: Order, raw: string | null, check: Guard, expectedRevision?: string) {
    const { owner, runId, tool, input, stages } = order
    const policy = policies.get(tool) ?? denied()
    const key = prefix + runId
    const message = [order.summary, policy.message(input)].filter(Boolean).join(' · ')
    if (message.length > 2048 || !message.trim()) invalid()
    const decisions = () => order.history.filter(e => e.action === 'approve' || e.action === 'reject')
    const assigned = () => order.history.at(-1)?.action === 'assign' ? order.history.at(-1)?.assignee : undefined
    const withdrawn = () => order.history.at(-1)?.action === 'withdraw'
    let pendingEvent: InboxEvent | undefined

    const revision = () => hash(raw)
    async function checkRevision() {
      if (expectedRevision === undefined) return
      await check()
      if (expectedRevision !== revision()) conflict()
    }
    async function permission() {
      await check()
      if (authorizeOperation && await authorizeOperation(owner, 'run') !== true) denied()
      await policy.check(owner, input)
      if (order.summary && (!planner || !(await directory.member(owner)).warehouses.includes(planner.warehouseId))) denied()
    }
    async function allowed(who: Principal, index: number, decision: 'approve' | 'reject') {
      if (who.tenant !== tenant || who.user === owner.user) return false
      if (authorizeOperation && await authorizeOperation(who, 'run') !== true) return false
      const m = await directory.member(who)
      if (m.employeeId === (await directory.member(owner)).employeeId) return false
      if (!m.roles.includes(stages[index])) return false
      for (const prior of decisions().slice(0, index)) {
        if (prior.user === who.user || (await directory.member({ tenant, user: prior.user })).employeeId === m.employeeId)
          return false
      }
      return await policy.reviewer(who, input, { owner, runId, decision }) === true
    }
    async function save(row: string, change?: InboxEvent) {
      await check()
      const next = { ...order, row, history: change ? [...order.history, change] : order.history }
      if (next.history.length > 128) invalid()
      const encoded = JSON.stringify(next)
      if (!await store.compareAndSwap(key, raw, encoded)) {
        if (expectedRevision !== undefined) conflict()
        return false
      }
      raw = encoded
      order = next
      return true
    }
    let flow = durableWorkflow<unknown>({
      name: hash('office', app, tool), version,
      store: {
        tenant, async read() { return order.row || null },
        async compareAndSwap(_, expected, next) {
          if (withdrawn() || expected !== (order.row || null)) return false
          const recorded = await save(next, pendingEvent)
          pendingEvent = undefined
          return recorded
        },
      },
      authorize: async () => { await permission(); return true },
    })
    stages.forEach((_, i) => {
      flow = flow.approval('stage' + i, async (snapshot, review) =>
        isDeepStrictEqual(snapshot, input) && allowed(review.reviewer, i, review.decision))
    })
    const execution = flow.step('dispatch', async (snapshot, ctx) => {
      if (!isDeepStrictEqual(snapshot, input)) denied()
      return policy.executeResult ? policy.executeResult(snapshot, ctx) : policy.execute(snapshot, ctx)
    }, {
      reconcileOnError: true, readReceipt: ctx => policy.receiptResult ? policy.receiptResult(ctx) : policy.readReceipt(ctx),
    })
    const status = () => execution.status(runId, owner)
    const cursor = () => decisions().length
    const last = () => decisions().at(-1)?.user
    async function eligible(who: Principal, decision: 'approve' | 'reject' = 'approve') {
      return !withdrawn() && (!assigned() || assigned() === who.user) && allowed(who, cursor(), decision)
    }
    async function view(who: Principal, filter?: InboxFilter['view']): Promise<InboxItem> {
      const mine = owner.user === who.user
      const previous = decisions().some(e => e.user === who.user)
      if (filter === 'mine' && !mine || filter === 'handled' && !previous) denied()
      const state = await status()
      const pending = state.status === 'pending' && !withdrawn()
      const running = state.status === 'running' || state.status === 'ready'
      if (filter === 'pending' || (!mine && !previous)) {
        if (pending ? !await eligible(who) : !running || last() !== who.user) denied()
      }
      const item: InboxItem = {
        runId, owner: owner.user, tool, message, createdAt: order.createdAt, revision: revision(),
        status: withdrawn() ? 'withdrawn' : pending ? 'pending_approval' : running ? 'running'
          : state.status === 'pending' || state.status === 'ready' ? 'failed' : state.status,
        overdue: (pending || running) && Date.now() - (order.history.at(-1)?.at ?? order.createdAt) >= remindAfterMs,
        history: structuredClone(order.history),
      }
      if (state.status === 'ready') item.canResume = true
      if (pending) {
        item.stage = stages[cursor()]
        if (assigned()) item.assignee = assigned()
      }
      if (state.status === 'completed') {
        const output = await execution.result(runId, owner)
        if (output && typeof output === 'object' && 'reference' in output && typeof output.reference === 'string')
          item.reference = output.reference
      }
      await check()
      return item
    }
    async function reconcileAfterDispatch(progress: DurableProgress, who: Principal, signal: AbortSignal) {
      if (progress.status !== 'running') return
      const { step, attempt } = progress
      for (let i = 0; i < receiptAttempts; i++) {
        try {
          if (i) await wait(100 * 2 ** i, undefined, { signal })
          signal.throwIfAborted()
          pendingEvent = { user: who.user, action: 'reconcile', at: Date.now() }
          const result = await execution.reconcile(runId, owner, { step, attempt }, signal)
          if (result.status !== 'running') return
        } catch (error) {
          signal.throwIfAborted()
          if (!(error instanceof AppError && error.code === 'RUNTIME_FAILED')) throw error
          // A failed lookup leaves the claim in place for another receipt read.
        }
      }
    }
    async function review({ who, signal }: Actor, action: Omit<InboxDecision, 'expectedRevision'>,
      source: 'inbox' | 'approval' = 'inbox') {
      const { decision, comment } = action
      const state = await status()
      if (withdrawn() || who.user === owner.user) denied()
      const audit: InboxEvent = { user: who.user, action: decision, at: Date.now(), ...(comment && { comment }) }
      if (state.status === 'pending') {
        if (decision === 'reconcile' || !await eligible(who, decision)) denied()
        await checkRevision()
        if (decision === 'approve' && cursor() === stages.length - 1 && order.summary)
          await planner!.recheck(order, { principal: owner, signal, checkAccess: permission })
        pendingEvent = { ...audit, role: stages[cursor()] }
        const next = await execution.review(runId, owner, { reviewer: who, decision, step: state.step }, signal)
        await reconcileAfterDispatch(next, who, signal)
      } else {
        if (last() !== who.user) denied()
        await checkRevision()
        if (state.status === 'running' && decision === 'reconcile') {
          pendingEvent = audit
          await execution.reconcile(runId, owner, { step: state.step, attempt: state.attempt }, signal)
        } else if (state.status === 'ready' &&
          (decision === 'approve' || (source === 'approval' && decision === 'reconcile'))) {
          // Only the approval router recovers an unclaimed decision via reconcile.
          // Direct inbox actions still require an explicit approve before first dispatch.
          if (order.summary) await planner!.recheck(order, { principal: owner, signal, checkAccess: permission })
          const next = await execution.resume(runId, owner, signal)
          await reconcileAfterDispatch(next, who, signal)
        } else if (state.status === 'running' || state.status === 'ready' ||
          (decision !== 'reconcile' && (decision === 'reject') !== (state.status === 'rejected'))) conflict()
      }
      return view(who)
    }
    return {
      owner, tool, summary: order.summary, view, review, input, revision,
      async start() { await permission(); await execution.start(runId, input, owner) },
      async update(who: Principal, assignee?: string) {
        if (withdrawn() || (await status()).status !== 'pending') conflict()
        if (assignee) {
          // Reserve audit slots for the remaining decisions, withdrawal and receipt.
          if (order.history.length >= 108) conflict()
          if (who.user === assignee || !await eligible(who) || !await allowed({ tenant,user: assignee }, cursor(),'approve')) denied()
        } else if (who.user !== owner.user) denied()
        await checkRevision()
        const event: InboxEvent = { user: who.user, at: Date.now(), role: stages[cursor()],
          ...(assignee ? { action: 'assign', assignee } : { action: 'withdraw' }) }
        if (!await save(order.row, event)) conflict()
        return event
      },
    }
  }

  async function load(id: string, check: Guard, expectedRevision?: string) {
    if (!z.uuid().safeParse(id).success) invalid()
    await check()
    const raw = await store.read(prefix + id)
    return raw === null ? null : open(decode(raw, id), raw, check, expectedRevision)
  }

  async function submit(draft: ApprovalDraft, check: Guard, id = randomUUID() as string) {
    const { owner, input, tool, summary } = draft
    if (owner.tenant !== tenant) denied()
    const result = schema.safeParse({
      owner, input, tool, ...(summary && { summary }), runId: id, createdAt: Date.now(),
      stages: stages(tool, input as Order['input']), history: [], row: '',
    })
    if (!result.success) invalid()
    const record = open(result.data, null, check)
    try {
      await record.start()
      return await record.view(owner)
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'INVALID_INPUT')) throw error
      const prior = await load(id, check)
      if (!prior || prior.owner.user !== owner.user || prior.owner.tenant !== owner.tenant) throw error
      // Only an exact retry of the same request may reuse the existing order. A different
      // tool, summary or input under the same id is a conflict, never a prior-order return.
      if (prior.tool !== result.data.tool || prior.summary !== result.data.summary ||
          !isDeepStrictEqual(prior.input, result.data.input)) conflict()
      return prior.view(owner)
    }
  }

  const router: ApprovalRouter = {
    handles: name => policies.has(name),
    async receipt(id, who, check) {
      const item = await (await load(id, check))?.view(who, 'mine')
      return item?.reference ? item.message + ' · 业务回执 ' + item.reference : undefined
    },
    ...(planner && { planRoute: planner.route, plan: async (args, ctx) => {
      const result = await planner.plan(args, ctx)
      return 'tool' in result ? result : JSON.stringify(result)
    } }),
    async submit(draft, check) {
      if (planner && !draft.summary && planner.route.targets.includes(draft.tool)) denied()
      // Auto ids cover the summary, tool and canonical input, so two different requests that
      // share a summary/SKU can never share (and cross-return) one approval order.
      const id = draft.summary
        ? requestKey(prefix, draft.owner.user, 'auto', draft.summary, draft.tool, stable(draft.input))
        : undefined
      const item = await submit(draft, check, id)
      if (item.status !== 'pending_approval') conflict()
      return { runId: item.runId, status: 'pending_approval', approval: { tool: item.tool, message: item.message } }
    },
    async status(id, who, check) {
      const current = await load(id, check)
      if (!current) return
      const { status, canResume } = await current.view(who, 'mine')
      if (status === 'running' && canResume) return { runId: id, status, canResume }
      return { runId: id, status: status === 'withdrawn' ? 'rejected' : status }
    },
    async resume(id, who, review, check) {
      const current = await load(id, check)
      if (!current) return
      const { status } = await current.review({ who, check, signal: review.signal ?? new AbortController().signal },
        review, 'approval')
      return { runId: id, status: status === 'pending_approval' ? 'running' : status === 'withdrawn' ? 'rejected' : status }
    },
  }

  async function list(session: string, filter: InboxFilter = {}, signal?: AbortSignal): Promise<InboxPage> {
    const { who, check } = await actor(session, signal)
    const parsed = filterBody.safeParse(filter)
    if (!parsed.success) invalid()
    const { view = 'pending', cursor = '', limit = 20 } = parsed.data
    const keys = await store.scanApprovals!(prefix, prefix + cursor, limit + 1)
    const items: InboxItem[] = []
    for (const key of keys.slice(0, limit)) {
      if (!key.startsWith(prefix)) denied()
      try {
        const current = await load(key.slice(prefix.length), check)
        if (current) items.push(await current.view(who, view))
      } catch (e) {
        if (!(e instanceof AppError && e.code === 'DENIED')) throw e
      }
    }
    await check()
    return { items, ...(keys.length > limit && { cursor: keys[limit - 1].slice(prefix.length) }) }
  }

  async function get(session: string, id: string, signal?: AbortSignal) {
    const { who, check } = await actor(session, signal)
    return (await load(id, check) ?? denied()).view(who)
  }
  async function review(session: string, id: string, action: InboxDecision, signal?: AbortSignal) {
    const parsed = reviewBody.safeParse(action)
    if (!parsed.success) invalid()
    const { expectedRevision, decision, comment } = parsed.data
    const current = await actor(session, signal)
    return (await load(id, current.check, expectedRevision) ?? denied()).review(current, { decision, comment })
  }
  async function change(session: string, id: string, target?: string, signal?: AbortSignal, expectedRevision?: string) {
    if (!revisionInput.safeParse(expectedRevision).success) invalid()
    const { who, check } = await actor(session, signal)
    const record = await load(id, check, expectedRevision) ?? denied()
    const before = await record.view(who)
    const event = await record.update(who, target)
    if (!target) return record.view(who)
    // A transfer revokes the original reviewer's access. Acknowledge only the change they made.
    return { ...before, revision: record.revision(), assignee: target, overdue: false, history: [...before.history, event] }
  }

  const actions = z.discriminatedUnion('op', [
    filterBody.extend({ op: z.literal('list') }),
    z.strictObject({ op: z.literal('get'), runId: z.uuid() }),
    z.strictObject({ op: z.literal('withdraw'), runId: z.uuid(), expectedRevision: revisionInput }),
    z.strictObject({ op: z.literal('assign'), runId: z.uuid(), assignee: name, expectedRevision: revisionInput }),
    reviewBody.extend({ op: z.literal('review'), runId: z.uuid() }),
  ])
  const service = {
    list, get, review,
    withdraw: (session: string, id: string, signal?: AbortSignal, expectedRevision?: string) =>
      change(session, id, undefined, signal, expectedRevision),
    assign: (session: string, id: string, assignee: string, signal?: AbortSignal, expectedRevision?: string) =>
      change(session, id, name.safeParse(assignee).success ? assignee : invalid(), signal, expectedRevision),
    handler: inboxHttpHandler(async (session, body, signal) => {
      const parsed = actions.safeParse(body)
      if (!parsed.success) invalid()
      const { op, ...fields } = parsed.data
      if (parsed.data.op === 'list') return list(session, fields as InboxFilter, signal)
      const { runId } = parsed.data
      if (parsed.data.op === 'get') return get(session, runId, signal)
      const { expectedRevision } = parsed.data
      if (parsed.data.op === 'withdraw') return change(session, runId, undefined, signal, expectedRevision)
      if (parsed.data.op === 'assign') return change(session, runId, parsed.data.assignee, signal, expectedRevision)
      const { decision, comment } = parsed.data
      return review(session, runId, { decision, comment, expectedRevision }, signal)
    }),
  }

  async function replenish(session: string, input: StockRequest, signal?: AbortSignal): Promise<InboxItem | StockNotice> {
    const parsed = z.strictObject({ requestId: idInput, sku: idInput }).safeParse(input)
    if (!parsed.success || !planner) invalid()
    const { requestId, sku } = parsed.data
    const { who, check, signal: active } = await actor(session, signal)
    const id = requestKey(prefix, who.user, "request", requestId)
    const previous = await load(id, check)
    if (previous) {
      const item = await previous.view(who, 'mine')
      if (previous.input.sku !== sku) conflict()
      return item
    }
    const result = await planner.plan({ sku }, { principal: who, checkAccess: check, signal: active })
    await check()
    if (!('tool' in result)) return result
    return submit(result, check, id)
  }

  return { router, service, replenish }
}
