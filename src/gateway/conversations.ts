import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import { withQuestions } from '../runtime/questions.js'
import { evidenceSchema, historyKnowledge, resultEvidence, verifyHistoryEvidence, type EvidenceRead } from '../knowledge/evidence.js'
import { projectCard, type ChatCard } from './app-events.js'
import type { ComposedRuntime, ComposedConfig } from './composed.js'
import { taskApproval, taskProgressForTurn, taskResultForTurn, type createAppTasks } from './production-tasks.js'
import { conversationHttpHandler } from './http.js'
import { makeQuestion, validateAnswer } from './conversation-form.js'
import { approvalProgress, projectMetering, projectReceipt } from './conversation-progress.js'
import type { ConversationMetering, ConversationReceipt, ConversationList, ConversationTurn, ConversationQuestion, ConversationAnswers, ConversationSnapshot } from './conversation-types.js'

type Form = Omit<ConversationQuestion, 'id'>
type Awaitable<T> = T | Promise<T>
type Tasks = ReturnType<typeof createAppTasks>
export type ConversationStep = { question: Form; cards?: readonly ChatCard[] } |
  { input?: string; background?: boolean }
export interface ConversationContext {
  owner: Principal
  thread: string
  turnId: string
  taskId: string
  input: string
  answers?: ConversationAnswers
  signal: AbortSignal
  /** Return this step to pause without retaining a Harness process. */
  ask(form: Form, cards?: readonly ChatCard[]): ConversationStep
}
export interface ConversationOptions {
  version?: string
  nativeQuestions?: boolean
  /** Required for protected apps. Recheck the resources of every restored turn. */
  authorize?: (owner: Principal, thread: string, turn?: Readonly<ConversationTurn>) => Awaitable<boolean>
  /** A read-only step, called on send and again after each validated form submission. */
  prepare?: (context: ConversationContext) => Awaitable<ConversationStep | void>
  /** Require a second identity and explicit permission before resolving a review reference. */
  reviewer?: (actor: Principal, owner: Principal, thread: string, turnId: string) => Awaitable<boolean>
  /** Return an authorized receipt for a completed synchronous approval. */
  receipt?: (owner: Principal, runId: string) => Awaitable<string | null |
    ({ text: string } & Omit<Extract<ConversationReceipt, { status: 'completed' }>, 'status'>)>
  /** A public code from a confirmed failing approval. Never return a raw downstream error. */
  failureCode?: (owner: Principal, runId: string) => Awaitable<string | null>
  /** Resolve public, request-scoped usage independently of the business outcome. */
  metering?: (owner: Principal, thread: string, turnId: string) => Awaitable<ConversationMetering | null>
}

const name = z.string().max(128).regex(/\S/)
const turnId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const input = z.string().max(4096).regex(/\S/).refine(s => !s.trimStart().startsWith('/'))
const request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({ thread: name, op: z.literal('read'), turnId: turnId.optional() }),
  z.strictObject({ thread: name, op: z.literal('send'), turnId, input }),
  z.strictObject({ thread: name, op: z.literal('answer'), turnId, questionId: z.uuid(), answers: z.unknown() }),
  z.strictObject({ thread: name, op: z.literal('cancel'), turnId }),
  z.strictObject({ thread: name, op: z.literal('review'), turnId, owner: name,
    decision: z.enum(['approve', 'reject', 'reconcile']) }),
])
type Stored = ConversationTurn & {
  knowledgeEvidence?: EvidenceRead['evidence']
  deadline?: number
  live?: boolean
  response?: ConversationAnswers
  // Only the latest accepted form may be replayed. Never project answers or their fingerprint.
  answerClaim?: string
}
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
function denied(): never { throw new AppError('DENIED') }
function invalidOutput(): never { throw new AppError('INVALID_OUTPUT') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }
function invalid(): never { throw new AppError('INVALID_INPUT', 'conversations') }
function publicTurn({ id, input, status, text, question, cards, taskId, runId, citations }: Stored): ConversationTurn {
  return { id, input, status, text, question, cards, taskId, runId, citations }
}
function size(value: string) {
  if (Buffer.byteLength(value) > 512 * 1024) throw new AppError('INVALID_OUTPUT')
  return value
}
function terminal(status: Stored['status']) {
  return status === 'cancelled' || status === 'completed' || status === 'rejected' || status === 'failed'
}

export function conversations(config: ComposedConfig, core: ComposedRuntime, tasks: Tasks | undefined,
  store: CheckpointStore, appName: string, options: ConversationOptions, hasResultReader: boolean) {
  const callbacks = ['authorize', 'prepare', 'reviewer', 'receipt', 'metering', 'failureCode'] as const
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(k => k !== 'version' && k !== 'nativeQuestions' && !callbacks.some(c => c === k)) ||
      (options.nativeQuestions !== undefined && typeof options.nativeQuestions !== 'boolean') ||
      callbacks.some(k => options[k] !== undefined && typeof options[k] !== 'function') ||
      !name.safeParse(options.version ?? '1').success) invalid()
  if ('protocol' in config.model && config.model.protocol === 'host' && options.nativeQuestions === true)
    throw new AppError('INVALID_INPUT', 'conversations.nativeQuestions is unavailable with model.protocol=host')
  const { authorize, prepare, reviewer, receipt, metering, failureCode, version = '1' } = options
  if (!authorize && (config.knowledge || config.memory || config.tools?.length || config.plugins?.length ||
    config.skills?.length || config.approvals || prepare || metering || failureCode)) invalid()
  const historicalSource = historyKnowledge(config.knowledge)
  if (historicalSource && options.nativeQuestions) invalid()
  const active = new Map<string, { controller: AbortController; done: Promise<void> }>()
  let closed = false

  async function dispatch(session: string, raw: unknown, signal: AbortSignal, cards: boolean): Promise<ConversationSnapshot | ConversationList> {
    if (closed) throw new AppError('ABORTED')
    const parsed = request.safeParse(raw)
    if (!parsed.success) invalid()
    const action = parsed.data
    async function authenticate() {
      const value = await config.authenticate(session)
      if (!value || value.tenant !== config.tenant) denied()
      const actor = identity(value)
      if (config.authorizeOperation && await config.authorizeOperation(actor, 'run') !== true) denied()
      return actor
    }
    const actor = await authenticate()
    const index = 'conversation-index.v1.' + digest(actor.tenant, appName, version, actor.user)
    async function recent() {
      const previous = await store.read(index)
      const threads = previous === null ? [] : z.array(name).max(32).parse(JSON.parse(size(previous)))
      return { previous, threads }
    }
    if (action.op === 'list') {
      const threads: string[] = []
      for (const id of (await recent()).threads)
        if (!authorize || await authorize(actor, id) === true) threads.push(id)
      if ((await authenticate()).user !== actor.user) denied()
      return { threads }
    }
    const { thread } = action
    async function remember() {
      for (let attempt = 0; attempt < 8; attempt++) {
        const { previous, threads } = await recent()
        if (threads[0] === thread) return
        const next = [thread, ...threads.filter(t => t !== thread)].slice(0, 32)
        if (await store.compareAndSwap(index, previous, JSON.stringify(next))) return
      }
    }
    const owner = action.op === 'review' ? identity({ tenant: actor.tenant, user: action.owner }) : actor
    const key = 'conversation.v1.' + digest(owner.tenant, appName, version, owner.user, thread)
    async function check(turn?: Stored) {
      const current = await authenticate()
      if (current.user !== actor.user || actor.user !== owner.user ||
        (authorize && await authorize(owner, thread, turn && structuredClone(publicTurn(turn))) !== true)) denied()
    }
    async function load() {
      const previous = await store.read(key)
      if (previous === null) return { previous, turns: [] as Stored[] }
      const row = JSON.parse(size(previous))
      if (row?.scope !== key || !Array.isArray(row.turns) || row.turns.length > 32)
        throw new AppError('INVALID_OUTPUT')
      return { previous, turns: row.turns as Stored[] }
    }
    async function update(id: string, change: (turn: Stored) => Stored) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const { previous, turns } = await load()
        const index = turns.findIndex(t => t.id === id)
        if (index < 0) denied()
        const next = change(turns[index])
        // A concurrent writer already accepted the same command. It owns execution.
        if (next === turns[index]) return undefined
        turns[index] = next
        if (await store.compareAndSwap(key, previous, size(JSON.stringify({ scope: key, turns })))) return next
      }
      return conflict()
    }

    if (action.op === 'review') {
      if (actor.user === owner.user || !reviewer || await reviewer(actor, owner, thread, action.turnId) !== true) denied()
      const turn = (await load()).turns.find(t => t.id === action.turnId)
      const runId = turn?.taskId && tasks ? await taskApproval(tasks, owner, turn.taskId) : turn?.runId
      if (!runId) conflict()
      if ((await authenticate()).user !== actor.user) denied()
      await core.resume(session, runId, { decision: action.decision, signal })
      // The reviewer is never entitled to the owner's transcript.
      return { thread, turns: [] }
    }
    await check()

    async function project(row: Stored): Promise<ConversationTurn> {
      await check(row)
      let turn = publicTurn(row)
      let progress
      if (row.taskId) {
        if (!tasks) denied()
        const state = await tasks.status(session, row.taskId)
        if (state.status === 'pending_approval' && state.runId) {
          turn = { ...turn, runId: state.runId, status: 'pending_approval', text: '已提交，等待审批' }
        } else if (state.status === 'completed') {
          const result = hasResultReader
            ? await taskResultForTurn(tasks, session, row.taskId, row.input, signal) : { text: '任务已完成' }
          turn = { ...turn, status: 'completed', text: result.text }
        } else if (state.approvalStatus === 'rejected') turn = { ...turn, status: 'rejected', text: '申请已拒绝' }
        else if (state.status === 'failed' || state.status === 'cancelled') turn = { ...turn, status: state.status, text: state.status === 'failed' ? '任务失败' : '已取消' }
        else if (state.recovery === 'review') turn = { ...turn, text: '等待核对原单，未自动重试' }
        progress = taskProgressForTurn(state)
      } else if (row.runId) {
        progress = await core.approvalStatus(session, row.runId, signal)
      } else if (row.deadline && row.deadline < Date.now()) {
        turn = { id: row.id, input: row.input, status: 'failed', text: '执行中断，请先核对原单' }
      }
      if (progress) {
        const state = progress
        const runId = state.runId
        turn.runId = runId
        if (state.status === 'completed') {
          const detail = !row.taskId && !receipt && await config.approvals?.router?.receipt?.(runId, owner, () => check(row))
          const value = row.taskId ? turn.text : receipt ? await receipt(owner, runId) : detail || '审批通过，已执行'
          if (!value) denied()
          const text = typeof value === 'string' ? value : value.text
          if (typeof text !== 'string' || !text) denied()
          turn = { ...turn, status: 'completed', text, approval: approvalProgress('completed'),
            receipt: projectReceipt('completed', { ...(typeof value === 'object' && value), status: 'completed' }, invalidOutput) }
        } else if (state.status === 'rejected') {
          turn = { ...turn, status: 'rejected', text: '申请已拒绝', approval: approvalProgress('rejected') }
        } else if (state.status === 'failed') {
          const code = await failureCode?.(owner, runId) ?? undefined
          turn = { ...turn, status: 'failed', text: '执行失败', approval: approvalProgress('failed_final'),
            receipt: projectReceipt('failed_final', { status: 'failed_final', code }, invalidOutput) }
        } else if (state.status === 'running') {
          turn = { ...turn, status: 'pending_approval', approval: approvalProgress(state.canResume ? 'approved' : 'reconciling'),
            text: state.canResume ? '已批准，等待原审批人恢复执行' : '正在核对原单回执' }
        } else turn.approval = approvalProgress('pending')
      }
      if (metering) {
        const info = await metering(owner, thread, row.id)
        if (info !== null) turn.metering = projectMetering(info, invalidOutput)
      }
      if (turn.cards) {
        const allowed: ChatCard[] = []
        for (const item of turn.cards) {
          const policy = config.cards?.[item.tool]
          const card = policy && projectCard(item.tool, item.data, policy.fields)
          if (cards && card && await policy.authorize(owner, card.data) === true) allowed.push(card)
        }
        turn.cards = allowed
      }
      return turn
    }
    async function snapshot(rows?: readonly Stored[]) {
      const turns: ConversationTurn[] = []
      const evidence: EvidenceRead[] = []
      for (const item of rows ?? (await load()).turns) {
        turns.push(await project(item))
        if (item.status !== 'completed' || item.taskId || item.runId ||
          (!historicalSource && item.knowledgeEvidence === undefined)) continue
        const manifest = evidenceSchema.safeParse(item.knowledgeEvidence)
        if (!manifest.success) throw new AppError('INSUFFICIENT_EVIDENCE')
        evidence.push({ evidence: manifest.data, queries: [item.input] })
      }
      await verifyHistoryEvidence(historicalSource, owner, evidence, signal)
      for (const turn of turns) await check(turn)
      const response = { thread, turns }
      size(JSON.stringify(response))
      return response
    }

    if (action.op === 'read') {
      if (action.turnId === undefined) return snapshot()
      const { turns } = await load()
      const selected = turns.filter(turn => turn.id === action.turnId)
      if (selected.length > 1) invalidOutput()
      if (!selected.length) {
        await check()
        return { thread, turns: [] }
      }
      // Context from other turns can contribute to an answer. Keep the
      // existing transcript checks for memory and historical knowledge.
      if (config.memory || historicalSource || turns.some(turn => turn.knowledgeEvidence !== undefined)) {
        const result = await snapshot(turns)
        return { thread, turns: result.turns.filter(turn => turn.id === action.turnId) }
      }
      return snapshot(selected)
    }
    const id = action.turnId
    const handle = key + ':' + id
    const { turns, previous } = await load()
    const original = turns.find(t => t.id === id)
    if (original) await check(original)
    if (action.op === 'cancel') {
      if (!original) denied()
      if (original.taskId) await tasks!.cancel(session, original.taskId)
      else {
        await update(id, t => {
          if (t.taskId || t.runId || terminal(t.status)) conflict()
          return { id, input: t.input, status: 'cancelled', text: '已取消' }
        })
        active.get(handle)?.controller.abort()
      }
      return snapshot()
    }

    const timeout = config.timeoutMs ?? 60_000
    const deadline = Date.now() + timeout + 5000
    const verifyPrior = historicalSource || turns.some(turn => turn.knowledgeEvidence !== undefined)
    let answers: ConversationAnswers | undefined
    async function acknowledged() {
      // Acknowledge the stored row, never a pre-update snapshot or a synthetic turn: reload
      // it so per-turn authorization sees the complete persisted turn and return current data.
      await check()
      const current = await load()
      const turn = current.turns.find(turn => turn.id === id)
      if (!turn) denied()
      await check(turn)
      // Reload again after the per-turn check: a concurrent finish may persist the answer while
      // authorization is in flight, and the acknowledgement must reflect the latest stored row.
      const latest = await load()
      const updated = latest.turns.find(turn => turn.id === id)
      if (!updated) denied()
      if (updated !== turn) await check(updated)
      return snapshot(latest.turns)
    }
    if (action.op === 'send') {
      if (original) {
        if (original.input !== action.input) conflict()
        return snapshot()
      }
      if (turns.length >= 32) throw new AppError('QUOTA_EXCEEDED')
      const last = turns.at(-1)
      if (verifyPrior) {
        const current = await snapshot(turns)
        const previous = current.turns.at(-1)
        if (previous && !terminal(previous.status)) conflict()
      } else if (last) {
        const previous = await project(last)
        await check(previous)
        if (!terminal(previous.status)) conflict()
      }
      const submitted: ConversationTurn = { id, input: action.input, status: 'running', text: '' }
      turns.push({ ...submitted, deadline })
      await check()
      if (!await store.compareAndSwap(key, previous, size(JSON.stringify({ scope: key, turns })))) {
        const current = await load()
        if (current.turns.find(t => t.id === id)?.input !== action.input) conflict()
        return snapshot(current.turns)
      }
    } else {
      if (!original) denied()
      if (verifyPrior) await snapshot(turns)
      const raw = action.answers
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid()
      const fields = Object.entries(raw)
      if (fields.length > 16 || fields.some(([, v]) => typeof v !== 'string' &&
        !(Array.isArray(v) && v.length <= 32 && v.every(s => typeof s === 'string')))) invalid()
      fields.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      const answerClaim = digest(key, id, action.questionId, JSON.stringify(fields))
      const ready = await update(id, t => {
        if (t.answerClaim === answerClaim) return t
        if (t.status !== 'waiting_input' || !t.question || t.question.id !== action.questionId ||
            (t.deadline && t.deadline < Date.now())) conflict()
        answers = validateAnswer(t.question, action.answers)
        return { ...t, answerClaim, question: undefined, cards: undefined, status: 'running', text: '',
          ...(t.live ? { response: answers } : { deadline }) }
      })
      if (!ready) return snapshot()
      if (ready.live) return acknowledged()
    }

    const controller = new AbortController()
    const lifetime = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)])
    // Transport disconnect only ends this read. Explicit cancellation updates the shared row.
    const prompt = action.op === 'send' ? action.input : original!.input
    const running = (t: Stored) => {
      if (t.status !== 'running' || t.runId || t.taskId || t.deadline !== deadline)
        throw new AppError('ABORTED')
      lifetime.throwIfAborted()
      return t
    }
    const finish = async (patch: Partial<Stored>) => {
      await check()
      return update(id, t => ({ ...running(t), deadline: undefined, live: undefined, response: undefined, ...patch }))
    }
    async function ask(form: Form, interrupt?: AbortSignal) {
      // Model-generated prompts could contain passages before the run has a verified manifest.
      if (historicalSource) denied()
      const abort = interrupt ? AbortSignal.any([lifetime, interrupt]) : lifetime
      const question = makeQuestion(form)
      await check()
      await update(id, t => ({ ...running(t), status: 'waiting_input', live: true, question, text: question.title }))
      for (;;) {
        await delay(180, undefined, { signal: abort })
        const row = (await load()).turns.find(t => t.id === id)
        if (row?.status === 'waiting_input' && row.question?.id === question.id) continue
        if (!row?.response || !row.live) throw new AppError('ABORTED')
        await check(row)
        await update(id, t => ({ ...running(t), live: undefined, response: undefined }))
        return row.response
      }
    }
    async function execute() {
      await check()
      const step = await prepare?.({
        owner, thread, input: prompt, turnId: id, taskId: digest(key, id), answers, signal: lifetime,
        ask: (question, cards) => ({ question, cards }),
      })
      if (step !== undefined && (!step || typeof step !== 'object' || Array.isArray(step) ||
          ('background' in step && typeof step.background !== 'boolean'))) invalid()
      if (step && 'question' in step) {
        const question = makeQuestion(step.question)
        if ((step.cards?.length ?? 0) > 8) invalid()
        const cards = step.cards?.map(raw => {
          const policy = config.cards?.[raw.tool]
          if (!policy) invalid()
          return projectCard(raw.tool, raw.data, policy.fields) ?? invalid()
        })
        await finish({ status: 'waiting_input', text: question.title, question, cards })
        return
      }
      const value = step?.input ?? prompt
      if (!input.safeParse(value).success) invalid()
      const memory = config.memory ? { thread } : {}
      // Search-only sources must be able to replay the stored user input. The prepared input still goes to the model.
      const runOptions = historicalSource && !historicalSource.reload && value !== prompt
        ? { ...memory, query: prompt } : memory
      await check()
      if (step?.background) {
        if (!tasks) invalid()
        const taskId = digest(key, id)
        await tasks.start(session, taskId, { input: value, ...runOptions })
        try { await finish({ taskId, text: '正在处理' }) }
        catch (error) {
          await tasks.cancel(session, taskId)
          throw error
        }
        return
      }
      await withQuestions(ask, async () => {
        let preview = ''
        let flushed = 0
        for await (const event of core.stream(session, value, { ...runOptions, signal: lifetime })) {
          if (event.type === 'run.error') throw new AppError('RUNTIME_FAILED')
          if (event.type === 'text.delta' && config.publicText) {
            preview += event.text
            if (Date.now() - flushed >= 125) {
              flushed = Date.now()
              await update(id, t => ({ ...running(t), text: preview }))
            }
          }
          if (event.type === 'approval.required') {
            await finish({ status: 'pending_approval', runId: event.result.runId, text: event.result.approval.message })
            return
          }
          if (event.type === 'run.finish') {
            const { text, cards, citations } = event.result
            const knowledgeEvidence = resultEvidence.get(event.result)
            if (historicalSource && !knowledgeEvidence) throw new AppError('INSUFFICIENT_EVIDENCE')
            await finish({ status: 'completed', text, cards, citations, knowledgeEvidence })
            return
          }
        }
        throw new AppError('RUNTIME_FAILED')
      }, options.nativeQuestions)
    }

    const done = execute().catch(async () => {
      await update(id, t => t.deadline === deadline && !terminal(t.status)
        ? { id, input: prompt, status: 'failed', text: '执行未完成，请核对原单', answerClaim: t.answerClaim } : t)
    }).catch(() => {
      // An unavailable store may also prevent recording failure. Deadline remains fail-closed.
    }).finally(() => { if (active.get(handle)?.controller === controller) active.delete(handle) })
    active.set(handle, { controller, done })
    // A failed secondary index must never replay or invalidate the accepted message.
    if (action.op === 'send') await remember().catch(() => {})
    return acknowledged()
  }

  return {
    handler: conversationHttpHandler(dispatch),
    async close() {
      closed = true
      for (const job of active.values()) job.controller.abort()
      await Promise.all([...active.values()].map(job => job.done))
    },
  }
}
