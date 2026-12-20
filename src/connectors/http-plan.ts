import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import { DagError, runGraph, type DagContext } from '../runtime/dag.js'
import { readResponse } from '../runtime/response-json.js'
import { endpoint, idInput, invalid, segment } from './base.js'
import { identityField } from './mapped.js'
import { bounded, projectOpenApiRow, safeMappingKey, sensitiveMappingKey } from './openapi.js'

const safeName = (s: string) => safeMappingKey(s) && !sensitiveMappingKey(s)
const key = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/).refine(safeName)
const part = /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/
function validPath(path: string, depth: number) {
  const parts = path.split('.')
  return parts.length <= depth && safeName(path) && parts.every(p => part.test(p) && safeName(p))
}
const field = z.string().max(128).refine(s => validPath(s, 5))
const wireType = z.enum(['string', 'number', 'boolean'])
const httpFieldRepair = z.strictObject({ alias: key, from: field, to: field, type: wireType })
type FieldRepair = z.infer<typeof httpFieldRepair>
const route = z.string().max(2048).regex(/^\//)
const text = z.string().min(1).max(4096).refine(s => !!s.trim() && !/[\p{Cc}\p{Surrogate}]/u.test(s))
// An unbound document/template may refer to a slot, never a URL or a credential.
export const httpServiceId = z.string().regex(/^service[2-6]$/)
export const demoHttpOrigins = Object.freeze(['https://example.invalid', 'https://crm.example.invalid', 'https://tickets.example.invalid',
  'https://benefits.example.invalid', 'https://tasks.example.invalid'])
export function isDemoHttpHost(url: URL) {
  return /(^|\.)example\.invalid\.?$/.test(url.hostname)
}
const condition = z.strictObject({
  field: key, op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains']), value: text,
})
const step = z.strictObject({
  service: httpServiceId.optional(),
  independent: z.literal(true).optional(),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: route,
  retry: z.union([z.literal(1), z.literal(2)]).optional(),
  // These controls apply to an incoming stream, never to a write or its receipt.
  eachLimit: z.int().min(1).max(50).optional(),
  onError: z.literal('skip').optional(),
  when: condition.extend({
    mode: z.enum(['all', 'any']).optional(),
    extra: z.array(condition).max(3).optional(),
    otherwise: route.optional(),
  }).optional(),
  params: z.array(z.strictObject({
    in: z.enum(['path', 'query', 'header', 'body']), name: field,
    from: z.enum(['tenant', 'user', 'input', 'constant', 'previous', 'idempotencyKey', 'runId']),
    // Omission preserves the legacy binding to the immediately preceding node.
    sourceStep: z.int().min(1).max(5).optional(),
    value: text.optional(), type: z.enum(['string', 'number', 'integer', 'boolean']), required: z.boolean(),
  })).max(64),
  responsePath: z.string().max(256).refine(s => !s || validPath(s, 8)),
  list: z.boolean(),
  owner: z.strictObject({ tenant: field, user: field, id: field }),
  outputs: z.array(z.strictObject({
    field, alias: key, transform: z.enum(['keep', 'string', 'number', 'boolean', 'trim', 'upper', 'lower']),
    // Retain the original projection for regression and pin the verified wire type.
    contract: z.strictObject({ original: field, type: wireType }).optional(),
  })).min(1).max(16),
})
type Step = z.infer<typeof step>
type Param = Step['params'][number]
type Scalar = string | number | boolean
type Inputs = Record<string, Scalar>
type Row = Record<string, unknown>
type Stage = 'before' | 'request' | 'receipt'

export type HttpStepReport = {
  step: number; service?: string; calls: number; filtered: number; alternate: number; records: number
  dependsOn?: number[]; elapsedMs?: number; failed?: true
  omitted?: number; skippedErrors?: number; retries?: number
  httpStatus?: number; failure?: 'http' | 'response' | 'transport' | 'request'
  /** Only an allowlisted envelope name confirmed by a read-only node probe. */
  responseHint?: string
  /** The effective, verified envelope for this invocation only. No raw keys. */
  responseRepair?: ResponseEnvelope
  /** Staging only. These spellings are derived solely from the approved projection. */
  fieldRepairs?: FieldRepair[]
  responseDrift?: 'unverified'
}

export type HttpConnection = {
  baseURL: string
  token: string
  authHeader?: string
  /** Resolve the same credential grant again without rebinding the destination or header. */
  refreshCredential?: (signal: AbortSignal) => Promise<Pick<HttpConnection, 'token' | 'authorizeHttp'>>
  /** Server-side credential resolver. A 401 invalidates its credential, never replays the request. */
  authorizeHttp?: (request: {
    method: string; url: URL; headers: Headers; body?: string; signal: AbortSignal
  }) => Promise<() => void>
}

export interface HttpPlanContext extends HttpConnection {
  /** Host-only staging capability. Enabling live envelope adaptation never enables this. */
  repairFields?: boolean
  /** No URLs, credentials, arguments or business data enter diagnostics. */
  trace?: HttpStepReport[]
  /** One-based GET target for an administrator's probe. Includes its ancestors only. */
  debugStep?: number
  principal: Principal
  /** Host-owned bindings only. A missing slot must never inherit the main credential. */
  services?: ReadonlyMap<string, HttpConnection>
  signal: AbortSignal
  checkAccess(): Promise<void>
  authorize(id: string): boolean | Promise<boolean>
  /** Supplied only by the host's approved write or receipt handler. */
  write?: { runId: string; idempotencyKey: string; lookup: boolean }
  /** Synthetic host responses for the isolated Studio demo. Receives no headers or credentials. */
  demo?: (call: {
    step: Stage; operation: Step; index: number; method: string; path: string; params: Row; input: Inputs; recordId?: string
  }) => unknown
}

const businessHeader = /^(?:x-(?:business-[a-z][a-z0-9-]*|app-[a-z][a-z0-9-]*|region|channel|locale|client-version|api-version)|accept-language|if-match)$/i
const slot = /^\{([A-Za-z_][A-Za-z0-9_-]{0,62})\}$/
const reserved = (name: string) => ['runid', 'idempotencykey'].includes(compact(name.split('.').at(-1)!))
const compact = (s: string) => s.toLowerCase().replace(/[_.-]/g, '')
const distinct = (names: string[]) => new Set(names.map(s => s.toLowerCase())).size === names.length

function validRoute(path: string, names: string[], receipt = false) {
  const seen = new Set<string>()
  for (const s of path.slice(1).split('/')) {
    if (segment.test(s)) continue
    const name = slot.exec(s)?.[1]
    if (!name || seen.has(name) || !names.includes(name)) return false
    seen.add(name)
  }
  return receipt ? seen.has('idempotencyKey') : seen.size === names.length
}

function target(step: Step, name: string) {
  const field = compact(name)
  return field === 'id' || field === compact(step.owner.id) || field === compact(step.owner.id.split('.').at(-1)!)
}

// Build a closed vocabulary from the original leaf alone. Never enumerate
// upstream keys, move between parents, infer a synonym or rewrite a record ID.
function spellings(s: Step, original: string, alias: string) {
  const prefix = original.slice(0, original.lastIndexOf('.') + 1)
  const leaf = original.slice(prefix.length)
  const guarded = (name: string) => identityField(name, s.owner) || reserved(name) ||
    target(s, name) || /(?:id|uuid|key)$/i.test(compact(name))
  if (s.method !== 'GET' || guarded(original) || guarded(alias) || !/^[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*$/.test(leaf))
    return []
  const words = leaf.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase().split(/[-_]/)
  const caps = words.map(w => w[0].toUpperCase() + w.slice(1))
  const names = new Set([leaf, words[0] + caps.slice(1).join(''), caps.join(''),
    words.join('_'), words.join('_').toUpperCase(), words.join('-'), words.join('-').toUpperCase()])
  return [...names].map(n => prefix + n).filter(n => n.length <= 128 && validPath(n, 5) && !guarded(n))
}

function compatible(s: Step, output: Step['outputs'][number]) {
  const { field, alias, contract } = output
  if (!contract) return true
  return spellings(s, contract.original, alias).includes(field) &&
    !s.outputs.some(other => other !== output && compact(other.field) === compact(field))
}

/** Applied only to a private candidate, never the live object. */
function applyFieldRepairs(s: Step, edits: FieldRepair[]) {
  const seen = new Set<string>()
  for (const { alias, from, to, type } of edits) {
    const output = s.outputs.find(o => o.alias === alias)
    if (!output || output.field !== from || from === to || seen.has(alias) ||
        (output.contract && output.contract.type !== type)) invalid()
    seen.add(alias)
    output.contract ??= { original: from, type }
    output.field = to
    if (!compatible(s, output)) invalid()
  }
}

function scalar(value: unknown, type: Param['type']): Scalar | undefined {
  if (type === 'string') return text.safeParse(value).success ? value as string : undefined
  if (type === 'boolean') {
    if (value === 'true' || value === true || value === '1' || value === 1) return true
    if (value === 'false' || value === false || value === '0' || value === 0) return false
    return
  }
  if (typeof value === 'string' && !/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) return
  if (typeof value !== 'number' && typeof value !== 'string') return
  const n = Number(value)
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER ||
      (type === 'integer' && (!Number.isSafeInteger(n) || String(n) !== String(value)))) return
  return n
}

function fits(p: Param, v: Scalar) {
  if (p.in === 'path') return segment.test(String(v))
  if (p.in === 'header') return /^[ -~]{1,512}$/.test(String(v)) && String(v).trim() === String(v)
  return true
}

function validStep(s: Step, inputs: Map<string, Param['type']>, index = 0, steps: Step[] = []) {
  const { owner, outputs, params, when } = s
  const write = s.method !== 'GET'
  const pathNames = params.filter(p => p.in === 'path').map(p => p.name)
  if (!validRoute(s.path, pathNames) ||
      !distinct(Object.values(owner)) || identityField(owner.tenant, owner) !== 'tenant' ||
      identityField(owner.user, owner) !== 'user' || identityField(owner.id, owner) ||
      !distinct(outputs.map(o => o.alias)) ||
      outputs.some(o => identityField(o.field, owner) || identityField(o.alias, owner) || reserved(o.field) || reserved(o.alias) ||
        !compatible(s, o)) ||
      !distinct(params.map(p => p.in + ':' + p.name))) return false
  if (write && (s.list || s.eachLimit || s.onError || s.retry ||
      !params.some(p => p.from === 'tenant') || !params.some(p => p.from === 'user') ||
      (s.method !== 'POST' && !params.some(p => target(s, p.name) && p.required)))) return false
  const linked = !!when || params.some(p => p.from === 'previous')
  if (s.independent ? !index || linked : index && !linked) return false
  if (when) {
    if (write || (when.otherwise && !validRoute(when.otherwise, pathNames))) return false
    for (const rule of [when, ...(when.extra ?? [])]) {
      if (!steps[index - 1]?.outputs.some(o => o.alias === rule.field)) return false
      if (!['eq', 'ne', 'contains'].includes(rule.op) && scalar(rule.value, 'number') === undefined) return false
    }
  }

  for (const p of params) {
    const { name, from, value, type } = p
    if (p.sourceStep !== undefined && from !== 'previous') return false
    const binding = p.in === 'header' ? name.replace(/^x-(?:business|app)-/i, '') : name
    const identity = identityField(binding, owner)
    if (!safeName(binding) || (identity && from !== identity)) return false
    if (target(s, name) && ((write && !p.required) || !['string', 'integer'].includes(type) ||
        !['input', 'constant', 'previous'].includes(from))) return false
    if (p.in !== 'body' && !part.test(name)) return false
    if (p.in === 'path' && !p.required) return false
    if (p.in === 'body' && (!write || params.some(other =>
      other.in === 'body' && other.name.toLowerCase().startsWith(name.toLowerCase() + '.')))) return false
    if (p.in === 'header' && !businessHeader.test(name)) return false
    for (const source of ['runId', 'idempotencyKey'] as const)
      if (compact(binding.split('.').at(-1)!) === compact(source) && from !== source) return false
    if (from === 'constant') {
      const fixed = scalar(value, type)
      if (fixed === undefined || !fits(p, fixed) || (target(s, name) && !segment.test(String(fixed)))) return false
    } else if (from === 'input') {
      if (!value || !key.safeParse(value).success || identityField(value, owner) || reserved(value) ||
          (inputs.has(value) && inputs.get(value) !== type)) return false
      inputs.set(value, type)
    } else if (from === 'previous') {
      const source = p.sourceStep ?? index
      if (source > index || !steps[source - 1]?.outputs.some(o => o.alias === value)) return false
    } else {
      if (value !== undefined) return false
      if (from === 'tenant' || from === 'user') {
        if (type !== 'string' && type !== 'integer') return false
      } else if (!write || type !== 'string' || (p.in !== 'query' && p.in !== 'body')) return false
    }
  }
  return inputs.size <= 32 && distinct([...inputs.keys()])
}

// The review label is shown in the approval inbox. Keep it a short business
// title, not an expression, URL, credential or opaque identifier.
const reviewLabel = z.string().min(1).max(60)
  .regex(/^[\p{Script=Han}A-Za-z0-9 _，、·（）()-]+$/u)
  .refine(label => label === label.trim() && /[\p{Script=Han}A-Za-z]/u.test(label) &&
    !sensitiveMappingKey(label.replace(/ /g, '')) &&
    !/(?:密码|密钥|口令|凭证|令牌|凭据|秘钥|验证码|bearer|basic\s|\bsk[-_]|gh[pousr]_|[a-z\d_-]{32,}|\d{6})/i.test(label))
// Approval can only forward an existing projection to a published app.
// Never bind identity, idempotency fields, credential keys or arbitrary paths.
const businessKey = key.refine(name => !reserved(name) &&
  !identityField(name, { tenant: 'tenantId', user: 'employeeId', id: 'id' }))
const action = z.strictObject({
  app: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  bindings: z.array(z.strictObject({ param: businessKey, field: businessKey })).max(16)
    .refine(items => distinct(items.map(item => item.param))),
})
const stage = action.extend({ compensate: action.optional() })
const planShape = z.strictObject({
  before: step.optional(), steps: z.array(step).min(1).max(5).optional(),
  request: step, receiptPath: route.optional(),
  /** Allow a missing standard GET response wrapper to move within the closed list below. */
  autoRepairResponse: z.boolean().optional(),
  review: z.strictObject({
    label: reviewLabel,
    after: stage.extend({
      // Each following stage consumes the previous stage's verified projection.
      next: z.array(stage).min(1).max(2).optional(),
      levels: z.int().min(1).max(3).optional(),
      autoResume: z.boolean().optional(),
    }).optional(),
  }).optional(),
})
export type HttpPlan = z.infer<typeof planShape>

/** Legacy two-step plans and the visual editor share a single execution order. */
export function httpSteps(plan: HttpPlan) {
  return [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request]
}

// All public step numbers are one-based. A condition always reads the adjacent
// predecessor, even if this node's parameters come from elsewhere in the graph.
function graphOf(steps: Step[]) {
  return steps.map((operation, index) => {
    const parents = new Set(operation.params.flatMap(p => p.from === 'previous' ? [p.sourceStep ?? index] : []))
    if (operation.when) parents.add(index)
    return { step: index + 1, operation, dependsOn: [...parents].sort((a, b) => a - b) }
  })
}

function execution(plan: HttpPlan, debugStep?: number) {
  const nodes = graphOf(httpSteps(plan))
  if (debugStep === undefined) return nodes
  if (plan.request.method !== 'GET' || !Number.isInteger(debugStep) || debugStep < 1 || debugStep > nodes.length)
    invalid()
  const included = new Set([debugStep])
  for (let i = debugStep - 1; i >= 0; i--) {
    if (included.has(i + 1)) for (const parent of nodes[i].dependsOn) included.add(parent)
  }
  return nodes.filter(node => included.has(node.step))
}

/** Exactly the operations whose inputs and credentials a probe will need. */
export function httpExecutionSteps(plan: HttpPlan, debugStep?: number) {
  return execution(plan, debugStep).map(node => node.operation)
}

function validGraph(steps: Step[]) {
  // Every edge points backward. Consuming every node except the last guarantees
  // the last is the sole sink. No hidden independent calls may run as side work.
  const used = new Set<number>()
  const plural = new Set<number>()
  for (const { step, operation, dependsOn } of graphOf(steps)) {
    for (const parent of dependsOn) used.add(parent)
    const streams = dependsOn.filter(parent => plural.has(parent))
    // A single list can drive a join with scalar context. Never join different
    // lists or branch lineages by position, or silently multiply their rows.
    if (streams.length > 1 || (!streams.length && (operation.eachLimit || operation.onError))) return false
    if (operation.list || streams.length) plural.add(step)
  }
  return used.size === steps.length - 1
}

/** A filtering branch can yield zero rows even if each endpoint returns a single object. */
export function httpList(plan: HttpPlan) {
  return httpSteps(plan).some(s => s.list || (s.when && !s.when.otherwise))
}

export const httpPlan = planShape.refine(plan => {
  const { before, steps, request, receiptPath } = plan
  const inputs = new Map<string, Param['type']>()
  // Never allow a live read, condition or implicit repetition to change an approved write.
  if (request.method !== 'GET') {
    return !before && !steps && !plan.review && !plan.autoRepairResponse && !request.service && !!receiptPath &&
      validRoute(receiptPath, ['tenantId', 'userId', 'runId', 'idempotencyKey'], true) &&
      validStep(request, inputs)
  }
  if (receiptPath !== undefined || (before && (steps || before.list)) ||
      (steps && steps.filter(s => s.list).length > 1)) return false
  const after = plan.review?.after
  if (after && (after.app === after.compensate?.app ||
      after.next?.some(step => !step.bindings.length || step.app === step.compensate?.app) ||
      after.bindings.some(binding => !request.outputs.some(o => o.alias === binding.field)))) return false
  const chain = httpSteps(plan)
  return chain.some(s => !s.service) &&
    chain.every((s, i, all) => s.method === 'GET' && validStep(s, inputs, i, all)) && validGraph(chain)
})

export function parseHttpInputs(plan: HttpPlan, input: unknown, debugStep?: number): Inputs {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid()
  const values: Inputs = {}
  const supplied = new Set(Object.keys(input))
  for (const p of httpExecutionSteps(plan, debugStep).flatMap(s => s.params)) {
    if (p.from !== 'input') continue
    const name = p.value!
    const raw = Object.hasOwn(input, name) ? (input as Row)[name] : undefined
    supplied.delete(name)
    if (!p.required && (raw === undefined || raw === '')) continue
    const v = scalar(raw, p.type)
    if (v === undefined || !fits(p, v)) invalid()
    values[name] = v
  }
  if (supplied.size) invalid()
  return values
}

/** Resolve actual wire IDs before approval and again at dispatch, including renamed and fixed inputs. */
export function httpTargetId(plan: HttpPlan, values: Inputs): string | undefined {
  return targetId(plan.request, values)
}

type ResolveParam = (param: Param) => unknown

function targetId(s: Step, input: Inputs, previous?: ResolveParam) {
  let id: string | undefined
  for (const p of s.params) {
    if (!target(s, p.name)) continue
    const raw = p.from === 'input' ? input[p.value!] : p.from === 'previous' ? previous?.(p) : p.value
    if (raw === undefined && (!p.required || (p.from === 'previous' && !previous))) continue
    const value = scalar(raw, p.type)
    if (value === undefined || !segment.test(String(value)) || (id !== undefined && id !== String(value))) invalid()
    id = String(value)
  }
  return id
}

function deny(): never { throw new AppError('DENIED') }
function badResponse(): never { throw new AppError('INVALID_OUTPUT') }

// Conditions consume only the preceding step's authorized projection. Missing or
// incompatible values cannot take a fallback route (especially for "not equal").
function matches(when: NonNullable<Step['when']>, previous: Row) {
  // Evaluate every comparison before combining results. A short circuit must
  // not mask a missing field or malformed number on another predicate.
  const results = [when, ...(when.extra ?? [])].map(rule => compare(rule, previous[rule.field]))
  return when.mode === 'any' ? results.some(Boolean) : results.every(Boolean)
}

function compare({ op, value }: z.infer<typeof condition>, actual: unknown) {
  if (actual === undefined || actual === null) badResponse()
  if (op === 'eq') return String(actual) === value
  if (op === 'ne') return String(actual) !== value
  if (op === 'contains') return typeof actual === 'string' ? actual.includes(value) : badResponse()
  const left = scalar(actual, 'number')
  const right = scalar(value, 'number')
  if (typeof left !== 'number' || typeof right !== 'number') badResponse()
  switch (op) {
    case 'gt': return left > right
    case 'gte': return left >= right
    case 'lt': return left < right
    case 'lte': return left <= right
  }
}

function assign(body: Row, path: string, value: Scalar) {
  const fields = path.split('.')
  const last = fields.pop()!
  for (const field of fields) body = (body[field] ??= Object.create(null)) as Row
  body[last] = value
}

function build(s: Step, input: Inputs, ctx: HttpPlanContext, previous?: ResolveParam) {
  const { principal, write } = ctx
  const params: Inputs = Object.create(null)
  const pathParams: Inputs = Object.create(null)
  const query = new URLSearchParams()
  const headers = new Headers({ accept: 'application/json' })
  const body: Row = Object.create(null)
  const id = targetId(s, input, previous)
  for (const p of s.params) {
    const { from, name, value, type } = p
    let raw: unknown
    switch (from) {
      case 'tenant': case 'user': raw = principal[from]; break
      case 'idempotencyKey': case 'runId': raw = write![from]; break
      case 'previous': raw = previous?.(p); break
      case 'constant': raw = value; break
      case 'input': raw = input[value!]; break
    }
    if (raw === undefined && from === 'input' && !p.required) continue
    const v = scalar(raw, type)
    if (v === undefined || !fits(p, v)) invalid()
    if ((from === 'user' || from === 'tenant') && String(v) !== raw) invalid()
    params[name] = v
    switch (p.in) {
      case 'path': pathParams[name] = v; break
      case 'header': headers.set(name, String(v)); break
      case 'query': query.set(name, String(v)); break
      case 'body': assign(body, name, v); break
    }
  }
  return { path: s.path, method: s.method, params, pathParams, id, query, headers, body }
}

function receipt(path: string, { principal, write }: HttpPlanContext) {
  const { runId, idempotencyKey } = write!
  const params = { tenantId: principal.tenant, userId: principal.user, runId, idempotencyKey }
  return { path, method: 'GET', params, pathParams: params, query: new URLSearchParams(),
    headers: new Headers({ accept: 'application/json' }), body: {} }
}

// Only an explicit response from the business endpoint can mark a recoverable
// read. Transport exceptions, auth failures and projection errors stay fatal.
const transientRead = Symbol('transient GET failure')

async function send(stage: Stage, operation: Step, index: number, connection: HttpConnection,
  req: ReturnType<typeof build> | ReturnType<typeof receipt>,
  input: Inputs, ctx: HttpPlanContext, signal: AbortSignal, report: HttpStepReport, retry: boolean) {
  const { write } = ctx
  const { baseURL: base, authHeader } = connection
  const { headers, method, query, params } = req
  const path = req.path.replace(/\{([^}]+)\}/g, (_, key: string) => String((req.pathParams as Inputs)[key]))
  const url = new URL(base + path)
  url.search = query.toString()
  if (url.origin !== new URL(base).origin || url.href.length > 8192) invalid()
  const body = Object.keys(req.body).length ? JSON.stringify(req.body) : undefined
  if (body && Buffer.byteLength(body) > 64 * 1024) invalid()
  if (body) headers.set('content-type', 'application/json')
  if (write) {
    headers.set('idempotency-key', write.idempotencyKey)
    headers.set('x-run-id', write.runId)
  }
  await ctx.checkAccess()
  signal.throwIfAborted()
  if (ctx.demo) {
    report.calls++
    return ctx.demo({
      step: stage, operation: structuredClone(operation), index, method, path, params, input: { ...input },
      ...('id' in req && req.id !== undefined && { recordId: req.id }),
    })
  }
  if (retry && connection.refreshCredential) {
    const fresh = await connection.refreshCredential(signal)
    // Connections are private copies for this node. Later list items must
    // not revert to the old credential if it rotated during the backoff.
    connection.token = fresh.token
    connection.authorizeHttp = fresh.authorizeHttp
    await ctx.checkAccess()
    signal.throwIfAborted()
  }
  const { token, authorizeHttp } = connection
  let invalidate: (() => void) | undefined
  if (authorizeHttp !== undefined) {
    invalidate = await authorizeHttp({ method, url: new URL(url), headers, body, signal })
    if (typeof invalidate !== 'function') deny()
    // A token exchange may outlive the release or the employee's grant.
    await ctx.checkAccess()
    signal.throwIfAborted()
  } else {
    if (typeof token !== 'string' || token.length > 8192) deny()
    if (authHeader !== undefined) {
      if (!/^x-(api-key|access-token)$/i.test(authHeader) || !/^[!-~]+$/.test(token)) deny()
      headers.set(authHeader, token)
    } else {
      if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) deny()
      headers.set('authorization', 'Bearer ' + token)
    }
  }
  // Count attempted business requests, including failures, but not a rejected
  // authorization check or a failed credential exchange.
  report.calls++
  if (retry) report.retries = (report.retries ?? 0) + 1
  const response = await fetch(url, {
    method, headers, body, signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
  }).catch(error => {
    if (!signal.aborted) report.failure = 'transport'
    throw error
  })
  if (!response.ok || (write && response.status === 202)) {
    report.httpStatus = response.status
    await response.body?.cancel().catch(() => {})
    if (response.status === 401) invalidate?.()
    if (write && (response.status === 202 || (stage === 'receipt' && response.status === 404)))
      throw new AppError('MISSING_RECEIPT')
    if (!write && method === 'GET' && [500, 502, 503].includes(response.status)) return transientRead
    report.failure = 'http'
    throw new AppError([401, 403, 404].includes(response.status) ? 'DENIED' : 'TOOL_FAILED')
  }
  return readResponse(response, 256 * 1024).catch(error => {
    if (!signal.aborted) report.failure = 'response'
    throw error
  })
}

function transform(value: unknown, how: Step['outputs'][number]['transform']) {
  if (value === null && how === 'keep') return null
  if (!(typeof value === 'string' && value.length <= 2048 || typeof value === 'boolean' ||
      typeof value === 'number' && Number.isFinite(value))) badResponse()
  if (how === 'keep') return value
  if (how === 'string') return String(value)
  if (how === 'number' || how === 'boolean') return scalar(value, how) ?? badResponse()
  if (typeof value !== 'string') badResponse()
  const result = how === 'upper' ? value.toUpperCase() : how === 'lower' ? value.toLowerCase() : value.trim()
  if (result.length > 2048) badResponse()
  return result
}

function columns(row: unknown, names: string[]) {
  const paths = Object.fromEntries(names.map(name => [name, name.split('.')]))
  return projectOpenApiRow(row, paths, names)
}

function matchingFields(record: unknown, s: Step, output: Step['outputs'][number]) {
  const original = output.contract?.original ?? output.field
  const dot = original.lastIndexOf('.')
  const prefix = original.slice(0, dot)
  const parent = dot < 0 ? record : columns(record, [prefix])[prefix]
  if (!parent || typeof parent !== 'object' || Array.isArray(parent)) badResponse()
  return spellings(s, original, output.alias).filter(name => Object.hasOwn(parent, name.slice(dot + 1)))
}

function identifier(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  if (typeof value !== 'string' || !idInput.safeParse(value).success) deny()
  return value
}

/** Produced only for an authoritative terminal refusal with both keys and verified ownership. */
export class FinalHttpRefusal extends Error {}
const failedReceipt = Symbol('verified refusal')

async function project(raw: unknown, s: Step, id: string | undefined, ctx: HttpPlanContext,
  signal: AbortSignal): Promise<Row[] | typeof failedReceipt> {
  const { write, principal } = ctx
  let refused = false
  if (write) {
    if (!raw) throw new AppError('MISSING_RECEIPT')
    const proof = columns(raw, ['idempotencyKey', 'runId', 'status'])
    refused = proof.status === 'failed_final'
    if (!refused && proof.status !== 'completed') throw new AppError('MISSING_RECEIPT')
    if (proof.idempotencyKey !== write.idempotencyKey || proof.runId !== write.runId) badResponse()
  }
  const { owner, responsePath, outputs } = s
  const data = responsePath ? columns(raw, [responsePath])[responsePath] : raw
  if (s.list !== Array.isArray(data)) badResponse()
  const records = Array.isArray(data) ? data : [data]
  if (records.length > 50) badResponse()
  const selected = refused ? Object.values(owner) : [...Object.values(owner), ...outputs.map(o => o.field)]
  const result: Row[] = []
  for (const record of records) {
    signal.throwIfAborted()
    const row = columns(record, selected)
    const recordId = identifier(row[owner.id])
    // Validate untransformed owner fields before exposing even one value to the next operation.
    if (identifier(row[owner.tenant]) !== principal.tenant || identifier(row[owner.user]) !== principal.user ||
        (id !== undefined && id !== recordId) || await ctx.authorize(recordId) !== true) deny()
    if (refused) {
      await ctx.checkAccess()
      signal.throwIfAborted()
      return failedReceipt
    }
    // Enforce the same unambiguous spelling and scalar type on every record,
    // including later iterations, the strict replay, canary and full release.
    for (const o of outputs) if (o.contract) {
      const matches = matchingFields(record, s, o)
      if (matches.length !== 1 || matches[0] !== o.field || typeof row[o.field] !== o.contract.type) badResponse()
    }
    result.push(Object.fromEntries(outputs.map(o => [o.alias, transform(row[o.field], o.transform)])))
  }
  await ctx.checkAccess()
  signal.throwIfAborted()
  return result
}

// Never derive a path from arbitrary response keys. A single plausible envelope
// must pass the same ownership, authorization and projection checks as a real read.
export const httpResponseEnvelopes = Object.freeze([
  'data', 'data.records', 'data.items', 'data.rows', 'items', 'records', 'rows', 'result', 'payload',
] as const)
type ResponseEnvelope = typeof httpResponseEnvelopes[number]

export const httpRepairs = z.array(z.strictObject({
  step: z.int().min(1).max(6), responsePath: z.enum(httpResponseEnvelopes).optional(),
  fields: z.array(httpFieldRepair).min(1).max(16).optional(),
}).refine(edit => !!(edit.responsePath || edit.fields))).max(6)
  .refine(edits => new Set(edits.map(edit => edit.step)).size === edits.length)

export function applyHttpRepairs(plan: HttpPlan, edits: z.infer<typeof httpRepairs>, strict = false) {
  const candidate = structuredClone(plan)
  const steps = httpSteps(candidate)
  const changes = httpRepairs.safeParse(edits)
  if (!changes.success) invalid()
  for (const change of changes.data) {
    const step = steps[change.step - 1]
    if (step?.method !== 'GET') invalid()
    if (change.responsePath) {
      if (!httpResponseEnvelopes.some(path => path === step.responsePath)) invalid()
      step.responsePath = change.responsePath
    }
    if (change.fields) applyFieldRepairs(step, change.fields)
  }
  // A fallback must not turn a failing canary into positive evidence.
  if (strict) candidate.autoRepairResponse = false
  const parsed = httpPlan.safeParse(candidate)
  if (!parsed.success) invalid()
  return parsed.data
}

// An application-level refusal must not be interpreted as a wrapper rename.
function validEnvelopeParent(value: unknown): value is Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const obj = value as Row
  return (!Object.hasOwn(obj, 'success') || obj.success === true) && (!Object.hasOwn(obj, 'ok') || obj.ok === true) &&
    obj.error == null && obj.errors == null &&
    (!Object.hasOwn(obj, 'status') || [200, '200', 'success', 'SUCCESS', 'ok', 'OK'].some(v => obj.status === v)) &&
    (!Object.hasOwn(obj, 'code') || [0, '0', 200, '200', 'success', 'SUCCESS', 'ok', 'OK'].some(v => obj.code === v))
}

// Infer from one record, then project the whole batch using the unchanged
// identity/ACL/transform checks. A conflicting second record rejects it all.
function renamedFields(record: unknown, s: Step): FieldRepair[] {
  const edits: FieldRepair[] = []
  for (const output of s.outputs) {
    const { field: from, alias } = output
    try { columns(record, [from]); continue } catch { /* only missing paths qualify */ }
    const names = matchingFields(record, s, output)
    if (names.length !== 1 || names[0] === from) badResponse()
    const to = names[0]
    const kind = wireType.safeParse(typeof columns(record, [to])[to])
    if (!kind.success || (output.contract && output.contract.type !== kind.data)) badResponse()
    edits.push({ alias, from, to, type: kind.data })
  }
  return edits
}

async function responseCandidate(raw: unknown, s: Step, id: string | undefined, ctx: HttpPlanContext, signal: AbortSignal,
  strict = false) {
  const staging = strict && ctx.repairFields && !ctx.write && s.method === 'GET'
  const fields = [...Object.values(s.owner), ...s.outputs.map(o => o.field)]
  const present: string[] = []
  const standard = httpResponseEnvelopes.find(path => path === s.responsePath)
  // A custom record path can keep its position, but can never be inferred.
  const paths = staging && !standard ? [s.responsePath] : httpResponseEnvelopes
  const candidates = paths.flatMap(path => {
    try {
      const value = path ? columns(raw, [path])[path] : raw
      present.push(path)
      if (Array.isArray(value) !== s.list) return []
      const rows = Array.isArray(value) ? value : [value]
      if (!rows.length || rows.length > 50) return []
      const edits = staging ? renamedFields(rows[0], s) : []
      if (!edits.length) for (const row of rows) columns(row, fields)
      return [{ path, edits }]
    } catch { return [] }
  })
  if (candidates.length !== 1) return
  const { path, edits } = candidates[0]
  const responsePath = httpResponseEnvelopes.find(p => p === path && p !== s.responsePath)
  if (!responsePath && !edits.length) return
  // To move a wrapper, the original must be missing, never malformed or
  // null. Even an empty competing wrapper requires manual review.
  if (strict && ((responsePath && (!standard || present.includes(s.responsePath))) ||
      present.some(p => p !== path && !path.startsWith(p + '.')) ||
      (path && (!validEnvelopeParent(raw) || (path.startsWith('data.') && !validEnvelopeParent(raw.data)))))) return
  const candidate = structuredClone(s)
  candidate.responsePath = path
  if (edits.length) applyFieldRepairs(candidate, edits)
  const rows = await project(raw, candidate, id, ctx, signal)
  if (rows !== failedReceipt && JSON.stringify(rows).length <= 16000) return { responsePath, edits, rows }
}

export async function runHttpPlan(plan: HttpPlan, input: unknown, ctx: HttpPlanContext): Promise<Row | Row[]> {
  // Snapshot host-owned fields before yielding to authorization or demo callbacks.
  ctx = { ...ctx, principal: { ...ctx.principal }, write: ctx.write && { ...ctx.write } }
  const parsed = httpPlan.safeParse(plan)
  if (!parsed.success) invalid()
  const { request, receiptPath, autoRepairResponse } = parsed.data
  const { write, principal, demo, debugStep, trace } = ctx
  if (debugStep !== undefined && !Array.isArray(trace)) invalid()
  const values = parseHttpInputs(parsed.data, input, debugStep)
  if (!idInput.safeParse(principal.tenant).success || !idInput.safeParse(principal.user).success ||
      typeof ctx.authorize !== 'function' || typeof ctx.checkAccess !== 'function') deny()
  if ((request.method !== 'GET') !== !!write || (write && (typeof write.lookup !== 'boolean' ||
      !idInput.safeParse(write.runId).success || !idInput.safeParse(write.idempotencyKey).success))) deny()
  const nodes = execution(parsed.data, debugStep)
  const required = new Set(nodes.flatMap(({ operation: s }) => s.service ? [s.service] : []))
  if (debugStep === undefined && (ctx.services?.size ?? 0) !== required.size) deny()
  // Snapshot all destinations in this request before any I/O. A partial
  // probe need not resolve or even hold credentials for unrelated systems.
  const connections = nodes.map(({ operation: { service } }): HttpConnection => {
    const target = service ? ctx.services?.get(service) : ctx
    if (!target) deny()
    const baseURL = endpoint(target.baseURL)
    if (!baseURL.startsWith('https://') || (demo !== undefined
      ? typeof demo !== 'function' || !demoHttpOrigins.includes(baseURL)
      : isDemoHttpHost(new URL(baseURL)))) deny()
    const { token, authHeader, authorizeHttp, refreshCredential } = target
    return { baseURL, token, authHeader, authorizeHttp, refreshCredential }
  })

  const detailed = debugStep !== undefined || !!parsed.data.review || nodes.some(({ operation: s }) =>
    s.independent || s.eachLimit || s.onError || s.retry || s.when?.extra?.length || s.params.some(p => p.sourceStep !== undefined))
  const nameOf = (step: number) => 'step' + step
  type Batch = Row[] | typeof failedReceipt
  const result = await bounded<Batch>(ctx.signal, 10000, async deadline => {
    let remaining = 24
    const reports = new Map<string, HttpStepReport>()
    const tasks = nodes.map(({ step, operation: s, dependsOn }, position) => {
      const name = nameOf(step)
      const index = step - 1
      const stage = s !== request ? 'before' : write?.lookup ? 'receipt' : 'request'
      async function execute({ deps, signal }: DagContext<void, Record<string, unknown>>): Promise<Batch> {
        // Only projected GET rows can be parents. Bind by both node and
        // alias to avoid collisions between e.g. two systems' "id" outputs.
        const parents = new Map(dependsOn.map(parent => [parent, deps[nameOf(parent)] as Row[]]))
        const sizes = [...parents.values()].map(rows => rows.length)
        if (sizes.includes(0)) return []
        const report: HttpStepReport = {
          step, ...(s.service && { service: s.service }), calls: 0, filtered: 0, alternate: 0, records: 0,
          ...(detailed && { dependsOn }),
        }
        reports.set(name, report)
        if (trace) {
          trace.push(report)
          trace.sort((a, b) => a.step - b.step)
        }
        // The bound applies to the original, authorized input order. Filtering
        // or a failed read never causes a later item to enter the batch.
        const incoming = Math.max(1, ...sizes)
        const limit = Math.min(incoming, s.eachLimit ?? incoming)
        if (limit < incoming) report.omitted = incoming - limit
        const calls = []
        for (let i = 0; i < limit; i++) {
          const row = (parent: number) => {
            const batch = parents.get(parent)!
            return batch[batch.length === 1 ? 0 : i]
          }
          const previous: ResolveParam = p => row(p.sourceStep ?? index)[p.value!]
          const alternate = s.when && !matches(s.when, row(index))
          const path = alternate ? s.when!.otherwise : s.path
          if (!path) report.filtered++
          else if (alternate) report.alternate++
          if (path) calls.push({ previous, operation: path === s.path ? s : { ...s, path } })
        }
        // Reserve synchronously before yielding, so parallel branches share
        // one request limit. Each retry reserves one more call from that pool.
        if (calls.length > remaining) throw new AppError('QUOTA_EXCEEDED')
        remaining -= calls.length
        const rows: Row[] = []
        // A whole node must agree on one shape, including empty batches.
        let batches = 0
        let repaired: ResponseEnvelope | undefined
        let fieldRepairs: FieldRepair[] | undefined
        for (const { previous, operation } of calls) {
          // Retry the current item, never the whole DAG node or earlier rows.
          // A write or its receipt can never produce transientRead.
          for (let attempt = 0; ; attempt++) {
            signal.throwIfAborted()
            if (attempt) {
              if (!remaining) throw new AppError('QUOTA_EXCEEDED')
              remaining--
              await wait(100 * 2 ** (attempt - 1), undefined, { signal })
              signal.throwIfAborted()
            }
            // Rebuild parameters and headers before re-authorizing, including
            // a new signature for a signed request. Recheck record access too.
            const req = build(operation, values, ctx, previous)
            if (req.id !== undefined && await ctx.authorize(req.id) !== true) deny()
            const target = stage === 'receipt' ? receipt(receiptPath!, ctx) : req
            const raw = await send(stage, operation, index, connections[position], target, values, ctx, signal, report, attempt > 0)
            signal.throwIfAborted()
            if (raw === transientRead) {
              if (attempt < (operation.retry ?? 0)) continue
              if (operation.onError !== 'skip') {
                report.failure = 'http'
                throw new AppError('TOOL_FAILED')
              }
              // A skipped item bypasses project(), which normally rechecks grants.
              await ctx.checkAccess()
              signal.throwIfAborted()
              report.skippedErrors = (report.skippedErrors ?? 0) + 1
              break
            }
            let replacement: ResponseEnvelope | undefined
            let renamed: FieldRepair[] | undefined
            const batch = await project(raw, operation, req.id, ctx, signal).catch(async error => {
              if (signal.aborted) throw error
              report.failure = 'response'
              if (write || !(error instanceof AppError) || error.code !== 'INVALID_OUTPUT') throw error
              if (debugStep !== undefined && !rows.length) {
                const hint = await responseCandidate(raw, operation, req.id, ctx, signal)
                if (hint) report.responseHint = hint.responsePath
              } else if (debugStep === undefined && autoRepairResponse) {
                report.responseDrift = 'unverified'
                // Re-project the very same GET result under the original
                // grants, transforms and record IDs. Never replay the request.
                const candidate = await responseCandidate(raw, operation, req.id, ctx, signal, true)
                if (!candidate) throw error
                delete report.failure
                delete report.responseDrift
                replacement = candidate.responsePath
                if (candidate.edits.length) renamed = candidate.edits
                return candidate.rows
              }
              throw error
            })
            if (batch === failedReceipt) return failedReceipt
            if (batches && (replacement !== repaired || JSON.stringify(renamed) !== JSON.stringify(fieldRepairs))) {
              report.responseDrift = 'unverified'
              report.failure = 'response'
              badResponse()
            }
            repaired = replacement
            fieldRepairs = renamed
            batches++
            rows.push(...batch)
            report.records += batch.length
            if (rows.length > 50 || JSON.stringify(rows).length > 16000) {
              report.failure = 'response'
              badResponse()
            }
            break
          }
        }
        if (repaired) report.responseRepair = repaired
        if (fieldRepairs) report.fieldRepairs = fieldRepairs
        return rows
      }
      return { name, dependencies: dependsOn.map(nameOf), execute }
    })
    try {
      const run = await runGraph<void, Record<string, Batch>>(tasks, 4, undefined, principal, deadline)
      if (detailed) for (const item of run.trace) {
        const report = reports.get(item.name)
        if (report) report.elapsedMs = item.durationMs
      }
      return run.results[tasks.at(-1)!.name]
    } catch (error) {
      if (error instanceof DagError) {
        for (const item of error.trace) {
          const report = reports.get(item.name)
          if (!report) continue
          if (detailed) report.elapsedMs = item.durationMs
          if (item.status === 'failed') {
            report.failed = true
            report.failure ??= 'request'
          }
        }
        if (error.code === 'RUNTIME_FAILED') throw new AppError('TOOL_FAILED')
      }
      throw error
    }
  })
  // bounded() sanitizes exceptions. Only a verified receipt may cross this
  // boundary as a final refusal; an upstream transport failure is inconclusive.
  if (result === failedReceipt) throw new FinalHttpRefusal()
  return nodes.some(({ operation: s }) => s.list || (s.when && !s.when.otherwise)) ? result : result[0]
}
