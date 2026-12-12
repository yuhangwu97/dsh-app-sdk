import { askKnowledge, assertSources } from './answer.js'
import { AppError, identity, type Knowledge, type Principal } from './core.js'
import { createAgent, type AgentOptions } from './agent.js'

export interface TenantConfig {
  tenant: string
  agent: Omit<AgentOptions, 'checkAccess'>
  knowledge?: Knowledge
  maxConcurrent?: number
}

export interface TenantOptions<Session> {
  /** Validate a server-side session, including revocation. Called more than once per request. */
  authenticate: (session: Session) => Principal | null | Promise<Principal | null>
  tenants: readonly TenantConfig[]
}

/** Trusted host boundary. Never register tenants or model endpoints from an incoming request. */
export function createTenantGateway<Session>(options: TenantOptions<Session>) {
  const authenticate = options.authenticate
  const policies = new Map<
    string,
    {
      agent: TenantConfig['agent']
      knowledge?: Knowledge
      active: number
      limit: number
    }
  >()
  for (const { tenant, agent, knowledge, maxConcurrent: limit = 2 } of options.tenants) {
    if (!tenant?.trim() || policies.has(tenant) || !Number.isSafeInteger(limit) || limit < 1)
      throw new AppError('INVALID_INPUT', 'Invalid or duplicate tenant policy')
    policies.set(tenant, {
      agent: {
        ...agent,
        model: agent.model && { ...agent.model },
        plugins: structuredClone(agent.plugins),
        requiredTools: agent.requiredTools && [...agent.requiredTools],
        tools: agent.tools?.map((t) => ({ ...t, parameters: structuredClone(t.parameters) })),
      },
      knowledge,
      active: 0,
      limit,
    })
  }

  async function resolve(session: Session) {
    try {
      const principal = await authenticate(session)
      if (principal) return identity(principal)
    } catch {
      /* Never forward authentication service details. */
    }
    throw new AppError('DENIED')
  }

  async function withScope<R>(
    session: Session,
    signal: AbortSignal | undefined,
    action: (
      principal: Principal,
      agent: ReturnType<typeof createAgent>,
      knowledge: Knowledge,
    ) => Promise<R>,
  ) {
    signal?.throwIfAborted()
    const principal = await resolve(session)
    const policy = policies.get(principal.tenant)
    if (!policy) throw new AppError('DENIED')
    if (policy.active >= policy.limit) throw new AppError('TENANT_BUSY')
    policy.active++
    try {
      const checkSession = async () => {
        signal?.throwIfAborted()
        const current = await resolve(session)
        signal?.throwIfAborted()
        if (current.tenant !== principal.tenant || current.user !== principal.user)
          throw new AppError('DENIED')
      }
      let verifySources: (() => Promise<void>) | undefined
      const checkAccess = async () => {
        await checkSession()
        if (verifySources) {
          await verifySources()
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
          const snapshot = rows.map(({ id, revision, text }) => ({ id, revision, text }))
          verifySources ??= async () =>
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
          return reload(ids, principal)
        }
      }
      const result = await action(principal, createAgent({ ...policy.agent, checkAccess }), knowledge)
      await checkSession()
      return result
    } finally {
      policy.active--
    }
  }

  return {
    run(session: Session, input: string, signal?: AbortSignal) {
      return withScope(session, signal, (principal, agent) => agent.run(input, principal, signal))
    },
    search(session: Session, query: string, limit?: number, signal?: AbortSignal) {
      return withScope(session, signal, (principal, _agent, knowledge) =>
        knowledge.search(query, principal, limit),
      )
    },
    ask(session: Session, query: string, question: string, signal?: AbortSignal) {
      return withScope(session, signal, (principal, agent, knowledge) =>
        askKnowledge({ agent, knowledge, query, question, signal }, principal),
      )
    },
  }
}
