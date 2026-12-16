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

export function tool<I extends z.ZodObject, O extends z.ZodType>(spec: {
  name: string
  description: string
  input: I
  output: O
  authorize: (principal: Principal, data: z.output<I>) => MaybePromise<boolean>
  execute: (data: z.output<I>, context: Context) => MaybePromise<z.input<O>>
}): BusinessTool {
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
  return {
    name: spec.name,
    description: spec.description,
    parameters,
    async invoke(args, context) {
      context.signal.throwIfAborted()
      assertStrictKeysInMap(args, parameters, spec.name)
      const parsed = spec.input.strict().safeParse(args)
      if (!parsed.success) throw new AppError('INVALID_INPUT', spec.name)
      const principal = identity(context.principal)
      if ((await spec.authorize(principal, parsed.data as z.output<I>)) !== true)
        throw new AppError('DENIED', spec.name)
      await context.checkAccess?.()
      context.signal.throwIfAborted()
      const result = spec.output.safeParse(
        await spec.execute(parsed.data as z.output<I>, { ...context, principal }),
      )
      context.signal.throwIfAborted()
      if (!result.success) throw new AppError('INVALID_OUTPUT', spec.name)
      const json = JSON.stringify(result.data)
      if (!json || Buffer.byteLength(json) > 64000) throw new AppError('INVALID_OUTPUT', spec.name)
      return json
    },
  }
}
