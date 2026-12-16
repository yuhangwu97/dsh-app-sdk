import { z } from 'zod'
import { AppError, identity, type Principal } from './core.js'
import type { IntrospectionOptions } from './introspection.js'
import type { GatewayEvent } from './tenant.js'

type Operation = GatewayEvent['operation']
type MaybeAsync<T> = T | Promise<T>
type Subject = Parameters<IntrospectionOptions['resolvePrincipal']>[0]

export interface OrganizationProvider {
  issuer: string
  clientId: string
  /** Map a verified subject to a stable employee ID in this tenant. Deny ambiguous matches. */
  resolveUser: (subject: string, signal: AbortSignal) => MaybeAsync<string | null>
}

export interface OrganizationMember extends Principal {
  active: boolean
  department: string
  position: string
  roles: readonly string[]
  groups: readonly string[]
  /** Explicit employee consent for a host-bound agent. Expiry is Unix milliseconds. */
  delegations?: readonly {
    agent: string
    expiresAt: number
    operations: readonly Operation[]
    resources: readonly string[]
  }[]
}

interface Conditions {
  role: string
  department?: string
  position?: string
  group?: string
}

export interface OrganizationOptions {
  tenant: string
  member: (who: Principal, signal: AbortSignal) => MaybeAsync<OrganizationMember | null>
  lookup?: IntrospectionOptions['resolvePrincipal']
  grants: readonly (Conditions & { operations: readonly Operation[] })[]
  resources?: readonly (Conditions & {
    resource: string
    scope: 'own' | 'department' | 'tenant'
    fields: readonly string[]
  })[]
  /** Require an active delegation on every decision when set. Never use a request parameter. */
  agent?: string
  timeoutMs?: number
}

type Scalar = string | number | boolean | null
const id = z
  .string()
  .min(1)
  .max(1024)
  .refine((s) => s.trim() === s && !/[\p{Cc}\p{Cf}\p{Surrogate}]/u.test(s))
const operation = z.enum(['run', 'team', 'chat', 'search', 'ask', 'sync'])
const principal = z.strictObject({ tenant: id, user: id })
const subject = z.strictObject({ issuer: id, clientId: id, subject: id })
const memberSchema = z.strictObject({
  tenant: id,
  user: id,
  department: id,
  position: id,
  active: z.literal(true),
  roles: z.array(id),
  groups: z.array(id),
  delegations: z
    .array(
      z.strictObject({
        agent: id,
        expiresAt: z.int().positive(),
        operations: z.array(operation),
        resources: z.array(id),
      }),
    )
    .optional(),
})
const conditions = {
  role: id,
  department: id.optional(),
  position: id.optional(),
  group: id.optional(),
}
const field = id.refine((s) => !['__proto__', 'constructor', 'prototype'].includes(s))
const optionsSchema = z.strictObject({
  tenant: id,
  member: z.custom<OrganizationOptions['member']>((f) => typeof f === 'function'),
  lookup: z
    .custom<IntrospectionOptions['resolvePrincipal']>((f) => typeof f === 'function')
    .optional(),
  grants: z.array(z.strictObject({ ...conditions, operations: z.array(operation).min(1) })),
  resources: z
    .array(
      z.strictObject({
        ...conditions,
        resource: id,
        scope: z.enum(['own', 'department', 'tenant']),
        fields: z.array(field).min(1),
      }),
    )
    .optional(),
  agent: id.optional(),
  timeoutMs: z.int().positive().max(60000).default(3000),
})

function configure<T>(parse: () => T) {
  try {
    return parse()
  } catch {
    throw new AppError('INVALID_INPUT', 'Invalid organization policy')
  }
}

/** Route by the verified issuer AND caller application. No fallback to email or display name. */
export function organizationLookup(
  tenant: string,
  providers: readonly OrganizationProvider[],
): IntrospectionOptions['resolvePrincipal'] {
  const routes = configure(() => {
    id.parse(tenant)
    const rows = z
      .array(
        z.strictObject({
          issuer: id,
          clientId: id,
          resolveUser: z.custom<OrganizationProvider['resolveUser']>(
            (v) => typeof v === 'function',
          ),
        }),
      )
      .min(1)
      .parse(providers)
    const map = new Map(rows.map((p) => [JSON.stringify([p.issuer, p.clientId]), p.resolveUser]))
    if (map.size !== rows.length) throw Error()
    return map
  })
  return async (input, signal) => {
    try {
      const { issuer, clientId, subject: sub } = subject.parse(input)
      const resolve = routes.get(JSON.stringify([issuer, clientId]))
      if (!resolve || signal.aborted) return null
      const user = id.parse(await resolve(sub, signal))
      return signal.aborted ? null : identity({ tenant, user })
    } catch {
      return null
    }
  }
}

// A directory failure must not disclose backend errors or leave a gateway slot occupied.
async function bounded<T>(
  ms: number,
  external: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T | null>,
): Promise<T | null> {
  const deadline = AbortSignal.timeout(ms)
  const signal = external ? AbortSignal.any([external, deadline]) : deadline
  if (signal.aborted) return null
  let cancel: () => void
  const stopped = new Promise<null>((resolve) => {
    cancel = () => resolve(null)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    const result = await Promise.race([run(signal), stopped])
    return signal.aborted ? null : result
  } catch {
    return null
  } finally {
    signal.removeEventListener('abort', cancel!)
  }
}

function matches(member: OrganizationMember, rule: Conditions) {
  return (
    member.roles.includes(rule.role) &&
    (rule.department === undefined || rule.department === member.department) &&
    (rule.position === undefined || rule.position === member.position) &&
    (rule.group === undefined || member.groups.includes(rule.group))
  )
}

/** Only read own data properties. Never invoke a getter or pass along a nested object. */
function own(row: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(row, key)?.value
}

/** One trusted tenant policy. Directory state is refreshed at every authorization point. */
export function createOrganizationPolicy(input: OrganizationOptions) {
  const {
    tenant,
    member,
    lookup,
    grants,
    resources = [],
    agent,
    timeoutMs,
  } = configure(() => optionsSchema.parse(input))

  async function current(input: Principal, signal: AbortSignal) {
    const who = identity(principal.parse(input))
    if (who.tenant !== tenant || signal.aborted) return null
    const m = memberSchema.parse(await member(who, signal))
    return m.tenant === tenant && m.user === who.user ? m : null
  }

  function resolvePrincipal(input: Subject, external?: AbortSignal) {
    return bounded(timeoutMs, external, async (signal) => {
      if (!lookup) return null
      const who = await lookup(Object.freeze(subject.parse(input)), signal)
      const m = who && (await current(who, signal))
      return m && identity(m)
    })
  }

  async function authorizeOperation(who: Principal, op: Operation, external?: AbortSignal) {
    const m = await bounded(timeoutMs, external, (signal) => current(who, signal))
    if (!m || !grants.some((rule) => rule.operations.includes(op) && matches(m, rule))) return false
    return (
      agent === undefined ||
      !!m.delegations?.some(
        (d) => d.agent === agent && d.expiresAt > Date.now() && d.operations.includes(op),
      )
    )
  }

  async function project(
    who: Principal,
    resource: string,
    row: object,
    external?: AbortSignal,
  ): Promise<Readonly<Record<string, Scalar>> | null> {
    const m = await bounded(timeoutMs, external, (signal) => current(who, signal))
    if (
      !m ||
      (agent !== undefined &&
        !m.delegations?.some(
          (d) => d.agent === agent && d.expiresAt > Date.now() && d.resources.includes(resource),
        ))
    )
      return null
    try {
      if (!row || typeof row !== 'object' || Array.isArray(row) || own(row, 'tenant') !== tenant)
        return null
      const owner = own(row, 'owner')
      const department = own(row, 'department')
      const result: Record<string, Scalar> = {}
      for (const rule of resources) {
        if (rule.resource !== resource || !matches(m, rule)) continue
        if (rule.scope === 'own' && owner !== m.user) continue
        if (rule.scope === 'department' && department !== m.department) continue
        for (const key of rule.fields) {
          const value = own(row, key)
          if (
            value === null ||
            typeof value === 'boolean' ||
            typeof value === 'string' ||
            (typeof value === 'number' && Number.isFinite(value))
          )
            result[key] = value
        }
      }
      return Object.keys(result).length ? Object.freeze(result) : null
    } catch {
      return null
    }
  }

  return Object.freeze({ tenant, resolvePrincipal, authorizeOperation, project })
}
