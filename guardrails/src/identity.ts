/**
 * Agent-on-behalf-of identity, bounded delegation, RBAC/ABAC and approval
 * authority (P0c). Structural and offline; no OIDC/SCIM network clients.
 */
import { GuardrailError } from './errors.js'
import { cloneJson, fail, isPlainObject } from './internal.js'

const MAX_CHAIN = 16
const MAX_ROLES = 64
const MAX_PERMISSIONS = 64
const MAX_ATTRIBUTES = 64

export interface GuardrailDelegationTarget {
  agent?: string
  user?: string
  tenant?: string
  roles?: string | readonly string[]
}

export interface GuardrailAgentIdentityOptions {
  agent: string
  user?: string
  tenant: string
  delegatedBy?: string | { user?: string; agent?: string; tenant?: string }
  delegationChain?: readonly (string | { user?: string; agent?: string; tenant?: string; id?: string })[]
  roles?: string | readonly string[]
  permissions?: string | readonly string[]
  attributes?: Record<string, unknown>
  claims?: Record<string, unknown>
  service?: boolean | string
}

export interface GuardrailOnBehalfOf {
  tenant: string
  user: string
  agent: string
  roles: string[]
  permissions: string[]
  attributes: Record<string, unknown>
  claims: Record<string, unknown>
  service: boolean
  serviceName?: string
  delegatedBy?: string
  delegationChain: Array<string | { user?: string; agent?: string; tenant?: string; id?: string }>
}

export interface GuardrailAgentIdentity extends GuardrailOnBehalfOf {
  onBehalfOf(): GuardrailOnBehalfOf
  delegate(to: string | GuardrailDelegationTarget, options?: { roles?: string | readonly string[] }): GuardrailAgentIdentity
  authorize(tool: string, options?: GuardrailAuthorizationOptions): boolean
  canApprove(request: GuardrailApprovalRequest): boolean
}

export interface GuardrailAuthorizationOptions {
  tenant?: string
  roles?: string | readonly string[] | { any?: readonly string[]; all?: readonly string[] }
  role?: string
  allRoles?: string | readonly string[]
  rolesAll?: string | readonly string[]
  permissions?: string | readonly string[]
  permission?: string
  attributes?: Record<string, unknown> | ((principal: GuardrailOnBehalfOf, tool: string) => boolean)
  tools?: string | readonly string[]
  allowedTools?: string | readonly string[]
  toolPatterns?: string | readonly string[]
}

export interface GuardrailApprovalRequest {
  tenant?: string
  owner?: string | { user?: string; agent?: string; tenant?: string; id?: string }
  requester?: string | { user?: string; agent?: string; tenant?: string; id?: string }
  approvedBy?: readonly (string | { user?: string; agent?: string; tenant?: string; id?: string })[]
  approved?: readonly (string | { user?: string; agent?: string; tenant?: string; id?: string })[]
  previousApprovers?: readonly (string | { user?: string; agent?: string; tenant?: string; id?: string })[]
  roles?: string | readonly string[]
  approverRoles?: string | readonly string[]
  requiredRoles?: string | readonly string[]
  reviewers?: string | readonly string[]
  users?: string | readonly string[]
  approvers?: string | readonly string[]
  chain?: readonly Record<string, unknown>[]
  levels?: readonly Record<string, unknown>[]
  steps?: readonly Record<string, unknown>[]
  level?: number | string
  step?: number | string
  requiredCount?: number
  outcome?: string
  [key: string]: unknown
}

interface NormalizedIdentity {
  tenant: string
  user: string
  agent: string
  roles: string[]
  permissions: string[]
  attributes: Record<string, unknown>
  claims: Record<string, unknown>
  service: boolean
  serviceName?: string
  delegatedBy?: string
  delegationChain: Array<string | { user?: string; agent?: string; tenant?: string; id?: string }>
  chainRaw: Array<string | { user?: string; agent?: string; tenant?: string; id?: string }>
}

const SECRET_CLAIM_KEY = /(?:access_token|refresh_token|id_token|client_secret|password|credential|authorization)/i

function invalid(detail: string): never {
  fail('INVALID_INPUT', detail)
}

function denied(detail: string): never {
  fail('DENIED', detail)
}

function text(value: unknown, detail: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function optionalText(value: unknown, detail: string, max = 256): string | undefined {
  if (value === undefined) return undefined
  return text(value, detail, max)
}

function stringList(value: unknown, detail: string, max = MAX_ROLES): string[] {
  if (value === undefined) return []
  const raw = typeof value === 'string' ? value.split(/[\s,]+/).filter(Boolean) : value
  if (!Array.isArray(raw) || raw.length > max) invalid(detail)
  const output: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || item.length > 256 || /[\u0000-\u001f\u007f]/.test(item)) invalid(detail)
    if (!output.includes(item)) output.push(item)
  }
  return output
}

function plainObject(value: unknown, detail: string): Record<string, unknown> {
  if (!isPlainObject(value)) invalid(detail)
  return value
}

function sanitizeClaims(value: unknown): Record<string, unknown> {
  if (value === undefined) return {}
  if (!isPlainObject(value)) invalid('identity.claims')
  let cloned: Record<string, unknown>
  try {
    cloned = cloneJson(value, 'INVALID_INPUT', 'identity.claims') as Record<string, unknown>
  } catch {
    invalid('identity.claims')
  }
  for (const key of Object.keys(cloned)) if (SECRET_CLAIM_KEY.test(key)) delete cloned[key]
  return cloned
}

function chainLabel(entry: string | { user?: string; agent?: string; tenant?: string; id?: string }): string {
  if (typeof entry === 'string') return entry
  return entry.agent ?? entry.id ?? entry.user ?? ''
}

function chainEntryIdentity(entry: string | { user?: string; agent?: string; tenant?: string; id?: string }): string[] {
  if (typeof entry === 'string') return entry.trim() ? [entry] : []
  const ids: string[] = []
  for (const key of ['agent', 'user', 'id'] as const) {
    if (typeof entry[key] === 'string' && entry[key]!.trim()) ids.push(entry[key]!)
  }
  return ids
}

function validateChain(
  raw: unknown,
  tenant: string,
  agent: string,
  user: string,
  detail: string,
): Array<string | { user?: string; agent?: string; tenant?: string; id?: string }> {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) invalid(detail)
  if (raw.length > MAX_CHAIN) fail('DELEGATION_LIMIT', detail)
  const output: Array<string | { user?: string; agent?: string; tenant?: string; id?: string }> = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const value = text(entry, detail)
      if (seen.has(value)) invalid(detail)
      if (value === agent) invalid(detail)
      seen.add(value)
      output.push(value)
      continue
    }
    if (!isPlainObject(entry)) invalid(detail)
    for (const key of Object.keys(entry)) {
      if (!['user', 'agent', 'tenant', 'id'].includes(key)) invalid(detail)
    }
    const item: { user?: string; agent?: string; tenant?: string; id?: string } = {}
    for (const key of ['user', 'agent', 'tenant', 'id'] as const) {
      if (entry[key] !== undefined) item[key] = text(entry[key], detail)
    }
    if (!item.user && !item.agent && !item.id) invalid(detail)
    if (item.tenant !== undefined && item.tenant !== tenant) invalid(detail)
    const ids = chainEntryIdentity(item)
    for (const id of ids) {
      if (id === agent) invalid(detail)
      if (seen.has(id)) invalid(detail)
      seen.add(id)
    }
    output.push(item)
  }
  return output
}

function normalizeIdentityValue(value: unknown, strict: boolean): NormalizedIdentity {
  const failFn: (detail: string) => never = strict ? invalid : denied
  if (!isPlainObject(value)) failFn('identity')
  if (typeof value.tenant !== 'string' || !value.tenant.trim() || value.tenant.length > 256 || /[\u0000-\u001f\u007f]/.test(value.tenant))
    failFn('identity.tenant')
  if (typeof value.user !== 'string' || !value.user.trim() || value.user.length > 256 || /[\u0000-\u001f\x7f]/.test(value.user))
    failFn('identity.user')
  const agent = value.agent === undefined && !strict ? value.user : value.agent
  if (typeof agent !== 'string' || !agent.trim() || agent.length > 256 || /[\u0000-\u001f\x7f]/.test(agent))
    failFn('identity.agent')
  const serviceRaw = value.service
  const service = serviceRaw === true || typeof serviceRaw === 'string' && serviceRaw.trim().length > 0
  const roles = value.roles === undefined ? [] : stringList(value.roles, 'identity.roles')
  const permissions = value.permissions === undefined ? [] : stringList(value.permissions, 'identity.permissions', MAX_PERMISSIONS)
  const attributes = value.attributes === undefined ? {} : plainObject(value.attributes, 'identity.attributes')
  const claims = value.claims === undefined ? {} : plainObject(value.claims, 'identity.claims')
  return {
    tenant: value.tenant,
    user: value.user,
    agent,
    roles,
    permissions,
    attributes: { ...attributes },
    claims: { ...claims },
    service,
    ...(typeof serviceRaw === 'string' && serviceRaw.trim() && { serviceName: serviceRaw }),
    ...(typeof value.serviceName === 'string' && value.serviceName.trim() && { serviceName: value.serviceName }),
    delegationChain: [],
    chainRaw: [],
  }
}

function normalizeExisting(principal: unknown): NormalizedIdentity {
  const normalized = normalizeIdentityValue(principal, false)
  const chain = (principal as { delegationChain?: unknown }).delegationChain
  if (chain !== undefined) {
    if (!Array.isArray(chain) || chain.length > MAX_CHAIN) denied('identity.delegationChain')
    const output: NormalizedIdentity['delegationChain'] = []
    for (const entry of chain) {
      if (typeof entry === 'string' && entry.trim()) output.push(entry)
      else if (isPlainObject(entry)) output.push({ ...(entry as { user?: string; agent?: string; tenant?: string; id?: string }) })
      else denied('identity.delegationChain')
    }
    normalized.delegationChain = output
    normalized.chainRaw = output
  } else {
    normalized.delegationChain = []
    normalized.chainRaw = []
  }
  const delegatedBy = (principal as { delegatedBy?: unknown }).delegatedBy
  if (typeof delegatedBy === 'string' && delegatedBy.trim()) normalized.delegatedBy = delegatedBy
  return normalized
}

function validateIdentityOptions(options: unknown): NormalizedIdentity {
  if (!isPlainObject(options)) invalid('identity')
  for (const key of Object.keys(options)) {
    if (!['agent', 'user', 'tenant', 'delegatedBy', 'delegationChain', 'roles', 'permissions', 'attributes', 'claims', 'service'].includes(key))
      invalid('identity')
  }
  const tenant = text(options.tenant, 'identity.tenant')
  const agent = text(options.agent, 'identity.agent')
  const serviceRaw = options.service
  if (serviceRaw !== undefined && typeof serviceRaw !== 'boolean' && (typeof serviceRaw !== 'string' || !serviceRaw.trim()))
    invalid('identity.service')
  const service = serviceRaw === true || typeof serviceRaw === 'string'
  const user = options.user === undefined ? (service ? agent : undefined) : text(options.user, 'identity.user')
  if (!user) invalid('identity.user')
  const chain = validateChain(options.delegationChain, tenant, agent, user, 'identity.delegationChain')
  let delegatedBy: string | undefined
  if (options.delegatedBy !== undefined) {
    if (typeof options.delegatedBy === 'string') delegatedBy = text(options.delegatedBy, 'identity.delegatedBy')
    else if (isPlainObject(options.delegatedBy)) {
      if (options.delegatedBy.tenant !== undefined && options.delegatedBy.tenant !== tenant) invalid('identity.delegatedBy')
      delegatedBy = optionalText(options.delegatedBy.user, 'identity.delegatedBy') ??
        optionalText(options.delegatedBy.agent, 'identity.delegatedBy') ?? invalid('identity.delegatedBy')
    } else invalid('identity.delegatedBy')
    if (delegatedBy === agent && delegatedBy !== user) invalid('identity.delegatedBy')
    if (delegatedBy !== user && chain.some((entry) => chainEntryIdentity(entry).includes(delegatedBy!))) {
      // A direct delegator already in the chain is allowed only if it is the immediate tail/user.
      if (chainLabel(chain[chain.length - 1]) !== delegatedBy) invalid('identity.delegatedBy')
    }
  } else if (chain.length) {
    delegatedBy = chainLabel(chain[chain.length - 1])
  }
  if (chain.length && chain.some((entry) => chainEntryIdentity(entry).includes(user))) {
    // The human user is the root of an on-behalf-of chain; it must not appear twice.
    if (chain.filter((entry) => chainEntryIdentity(entry).includes(user)).length > 1) invalid('identity.delegationChain')
  }
  const roles = options.roles === undefined ? [] : stringList(options.roles, 'identity.roles')
  const permissions = options.permissions === undefined ? [] : stringList(options.permissions, 'identity.permissions', MAX_PERMISSIONS)
  const attributes = options.attributes === undefined ? {} : plainObject(options.attributes, 'identity.attributes')
  const claims = sanitizeClaims(options.claims)
  return {
    tenant, user, agent, roles, permissions,
    attributes: { ...attributes }, claims, service,
    ...(typeof serviceRaw === 'string' && { serviceName: serviceRaw }),
    ...(delegatedBy !== undefined && { delegatedBy }),
    delegationChain: chain,
    chainRaw: chain,
  }
}

function viewOf(identity: NormalizedIdentity): GuardrailOnBehalfOf {
  return Object.freeze({
    tenant: identity.tenant,
    user: identity.user,
    agent: identity.agent,
    roles: Object.freeze([...identity.roles]) as unknown as string[],
    permissions: Object.freeze([...identity.permissions]) as unknown as string[],
    attributes: Object.freeze({ ...identity.attributes }) as Record<string, unknown>,
    claims: Object.freeze({ ...identity.claims }) as Record<string, unknown>,
    service: identity.service,
    ...(identity.serviceName !== undefined && { serviceName: identity.serviceName }),
    ...(identity.delegatedBy !== undefined && { delegatedBy: identity.delegatedBy }),
    delegationChain: Object.freeze([...identity.delegationChain]) as unknown as GuardrailOnBehalfOf['delegationChain'],
  })
}

function fromNormalized(identity: NormalizedIdentity): GuardrailAgentIdentity {
  const view = viewOf(identity)
  const object = {
    ...view,
    onBehalfOf: () => view,
    delegate: (to: string | GuardrailDelegationTarget, options?: { roles?: string | readonly string[] }) =>
      delegate(object, to, options),
    authorize: (tool: string, options?: GuardrailAuthorizationOptions) => authorize(object, tool, options),
    canApprove: (request: GuardrailApprovalRequest) => canApprove(object, request),
  }
  return Object.freeze(object)
}

/** Create an agent-on-behalf-of / service identity. Malformed config fails INVALID_INPUT. */
export function createAgentIdentity(options: GuardrailAgentIdentityOptions): GuardrailAgentIdentity {
  return fromNormalized(validateIdentityOptions(options))
}

export function createServiceIdentity(options: Omit<GuardrailAgentIdentityOptions, 'service'> & { name?: string; id?: string }): GuardrailAgentIdentity {
  if (!isPlainObject(options)) invalid('identity')
  const agent = options.agent ?? options.id ?? options.name
  if (typeof agent !== 'string' || !agent.trim()) invalid('identity.agent')
  const { name: _name, id: _id, ...rest } = options
  return createAgentIdentity({ ...rest, agent, user: options.user ?? agent, service: true })
}

export const createGuardrailIdentity = createAgentIdentity

/** Return the human view of an agent-on-behalf-of identity (or the principal itself). */
export function onBehalfOf(principal: GuardrailOnBehalfOf | GuardrailAgentIdentity): GuardrailOnBehalfOf {
  return viewOf(normalizeExisting(principal))
}

function normalizeTarget(to: unknown): { agent: string; user?: string; tenant?: string; roles?: string[] } {
  if (typeof to === 'string') return { agent: text(to, 'identity.delegate.to') }
  if (!isPlainObject(to)) invalid('identity.delegate.to')
  for (const key of Object.keys(to)) {
    if (!['agent', 'user', 'tenant', 'roles'].includes(key)) invalid('identity.delegate.to')
  }
  return {
    agent: text(to.agent, 'identity.delegate.to.agent'),
    ...(to.user !== undefined && { user: text(to.user, 'identity.delegate.to.user') }),
    ...(to.tenant !== undefined && { tenant: text(to.tenant, 'identity.delegate.to.tenant') }),
    ...(to.roles !== undefined && { roles: stringList(to.roles, 'identity.delegate.to.roles') }),
  }
}

/** Delegate an agent identity to another agent without widening roles, changing user/tenant, or self-delegating. */
export function delegate(
  principal: GuardrailOnBehalfOf | GuardrailAgentIdentity,
  to: string | GuardrailDelegationTarget,
  options: { roles?: string | readonly string[] } = {},
): GuardrailAgentIdentity {
  const from = normalizeExisting(principal)
  if (from.service) denied('Service accounts cannot delegate')
  if (!isPlainObject(options)) invalid('identity.delegate.options')
  for (const key of Object.keys(options)) if (key !== 'roles') invalid('identity.delegate.options')
  const target = normalizeTarget(to)
  if (target.tenant !== undefined && target.tenant !== from.tenant) denied('Cross-tenant delegation denied')
  if (target.user !== undefined && target.user !== from.user) denied('Delegation cannot change the human user')
  if (target.agent === from.agent || target.agent === from.user) denied('Self-delegation denied')
  const existingChainIds = new Set(from.delegationChain.flatMap((entry) => chainEntryIdentity(entry)))
  if (existingChainIds.has(target.agent) || existingChainIds.has(from.agent)) denied('Delegation cycle denied')
  if (from.delegationChain.length + 1 > MAX_CHAIN) fail('DELEGATION_LIMIT', 'Delegation chain is too long')
  const requestedRoles = options.roles !== undefined ? stringList(options.roles, 'identity.delegate.roles')
    : target.roles !== undefined ? target.roles : [...from.roles]
  if (requestedRoles.some((role) => !from.roles.includes(role))) denied('Delegation cannot widen roles')
  const chain = [...from.delegationChain, from.agent]
  return fromNormalized({
    tenant: from.tenant,
    user: from.user,
    agent: target.agent,
    roles: requestedRoles,
    permissions: [...from.permissions],
    attributes: { ...from.attributes },
    claims: { ...from.claims },
    service: false,
    delegatedBy: from.agent,
    delegationChain: chain,
    chainRaw: chain,
  })
}

function patternMatcher(pattern: string): (tool: string) => boolean {
  if (/[\^$[\](){}|\\]|\.\*/.test(pattern)) {
    try {
      const regex = new RegExp(pattern)
      return (tool) => regex.test(tool)
    } catch {
      invalid('identity.authorize.tools')
    }
  }
  if (/[*?]/.test(pattern)) {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
    return (tool) => new RegExp('^' + escaped + '$').test(tool)
  }
  return (tool) => tool === pattern
}

function claimPath(record: Record<string, unknown>, key: string): unknown {
  if (Object.hasOwn(record, key)) return record[key]
  if (!key.includes('.')) return undefined
  let current: unknown = record
  for (const part of key.split('.')) {
    if (!isPlainObject(current) || !Object.hasOwn(current, part)) return undefined
    current = current[part]
  }
  return current
}

function attributeValue(identity: NormalizedIdentity, key: string): unknown {
  for (const source of [identity.attributes, identity.claims]) {
    const value = claimPath(source, key)
    if (value !== undefined) return value
  }
  if (key === 'tenant' || key === 'user' || key === 'agent' || key === 'service') return (identity as unknown as Record<string, unknown>)[key]
  if (key.startsWith('roles.') || key === 'roles') return key === 'roles' ? identity.roles : undefined
  return undefined
}

function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => sameJson(item, b[index]))
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aKeys = Object.keys(a as object)
    const bKeys = Object.keys(b as object)
    if (aKeys.length !== bKeys.length) return false
    return aKeys.every((key) => Object.hasOwn(b, key) && sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  }
  return false
}

function matchAttribute(actual: unknown, expected: unknown): boolean {
  if (isPlainObject(expected)) {
    const operators = ['eq', 'equals', 'in', 'contains', 'gte', 'gt', 'lte', 'lt', 'exists', 'startsWith', 'endsWith', 'regex', 'matches']
    if (Object.keys(expected).some((key) => operators.includes(key))) {
      for (const [key, operand] of Object.entries(expected)) {
        switch (key) {
          case 'eq':
          case 'equals':
            if (!sameJson(actual, operand)) return false
            break
          case 'in':
            if (!Array.isArray(operand) || !operand.some((item) => sameJson(actual, item))) return false
            break
          case 'contains':
            if (typeof actual === 'string' && typeof operand === 'string') {
              if (!actual.includes(operand)) return false
            } else if (Array.isArray(actual)) {
              if (!actual.some((item) => sameJson(item, operand))) return false
            } else return false
            break
          case 'gte':
            if (typeof actual !== 'number' || typeof operand !== 'number' || actual < operand) return false
            break
          case 'gt':
            if (typeof actual !== 'number' || typeof operand !== 'number' || actual <= operand) return false
            break
          case 'lte':
            if (typeof actual !== 'number' || typeof operand !== 'number' || actual > operand) return false
            break
          case 'lt':
            if (typeof actual !== 'number' || typeof operand !== 'number' || actual >= operand) return false
            break
          case 'exists':
            if (operand !== true && operand !== false) return false
            if (operand !== (actual !== undefined)) return false
            break
          case 'startsWith':
            if (typeof actual !== 'string' || typeof operand !== 'string' || !actual.startsWith(operand)) return false
            break
          case 'endsWith':
            if (typeof actual !== 'string' || typeof operand !== 'string' || !actual.endsWith(operand)) return false
            break
          case 'regex':
          case 'matches':
            if (typeof actual !== 'string' || typeof operand !== 'string') return false
            try {
              if (!new RegExp(operand).test(actual)) return false
            } catch {
              return false
            }
            break
          default:
            return false
        }
      }
      return true
    }
  }
  return sameJson(actual, expected)
}

/** Minimal RBAC/ABAC: optional role/permission/tool checks and attribute predicates. Never widens roles. */
export function authorize(
  principal: GuardrailOnBehalfOf | GuardrailAgentIdentity,
  tool: string,
  options: GuardrailAuthorizationOptions = {},
): boolean {
  const identity = normalizeExisting(principal)
  if (typeof tool !== 'string' || !tool.trim() || tool.length > 256) invalid('identity.authorize.tool')
  if (!isPlainObject(options)) invalid('identity.authorize')
  for (const key of Object.keys(options)) {
    if (!['tenant', 'roles', 'role', 'allRoles', 'rolesAll', 'permissions', 'permission', 'attributes', 'tools', 'allowedTools', 'toolPatterns'].includes(key))
      invalid('identity.authorize')
  }
  if (options.tenant !== undefined && options.tenant !== identity.tenant) return false
  const requiredAny = new Set<string>()
  const requiredAll = new Set<string>()
  if (options.roles !== undefined) {
    if (isPlainObject(options.roles)) {
      if (Object.keys(options.roles).some((key) => key !== 'any' && key !== 'all')) invalid('identity.authorize.roles')
      if (options.roles.any !== undefined) for (const role of stringList(options.roles.any, 'identity.authorize.roles')) requiredAny.add(role)
      if (options.roles.all !== undefined) for (const role of stringList(options.roles.all, 'identity.authorize.roles')) requiredAll.add(role)
      if (!requiredAny.size && !requiredAll.size) invalid('identity.authorize.roles')
    } else {
      for (const role of stringList(options.roles, 'identity.authorize.roles')) requiredAny.add(role)
    }
  }
  if (options.role !== undefined) for (const role of stringList(options.role, 'identity.authorize.roles', 1)) requiredAny.add(role)
  for (const value of [options.allRoles, options.rolesAll]) {
    if (value !== undefined) for (const role of stringList(value, 'identity.authorize.roles')) requiredAll.add(role)
  }
  if (requiredAny.size && ![...requiredAny].some((role) => identity.roles.includes(role))) return false
  if (requiredAll.size && ![...requiredAll].every((role) => identity.roles.includes(role))) return false
  const requiredPermissions: string[] = []
  for (const value of [options.permissions, options.permission]) {
    if (value !== undefined) for (const permission of stringList(value, 'identity.authorize.permissions', MAX_PERMISSIONS)) {
      if (!requiredPermissions.includes(permission)) requiredPermissions.push(permission)
    }
  }
  if (requiredPermissions.length) {
    const granted = new Set<string>([...identity.permissions])
    for (const source of [identity.claims.permissions, identity.claims.scope, identity.claims.scp]) {
      if (source === undefined) continue
      for (const permission of stringList(source, 'identity.permissions', MAX_PERMISSIONS)) granted.add(permission)
    }
    if (!granted.has('*') && !requiredPermissions.every((permission) => granted.has(permission))) return false
  }
  const toolPatterns: string[] = []
  for (const value of [options.tools, options.allowedTools, options.toolPatterns]) {
    if (value === undefined) continue
    if (typeof value === 'string') toolPatterns.push(value)
    else if (Array.isArray(value)) for (const item of value) if (typeof item === 'string' && item.trim()) toolPatterns.push(item)
    else invalid('identity.authorize.tools')
  }
  if (toolPatterns.length && !toolPatterns.some((pattern) => patternMatcher(pattern)(tool))) return false
  if (options.attributes !== undefined) {
    if (typeof options.attributes === 'function') {
      const result = options.attributes(viewOf(identity), tool)
      if (typeof result !== 'boolean') invalid('identity.authorize.attributes')
      if (!result) return false
    } else {
      const attributes = plainObject(options.attributes, 'identity.authorize.attributes')
      for (const [key, expected] of Object.entries(attributes)) {
        if (!matchAttribute(attributeValue(identity, key), expected)) return false
      }
    }
  }
  return true
}

function collectEligibility(source: Record<string, unknown>, request: GuardrailApprovalRequest): { users: string[]; roles: string[] } {
  const users: string[] = []
  const roles: string[] = []
  const addUsers = (value: unknown) => {
    if (value === undefined) return
    for (const user of stringList(value, 'identity.approval.reviewers')) if (!users.includes(user)) users.push(user)
  }
  const addRoles = (value: unknown) => {
    if (value === undefined) return
    for (const role of stringList(value, 'identity.approval.roles')) if (!roles.includes(role)) roles.push(role)
  }
  addUsers(source.reviewers)
  addUsers(source.users)
  addUsers(source.approvers)
  addRoles(source.roles)
  addRoles(source.role)
  addUsers(request.reviewers)
  addUsers(request.users)
  addUsers(request.approvers)
  addRoles(request.approverRoles)
  addRoles(request.requiredRoles)
  if (!roles.length) addRoles(request.roles)
  return { users, roles }
}

function approvedIdentities(request: GuardrailApprovalRequest): { users: Set<string>; agents: Set<string>; raw: Set<string> } {
  const users = new Set<string>()
  const agents = new Set<string>()
  const raw = new Set<string>()
  const lists = [request.approvedBy, request.approved, request.previousApprovers]
  for (const list of lists) {
    if (list === undefined) continue
    if (!Array.isArray(list)) invalid('identity.approval.approvedBy')
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        raw.add(item)
      } else if (isPlainObject(item)) {
        for (const key of ['user', 'id'] as const) if (typeof item[key] === 'string' && item[key]!.trim()) users.add(item[key]!)
        if (typeof item.agent === 'string' && item.agent.trim()) agents.add(item.agent)
      } else invalid('identity.approval.approvedBy')
    }
  }
  return { users, agents, raw }
}

function isEligible(identity: NormalizedIdentity, source: Record<string, unknown>, request: GuardrailApprovalRequest): boolean {
  const { users, roles } = collectEligibility(source, request)
  if (!users.length && !roles.length) return true
  if (users.length && (users.includes(identity.user) || users.includes(identity.agent))) return true
  if (roles.length && roles.some((role) => identity.roles.includes(role))) return true
  return false
}

/** Approval authority: same tenant, non-service human/agent, never owner/requester/self, distinct from prior approvers. */
export function canApprove(
  principal: GuardrailOnBehalfOf | GuardrailAgentIdentity,
  request: GuardrailApprovalRequest,
): boolean {
  let identity: NormalizedIdentity
  try {
    identity = normalizeExisting(principal)
  } catch {
    return false
  }
  if (!isPlainObject(request)) return false
  if (identity.service) return false
  if (request.tenant !== undefined && request.tenant !== identity.tenant) return false
  const ownerSources = [request.owner, request.requester]
  const ownerIds: string[] = []
  for (const owner of ownerSources) {
    if (owner === undefined) continue
    if (typeof owner === 'string' && owner.trim()) ownerIds.push(owner)
    else if (isPlainObject(owner)) {
      if (owner.tenant !== undefined && owner.tenant !== identity.tenant) return false
      for (const key of ['user', 'agent', 'id'] as const) {
        if (typeof owner[key] === 'string' && owner[key]!.trim()) ownerIds.push(owner[key]!)
      }
    } else return false
  }
  const selfIds = new Set<string>([identity.user, identity.agent])
  for (const entry of identity.delegationChain) for (const id of chainEntryIdentity(entry)) selfIds.add(id)
  if (identity.delegatedBy) selfIds.add(identity.delegatedBy)
  for (const owner of ownerIds) if (selfIds.has(owner)) return false
  const approved = approvedIdentities(request)
  if (approved.users.has(identity.user) || approved.agents.has(identity.agent) || approved.raw.has(identity.user) || approved.raw.has(identity.agent)) return false
  for (const entry of identity.delegationChain) {
    for (const id of chainEntryIdentity(entry)) if (approved.raw.has(id) || approved.users.has(id) || approved.agents.has(id)) return false
  }
  const chainRaw = request.chain ?? request.levels ?? request.steps
  if (chainRaw !== undefined) {
    if (!Array.isArray(chainRaw) || chainRaw.length === 0) return false
    const rawLevel = request.level ?? request.step
    let levels: Record<string, unknown>[]
    if (rawLevel === undefined) {
      if (chainRaw.length === 1) levels = [chainRaw[0] as Record<string, unknown>]
      else levels = chainRaw as Record<string, unknown>[]
    } else {
      let index: number | undefined
      if (typeof rawLevel === 'number' && Number.isInteger(rawLevel)) {
        if (rawLevel >= 1 && rawLevel <= chainRaw.length) index = rawLevel - 1
        else if (rawLevel === 0) index = 0
      } else if (typeof rawLevel === 'string' && /^\d+$/.test(rawLevel)) {
        const parsed = Number(rawLevel)
        if (parsed >= 1 && parsed <= chainRaw.length) index = parsed - 1
      }
      if (index === undefined) return false
      levels = [chainRaw[index] as Record<string, unknown>]
    }
    for (const level of levels) {
      if (!isPlainObject(level)) return false
      if (!isEligible(identity, level, request)) continue
      return true
    }
    return false
  }
  return isEligible(identity, request, request)
}

function oidcTenant(claims: Record<string, unknown>): unknown {
  return claims.tenant ?? claims.tenantId ?? claims.tenant_id ?? claims.tid ?? claims.org_id ?? claims.orgId
}

function oidcUser(claims: Record<string, unknown>): unknown {
  return claims.sub ?? claims.user ?? claims.userId ?? claims.user_id ?? claims.id ?? claims.preferred_username ?? claims.email
}

function oidcRoles(claims: Record<string, unknown>): string[] {
  const roles: string[] = []
  const add = (value: unknown) => {
    if (typeof value === 'string') {
      for (const role of value.split(/[\s,]+/).filter(Boolean)) if (!roles.includes(role)) roles.push(role)
    } else if (Array.isArray(value)) {
      for (const role of value) if (typeof role === 'string' && role.trim() && !roles.includes(role)) roles.push(role)
    }
  }
  add(claims.roles)
  add(claims.groups)
  if (isPlainObject(claims.realm_access)) add(claims.realm_access.roles)
  return roles
}

function oidcPermissions(claims: Record<string, unknown>): string[] {
  const permissions: string[] = []
  const add = (value: unknown) => {
    if (typeof value === 'string') {
      for (const permission of value.split(/[\s,]+/).filter(Boolean)) if (!permissions.includes(permission)) permissions.push(permission)
    } else if (Array.isArray(value)) {
      for (const permission of value) if (typeof permission === 'string' && permission.trim() && !permissions.includes(permission)) permissions.push(permission)
    }
  }
  add(claims.permissions)
  add(claims.scope)
  add(claims.scp)
  return permissions
}

/** Structural OIDC claims -> agent identity (no token/secret fields retained). */
export function fromOidcClaims(
  claims: Record<string, unknown>,
  options: { tenant?: string; agent?: string; user?: string; roles?: string | readonly string[]; service?: boolean } = {},
): GuardrailAgentIdentity {
  const input = plainObject(claims, 'identity.oidc.claims')
  if (!isPlainObject(options)) invalid('identity.oidc.options')
  const tenant = oidcTenant(input) ?? options.tenant
  const user = oidcUser(input) ?? options.user
  const agent = input.agent ?? input.agentId ?? input.agent_id ?? input.azp ?? input.client_id ?? options.agent ?? user
  const roles = [...new Set([...oidcRoles(input), ...(options.roles === undefined ? [] : stringList(options.roles, 'identity.oidc.roles'))])]
  const permissions = oidcPermissions(input)
  const attributes = isPlainObject(input.attributes) ? { ...input.attributes } : {}
  return createAgentIdentity({
    tenant: tenant as string,
    user: user as string,
    agent: agent as string,
    roles,
    permissions,
    attributes,
    claims: input,
    service: options.service === true || input.service === true,
  })
}

export const mapOidcClaims = fromOidcClaims

function scimEmail(scim: Record<string, unknown>): string | undefined {
  if (!Array.isArray(scim.emails)) return undefined
  const primary = scim.emails.find((email) => isPlainObject(email) && email.primary === true && typeof email.value === 'string')
  if (primary) return primary.value as string
  const first = scim.emails.find((email) => isPlainObject(email) && typeof email.value === 'string')
  return first ? first.value as string : undefined
}

function scimRoles(scim: Record<string, unknown>): string[] {
  const roles: string[] = []
  const add = (value: unknown) => {
    if (typeof value === 'string') {
      if (value.trim() && !roles.includes(value)) roles.push(value)
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item.trim() && !roles.includes(item)) roles.push(item)
        else if (isPlainObject(item)) {
          const name = item.value ?? item.display
          if (typeof name === 'string' && name.trim() && !roles.includes(name)) roles.push(name)
        }
      }
    }
  }
  add(scim.roles)
  add(scim.groups)
  return roles
}

/** Structural SCIM user -> agent identity (inactive/disabled users fail closed with DENIED). */
export function fromScimUser(
  scim: Record<string, unknown>,
  options: { tenant?: string; agent?: string; user?: string; roles?: string | readonly string[]; service?: boolean } = {},
): GuardrailAgentIdentity {
  const input = plainObject(scim, 'identity.scim.user')
  if (!isPlainObject(options)) invalid('identity.scim.options')
  if (input.active === false || input.disabled === true) fail('DENIED', 'SCIM user is inactive')
  const enterprise = isPlainObject(input['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'])
    ? input['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'] as Record<string, unknown>
    : {}
  const tenant = input.tenant ?? input.tenantId ?? input.organization ?? enterprise.organization ?? options.tenant
  const user = input.userName ?? input.username ?? input.user ?? input.id ?? scimEmail(input) ?? options.user
  const agent = input.agent ?? input.agentId ?? options.agent ?? user
  const roles = [...new Set([...scimRoles(input), ...(options.roles === undefined ? [] : stringList(options.roles, 'identity.scim.roles'))])]
  const attributes: Record<string, unknown> = {}
  for (const key of ['department', 'organization', 'title', 'costCenter']) {
    if (input[key] !== undefined) attributes[key] = input[key]
    else if (enterprise[key] !== undefined) attributes[key] = enterprise[key]
  }
  return createAgentIdentity({
    tenant: tenant as string,
    user: user as string,
    agent: agent as string,
    roles,
    attributes,
    claims: { ...input, ...(Object.keys(enterprise).length ? { enterprise } : {}) },
    service: options.service === true || input.service === true,
  })
}

export const mapScimUser = fromScimUser
export const authorizeTool = authorize
export const canApproveRequest = canApprove
export const createGuardrailServiceIdentity = createServiceIdentity
