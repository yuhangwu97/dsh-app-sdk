import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { cardKey } from './app-events.js'
import type { ConversationQuestion, ConversationAnswers } from './conversation-types.js'

const label = z.string().max(512).regex(/\S/)
const option = z.strictObject({ value: label, label })
const field = z.strictObject({
  name: z.string().refine(cardKey), label,
  type: z.enum(['text', 'textarea', 'select', 'multiselect', 'date', 'confirm', 'file']),
  required: z.boolean().optional(),
  options: z.array(option).min(1).max(32).optional(),
}).refine(f => Boolean(f.options) === (f.type === 'select' || f.type === 'multiselect') &&
  (!f.options || new Set(f.options.map(o => o.value)).size === f.options.length))
const form = z.strictObject({ title: label, fields: z.array(field).min(1).max(16) })
  .refine(q => new Set(q.fields.map(f => f.name)).size === q.fields.length)

export function makeQuestion(raw: unknown): ConversationQuestion {
  const question = form.safeParse(raw)
  if (!question.success || Buffer.byteLength(JSON.stringify(question.data)) > 32_768)
    throw new AppError('INVALID_OUTPUT')
  return { ...question.data, id: randomUUID() }
}

export function validateAnswer(q: ConversationQuestion, raw: unknown): ConversationAnswers {
  function invalid(): never { throw new AppError('INVALID_INPUT', 'answers') }
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') invalid()
  const result: ConversationAnswers = {}
  if (Object.keys(raw).some(key => !q.fields.some(f => f.name === key))) invalid()
  for (const field of q.fields) {
    const value = Object.hasOwn(raw, field.name) ? (raw as Record<string, unknown>)[field.name] : undefined
    if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) {
      if (field.required) invalid()
      continue
    }
    const allowed = (v: unknown) => field.options?.some(o => o.value === v)
    if (field.type === 'multiselect') {
      if (!Array.isArray(value) || value.length > 32 || new Set(value).size !== value.length ||
          !value.every(allowed)) invalid()
      result[field.name] = [...value]
    } else {
      if (typeof value !== 'string' || !value.trim() || value.length > 2048 ||
          (field.type === 'file' && (value.length > 256 || /^\s*data:/i.test(value))) ||
          (field.type === 'select' && !allowed(value)) ||
          (field.type === 'confirm' && value !== 'true') ||
          (field.type === 'date' && !z.iso.date().safeParse(value).success)) invalid()
      result[field.name] = value
    }
  }
  return result
}
