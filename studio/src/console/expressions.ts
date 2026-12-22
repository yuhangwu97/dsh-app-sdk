import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'

// Paths only address current input or an incoming edge. There is no expression
// evaluator, global environment or lookup of arbitrary previous steps.
const scalarKey = /^[\p{L}\p{N}_-]{1,64}$/u
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
const numeric = new Set(['gt', 'gte', 'lt', 'lte'])
const token = /\{\{([^{}]*)\}\}/gu
function decimal(text: string) {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return
  const n = Number(text)
  if (Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) return n
}

export const conditions = z.strictObject({
  mode: z.enum(['all', 'any']),
  rules: z.array(z.strictObject({
    field: z.string().trim().min(1).max(160),
    op: z.enum(['eq', 'neq', 'contains', 'startsWith', 'gt', 'gte', 'lt', 'lte', 'exists']),
    value: z.string().trim().max(160),
  }).refine(({ op, value }) => op === 'exists' ? value === ''
    : numeric.has(op) ? decimal(value) !== undefined : value.length > 0)).min(1).max(6),
})
type Conditions = z.infer<typeof conditions>
export function validPath(field: string, parents: string[]) {
  const parts = field.split('.')
  const source = parts.shift()
  if (source === 'from') {
    const id = parts.shift()
    if (!id || !parents.includes(id)) return false
  } else if (source !== 'input') return false
  return field.length <= 160 && parts.length <= 8 &&
    parts.every(key => scalarKey.test(key) && !forbidden.has(key))
}

export function validMapping(template: string, parents: string[]) {
  const keys = [...template.matchAll(token)]
  return keys.length <= 24 && !/\{\{|\}\}/.test(template.replace(token, '')) &&
    keys.every(match => validPath(match[1].trim(), parents))
}

type Parent = (id: string) => string | undefined
function valueAt(field: string, input: string, parent: Parent) {
  const parts = field.split('.')
  const text = parts.shift() === 'input' ? input : parent(parts.shift()!)
  if (!parts.length || text === undefined) return text
  let value: unknown
  try { value = JSON.parse(text) } catch { return }
  for (const part of parts) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return
    if (Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(part)) return
    value = (value as Record<string, unknown>)[part]
  }
  if (typeof value === 'string' || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER))
    return String(value)
}

export function mapInput(template: string, input: string, parent: Parent) {
  let missing = false
  // A single pass keeps template-looking text in user data inert.
  const output = template.replace(token, (_, field: string) => {
    const value = valueAt(field.trim(), input, parent)
    if (value === undefined || !value.trim()) missing = true
    return value ?? ''
  })
  return missing ? undefined : output
}

export function matches(rules: Conditions, input: string, parent: Parent) {
  // Evaluate every rule so an invalid comparison cannot disappear behind an
  // earlier match in an "any" group.
  const results = rules.rules.map(({ field, op, value }) => {
    const text = valueAt(field, input, parent)
    if (op === 'exists') return text !== undefined && !!text.trim()
    if (text === undefined) throw new AppError('INVALID_INPUT')
    if (op === 'eq') return text === value
    if (op === 'neq') return text !== value
    if (op === 'contains') return text.includes(value)
    if (op === 'startsWith') return text.startsWith(value)
    const a = decimal(text.trim())
    const b = decimal(value)
    if (a === undefined || b === undefined) throw new AppError('INVALID_INPUT')
    return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b
  })
  return rules.mode === 'all' ? results.every(Boolean) : results.some(Boolean)
}
