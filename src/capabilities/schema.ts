import { z } from 'zod'
import { AppError } from '../contracts/errors.js'

/**
 * Build a strict zod input schema from the compiled parameter map produced by
 * `compileJsonObjectParameters` (already a bounded JSON Schema subset: string,
 * number, integer, boolean, enum, const, array and object, with required flags and
 * optional descriptions). The generated schema is used by `tool()` for write tools
 * so arguments are validated against the same bounded shape as read tools.
 */

const MAX_DEPTH = 4
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Unsupported capability input schema')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function scalar(value: unknown): z.ZodType {
  if (typeof value === 'string') return z.literal(value)
  if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return z.literal(value)
  if (typeof value === 'boolean') return z.literal(value)
  return invalid()
}

function matchesType(type: unknown, value: unknown): boolean {
  if (type === 'string') return typeof value === 'string'
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)
  if (type === 'integer') return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && !Object.is(value, -0)
  if (type === 'boolean') return typeof value === 'boolean'
  return false
}

function buildValue(node: unknown, depth: number, path: string): z.ZodType {
  if (!isPlainRecord(node)) invalid()
  if (depth > MAX_DEPTH) invalid()
  const type = node.type
  const description = typeof node.description === 'string' && node.description.length > 0
    ? node.description
    : undefined
  let schema: z.ZodType
  const hasEnum = Object.hasOwn(node, 'enum')
  const hasConst = Object.hasOwn(node, 'const')
  if (hasConst) {
    const constant = node.const
    if (!matchesType(type, constant)) invalid()
    const literal = scalar(constant)
    schema = hasEnum && Array.isArray(node.enum) && !node.enum.includes(constant)
      ? literal.refine(() => false)
      : literal
  } else if (hasEnum) {
    const values = node.enum
    if (!Array.isArray(values) || values.length === 0) invalid()
    for (const value of values) {
      scalar(value)
      if (!matchesType(type, value)) invalid()
    }
    if (type === 'string') {
      schema = values.length === 1 ? z.literal(values[0]) : z.enum(values as string[])
    } else {
      schema = values.length === 1 ? z.literal(values[0]) : z.literal(values)
    }
  } else if (type === 'string') {
    schema = z.string()
  } else if (type === 'number') {
    schema = z.number()
  } else if (type === 'integer') {
    schema = z.number().int()
  } else if (type === 'boolean') {
    schema = z.boolean()
  } else if (type === 'array') {
    if (!isPlainRecord(node.items)) invalid()
    schema = z.array(buildValue(node.items, depth + 1, path + '[]'))
  } else if (type === 'object') {
    if (node.properties === undefined) {
      schema = z.object({}).strict()
    } else {
      const properties = node.properties
      if (!isPlainRecord(properties)) invalid()
      const shape: Record<string, z.ZodType> = {}
      for (const [key, child] of Object.entries(properties)) {
        if (FORBIDDEN_KEYS.has(key) || !isPlainRecord(child)) invalid()
        const value = buildValue(child, depth + 1, path + '.' + key)
        shape[key] = child.required === true ? value : value.optional()
      }
      schema = z.object(shape).strict()
    }
  } else {
    invalid()
  }
  return description !== undefined ? schema.describe(description) : schema
}

/** Build a strict top-level zod object schema from a compiled parameter map. */
export function buildCapabilityInputSchema(parameters: Record<string, unknown>): z.ZodObject {
  if (!isPlainRecord(parameters)) invalid()
  const shape: Record<string, z.ZodType> = {}
  for (const [key, node] of Object.entries(parameters)) {
    if (FORBIDDEN_KEYS.has(key) || !isPlainRecord(node)) invalid()
    const value = buildValue(node, 0, key)
    shape[key] = node.required === true ? value : value.optional()
  }
  return z.object(shape).strict()
}
