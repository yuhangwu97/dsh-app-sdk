import { randomUUID } from 'node:crypto'
import { AppError } from '../contracts/errors.js'
import type {
  GatewayEvent,
  GatewayOperation,
  GatewayStatus,
  OperationAuthenticator,
} from '../contracts/gateway.js'
import type { Knowledge } from '../contracts/knowledge.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { AuditCapture } from '../contracts/trace.js'
import { openAudit, type AuditJournal } from '../governance/audit.js'
import { memoryPrompt, type ConversationMemory, type MemoryTurn } from '../governance/memory.js'
import type { TenantQuota } from '../governance/quota.js'
import { askKnowledge, assertSources, type AnswerOptions } from '../knowledge/answer.js'
import { bindIngestion, type IngestionPolicy, type SyncRequest } from '../knowledge/ingestion.js'
import type { AgentTeam, Delegation } from '../orchestration/team.js'
import { scopedAgent, snapshotAgent, type AgentOptions } from '../runtime/agent.js'
import { captureTrace } from '../runtime/trace.js'

export type { GatewayEvent } from '../contracts/gateway.js'

export type ChatResult = Awaited<ReturnType<ReturnType<typeof scopedAgent>['run']>> & {
  delegations?: Delegation[]
}

export interface TenantConfig {
  tenant: string
  agent: Omit<AgentOptions, 'checkAccess'>
  knowledge?: Knowledge
  /** Trusted server-side policy for ask responses only. */
  validateAnswer?: AnswerOptions['validateAnswer']
  ingestion?: IngestionPolicy
  team?: AgentTeam
  memory?: ConversationMemory
  /** Chat is read-only unless the host selects text to retain. */
  retain?: (
    turn: Readonly<{ thread: string; input: string; text: string }>,
    principal: Principal,
  ) => MemoryTurn | null | Promise<MemoryTurn | null>
  chatWith?: 'agent' | 'team'
  /** Optional server-side grant for this operation. Rechecked during the request. */
  authorizeOperation?: (
    principal: Principal,
    operation: GatewayOperation,
  ) => boolean | Promise<boolean>
  maxConcurrent?: number
  quota?: TenantQuota
  /** Required writes for mapped requests. Use a tenant-bound journal on a trusted backend. */
  audit?: AuditJournal
  /** Best effort, one outcome per request mapped to this tenant. Never contains user data. */
  onAudit?: (event: Readonly<GatewayEvent>) => void | Promise<void>
}

export interface TenantOptions<Session> {
  /** Validate a server-side session, including revocation. Called more than once per request. */
  authenticate: (session: Session) => Principal | null | Promise<Principal | null>
  tenants: readonly TenantConfig[]
}

/** Alternative to authenticate for credentials whose grants depend on the operation. */
export interface OperationTenantOptions<Session> {
  authenticateForOperation: OperationAuthenticator<Session>
  tenants: readonly TenantConfig[]
}

/** Trusted host boundary. Never register tenants or model endpoints from an incoming request. */
export function createTenantGateway<Session>(
  options: TenantOptions<Session> | OperationTenantOptions<Session>,
) {
  return scopedTenantGateway(options).gateway
}

/** Private application integration. No scope hooks are exposed by createTenantGateway. */
export function scopedTenantGateway<Session>(
  options: TenantOptions<Session> | OperationTenantOptions<Session>,
) {
  const authenticate = 'authenticate' in options ? options.authenticate : undefined
  const forOperation =
    'authenticateForOperation' in options ? options.authenticateForOperation : undefined
  if (
    ('authenticate' in options) === ('authenticateForOperation' in options) ||
    typeof (authenticate ?? forOperation) !== 'function'
  )
    throw new AppError('INVALID_INPUT', 'Configure one session validator')
  const policies = new Map<
    string,
    {
      agent: TenantConfig['agent']
      knowledge?: Knowledge
      validateAnswer?: TenantConfig['validateAnswer']
      ingest?: ReturnType<typeof bindIngestion>
      memory?: ConversationMemory
      team?: AgentTeam
      retain?: TenantConfig['retain']
      chatWith: 'agent' | 'team'
      authorizeOperation?: TenantConfig['authorizeOperation']
      quota?: TenantQuota
      audit?: AuditJournal
      onAudit?: TenantConfig['onAudit']
      active: number
      limit: number
    }
  >()
  for (const {
    tenant,
    agent,
    knowledge,
    validateAnswer,
    ingestion,
    team,
    memory,
    retain,
    chatWith = 'agent',
    authorizeOperation,
    quota,
    audit,
    onAudit,
    maxConcurrent: limit = 2,
  } of options.tenants) {
    if (
      !tenant?.trim() ||
      policies.has(tenant) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      (quota !== undefined && (quota?.tenant !== tenant || typeof quota.consume !== 'function')) ||
      (authorizeOperation !== undefined && typeof authorizeOperation !== 'function') ||
      (validateAnswer !== undefined && typeof validateAnswer !== 'function') ||
      (audit !== undefined && (audit?.tenant !== tenant || typeof audit[openAudit] !== 'function')) ||
      (onAudit !== undefined && typeof onAudit !== 'function') ||
      (memory?.tenant !== undefined && memory.tenant !== tenant) ||
      (retain && (!memory || typeof retain !== 'function')) ||
      !['agent', 'team'].includes(chatWith) ||
      (chatWith === 'team' && (!memory || !team))
    )
      throw new AppError('INVALID_INPUT', 'Invalid or duplicate tenant policy')
    policies.set(tenant, {
      agent: snapshotAgent(agent),
      knowledge,
      validateAnswer,
      ingest: bindIngestion(knowledge, ingestion),
      team,
      memory,
      retain,
      chatWith,
      authorizeOperation,
      quota,
      audit,
      onAudit,
      active: 0,
      limit,
    })
  }

  async function resolve(session: Session, operation: GatewayOperation, signal?: AbortSignal) {
    try {
      const principal = forOperation
        ? await forOperation(session, operation, signal)
        : await authenticate!(session)
      signal?.throwIfAborted()
      if (principal) return identity(principal)
    } catch {
      signal?.throwIfAborted()
      /* Never forward authentication service details. */
    }
    throw new AppError('DENIED')
  }

  // Private capability for an owner-only progress read. Runtime options and HTTP
  // input cannot opt out of execution quota by supplying a similarly named key.
  const approvalRead = Symbol('read approval status')
  async function withScope<R>(
    operation: GatewayOperation,
    session: Session,
    signal: AbortSignal | undefined,
    action: (
      principal: Principal,
      agent: ReturnType<typeof scopedAgent>,
      knowledge: Knowledge,
      scope: {
        ingest?: ReturnType<typeof bindIngestion>
        policy: Pick<TenantConfig, 'memory' | 'team' | 'retain' | 'chatWith' | 'validateAnswer'>
        checkSession: () => Promise<void>
        checkAccess: () => Promise<void>
        watch: (verify: () => Promise<void>) => void
        watchTeam: (verify: () => Promise<void>) => void
        auditTrace?: AuditCapture
        cite?: (rows: { id: string; revision: string }[]) => void
      },
    ) => Promise<R>,
    runtime?: Pick<AgentOptions, 'tools' | 'onEvent' | 'publicText'>,
    admission?: symbol,
  ) {
    signal?.throwIfAborted()
    const principal = await resolve(session, operation, signal)
    const policy = policies.get(principal.tenant)
    if (!policy) throw new AppError('DENIED')
    const started = performance.now()
    let admitted = false
    let status: GatewayStatus = 'failed'
    const requestId = randomUUID()
    const event = (outcome = status): GatewayEvent =>
      Object.freeze({
        requestId,
        operation,
        status: outcome,
        durationMs: performance.now() - started,
      })
    let audit: Awaited<ReturnType<AuditJournal[typeof openAudit]>> | undefined
    let completion: 'pending' | 'writing' | 'recorded' = 'pending'
    try {
      if (policy.audit) audit = await policy.audit[openAudit](principal, requestId, operation)
      if (policy.active >= policy.limit) throw new AppError('TENANT_BUSY')
      policy.active++
      admitted = true
      let verifyTeam: (() => Promise<void>) | undefined
      const checkSession = async () => {
        signal?.throwIfAborted()
        await verifyTeam?.()
        signal?.throwIfAborted()
        if (policy.authorizeOperation) {
          let allowed = false
          try {
            const authorize = policy.authorizeOperation
            allowed = (await authorize(principal, operation)) === true
          } catch {
            // A failed permission lookup cannot grant access or expose backend errors.
          }
          signal?.throwIfAborted()
          if (!allowed) throw new AppError('DENIED')
        }
        // Re-read the session after asynchronous policy checks as well.
        const current = await resolve(session, operation, signal)
        signal?.throwIfAborted()
        if (current.tenant !== principal.tenant || current.user !== principal.user)
          throw new AppError('DENIED')
      }
      if (policy.authorizeOperation || audit) await checkSession()
      if (policy.quota && admission !== approvalRead) {
        signal?.throwIfAborted()
        await policy.quota.consume(principal)
        await checkSession()
      }
      let verifyMemory: (() => Promise<void>) | undefined
      let verifyContext: (() => Promise<void>) | undefined
      const checkAccess = async () => {
        await checkSession()
        if (verifyMemory || verifyContext) {
          await verifyMemory?.()
          await verifyContext?.()
          await checkSession()
        }
      }
      // Only the authenticated host principal reaches the adapter. Do not expose mutation methods.
      const knowledge: Knowledge = {
        async search(query, _who, limit) {
          await checkSession()
          const adapter = policy.knowledge
          if (!adapter) throw new AppError('NOT_CONFIGURED', 'No knowledge source')
          const rows = await adapter.search(query, principal, limit)
          if (operation === 'ask' && policy.validateAnswer) await checkSession()
          const snapshot = rows.map(({ id, revision, text }) => ({ id, revision, text }))
          verifyContext ??= async () =>
            assertSources(
              snapshot,
              adapter.reload
                ? await adapter.reload(
                    snapshot.map((p) => p.id),
                    principal,
                  )
                : await adapter.search(query, principal, limit),
            )
          return snapshot
        },
      }
      if (policy.knowledge?.reload) {
        const reload = policy.knowledge.reload.bind(policy.knowledge)
        knowledge.reload = async (ids) => {
          await checkSession()
          const rows = await reload(ids, principal)
          if (operation === 'ask' && policy.validateAnswer) await checkSession()
          return rows
        }
      }
      const result = await action(
        principal,
        scopedAgent(
          {
            ...policy.agent,
            ...runtime,
            publicText: operation === 'run' && (runtime?.publicText ?? policy.agent.publicText),
            checkAccess,
            onTrace: captureTrace(policy.agent.onTrace, audit?.trace, policy.agent.model),
          },
          undefined,
          checkAccess,
        ),
        knowledge,
        {
          policy,
          ingest: policy.ingest,
          auditTrace: audit?.trace,
          cite: audit?.cite,
          checkSession,
          checkAccess,
          watchTeam(verify) {
            verifyTeam = verify
          },
          watch(verify) {
            verifyMemory = verify
          },
        },
      )
      if (operation === 'search' && verifyContext) await checkAccess()
      else await checkSession()
      if (audit) {
        // A failure after dispatch can leave a committed downstream operation.
        // Do not replay an uncertain write, including the audit write itself.
        completion = 'writing'
        await audit.finish(event('succeeded'))
        completion = 'recorded'
        // A result must not bypass revocation while the journal commits.
        await checkAccess()
      }
      status = 'succeeded'
      return result
    } catch (error) {
      const code = error instanceof AppError ? error.code : undefined
      if (signal?.aborted || code === 'ABORTED') status = 'cancelled'
      else if (code === 'DENIED') status = 'denied'
      else if (code === 'TENANT_BUSY' || code === 'QUOTA_EXCEEDED') status = 'throttled'
      if (audit && completion !== 'writing') {
        try {
          await audit.finish(event(), completion === 'recorded')
        } catch (failure) {
          status = 'failed'
          throw failure
        }
      }
      throw error
    } finally {
      if (admitted) policy.active--
      if (policy.onAudit) {
        try {
          void Promise.resolve(policy.onAudit(event())).catch(() => {})
        } catch {
          /* Observers have no authority over the result. */
        }
      }
    }
  }

  const gateway = {
    run(session: Session, input: string, signal?: AbortSignal) {
      return withScope('run', session, signal, (principal, agent) =>
        agent.run(input, principal, signal),
      )
    },
    team(session: Session, input: string, signal?: AbortSignal) {
      return withScope(
        'team',
        session,
        signal,
        (principal, _agent, _knowledge, { policy, checkAccess, watchTeam, auditTrace }) => {
          if (!policy.team) throw new AppError('NOT_CONFIGURED')
          return policy.team.run(input, principal, signal, { checkAccess, watchTeam, auditTrace })
        },
      )
    },
    chat(
      session: Session,
      thread: string,
      input: string,
      signal?: AbortSignal,
    ): Promise<ChatResult> {
      return withScope(
        'chat',
        session,
        signal,
        async (
          principal,
          agent,
          _knowledge,
          { policy, checkAccess, checkSession, watch, watchTeam, auditTrace },
        ) => {
          const { memory, retain, team, chatWith } = policy
          if (!memory) throw new AppError('NOT_CONFIGURED')
          const snapshot = await memory.read(principal, thread)
          let version = snapshot.version
          watch(() => memory.assertCurrent(principal, thread, version))
          const prompt = memoryPrompt(snapshot, input)
          const result =
            chatWith === 'team' && team
              ? await team.run(prompt, principal, signal, { checkAccess, watchTeam, auditTrace })
              : await agent.run(prompt, principal, signal)
          await checkAccess()
          if (retain) {
            const turn = await retain(
              Object.freeze({ thread, input, text: result.text }),
              principal,
            )
            if (turn !== null) {
              const saved = await memory.append(principal, thread, version, turn, checkSession)
              version = saved.version
            }
            await checkAccess()
          }
          return result
        },
      )
    },
    sync(session: Session, input: SyncRequest, signal?: AbortSignal) {
      return withScope(
        'sync',
        session,
        signal,
        (principal, _agent, _knowledge, { ingest, checkSession }) => {
          if (!ingest) throw new AppError('NOT_CONFIGURED')
          return ingest(principal, input, checkSession)
        },
      )
    },
    search(session: Session, query: string, limit?: number, signal?: AbortSignal) {
      return withScope('search', session, signal, async (principal, _agent, knowledge, { cite }) => {
        const rows = await knowledge.search(query, principal, limit)
        cite?.(rows)
        return rows
      })
    },
    ask(session: Session, query: string, question: string, signal?: AbortSignal) {
      return withScope(
        'ask',
        session,
        signal,
        async (principal, agent, knowledge, { policy, cite }) => {
          const result = await askKnowledge(
            { agent, knowledge, query, question, signal, validateAnswer: policy.validateAnswer },
            principal,
          )
          cite?.(result.citations)
          return result
        },
      )
    },
  }
  function readApproval<R>(
    session: Session, signal: AbortSignal | undefined,
    read: (principal: Principal, checkAccess: () => Promise<void>) => Promise<R>,
  ) {
    return withScope('run', session, signal, (principal, _agent, _knowledge, access) =>
      read(principal, access.checkAccess), undefined, approvalRead)
  }
  async function verifyAccess(session: Session, signal?: AbortSignal): Promise<Principal> {
    signal?.throwIfAborted()
    const principal = await resolve(session, 'run', signal)
    const policy = policies.get(principal.tenant)
    if (!policy) throw new AppError('DENIED')
    if (policy.authorizeOperation) {
      let allowed = false
      try {
        allowed = (await policy.authorizeOperation(principal, 'run')) === true
      } catch {
        // A failed permission lookup cannot grant access or expose backend errors.
      }
      signal?.throwIfAborted()
      if (!allowed) throw new AppError('DENIED')
      const current = await resolve(session, 'run', signal)
      signal?.throwIfAborted()
      if (current.tenant !== principal.tenant || current.user !== principal.user)
        throw new AppError('DENIED')
    }
    return principal
  }
  return { gateway, withScope, readApproval, verifyAccess }
}
