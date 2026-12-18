import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import { readResponse } from '../runtime/response-json.js'
import { tool } from '../runtime/tool.js'
import type { BusinessTool } from '../contracts/tool.js'
import {
  endpoint,
  getJson,
  invalid,
  readConnector,
  segment,
  type HttpConnectorPolicy,
} from './base.js'

export interface OpenApiGetOptions extends HttpConnectorPolicy {
  baseURL: string
  /** Local OpenAPI 3.x object. Select one path explicitly, ignoring servers and external refs. */
  document: unknown
  path: string
  operationId: string
  output: z.ZodObject
}

const getPath = z.object({
  $ref: z.undefined().optional(),
  parameters: z.undefined().optional(),
  get: z.object({
    operationId: z.string().min(1),
    requestBody: z.undefined().optional(),
    parameters: z.tuple([
      z.object({
        name: z.literal('id'),
        in: z.literal('path'),
        required: z.literal(true),
        schema: z.object({ type: z.literal('string') }),
      }),
    ]),
  }),
})

/** A deliberately narrow OpenAPI profile: GET a single record with a string ID. */
export function openApiGetTool(options: OpenApiGetOptions): BusinessTool {
  const { document, path, operationId } = options
  const spec = z
    .object({
      openapi: z.string().regex(/^3\.\d+\.\d+$/),
      paths: z.record(z.string(), z.unknown()),
    })
    .safeParse(document)
  if (
    !spec.success ||
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    !Object.hasOwn(spec.data.paths, path)
  )
    invalid()
  const parts = path.slice(1).split('/')
  if (
    parts.filter((p) => p === '{id}').length !== 1 ||
    parts.some((p) => p !== '{id}' && !segment.test(p))
  )
    invalid()
  const route = getPath.safeParse(spec.data.paths[path])
  if (!route.success || route.data.get.operationId !== operationId) invalid()
  const base = endpoint(options.baseURL)
  const get = getJson(options.token, 'Bearer')
  return readConnector({
    ...options,
    async read(id, ctx) {
      const raw = await get(base + path.replace('{id}', id), ctx)
      if (!raw || typeof raw !== 'object' || !('id' in raw) || raw.id !== id)
        throw new AppError('INVALID_OUTPUT')
      return raw
    },
  })
}

type Arguments = Readonly<Record<string, string | number | boolean>>
type MaybePromise<T> = T | Promise<T>

export interface OpenApiWrite {
  authorize: (owner: Principal, args: Arguments) => MaybePromise<boolean>
  message: string | ((args: Arguments) => string)
  reviewer: (
    who: Principal,
    args: Arguments,
    review: { owner: Principal; runId: string; decision: 'approve' | 'reject' },
  ) => MaybePromise<boolean>
  readReceipt: (context: {
    principal: Principal
    runId: string
    idempotencyKey: string
    signal: AbortSignal
  }) => MaybePromise<{ status: 'completed'; output: unknown } | { status: 'failed' } | null>
}

export interface OpenApiOptions {
  /** Host-reviewed document or local JSON file path. No remote document loading. */
  spec: object | string
  baseURL: string
  tenant: string
  /** Exact operation IDs, in the desired tool order. GET only unless writes are declared. */
  include: readonly string[]
  /** Additional mandatory policy for each selected POST. Never executed without approval. */
  writes?: Readonly<Record<string, OpenApiWrite>>
  /** GET only. Traverse own object properties before filtering rows. */
  responsePath?: Readonly<Record<string, readonly string[]>>
  /** Only these required scalar fields may be disclosed for each row of a reply. */
  fields: Readonly<Record<string, readonly string[]>>
  authorize: (who: Principal, operationId: string, args: Arguments) => MaybePromise<boolean>
  headers?: (
    who: Principal,
    operationId: string,
    signal: AbortSignal,
  ) => MaybePromise<Record<string, string>>
  timeoutMs?: number
}

const name = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/)
  .refine((key) => !['__proto__', 'constructor', 'prototype'].includes(key))
const operationName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
  .refine((id) => !['constructor', 'prototype'].includes(id))
const parameter = z.object({
  name,
  in: z.enum(['path', 'query']),
  style: z.string().optional(),
  required: z.boolean().default(false),
  allowReserved: z.literal(false).optional(),
  content: z.undefined().optional(),
  schema: z.unknown(),
})
const scalar = z.strictObject({
  type: z.enum(['string', 'integer', 'number', 'boolean']),
  title: z.string().optional(),
  description: z.string().optional(),
  example: z.unknown().optional(),
  default: z.unknown().optional(),
  format: z.enum(['int32', 'int64', 'float', 'double']).optional(),
  enum: z.array(z.string()).min(1).optional(),
  minLength: z.int().nonnegative().optional(),
  maxLength: z.int().nonnegative().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
})
const record = z.record(z.string(), z.unknown())
const replyField = z.union([z.string(), z.number(), z.boolean(), z.null()])

function resolveLocal(value: unknown, components: Record<string, unknown>, kind: 'schemas' | 'parameters') {
  const node = record.parse(value)
  if (!Object.hasOwn(node, '$ref')) return node
  const ref = z.strictObject({ $ref: z.string() }).parse(node).$ref
  const prefix = '#/components/' + kind + '/'
  if (!ref.startsWith(prefix)) invalid()
  const key = name.parse(ref.slice(prefix.length))
  const entries = record.parse(components[kind])
  if (!Object.hasOwn(entries, key)) invalid()
  const resolved = record.parse(entries[key])
  if (Object.hasOwn(resolved, '$ref')) invalid()
  return resolved
}

function inputType(value: unknown, path: boolean): z.ZodType {
  const s = scalar.parse(value)
  let schema: z.ZodType
  if (s.type === 'string') {
    const min = s.minLength ?? 0
    const max = Math.min(4096, s.maxLength ?? 4096)
    if (min > max) invalid()
    schema = (s.enum ? z.enum(s.enum) : z.string()).refine((v) =>
      v.length >= min && v.length <= max && !/[\p{Cc}\p{Surrogate}]/u.test(v))
  } else if (s.enum) invalid()
  else if (s.type === 'boolean') schema = z.boolean()
  else {
    const min = s.minimum ?? Number.MIN_SAFE_INTEGER
    const max = s.maximum ?? Number.MAX_SAFE_INTEGER
    if (min > max) invalid()
    schema = (s.type === 'integer' ? z.int() : z.number()).min(min).max(max)
  }
  return path ? schema.refine((v) => segment.test(String(v))) : schema
}

function compileInputs(path: string, common: unknown, local: unknown, components: Record<string, unknown>) {
  const slots = new Set<string>()
  if (!path.startsWith('/')) invalid()
  for (const part of path.slice(1).split('/')) {
    if (segment.test(part)) continue
    if (!part.startsWith('{') || !part.endsWith('}')) invalid()
    slots.add(name.parse(part.slice(1, -1)))
  }
  const shape: Record<string, z.ZodType> = Object.create(null)
  const query: string[] = []
  for (const raw of [...z.array(z.unknown()).parse(common), ...z.array(z.unknown()).parse(local)]) {
    const p = parameter.parse(resolveLocal(raw, components, 'parameters'))
    const isPath = p.in === 'path'
    if (Object.hasOwn(shape, p.name) || (p.style && p.style !== (isPath ? 'simple' : 'form'))) invalid()
    if (isPath && (!p.required || !slots.delete(p.name))) invalid()
    if (!isPath) {
      if (p.name.toLowerCase() === '_method') invalid()
      query.push(p.name)
    }
    const type = inputType(resolveLocal(p.schema, components, 'schemas'), isPath)
    shape[p.name] = p.required ? type : type.optional()
  }
  if (slots.size) invalid()
  return {
    input: z.object(shape),
    url(base: string, args: Arguments) {
      const url = new URL(base + path.replace(/\{([^}]+)\}/g, (_, key) => String(args[key])))
      for (const key of query) {
        if (Object.hasOwn(args, key) && args[key] !== undefined) url.searchParams.set(key, String(args[key]))
      }
      return url
    },
  }
}

function postInput(requestBody: unknown, components: Record<string, unknown>) {
  const body = z.object({
    required: z.literal(true),
    content: z.strictObject({
      'application/json': z.strictObject({ schema: z.unknown() }),
    }),
  }).parse(requestBody)
  const raw = resolveLocal(body.content['application/json'].schema, components, 'schemas')
  const schema = z.strictObject({
    type: z.literal('object'),
    title: z.string().optional(),
    description: z.string().optional(),
    properties: z.record(name, z.unknown()),
    required: z.array(name).default([]),
    additionalProperties: z.literal(false).optional(),
  }).parse(raw)
  const required = new Set(schema.required)
  const shape: Record<string, z.ZodType> = Object.create(null)
  for (const [key, value] of Object.entries(schema.properties)) {
    if (key.toLowerCase() === '_method') invalid()
    const type = inputType(resolveLocal(value, components, 'schemas'), false)
    shape[key] = required.delete(key) ? type : type.optional()
  }
  if (!Object.keys(shape).length || required.size) invalid()
  return z.object(shape)
}

async function bounded<T>(
  parent: AbortSignal,
  timeoutMs: number,
  action: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)])
  if (signal.aborted) throw new AppError('ABORTED')
  let abort: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(new AppError('ABORTED'))
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([action(signal), stopped])
  } catch (error) {
    if (signal.aborted) throw new AppError('ABORTED')
    throw new AppError(error instanceof AppError ? error.code : 'TOOL_FAILED')
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
  }
}

const headerMap = z.record(z.string(), z.string())

function compileOperation(
  options: OpenApiOptions,
  base: string,
  path: string,
  id: string,
  item: Record<string, unknown>,
  op: Record<string, unknown>,
  components: Record<string, unknown>,
  write?: OpenApiWrite,
  responsePath: readonly string[] = [],
): BusinessTool {
  const { tenant, authorize, headers, timeoutMs = 5000 } = options
  const params = compileInputs(path, item.parameters ?? [], op.parameters ?? [], components)
  const names = z.array(name).min(1).max(64).parse(options.fields[id])
  if (new Set(names).size !== names.length) invalid()
  const row = z.object(Object.fromEntries(names.map((key) => [key, replyField])))
  const output: z.ZodType = z.union([row, z.array(row)])
  const authorizeWrite = write?.authorize
  const granted = async (who: Principal, args: Record<string, unknown>) => {
    try {
      const data = Object.freeze(args) as Arguments
      return who.tenant === tenant && (await authorize(who, id, data)) === true &&
        (!authorizeWrite || (await authorizeWrite(who, data)) === true)
    } catch {
      return false
    }
  }
  const description = z.string().min(1).parse(op.summary ?? op.description ?? id)
  async function request(
    args: Arguments,
    principal: Principal,
    signal: AbortSignal,
    checkAccess?: () => Promise<void>,
    key?: string,
  ) {
    const auth = headers ? await headers(principal, id, signal) : {}
    const parsed = headerMap.safeParse(auth)
    if (!parsed.success) throw new AppError('DENIED')
    const requestHeaders = new Headers(parsed.data)
    if (['host', 'x-http-method', 'x-http-method-override', 'x-method-override'].some(
      (name) => requestHeaders.has(name),
    )) throw new AppError('DENIED')
    requestHeaders.set('accept', 'application/json')
    if (write) {
      if (!key) throw new AppError('DENIED')
      requestHeaders.set('idempotency-key', key)
      requestHeaders.set('content-type', 'application/json')
    }
    await checkAccess?.()
    signal.throwIfAborted()
    const response = await fetch(params.url(base, args), {
      method: write ? 'POST' : 'GET', headers: requestHeaders, signal,
      body: write ? JSON.stringify(args) : undefined, redirect: 'error', credentials: 'omit',
    })
    if (response.status !== 200 && !(write && response.status === 201)) {
      await response.body?.cancel()
      throw new AppError([401, 403, 404].includes(response.status) ? 'DENIED' : 'TOOL_FAILED')
    }
    let result = await readResponse(response, 256 * 1024)
    if (!(await granted(principal, args))) throw new AppError('DENIED')
    await checkAccess?.()
    for (const key of responsePath) {
      if (!result || typeof result !== 'object' || Array.isArray(result) || !Object.hasOwn(result, key))
        throw new AppError('INVALID_OUTPUT')
      result = (result as Record<string, unknown>)[key]
    }
    return result
  }

  if (write) {
    const { message, reviewer, readReceipt } = write
    if (Object.keys(params.input.shape).length || typeof authorizeWrite !== 'function' ||
      typeof reviewer !== 'function' || typeof readReceipt !== 'function' ||
      !(typeof message === 'function' || (typeof message === 'string' && message.trim()))) invalid()
    // Return the original descriptor. The approval registry is keyed by its invoke function.
    return tool({
      name: id, description, input: postInput(op.requestBody, components), output, authorize: granted,
      approval: {
        required: true,
        message: typeof message === 'string' ? message : args => message(args as Arguments),
        reviewer: (who, args, review) => reviewer(who, args as Arguments, review),
      },
      execute: (args, ctx) => bounded(ctx.signal, timeoutMs, signal =>
        request(args as Arguments, ctx.principal, signal, ctx.checkAccess, ctx.idempotencyKey)),
      readReceipt: ctx => bounded(ctx.signal, timeoutMs, async signal => {
        await ctx.checkAccess()
        signal.throwIfAborted()
        const { principal, idempotencyKey, runId } = ctx
        return readReceipt({ principal, idempotencyKey, runId, signal })
      }),
    })
  }

  const business = tool({
    name: id, description, input: params.input, output, authorize: granted,
    execute: (args, ctx) => request(args as Arguments, ctx.principal, ctx.signal, ctx.checkAccess),
  })
  return {
    ...business,
    invoke: (args, ctx) => bounded(ctx.signal, timeoutMs, signal =>
      business.invoke(args, { ...ctx, signal })),
  }
}

const specification = z.object({
  openapi: z.string().regex(/^3\.[01]\.\d+$/),
  paths: z.record(z.string(), record),
  components: record.default({}),
})
const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']

function generateTools(document: unknown, options: OpenApiOptions): BusinessTool[] {
  const spec = specification.parse(document)
  const { tenant, authorize, headers, timeoutMs = 5000 } = options
  const base = endpoint(options.baseURL)
  const include = z.array(operationName).min(1).max(128).parse(options.include)
  const allowed = new Set(include)
  if (allowed.size !== include.length || typeof tenant !== 'string' || !tenant.trim() ||
    typeof authorize !== 'function' || (headers !== undefined && typeof headers !== 'function') ||
    !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) invalid()

  const writes = options.writes === undefined ? {} : options.writes
  if (!writes || typeof writes !== 'object' || Array.isArray(writes) ||
      Object.keys(writes).some(key => !allowed.has(key))) invalid()
  const responsePath = z.record(operationName, z.array(name).min(1).max(8))
    .optional().parse(options.responsePath)
  if (responsePath && Object.keys(responsePath).some(id => !allowed.has(id) || Object.hasOwn(writes, id)))
    invalid()
  const tools = new Map<string, BusinessTool>()
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue
      const op = record.parse(item[method])
      const id = op.operationId
      if (typeof id !== 'string' || !allowed.has(id)) continue
      if (tools.has(id) || '$ref' in item || '$ref' in op || !Object.hasOwn(options.fields, id))
        invalid()
      const isWrite = Object.hasOwn(writes, id)
      const write = isWrite ? writes[id] : undefined
      if (isWrite) {
        if (method !== 'post' || !write) invalid()
      } else if (method !== 'get' || 'requestBody' in op) invalid()
      const projection = responsePath && Object.hasOwn(responsePath, id) ? responsePath[id] : undefined
      tools.set(id, compileOperation(options, base, path, id, item, op, spec.components, write, projection))
    }
  }
  return include.map((id) => tools.get(id) ?? invalid())
}

/** Compile a host-selected list of GETs and approval-gated POSTs. No service is contacted during discovery. */
export async function openapi(options: OpenApiOptions): Promise<BusinessTool[]> {
  try {
    const document = typeof options.spec === 'string'
      ? JSON.parse(await readFile(options.spec, 'utf8'))
      : options.spec
    return generateTools(document, options)
  } catch {
    throw new AppError('INVALID_INPUT', 'OpenAPI document or operation configuration')
  }
}

function responseColumns(op: Record<string, unknown>, components: Record<string, unknown>) {
  const response = z.object({
    '200': z.object({ content: z.object({ 'application/json': z.object({ schema: z.unknown() }) }) }),
  }).parse(op.responses)
  const schema = (node: unknown) => resolveLocal(node, components, 'schemas')
  let row = schema(response['200'].content['application/json'].schema)
  const responsePath: string[] = []
  // Only infer conventional envelopes. Hosts can configure other paths manually.
  for (const key of ['data', 'items']) {
    if (row.type !== 'object') break
    const properties = record.parse(row.properties)
    if (!Object.hasOwn(properties, key)) continue
    const child = schema(properties[key])
    if (child.type !== 'array' && child.type !== 'object') continue
    row = child
    responsePath.push(key)
  }
  if (row.type === 'array') row = schema(row.items)
  if (row.type !== 'object') invalid()
  const fields = Object.entries(record.parse(row.properties))
    .filter(([key, value]) => {
      const { type } = schema(value)
      return name.safeParse(key).success && typeof type === 'string' &&
        ['string', 'integer', 'number', 'boolean'].includes(type)
    })
    .map(([key]) => key)
  if (!fields.length) invalid()
  return { responsePath, fields }
}

/** CLI discovery only. Reuse the runtime compiler, never invoke a generated tool. */
export function inspectOpenApi(document: unknown) {
  const spec = specification.parse(document)
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  const operations = Object.entries(spec.paths).flatMap(([path, item]) => methods
    .filter(method => Object.hasOwn(item, method))
    .map(method => {
      const op = record.parse(item[method])
      const id = operationName.safeParse(op.operationId).data
      if (id && seen.has(id)) duplicates.add(id)
      if (id) seen.add(id)
      return { method, path, item, op, id }
    }))
  return operations.map(({ method, path, item, op, id }) => {
    const info = { method: method.toUpperCase(), path, id }
    if (!id) return { ...info, reason: 'Missing or invalid operationId' }
    if (duplicates.has(id)) return { ...info, reason: 'Duplicate operationId' }
    if (method === 'post') return { ...info, reason: 'Configure writes, approval and receipt lookup manually' }
    if (method !== 'get') return { ...info, reason: 'Only read-only GET operations can be generated' }
    if ('$ref' in item || '$ref' in op || 'requestBody' in op)
      return { ...info, reason: 'GET body or path/operation reference is unsupported' }
    const baseURL = 'https://example.invalid'
    try {
      compileOperation({
        baseURL, tenant: 'preview', spec, include: [id], fields: { [id]: ['id'] }, authorize: () => false,
      }, baseURL, path, id, item, op, spec.components)
    } catch {
      return { ...info, reason: 'Unsupported path, parameters or tool description' }
    }
    try {
      return { ...info, id, ...responseColumns(op, spec.components) }
    } catch {
      return { ...info, reason: 'Expected a 200 application/json row schema with scalar properties' }
    }
  })
}
