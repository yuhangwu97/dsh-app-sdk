import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Context, type Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'

type MaybePromise<T> = T | Promise<T>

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
type Write<I extends z.ZodObject, O extends z.ZodType> = Description<I, O> & {
  approval: {
    required: true
    message: string | ((data: z.output<I>) => string)
    reviewer: (who: Principal, data: z.output<I>, review: Review) => MaybePromise<boolean>
  }
  execute: (data: z.output<I>, context: ApprovalContext) => MaybePromise<z.input<O>>
  readReceipt: (context: ApprovalContext) => MaybePromise<
    { status: 'completed'; output: z.input<O> } | { status: 'failed' } | null
  >
}
type Direct<I extends z.ZodObject, O extends z.ZodType> = Description<I, O> & {
  approval?: never
  readReceipt?: never
  execute: (data: z.output<I>, context: Context) => MaybePromise<z.input<O>>
}

// Keep write handlers out of enumerable tool descriptors and model-visible schemas.
// Agent snapshots copy the invoke function, preserving its identity.
type Prepare = (owner: Principal, input: unknown) => Promise<unknown>
type Policy = {
  name: string
  prepare?: Prepare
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
export function bindToolInput(source: BusinessTool, defaults: readonly string[], prepare: Prepare): BusinessTool {
  const parameters = structuredClone(source.parameters)
  for (const key of defaults) {
    const field = parameters[key]
    if (isPlainRecord(field)) delete field.required
  }
  const policy = approvalPolicy(source)
  const invoke: BusinessTool['invoke'] = policy
    ? async () => { throw new AppError('NOT_CONFIGURED', 'approval') }
    : async (args, context) => {
        context.signal.throwIfAborted()
        const owner = identity(context.principal)
        const input = await prepare(owner, structuredClone(args))
        return source.invoke(input, { ...context, principal: owner })
      }
  if (policy) policies.set(invoke, { ...policy, prepare })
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
    if (spec.approval?.required !== true || typeof spec.approval.reviewer !== 'function' ||
        typeof spec.readReceipt !== 'function' || typeof spec.execute !== 'function' ||
        typeof authorize !== 'function' ||
        !(typeof spec.approval.message === 'function' ||
          (typeof spec.approval.message === 'string' && spec.approval.message.trim())))
      throw new AppError('INVALID_INPUT', 'approval')
    const { execute, readReceipt, approval: { message, reviewer } } = spec
    const invoke = async () => { throw new AppError('NOT_CONFIGURED', 'approval') }
    const snapshot = (args: unknown) => {
      // A schema must never transform the approved snapshot at dispatch time.
      const data = parse(structuredClone(args))
      if (!isDeepStrictEqual(data, args)) throw new AppError('INVALID_INPUT', name)
      return data
    }
    // Only the trusted orchestration layer may read projected results. The legacy
    // tool approval workflow continues to persist a boolean success marker.
    async function executeResult(args: unknown, context: ApprovalContext): Promise<unknown> {
      await context.checkAccess()
      return JSON.parse(encode(await execute(snapshot(args), context)))
    }
    async function receiptResult(context: ApprovalContext) {
      const receipt = await readReceipt(context)
      if (receipt === null || receipt.status === 'failed') return receipt
      if (receipt.status !== 'completed') throw new AppError('INVALID_OUTPUT', name)
      return { status: 'completed' as const, output: JSON.parse(encode(receipt.output)) as unknown }
    }
    policies.set(invoke, {
      name, executeResult, receiptResult,
      async check(owner, args) {
        if ((await authorize(owner, snapshot(args))) !== true) throw new AppError('DENIED', name)
      },
      message: args => typeof message === 'function' ? message(snapshot(args)) : message,
      reviewer: (who, args, review) => reviewer(who, snapshot(args), review),
      async execute(args, context) {
        await executeResult(args, context)
        return true
      },
      async readReceipt(context) {
        const receipt = await receiptResult(context)
        return receipt?.status === 'completed' ? { status: 'completed', output: true } : receipt
      },
    })
    return { name, description, parameters, requiresApproval: true, invoke }
  }
  if (spec.readReceipt !== undefined) throw new AppError('INVALID_INPUT', 'approval')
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
