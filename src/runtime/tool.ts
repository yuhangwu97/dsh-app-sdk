import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Context, type Principal } from '../contracts/principal.js'
import type { ApprovalIdempotencyKey, BusinessTool } from '../contracts/tool.js'
import { createHash } from 'node:crypto'

type MaybePromise<T> = T | Promise<T>

// ---------------------------------------------------------------------------
// Deterministic keys for directly executed approval writes
// ---------------------------------------------------------------------------

function canonicalApprovalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(entry => canonicalApprovalValue(entry) ?? null)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key]
      if (entry !== undefined) out[key] = canonicalApprovalValue(entry)
    }
    return out
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null
  if (typeof value === 'function' || typeof value === 'symbol') return String(value)
  if (typeof value === 'bigint') return String(value)
  return value ?? null
}

function approvalHash(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/**
 * Deterministic idempotency key for an approval-capable write executed without
 * suspension (a conditional `approval.required` predicate returned false).
 * `scope` is the approvals configuration name, or the tool name when the tool is
 * invoked without an approvals scope. Mirrors the durable workflow derivation
 * (SHA-256 over the JSON array of namespaced parts); object keys are sorted
 * recursively so equal argument objects in a different property order share a key.
 */
export function approvalDirectKey(tenant: string, scope: string, tool: string, input: unknown): string {
  return approvalHash([tenant, scope, tool, JSON.parse(JSON.stringify(canonicalApprovalValue(input)))])
}

/** Deterministic UUID-shaped run id for a directly executed approval write. */
export function approvalDirectRunId(tenant: string, scope: string, tool: string, input: unknown): string {
  const hex = approvalHash(['direct-run', tenant, scope, tool, JSON.parse(JSON.stringify(canonicalApprovalValue(input)))])
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return [
    hex.slice(0, 8), hex.slice(8, 12), '4' + hex.slice(13, 16),
    variant + hex.slice(17, 20), hex.slice(20, 32),
  ].join('-')
}

/** Warning code emitted when a direct write falls back to the args-based key. */
export const APPROVAL_IDEMPOTENCY_FALLBACK_CODE = 'DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK'
const businessKeyPattern = /^[A-Za-z0-9][A-Za-z0-9._:@/#+-]{0,255}$/
const warnedFallbacks = new Set<string>()

function warnFallback(scope: string, tool: string) {
  if (process.env.NODE_ENV === 'production') return
  const key = scope + '\0' + tool
  if (warnedFallbacks.has(key)) return
  warnedFallbacks.add(key)
  process.emitWarning(
    (scope !== tool ? 'Tool "' + tool + '" in approvals scope "' + scope + '"' : 'Tool "' + tool + '"') +
      ' executes directly without approval.idempotencyKey; falling back to an args-based idempotency key. ' +
      'Two legitimate same-args writes can be merged. Provide approval.idempotencyKey(input, who) ' +
      '(for example an order id) so retries map to the same write.',
    { code: APPROVAL_IDEMPOTENCY_FALLBACK_CODE },
  )
}

async function resolveBusinessKey(
  callback: ApprovalIdempotencyKey,
  input: unknown,
  who: Principal,
  tool: string,
): Promise<string> {
  let value: unknown
  try {
    value = await callback(structuredClone(input) as never, { ...who })
  } catch {
    throw new AppError('INVALID_INPUT', 'approval.idempotencyKey')
  }
  if (typeof value !== 'string' || !businessKeyPattern.test(value))
    throw new AppError('INVALID_INPUT', 'approval.idempotencyKey')
  return value
}

/** Deterministic direct-write key derived from a validated business idempotency key. */
export function approvalBusinessKey(
  tenant: string,
  scope: string,
  tool: string,
  businessKey: string,
): string {
  return approvalHash(['business', tenant, scope, tool, businessKey])
}

/** Deterministic UUID-shaped direct run id derived from a validated business idempotency key. */
export function approvalBusinessRunId(
  tenant: string,
  scope: string,
  tool: string,
  businessKey: string,
): string {
  const hex = approvalHash(['direct-run', 'business', tenant, scope, tool, businessKey])
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return [
    hex.slice(0, 8), hex.slice(8, 12), '4' + hex.slice(13, 16),
    variant + hex.slice(17, 20), hex.slice(20, 32),
  ].join('-')
}


const MAX_SCHEMA_DEPTH = 4
const MAX_OBJECT_KEYS = 32
const MAX_TOTAL_KEYS = 64
const SCALAR_TYPES = new Set(['string', 'integer', 'number', 'boolean'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UNSUPPORTED_KEYWORDS = ['$ref', 'anyOf', 'oneOf', 'allOf', 'not', 'prefixItems', 'patternProperties', 'propertyNames']

interface CompiledParamNode {
  type: string
  required?: true
  description?: string
  enum?: (string | number | boolean)[]
  const?: string | number | boolean
  properties?: Record<string, CompiledParamNode>
  additionalProperties?: false
  items?: CompiledParamNode
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function scalarMatches(type: string, value: unknown): value is string | number | boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        Number.isInteger(value) &&
        !Object.is(value, -0)
      )
    case 'boolean':
      return typeof value === 'boolean'
    default:
      return false
  }
}

function assertSupportedSchemaKeywords(node: Record<string, unknown>, path: string) {
  for (const key of UNSUPPORTED_KEYWORDS) {
    if (Object.hasOwn(node, key)) {
      throw new AppError('INVALID_INPUT', 'Unsupported tool parameter schema: ' + path)
    }
  }
}

function compilePropertyMap(
  rawObject: Record<string, unknown>,
  path: string,
  depth: number,
  state: { totalKeys: number; seen: Set<object> },
): Record<string, CompiledParamNode> {
  assertSupportedSchemaKeywords(rawObject, path)
  if (rawObject.type !== 'object' || !isPlainRecord(rawObject.properties)) {
    throw new AppError('INVALID_INPUT', 'Unsupported tool parameter schema: ' + path)
  }
  if (
    Object.hasOwn(rawObject, 'additionalProperties') &&
    rawObject.additionalProperties !== false
  ) {
    throw new AppError('INVALID_INPUT', 'Open object tool parameters are not supported: ' + path)
  }
  const entries = Object.entries(rawObject.properties)
  if (entries.length > MAX_OBJECT_KEYS) {
    throw new AppError('INVALID_INPUT', 'Too many tool parameter keys: ' + path)
  }
  state.totalKeys += entries.length
  if (state.totalKeys > MAX_TOTAL_KEYS) {
    throw new AppError('INVALID_INPUT', 'Too many tool parameter keys: ' + path)
  }
  const required = new Set(
    Array.isArray(rawObject.required)
      ? rawObject.required.filter((entry): entry is string => typeof entry === 'string')
      : [],
  )
  const result: Record<string, CompiledParamNode> = Object.create(null)
  for (const [name, prop] of entries) {
    if (FORBIDDEN_KEYS.has(name)) {
      throw new AppError('INVALID_INPUT', 'Unsupported tool parameter name: ' + name)
    }
    const childPath = path ? `${path}.${name}` : name
    const compiled = compileValueNode(prop, childPath, depth, state)
    if (required.has(name)) compiled.required = true
    result[name] = compiled
  }
  return result
}

function compileValueNode(
  rawNode: unknown,
  path: string,
  depth: number,
  state: { totalKeys: number; seen: Set<object> },
): CompiledParamNode {
  if (!isPlainRecord(rawNode)) {
    throw new AppError('INVALID_INPUT', 'Unsupported tool parameter schema: ' + path)
  }
  if (state.seen.has(rawNode)) {
    throw new AppError('INVALID_INPUT', 'Circular tool parameter schema: ' + path)
  }
  assertSupportedSchemaKeywords(rawNode, path)
  if (typeof rawNode.type !== 'string') {
    throw new AppError('INVALID_INPUT', 'Unsupported tool parameter type: ' + path)
  }
  state.seen.add(rawNode)
  try {
    const description =
      typeof rawNode.description === 'string' && rawNode.description.length > 0
        ? rawNode.description
        : undefined
    if (SCALAR_TYPES.has(rawNode.type)) {
      const node: CompiledParamNode = {
        type: rawNode.type,
        ...(description ? { description } : {}),
      }
      if (Object.hasOwn(rawNode, 'enum')) {
        if (
          !Array.isArray(rawNode.enum) ||
          rawNode.enum.length === 0 ||
          !rawNode.enum.every((entry) => scalarMatches(rawNode.type as string, entry))
        ) {
          throw new AppError('INVALID_INPUT', 'Unsupported tool parameter enum: ' + path)
        }
        node.enum = [...rawNode.enum]
      }
      if (Object.hasOwn(rawNode, 'const')) {
        if (!scalarMatches(rawNode.type, rawNode.const)) {
          throw new AppError('INVALID_INPUT', 'Unsupported tool parameter const: ' + path)
        }
        node.const = rawNode.const
      }
      return node
    }
    if (rawNode.type === 'object') {
      if (depth + 1 > MAX_SCHEMA_DEPTH) {
        throw new AppError('INVALID_INPUT', 'Tool parameter nesting exceeds depth limit: ' + path)
      }
      const properties = compilePropertyMap(rawNode, path, depth + 1, state)
      return {
        type: 'object',
        properties,
        additionalProperties: false,
        ...(description ? { description } : {}),
      }
    }
    if (rawNode.type === 'array') {
      if (depth + 1 > MAX_SCHEMA_DEPTH) {
        throw new AppError('INVALID_INPUT', 'Tool parameter nesting exceeds depth limit: ' + path)
      }
      if (!isPlainRecord(rawNode.items)) {
        throw new AppError('INVALID_INPUT', 'Array tool parameters require typed items: ' + path)
      }
      const items = compileValueNode(rawNode.items, `${path}[]`, depth + 1, state)
      return {
        type: 'array',
        items,
        ...(description ? { description } : {}),
      }
    }
    throw new AppError('INVALID_INPUT', 'Unsupported tool parameter type: ' + path)
  } finally {
    state.seen.delete(rawNode)
  }
}

function assertStrictKeysInMap(
  value: unknown,
  propMap: Record<string, CompiledParamNode>,
  toolName: string,
) {
  if (!isPlainRecord(value)) return
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(propMap, key)) throw new AppError('INVALID_INPUT', toolName)
    assertStrictKeysInNode(value[key], propMap[key], toolName)
  }
}

function assertStrictKeysInNode(value: unknown, node: CompiledParamNode, toolName: string) {
  if (node.type === 'object' && node.properties) {
    assertStrictKeysInMap(value, node.properties, toolName)
  } else if (node.type === 'array' && node.items && Array.isArray(value)) {
    for (const item of value) assertStrictKeysInNode(item, node.items, toolName)
  }
}

/**
 * Compile a closed JSON Schema object (for example the schema published by a DSH
 * plugin tool) into the SDK's bounded tool parameter map. Unsupported shapes fail
 * closed with INVALID_INPUT so callers can omit the tool instead of advertising an
 * unvalidated schema.
 */
export function compileJsonObjectParameters(schema: unknown): Record<string, unknown> {
  if (!isPlainRecord(schema)) throw new AppError('INVALID_INPUT', 'Unsupported tool parameter schema')
  return compilePropertyMap(schema, '', 0, { totalKeys: 0, seen: new Set() })
}

function validateCompiledNode(value: unknown, node: CompiledParamNode, toolName: string) {
  if (node.type === 'object') {
    if (!isPlainRecord(value)) throw new AppError('INVALID_INPUT', toolName)
    const properties = node.properties ?? {}
    for (const key of Object.keys(value))
      if (!Object.hasOwn(properties, key)) throw new AppError('INVALID_INPUT', toolName)
    for (const [key, child] of Object.entries(properties)) {
      if (!Object.hasOwn(value, key)) {
        if (child.required) throw new AppError('INVALID_INPUT', toolName)
        continue
      }
      validateCompiledNode(value[key], child, toolName)
    }
    return
  }
  if (node.type === 'array') {
    if (!Array.isArray(value) || !node.items) throw new AppError('INVALID_INPUT', toolName)
    for (const entry of value) validateCompiledNode(entry, node.items, toolName)
    return
  }
  if (!scalarMatches(node.type, value)) throw new AppError('INVALID_INPUT', toolName)
  if (
    node.enum &&
    !node.enum.some(entry => scalarMatches(node.type, entry) &&
      (typeof entry === 'number' ? Object.is(entry, value) : entry === value))
  )
    throw new AppError('INVALID_INPUT', toolName)
  if (
    node.const !== undefined &&
    !(typeof node.const === 'number' ? Object.is(node.const, value) : node.const === value)
  )
    throw new AppError('INVALID_INPUT', toolName)
}

/**
 * Validate JSON arguments against a map compiled by compileJsonObjectParameters.
 * Unknown keys, missing required keys, wrong scalar/array/object shapes and enum or
 * const mismatches all fail with INVALID_INPUT.
 */
export function validateJsonObjectArguments(
  parameters: Record<string, unknown>,
  args: unknown,
  toolName: string,
): void {
  if (!isPlainRecord(args)) throw new AppError('INVALID_INPUT', toolName)
  const map = parameters as Record<string, CompiledParamNode>
  for (const key of Object.keys(args))
    if (!Object.hasOwn(map, key)) throw new AppError('INVALID_INPUT', toolName)
  for (const [key, node] of Object.entries(map)) {
    if (!Object.hasOwn(args, key)) {
      if (node.required) throw new AppError('INVALID_INPUT', toolName)
      continue
    }
    validateCompiledNode(args[key], node, toolName)
  }
}

type Description<I extends z.ZodObject, O extends z.ZodType> = {
  name: string
  description: string
  input: I
  output: O
  authorize: (principal: Principal, data: z.output<I>) => MaybePromise<boolean>
}
type ApprovalContext = Context & {
  runId: string
  idempotencyKey: string
  checkAccess(): Promise<void>
}
type Review = { owner: Principal; runId: string; decision: 'approve' | 'reject' }
type Receipt<O extends z.ZodType> =
  | { status: 'completed'; output: z.input<O> }
  | { status: 'failed' }
  | null
type ReceiptReader<I extends z.ZodObject, O extends z.ZodType> = (
  context: ApprovalContext,
) => MaybePromise<Receipt<O>>
/** Exactly one of `message` / `summary` describes the approval request. */
type ApprovalText<I extends z.ZodObject> =
  | { message: string | ((data: z.output<I>) => string); summary?: never }
  | { summary: string | ((data: z.output<I>) => string); message?: never }
type RequiredPredicate<I extends z.ZodObject> =
  | true
  | ((data: z.output<I>) => MaybePromise<boolean>)
type Write<I extends z.ZodObject, O extends z.ZodType> = Description<I, O> & {
  approval: ApprovalText<I> & {
    /** Default true: always suspend for review. A predicate executes the write directly when it returns false. */
    required?: RequiredPredicate<I>
    /** Business key for approval-capable writes (direct and suspended); retries with the same key share one write. */
    idempotencyKey?: ApprovalIdempotencyKey<z.output<I>>
    reviewer: (who: Principal, data: z.output<I>, review: Review) => MaybePromise<boolean>
    /** Alias of the top-level `readReceipt`; give exactly one of readReceipt / approval.reconcile / reconcile. */
    reconcile?: ReceiptReader<I, O>
  }
  execute: (data: z.output<I>, context: ApprovalContext) => MaybePromise<z.input<O>>
  /** Authoritative receipt reader; give exactly one of readReceipt / approval.reconcile / reconcile. */
  readReceipt?: ReceiptReader<I, O>
  /** Alias of `readReceipt` accepted only together with `approval`. */
  reconcile?: ReceiptReader<I, O>
}
type Direct<I extends z.ZodObject, O extends z.ZodType> = Description<I, O> & {
  approval?: never
  readReceipt?: never
  reconcile?: never
  execute: (data: z.output<I>, context: Context) => MaybePromise<z.input<O>>
}

// Keep write handlers out of enumerable tool descriptors and model-visible schemas.
// Agent snapshots copy the invoke function, preserving its identity.
type Prepare = (owner: Principal, input: unknown) => Promise<unknown>
type Policy = {
  name: string
  prepare?: Prepare
  /** Validated business key callback, when configured. */
  idempotencyKey?: (input: unknown, who: Principal) => MaybePromise<string>
  /** Derive the tenant + scope + tool isolated business idempotency key for suspended or direct writes. */
  businessKey?(owner: Principal, scope: string, tool: string, input: unknown): Promise<string>
  /** Direct-write key material: business-key derivation when configured, args-hash fallback otherwise. */
  directKeys(owner: Principal, scope: string, tool: string, input: unknown): Promise<{ runId: string; idempotencyKey: string }>
  /** Evaluated on the parsed, non-transforming snapshot; false executes the write directly. */
  required(input: unknown): MaybePromise<boolean>
  /** Direct execution returns the encoded, output-validated JSON string (like a direct tool). */
  executeDirect?(input: unknown, context: ApprovalContext): Promise<string>
  executeResult?(input: unknown, context: ApprovalContext): Promise<unknown>
  receiptResult?(context: ApprovalContext): Promise<
    { status: 'completed'; output: unknown } | { status: 'failed' } | null
  >
  check(owner: Principal, input: unknown): Promise<void>
  message(input: unknown): string
  reviewer(who: Principal, input: unknown, review: Review): MaybePromise<boolean>
  execute(input: unknown, context: ApprovalContext): Promise<true>
  readReceipt(context: ApprovalContext): Promise<
    { status: 'completed'; output: true } | { status: 'failed' } | null
  >
}
const policies = new WeakMap<BusinessTool['invoke'], Policy>()
export function approvalPolicy(tool: BusinessTool) {
  return policies.get(tool.invoke)
}

/** Resolve server-owned defaults before strict parsing and before an approval snapshot is stored.
 * Only the initial request may be enriched. Recovery always checks the persisted full input. */
/**
 * Invoke an approval-capable tool outside any approvals scope (createAgent or a
 * gateway without `approvals`). A conditional tool whose `required` predicate is
 * false executes directly with the same authorization, access check, output
 * validation and deterministic idempotency key; otherwise the write stays
 * fail-closed with NOT_CONFIGURED('approval').
 */
async function invokeWithoutApprovals(policy: Policy, args: unknown, context: Context): Promise<string> {
  context.signal.throwIfAborted()
  const owner = identity(context.principal)
  const input = policy.prepare ? await policy.prepare(owner, structuredClone(args)) : args
  // Authorize before the host `required` predicate runs: an unauthorized or revoked caller must
  // never trigger host predicates or their side effects, and `required: true` is DENIED (not
  // NOT_CONFIGURED) without a grant. This matches the approval scope's order.
  await policy.check(owner, input)
  await context.checkAccess?.()
  context.signal.throwIfAborted()
  const needed = await policy.required(input)
  context.signal.throwIfAborted()
  if (needed) throw new AppError('NOT_CONFIGURED', 'approval')
  // Re-check access after the predicate before the write, as the approval scope does.
  await context.checkAccess?.()
  context.signal.throwIfAborted()
  if (!policy.executeDirect) throw new AppError('NOT_CONFIGURED', 'approval')
  const { runId, idempotencyKey } = await policy.directKeys(owner, policy.name, policy.name, input)
  const execution: ApprovalContext = {
    ...context,
    principal: owner,
    runId,
    idempotencyKey,
    checkAccess: async () => { await context.checkAccess?.() },
  }
  const output = await policy.executeDirect(input, execution)
  context.signal.throwIfAborted()
  return output
}

export function bindToolInput(source: BusinessTool, defaults: readonly string[], prepare: Prepare): BusinessTool {
  const parameters = structuredClone(source.parameters)
  for (const key of defaults) {
    const field = parameters[key]
    if (isPlainRecord(field)) delete field.required
  }
  const policy = approvalPolicy(source)
  const bound = policy ? { ...policy, prepare } : undefined
  const invoke: BusinessTool['invoke'] = bound
    ? (args, context) => invokeWithoutApprovals(bound, args, context)
    : async (args, context) => {
        context.signal.throwIfAborted()
        const owner = identity(context.principal)
        const input = await prepare(owner, structuredClone(args))
        return source.invoke(input, { ...context, principal: owner })
      }
  if (bound) policies.set(invoke, bound)
  return { ...source, parameters, invoke }
}

export function tool<I extends z.ZodObject, O extends z.ZodType>(spec: Write<I, O>): BusinessTool
export function tool<I extends z.ZodObject, O extends z.ZodType>(spec: Direct<I, O>): BusinessTool
export function tool<I extends z.ZodObject, O extends z.ZodType>(
  spec: Direct<I, O> | Write<I, O>,
): BusinessTool {
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(spec.name))
    throw new AppError('INVALID_INPUT', 'tool name')
  let schema: Record<string, unknown>
  try {
    schema = z.toJSONSchema(spec.input, { io: 'input' }) as Record<string, unknown>
  } catch {
    throw new AppError('INVALID_INPUT', 'Unsupported tool input schema')
  }
  // The DSH tool schema is a bounded JSON Schema subset. Keep full validation in the host.
  const parameters = compilePropertyMap(schema, '', 0, { totalKeys: 0, seen: new Set() })
  const { name, description, input, output, authorize } = spec
  const parse = (args: unknown) => {
    assertStrictKeysInMap(args, parameters, name)
    const parsed = input.strict().safeParse(args)
    if (!parsed.success) throw new AppError('INVALID_INPUT', name)
    return parsed.data as z.output<I>
  }
  const encode = (value: unknown) => {
    const result = output.safeParse(value)
    if (!result.success) throw new AppError('INVALID_OUTPUT', name)
    const json = JSON.stringify(result.data)
    if (!json || Buffer.byteLength(json) > 64000) throw new AppError('INVALID_OUTPUT', name)
    return json
  }
  if (spec.approval !== undefined) {
    function invalidApproval(): never { throw new AppError('INVALID_INPUT', 'approval') }
    const approval = spec.approval as Write<I, O>['approval'] | null
    if (!approval || typeof approval !== 'object' || Array.isArray(approval)) invalidApproval()
    const approvalKeys = new Set(['required', 'message', 'summary', 'reviewer', 'reconcile', 'idempotencyKey'])
    if (Reflect.ownKeys(approval).some(key => typeof key !== 'string' || !approvalKeys.has(key)))
      invalidApproval()
    const { required: requiredSpec, reviewer, reconcile: approvalReconcile, idempotencyKey: idempotencyKeySpec } = approval
    const { execute } = spec
    // Exactly one of message / summary (nonblank string or function).
    const messageSpec = approval.message
    const summarySpec = approval.summary
    if ((messageSpec === undefined) === (summarySpec === undefined)) invalidApproval()
    const textSpec = (messageSpec ?? summarySpec) as string | ((data: z.output<I>) => string)
    if (!(typeof textSpec === 'function' || (typeof textSpec === 'string' && textSpec.trim().length > 0)))
      invalidApproval()
    // `required` defaults to true; only literal true or a predicate function are accepted.
    if (requiredSpec !== undefined && requiredSpec !== true && typeof requiredSpec !== 'function')
      invalidApproval()
    if (typeof reviewer !== 'function' || typeof execute !== 'function' || typeof authorize !== 'function')
      invalidApproval()
    if (idempotencyKeySpec !== undefined && typeof idempotencyKeySpec !== 'function')
      invalidApproval()
    // Exactly one receipt reader: top-level readReceipt, approval.reconcile or top-level reconcile.
    const readers = [spec.readReceipt, approvalReconcile, (spec as { reconcile?: unknown }).reconcile]
      .filter((value): value is ReceiptReader<I, O> => value !== undefined)
    if (readers.length !== 1 || typeof readers[0] !== 'function') invalidApproval()
    const readReceipt = readers[0]
    const snapshot = (args: unknown) => {
      // A schema must never transform the approved snapshot at dispatch time.
      const data = parse(structuredClone(args))
      if (!isDeepStrictEqual(data, args)) throw new AppError('INVALID_INPUT', name)
      return data
    }
    /** Evaluate the approval predicate on the parsed snapshot. Bad predicates fail closed. */
    async function required(args: unknown): Promise<boolean> {
      const data = snapshot(args)
      if (typeof requiredSpec !== 'function') return true
      let decision: unknown
      try {
        decision = await requiredSpec(data)
      } catch {
        throw new AppError('INVALID_INPUT', name)
      }
      if (typeof decision !== 'boolean') throw new AppError('INVALID_INPUT', name)
      return decision
    }
    async function executeDirect(args: unknown, context: ApprovalContext): Promise<string> {
      await context.checkAccess()
      return encode(await execute(snapshot(args), context))
    }
    // Only the trusted orchestration layer may read projected results. The legacy
    // tool approval workflow continues to persist a boolean success marker.
    async function executeResult(args: unknown, context: ApprovalContext): Promise<unknown> {
      return JSON.parse(await executeDirect(args, context))
    }
    async function receiptResult(context: ApprovalContext) {
      const receipt = await readReceipt(context)
      if (receipt === null || receipt.status === 'failed') return receipt
      if (receipt.status !== 'completed') throw new AppError('INVALID_OUTPUT', name)
      return { status: 'completed' as const, output: JSON.parse(encode(receipt.output)) as unknown }
    }
    async function businessKey(
      owner: Principal,
      scope: string,
      toolName: string,
      input: unknown,
    ): Promise<string> {
      const resolved = await resolveBusinessKey(
        idempotencyKeySpec as ApprovalIdempotencyKey,
        snapshot(input),
        owner,
        toolName,
      )
      return approvalBusinessKey(owner.tenant, scope, toolName, resolved)
    }
    async function directKeys(
      owner: Principal,
      scope: string,
      toolName: string,
      input: unknown,
    ): Promise<{ runId: string; idempotencyKey: string }> {
      if (idempotencyKeySpec === undefined) {
        warnFallback(scope, toolName)
        return {
          runId: approvalDirectRunId(owner.tenant, scope, toolName, input),
          idempotencyKey: approvalDirectKey(owner.tenant, scope, toolName, input),
        }
      }
      const resolved = await resolveBusinessKey(
        idempotencyKeySpec as ApprovalIdempotencyKey,
        snapshot(input),
        owner,
        toolName,
      )
      return {
        runId: approvalBusinessRunId(owner.tenant, scope, toolName, resolved),
        idempotencyKey: approvalBusinessKey(owner.tenant, scope, toolName, resolved),
      }
    }
    const policy: Policy = {
      name, required, executeDirect, executeResult, receiptResult, directKeys,
      ...(idempotencyKeySpec !== undefined && {
        businessKey,
        idempotencyKey: idempotencyKeySpec as (input: unknown, who: Principal) => MaybePromise<string>,
      }),
      async check(owner, args) {
        if ((await authorize(owner, snapshot(args))) !== true) throw new AppError('DENIED', name)
      },
      message: args => typeof textSpec === 'function' ? textSpec(snapshot(args)) : textSpec,
      reviewer: (who, args, review) => reviewer(who, snapshot(args), review),
      async execute(args, context) {
        await executeResult(args, context)
        return true
      },
      async readReceipt(context) {
        const receipt = await receiptResult(context)
        return receipt?.status === 'completed' ? { status: 'completed', output: true } : receipt
      },
    }
    const invoke: BusinessTool['invoke'] = (args, context) => invokeWithoutApprovals(policy, args, context)
    policies.set(invoke, policy)
    return { name, description, parameters, requiresApproval: true, invoke }
  }
  if (spec.readReceipt !== undefined || (spec as { reconcile?: unknown }).reconcile !== undefined)
    throw new AppError('INVALID_INPUT', 'approval')
  return {
    name, description, parameters,
    async invoke(args, context) {
      context.signal.throwIfAborted()
      const original = context.ask && structuredClone(args)
      const data = parse(args)
      const principal = identity(context.principal)
      if ((await spec.authorize(principal, data)) !== true) throw new AppError('DENIED', name)
      await context.checkAccess?.()
      context.signal.throwIfAborted()
      const execution: Context = { ...context, principal }
      if (context.ask) {
        const ask = context.ask
        // A form may outlive access to the original object. Never reauthorize mutated arguments.
        const recheck = async () => {
          context.signal.throwIfAborted()
          const input = parse(structuredClone(original))
          if (!isDeepStrictEqual(input, data) || (await spec.authorize(principal, input)) !== true)
            throw new AppError('DENIED', name)
          context.signal.throwIfAborted()
        }
        execution.ask = async (form, signal) => {
          await recheck()
          const answers = await ask(form, signal)
          await recheck()
          signal?.throwIfAborted()
          return answers
        }
      }
      const result = await spec.execute(data, execution)
      context.signal.throwIfAborted()
      return encode(result)
    },
  }
}
