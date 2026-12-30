import type { RequestListener } from 'node:http'
import { z } from 'zod'
import { AppError, type Code } from '../contracts/errors.js'
import type { Knowledge, MarkdownDocument } from '../contracts/knowledge.js'
import type { Model } from '../contracts/model.js'
import type { BusinessTool } from '../contracts/tool.js'
import { createAppContext, type AppContextOptions } from './production-context.js'
import { markdownKnowledge } from '../knowledge/adapters/memory.js'
import { answerWithContext } from '../knowledge/answer.js'
import { bindHistoryEvidence, historyKnowledge, resultEvidence, type KnowledgeEvidence } from '../knowledge/evidence.js'
import {
  createToolApprovals, type PendingApproval, type ToolApprovalOptions,
  type ToolApprovalResult, type ToolReview, type ApprovalStatus,
} from '../orchestration/tool-approval.js'
import { snapshotAgent, type AgentOptions } from '../runtime/agent.js'
import type { AppEvent, AppOptions, AppOutcome, CompletedRun, ProgressEvent } from './app-events.js'
import { cardCollector, type CardPolicies } from './cards.js'
import { composedHttpHandler } from './http.js'
import { createResumableSse, type ResumableSseHub, type ResumableSseOptions } from './openai.js'
import { streamRun } from './stream.js'
import { outputFormat, parseOutput } from '../runtime/structured.js'
import { scopedTenantGateway, type TenantConfig, type TenantOptions } from './tenant.js'

export type { ApprovalStatus } from '../orchestration/tool-approval.js'

export type Common = Pick<TenantOptions<string>, 'authenticate'> &
  Pick<TenantConfig, 'tenant' | 'authorizeOperation' | 'quota' | 'audit' | 'maxConcurrent'> &
  Pick<AgentOptions, 'maxModelCalls' | 'maxTokens' | 'timeoutMs'> & { model: Model }

export type ComposedConfig = Common &
  Pick<TenantConfig, 'memory' | 'retain' | 'validateAnswer'> &
  Pick<AgentOptions, 'requiredTools' | 'skills' | 'plugins' | 'extensions'> & {
    context?: AppContextOptions
    name?: string
    instructions?: string
    knowledge?: Knowledge | readonly Omit<MarkdownDocument, 'tenant'>[]
    tools?: readonly (BusinessTool | readonly BusinessTool[])[]
    approvals?: ToolApprovalOptions
    cards?: CardPolicies
    publicText?: boolean
    /** Opt-in resumable SSE support for `/v1/app` (monotonic `id:` fields and `Last-Event-ID` replay-then-live). */
    resumableSse?: boolean | ResumableSseOptions | ResumableSseHub
  }

export interface ComposedApp<P extends PendingApproval = PendingApproval> {
  handler: RequestListener
  run(session: string, input: string, options?: AppOptions): Promise<CompletedRun | P>
  generate<T extends z.ZodType>(request: AppOptions & { session: string; input: string; output: T }):
    Promise<(CompletedRun & { data: z.output<T> }) | P>
  stream(session: string, input: string, options?: AppOptions): AsyncGenerator<AppEvent>
  streamText(session: string, input: string, options?: AppOptions): AsyncGenerator<string>
  resume(session: string, runId: string, review: ToolReview): Promise<ToolApprovalResult>
}

// Keep the v0.5 interface implementable by existing host adapters.
export interface ComposedRuntime<P extends PendingApproval = PendingApproval> extends ComposedApp<P> {
  approvalStatus(session: string, runId: string, signal?: AbortSignal): Promise<ApprovalStatus>
}

const text = z.string().regex(/\S/)
const optionsSchema = z.strictObject({
  signal: z.custom<AbortSignal>(v => v instanceof AbortSignal).optional(),
  thread: text.max(256).optional(),
  query: text.optional(),
})

function invalid(field: string): never {
  throw new AppError('INVALID_INPUT', field)
}

function knowledgeSource(tenant: string, source: ComposedConfig['knowledge']): Knowledge | undefined {
  if (!source || 'search' in source) return source
  const index = markdownKnowledge()
  for (const doc of source) index.upsert({ ...doc, tenant })
  return index
}

type Emit = (part: ProgressEvent) => Promise<void>

const runtimeCleanup = new WeakMap<ComposedRuntime, () => void>()

export function closeComposedRuntime(runtime: ComposedRuntime): void {
  runtimeCleanup.get(runtime)?.()
}

function isResumableSseHub(value: unknown): value is ResumableSseHub {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    typeof (value as ResumableSseHub).publish === 'function' &&
    typeof (value as ResumableSseHub).replay === 'function' &&
    typeof (value as ResumableSseHub).resume === 'function' &&
    typeof (value as ResumableSseHub).size === 'function' &&
    typeof (value as ResumableSseHub).close === 'function'
}

function resolveResumableSse(option: ComposedConfig['resumableSse']): { hub: ResumableSseHub; owned: boolean } | undefined {
  if (!option) return undefined
  if (option === true) return { hub: createResumableSse(), owned: true }
  if (isResumableSseHub(option)) return { hub: option, owned: false }
  return { hub: createResumableSse(option), owned: true }
}

export function compose(config: ComposedConfig): ComposedRuntime {
  const {
    tenant, authenticate, memory, retain, validateAnswer, approvals, instructions,
    publicText, timeoutMs, model, maxTokens, maxModelCalls, skills, plugins, requiredTools,
    quota, audit, authorizeOperation, maxConcurrent, resumableSse,
  } = config
  const context = createAppContext(config.context)
  const prefix = [config.name && 'Application: ' + config.name, instructions].filter(Boolean).join('\n')
  const knowledge = knowledgeSource(tenant, config.knowledge)
  const historicalSource = historyKnowledge(knowledge)
  const tools = config.tools?.flat() ?? []
  const names = new Set(tools.map(t => t.name))
  if (names.size !== tools.length || requiredTools?.some(name => !names.has(name))) invalid('config.tools')
  if (validateAnswer && !knowledge) invalid('config.validateAnswer')
  if (retain && !memory) invalid('config.retain')
  if (tools.some(t => t.requiresApproval) || approvals?.router?.plan) {
    if (!approvals) invalid('config.approvals')
    if (historicalSource) invalid('Protected knowledge history requires tools without approval handoffs')
  }
  if (approvals?.store.tenant !== undefined && approvals.store.tenant !== tenant) invalid('config.approvals.store')
  if (publicText && (knowledge || memory || approvals || tools.length || skills?.length || plugins?.length))
    invalid('config.publicText')
  const agent = snapshotAgent({ model, tools, requiredTools, skills, plugins, timeoutMs, maxTokens, maxModelCalls })
  const collect = config.cards && cardCollector(config.cards, agent.tools ?? [])
  const reviews = approvals && createToolApprovals({ ...approvals, tools: agent.tools ?? [] })
  // A native plugin must not re-expose a write reserved for a host planning route.
  const route = approvals?.router?.planRoute
  if (route && agent.plugins?.some(plugin => plugin.tools.some(name =>
    name === route.trigger || route.targets.includes(name)))) invalid('config.approvals.router.planRoute')
  const { gateway, withScope, readApproval, verifyAccess } = scopedTenantGateway<string>({
    authenticate,
    tenants: [{ tenant, agent, knowledge, validateAnswer, memory, retain, quota, audit, authorizeOperation, maxConcurrent }],
  })
  const resumable = resolveResumableSse(resumableSse)
  // Only plain knowledge answers can reuse the source check from answerWithContext.
  const requiresDeliveryCheck = Boolean(!knowledge || historicalSource || memory || validateAnswer ||
    tools.length || agent.plugins?.length || reviews || audit || authorizeOperation || quota)

  async function guarded<R>(signal: AbortSignal | undefined, action: () => Promise<R>) {
    try {
      return await action()
    } catch (e) {
      throw new AppError(signal?.aborted ? 'ABORTED' : e instanceof AppError ? e.code : 'RUNTIME_FAILED')
    }
  }

  async function execute<T>(
    session: string, input: string, options: AppOptions = {}, emit: Emit | undefined,
    parse: (text: string) => T | Promise<T>, schema?: string, withCards = true,
  ): Promise<(CompletedRun & { data: T }) | PendingApproval> {
    if (!text.safeParse(session).success || !text.safeParse(input).success || input.trimStart().startsWith('/'))
      invalid('session or input')
    const parsed = optionsSchema.safeParse(options)
    if (!parsed.success) invalid('options')
    const { thread, signal, query } = parsed.data
    if (Boolean(thread) !== Boolean(memory) || (query !== undefined && !knowledge)) invalid('thread or query')
    context.check(input, query ?? (knowledge ? input : undefined))
    const scope = reviews?.scope(agent.requiredTools)
    const collector = withCards && collect ? collect(scope?.tools ?? agent.tools ?? []) : undefined
    const activeTools = collector?.tools ?? scope?.tools
    return guarded(signal, () => withScope('run', session, signal, async (who, runtime, source, access) => {
      let prompt = input
      let save: ((result: string) => Promise<void>) | undefined
      if (memory && thread) {
        await access.checkSession()
        const snapshot = await memory.read(who, thread)
        let version = snapshot.version
        access.watch(() => memory.assertCurrent(who, thread, version))
        prompt = context.prompt(historicalSource
          ? { ...snapshot, turns: snapshot.turns.map(({ user }) => ({ user })) } : snapshot, input)
        if (retain) save = async text => {
          // A retention callback may derive user summaries. Withhold source-backed assistant text as well.
          const turn = await retain(Object.freeze({ thread, input, text: historicalSource ? '' : text }), who)
          if (turn !== null) {
            const saved = await memory.append(who, thread, version,
              historicalSource ? { user: turn.user } : turn, access.checkAccess)
            version = saved.version
          }
        }
      }
      if (prefix) prompt = prefix + '\n\nUser request:\n' + prompt
      let run: Awaited<ReturnType<typeof runtime.run>>
      let answer: string
      let citations: CompletedRun['citations'] = []
      let evidence: KnowledgeEvidence | undefined
      try {
        if (knowledge) {
          await emit?.({ type: 'knowledge.search' })
          if (historicalSource) bindHistoryEvidence(source, historicalSource)
          const result = await answerWithContext({
            agent: runtime, knowledge: source, query: query ?? input, question: input, signal, validateAnswer,
          }, who, { prompt, schema, tools: tools.length > 0 })
          run = result.run
          answer = result.answer
          citations = result.citations
          evidence = resultEvidence.get(result)
          access.cite?.(citations)
        } else {
          if (schema) prompt = 'Return only JSON matching this schema: ' + schema + '\n' + prompt
          run = await runtime.run(prompt, who, signal)
          answer = run.text
        }
      } catch (e) {
        if (scope?.pending() && e instanceof AppError && e.code === 'TOOL_FAILED')
          return scope.finalize(access.checkAccess)
        throw e
      }
      if (run.runtimeStatus !== 'completed') throw new AppError('INVALID_OUTPUT')
      if (knowledge && schema !== undefined) await access.checkAccess()
      const value = parse(answer)
      const data = value instanceof Promise ? await value : value
      if (requiresDeliveryCheck || schema !== undefined || collector || emit) await access.checkAccess()
      if (save) await save(answer)
      if (save || !knowledge) await access.checkAccess()
      const { receipts, modelCalls, usage } = run
      const cards = collector ? await collector.publish(who, receipts) : undefined
      if (collector) await access.checkAccess()
      const completed = {
        status: 'completed' as const, text: answer, citations, receipts, modelCalls, usage, data,
        ...(cards?.length ? { cards } : {}),
      }
      if (evidence) resultEvidence.set(completed, evidence)
      return completed
    }, {
      ...(activeTools ? { tools: activeTools } : {}),
      onEvent: emit, publicText: Boolean(emit && publicText && !schema),
    }))
  }

  async function run(
    session: string, input: string, options?: AppOptions, emit?: Emit, withCards = true,
  ): Promise<AppOutcome> {
    const result = await execute(session, input, options, emit, () => undefined, undefined, withCards)
    if (result.status === 'pending_approval') return result
    const { data: _, ...completed } = result
    const evidence = resultEvidence.get(result)
    if (evidence) resultEvidence.set(completed, evidence)
    return completed
  }

  function stream(session: string, input: string, options: AppOptions = {}) {
    return streamRun((signal, emit) => run(session, input, { ...options, signal }, emit), options.signal)
  }

  const composedRuntime: ComposedRuntime = {
    handler: composedHttpHandler(
      gateway,
      run,
      timeoutMs,
      resumable ? { hub: resumable.hub, authenticate: verifyAccess } : undefined,
    ),
    run: (session, input, options) => run(session, input, options),
    async generate({ session, input, output, ...options }) {
      if (!(output instanceof z.ZodType)) invalid('output')
      return execute(session, input, options, undefined, text => parseOutput(output, text), outputFormat(output))
    },
    stream,
    async *streamText(session, input, options) {
      if (reviews) invalid('Use stream to receive approvals')
      for await (const event of stream(session, input, options)) {
        if (event.type === 'text.delta') yield event.text
        if (event.type === 'run.error') throw new AppError(event.code as Code)
      }
    },
    async approvalStatus(session, runId, signal) {
      if (!reviews) throw new AppError('NOT_CONFIGURED')
      if (!text.safeParse(session).success || !text.safeParse(runId).success) invalid('approval status')
      return guarded(signal, () => readApproval(session, signal, (who, checkAccess) =>
        reviews.status(runId, who, checkAccess)))
    },
    async resume(session, runId, review) {
      if (!reviews) throw new AppError('NOT_CONFIGURED')
      if (!text.safeParse(session).success || !text.safeParse(runId).success || !review) invalid('review')
      return guarded(review.signal, () => withScope('run', session, review.signal, (who, _agent, _source, access) =>
        reviews.resume(runId, who, review, access.checkAccess)))
    },
  }
  if (resumable?.owned) runtimeCleanup.set(composedRuntime, () => resumable.hub.close())
  return composedRuntime
}
