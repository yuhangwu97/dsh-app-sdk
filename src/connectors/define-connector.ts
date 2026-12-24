import { z } from 'zod'
import type { Principal } from '../contracts/principal.js'
import { AppError } from '../contracts/errors.js'
import { invalid } from './base.js'
import type { BusinessGateway, BusinessOperation, BusinessOperations } from './business.js'
import { businessCatalog } from './business-catalog.js'
import { businessHttp } from './business-http.js'

const field = z.string().regex(/^[A-Za-z_][\w-]{0,63}$/)
  .refine(key => !['__proto__', 'prototype', 'constructor', '_method'].includes(key.toLowerCase()))
const path = z.string().max(520).refine(value => {
  const parts = value.split('.')
  return parts.length <= 8 && parts.every(key => field.safeParse(key).success)
})
const mapping = z.strictObject({
  path: z.string(),
  receiptPath: z.string().optional(),
  params: z.record(field, field).optional(),
  responsePath: path.optional(),
  fields: z.record(field, field).optional(),
  success: z.strictObject({
    path,
    equals: z.union([z.string().max(128), z.number(), z.boolean()]),
  }).optional(),
})

/** The keys in params and fields are SDK names. Values are the corresponding wire names. */
export type ConnectorMapping = z.input<typeof mapping>
export type ConnectorMappings = Partial<Record<BusinessOperation, ConnectorMapping>>
export interface ConnectorOptions extends Omit<BusinessGateway, 'operations'> {
  operations: ConnectorMappings
}

const APPROVAL_METADATA_KEY = '__dshBusinessApproval'
type Fields = Readonly<Record<string, string | number>>
type Review = Parameters<NonNullable<BusinessGateway['reviewer']>>[3]

function approvalOptions(options: object): {
  required?: true | ((input: Fields) => boolean | Promise<boolean>)
  idempotencyKey?: (input: Fields, who: Principal) => string | Promise<string>
} {
  const raw = options as Record<string, unknown>
  const nested = raw.approval
  if (nested !== undefined) {
    if (!nested || typeof nested !== 'object' || Array.isArray(nested) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(nested))) invalid()
    const keys = Reflect.ownKeys(nested)
    if (keys.some(key => typeof key !== 'string' || !['required', 'idempotencyKey'].includes(key) ||
        !Object.prototype.propertyIsEnumerable.call(nested, key))) invalid()
  }
  const nestedConfig = (nested ?? {}) as Record<string, unknown>
  const pick = (key: 'required' | 'idempotencyKey'): unknown => {
    const values = [raw[key], nestedConfig[key]].filter(value => value !== undefined)
    if (values.length > 1) invalid()
    return values[0]
  }
  const required = pick('required')
  const idempotencyKey = pick('idempotencyKey')
  if (required !== undefined && required !== true && typeof required !== 'function') invalid()
  if (idempotencyKey !== undefined && typeof idempotencyKey !== 'function') invalid()
  return {
    ...(required !== undefined && { required: required as true | ((input: Fields) => boolean | Promise<boolean>) }),
    ...(idempotencyKey !== undefined && {
      idempotencyKey: idempotencyKey as (input: Fields, who: Principal) => string | Promise<string>,
    }),
  }
}

function outputError(): never {
  throw new AppError('INVALID_OUTPUT')
}

function member(row: unknown, key: string): unknown {
  if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.hasOwn(row, key)) outputError()
  return Reflect.get(row, key)
}

function at(row: unknown, path?: string): unknown {
  for (const key of path?.split('.') ?? []) row = member(row, key)
  return row
}

function columns(shape: object, aliases: Record<string, string> = {}) {
  if (Object.keys(aliases).some(key => !Object.hasOwn(shape, key))) invalid()
  const pairs = Object.keys(shape).map(key => [key, aliases[key] ?? key] as const)
  if (new Set(pairs.map(([, name]) => name)).size !== pairs.length) invalid()
  return pairs
}

/** Compile a host-owned map into the same read and approval bindings as hand-written adapters. */
export function defineConnector(options: ConnectorOptions): BusinessOperations {
  const http = businessHttp(options)
  const { operations, authorize, reviewer } = options
  if (typeof authorize !== 'function' || (reviewer !== undefined && typeof reviewer !== 'function') ||
    !operations || typeof operations !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(operations)) ||
    !Object.keys(operations).length) invalid()
  const approval = approvalOptions(options)

  const result: Record<string, BusinessOperations[BusinessOperation]> = {}
  for (const name of Object.keys(operations) as BusinessOperation[]) {
    if (!Object.hasOwn(businessCatalog, name)) invalid()
    const spec = businessCatalog[name]
    const parsed = mapping.safeParse(operations[name])
    if (!parsed.success) invalid()
    const { path, receiptPath, params, fields, responsePath, success } = parsed.data
    const inputs = columns(spec.input.shape, params)
    const outputs = columns(spec.output.shape, fields)
    const encode = (input: Fields) => Object.fromEntries(inputs.map(([key, wire]) => [wire, input[key]]))
    const project = (row: unknown) => Object.fromEntries(outputs.map(([key, wire]) => [key, member(row, wire)]))
    const unwrap = (raw: unknown) => {
      if (success && at(raw, success.path) !== success.equals) throw new AppError('TOOL_FAILED')
      return at(raw, responsePath)
    }
    const access = (who: Principal, input: Fields) => authorize(who, name, input)
    if ('message' in spec) {
      if (!reviewer || !receiptPath) invalid()
      const writer = http.write(path, receiptPath)
      result[name] = {
        authorize: access,
        reviewer: (who: Principal, input: Fields, review: Review) => reviewer(who, name, input, review),
        async execute(input: Fields, context: Parameters<typeof writer.execute>[1]) {
          return project(unwrap(await writer.execute(encode(input), context)))
        },
        async readReceipt(context) {
          const receipt = await writer.readReceipt(context)
          if (receipt?.status !== 'completed') return receipt
          // Receipt envelopes use the standard status contract, even when the write response is wrapped.
          const row = receipt.output
          if (row && typeof row === 'object' && Object.hasOwn(row, 'reference')) {
            const reference = member(row, 'reference')
            const alias = fields?.reference
            if (alias && Object.hasOwn(row, alias) && member(row, alias) !== reference) outputError()
            return { status: 'completed', output: { reference } }
          }
          return { status: 'completed', output: project(row) }
        },
      }
    } else {
      if (receiptPath !== undefined) invalid()
      for (const [, key] of path.matchAll(/\{([^}]+)\}/g))
        if (!inputs.some(([, wire]) => wire === key)) invalid()
      const read = http.read(path)
      result[name] = {
        authorize: access,
        async read(input: Fields, context: Parameters<typeof read>[1]) {
          const data = unwrap(await read(encode(input), context))
          // Never select the first row of a broad search. Require one exact business key match.
          const rows = (Array.isArray(data) ? data : [data]).filter(row => spec.match.every(key =>
            member(row, fields?.[key] ?? key) === Reflect.get(input, key)))
          if (rows.length !== 1) outputError()
          return project(rows[0])
        },
      }
    }
  }
  if (approval.required !== undefined || approval.idempotencyKey !== undefined)
    Object.defineProperty(result, APPROVAL_METADATA_KEY, { value: approval, enumerable: false })
  return result
}
