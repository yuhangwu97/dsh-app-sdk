/**
 * GraphQL -> SDK tools. Introspects a GraphQL endpoint via an injectable fetch,
 * maps query fields to read tools and mutation fields to approval-capable write
 * tools, and executes operations with variables. No GraphQL dependency, no new
 * dependencies, no DSH and no real network in tests.
 *
 * This is a deliberately narrow structural mapping: scalar/enum/list/input-object
 * arguments and scalar/enum return fields; no subscriptions, fragments, interfaces,
 * unions, custom directives or relay connections. Review the exposed schema before
 * enabling mutations; mutations always require host approval (reviewer callback).
 */
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { tool } from '../runtime/tool.js'

export type GraphQLOperation = 'query' | 'mutation'

export interface GraphQLTool extends BusinessTool {
  readOnly: boolean
  graphql: { operation: GraphQLOperation; field: string }
}

export interface GraphQLToolsOptions {
  endpoint: string
  tenant: string
  authorize: (who: Principal, field: string, operation: GraphQLOperation, args: Record<string, unknown>) => boolean | Promise<boolean>
  fetch?: typeof fetch
  headers?: Record<string, string>
  /** Per-call bearer token; `who` is undefined during schema introspection. */
  token?: (who: Principal | undefined, signal: AbortSignal) => string | Promise<string>
  /** Allow non-loopback endpoints (https/http); default false (loopback only, matching connectors). */
  allowRemote?: boolean
  timeoutMs?: number
  maxResponseBytes?: number
  maxTools?: number
  include?: readonly string[]
  exclude?: readonly string[]
  /** Required when any mutation is exposed; review/approve every write. */
  reviewer?: (
    who: Principal,
    field: string,
    args: Record<string, unknown>,
    review: { owner: Principal; runId: string; decision: 'approve' | 'reject' },
  ) => boolean | Promise<boolean>
  /** Read-only business receipt lookup for approved mutations; default returns null. */
  reconcile?: (context: {
    principal: Principal
    runId: string
    idempotencyKey: string
    signal: AbortSignal
  }) => Promise<{ status: 'completed'; output: unknown } | { status: 'failed' } | null> | { status: 'completed'; output: unknown } | { status: 'failed' } | null
  idempotencyKey?: (args: Record<string, unknown>, who: Principal) => string | Promise<string>
  summary?: string | ((args: Record<string, unknown>) => string)
}

const MAX_TYPES = 1000
const MAX_FIELDS = 16
const MAX_ARGS = 8
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const RESERVED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'proxy-connection', 'keep-alive'])
const TOOL_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

const INTROSPECTION_QUERY = [
  'query IntrospectionQuery {',
  '  __schema {',
  '    queryType { name }',
  '    mutationType { name }',
  '    types {',
  '      kind name description',
  '      fields { name description args { name description type { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } } }',
  '      inputFields { name description type { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } } }',
  '      enumValues { name }',
  '    }',
  '  }',
  '}',
].join('\n')

type TypeRef = { kind?: string; name?: string | null; ofType?: TypeRef | null }
type FieldDef = { name?: string; description?: string | null; type?: TypeRef; args?: { name?: string; description?: string | null; type?: TypeRef }[] | null }
type InputDef = { name?: string; description?: string | null; type?: TypeRef }
type TypeDef = { kind?: string; name?: string; description?: string | null; fields?: FieldDef[] | null; inputFields?: InputDef[] | null; enumValues?: { name?: string }[] | null }

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'GraphQL configuration')
}

function validateEndpoint(value: unknown, allowRemote: boolean): string {
  if (typeof value !== 'string' || !/^https?:\/\/[^\\\s@?#]+$/.test(value)) invalid()
  let url: URL
  try {
    url = new URL(value)
  } catch {
    invalid()
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') invalid()
  if (url.username || url.password || url.hash) invalid()
  if (!allowRemote && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) invalid()
  return url.href.replace(/\/$/, '')
}

function validateHeaders(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  if (!isPlain(value)) invalid()
  if (Object.keys(value).length > 32) invalid()
  const headers: Record<string, string> = {}
  for (const [name, headerValue] of Object.entries(value)) {
    if (name.length > 128 || !HEADER_NAME.test(name) || RESERVED_HEADERS.has(name.toLowerCase())) invalid()
    if (typeof headerValue !== 'string' || headerValue.length > 4096 || /[\r\n\u0000]/.test(headerValue)) invalid()
    headers[name] = headerValue
  }
  return headers
}

function typeName(ref: TypeRef | null | undefined): string {
  let current: TypeRef | null | undefined = ref
  for (let depth = 0; current && depth < 8; depth++) {
    if (current.kind === 'NON_NULL' || current.kind === 'LIST') {
      current = current.ofType
      continue
    }
    return typeof current.name === 'string' ? current.name : ''
  }
  return ''
}

function typeString(ref: TypeRef | null | undefined): string {
  if (!ref) return 'String'
  if (ref.kind === 'NON_NULL') return typeString(ref.ofType) + '!'
  if (ref.kind === 'LIST') return '[' + typeString(ref.ofType) + ']'
  const name = typeof ref.name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(ref.name) ? ref.name : 'String'
  return name
}

function isRequired(ref: TypeRef | null | undefined): boolean {
  return ref?.kind === 'NON_NULL'
}

function scalarZod(type: TypeRef | null | undefined, types: Map<string, TypeDef>): z.ZodTypeAny {
  const name = typeName(type)
  const def = types.get(name)
  if (def?.kind === 'ENUM') {
    const values = (def.enumValues ?? []).map((entry) => entry.name).filter((entry): entry is string => typeof entry === 'string' && entry.length > 0).slice(0, 64)
    if (values.length) return z.enum(values as [string, ...string[]])
    return z.string()
  }
  if (name === 'Int') return z.number().int()
  if (name === 'Float') return z.number()
  if (name === 'Boolean') return z.boolean()
  if (name === 'String' || name === 'ID') return z.string()
  if (def?.kind === 'INPUT_OBJECT') return inputObjectZod(def, types, 0)
  return z.string()
}

function inputObjectZod(def: TypeDef, types: Map<string, TypeDef>, depth: number): z.ZodTypeAny {
  if (depth >= 4) return z.record(z.string(), z.unknown())
  const shape: Record<string, z.ZodTypeAny> = {}
  for (const field of (def.inputFields ?? []).slice(0, MAX_ARGS)) {
    if (!field?.name || !FIELD_NAME.test(field.name)) continue
    let schema: z.ZodTypeAny
    if (field.type?.kind === 'LIST') {
      schema = z.array(scalarZod(field.type.ofType, types))
      if (field.type.ofType?.kind === 'NON_NULL') schema = z.array(scalarZod(field.type.ofType.ofType, types))
    } else if (field.type?.kind === 'NON_NULL' && field.type.ofType?.kind === 'LIST') {
      schema = z.array(scalarZod(field.type.ofType.ofType, types))
    } else {
      schema = scalarZod(field.type, types)
    }
    shape[field.name] = isRequired(field.type) ? schema : schema.optional()
  }
  return z.object(shape)
}

function argSchema(ref: TypeRef | null | undefined, types: Map<string, TypeDef>): z.ZodTypeAny {
  if (!ref) return z.string()
  if (ref.kind === 'NON_NULL') return argSchema(ref.ofType, types)
  if (ref.kind === 'LIST') return z.array(argSchema(ref.ofType, types))
  return scalarZod(ref, types)
}

function selectionFor(type: TypeRef | null | undefined, types: Map<string, TypeDef>): string {
  const name = typeName(type)
  const def = types.get(name)
  if (!def || def.kind !== 'OBJECT') return ''
  const names: string[] = []
  for (const field of (def.fields ?? []).slice(0, 40)) {
    if (!field?.name || !FIELD_NAME.test(field.name) || field.name.startsWith('__')) continue
    const fieldType = types.get(typeName(field.type))
    if (!fieldType || fieldType.kind === 'SCALAR' || fieldType.kind === 'ENUM') {
      names.push(field.name)
      if (names.length >= MAX_FIELDS) break
    }
  }
  return names.length ? names.join(' ') : '__typename'
}

function extractSchema(raw: unknown): { query?: string; mutation?: string; types: Map<string, TypeDef> } {
  if (!isPlain(raw)) throw new AppError('NOT_CONFIGURED', 'GraphQL introspection')
  if (Array.isArray(raw.errors) && raw.errors.length) throw new AppError('NOT_CONFIGURED', 'GraphQL introspection')
  const schema = raw.data && isPlain(raw.data) ? raw.data.__schema : undefined
  if (!isPlain(schema) || !Array.isArray(schema.types)) throw new AppError('NOT_CONFIGURED', 'GraphQL introspection')
  if (schema.types.length > MAX_TYPES) throw new AppError('INVALID_OUTPUT', 'GraphQL introspection')
  const types = new Map<string, TypeDef>()
  for (const entry of schema.types) {
    if (!isPlain(entry) || typeof entry.name !== 'string' || !entry.name) continue
    const type: TypeDef = entry as TypeDef
    if (type.kind === 'OBJECT' && Array.isArray(type.fields) && type.fields.length > 1000) continue
    if (type.kind === 'INPUT_OBJECT' && Array.isArray(type.inputFields) && type.inputFields.length > 1000) continue
    types.set(entry.name, type)
  }
  const query = isPlain(schema.queryType) && typeof schema.queryType.name === 'string' ? schema.queryType.name : undefined
  const mutation = isPlain(schema.mutationType) && typeof schema.mutationType.name === 'string' ? schema.mutationType.name : undefined
  return { query, mutation, types }
}

async function readJson(response: Response, maxBytes: number): Promise<unknown> {
  let text: string
  try {
    text = await response.text()
  } catch {
    throw new AppError('TOOL_FAILED', 'GraphQL response')
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new AppError('INVALID_OUTPUT', 'GraphQL response')
  try {
    return JSON.parse(text)
  } catch {
    throw new AppError('INVALID_OUTPUT', 'GraphQL response')
  }
}

export async function createGraphQLTools(options: GraphQLToolsOptions): Promise<GraphQLTool[]> {
  if (!isPlain(options)) invalid()
  const allowed = new Set([
    'endpoint', 'tenant', 'authorize', 'fetch', 'headers', 'token', 'allowRemote', 'timeoutMs', 'maxResponseBytes',
    'maxTools', 'include', 'exclude', 'reviewer', 'reconcile', 'idempotencyKey', 'summary',
  ])
  if (Object.keys(options).some((key) => !allowed.has(key))) invalid()
  const endpoint = validateEndpoint(options.endpoint, options.allowRemote === true)
  if (typeof options.tenant !== 'string' || !options.tenant.trim()) invalid()
  if (typeof options.authorize !== 'function') invalid()
  if (options.fetch !== undefined && typeof options.fetch !== 'function') invalid()
  if (options.token !== undefined && typeof options.token !== 'function') invalid()
  if (options.allowRemote !== undefined && typeof options.allowRemote !== 'boolean') invalid()
  const fetchImpl = options.fetch ?? fetch
  const headers = validateHeaders(options.headers)
  const timeoutMs = options.timeoutMs === undefined ? 5000 : options.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) invalid()
  const maxResponseBytes = options.maxResponseBytes === undefined ? 256 * 1024 : options.maxResponseBytes
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > 1024 * 1024) invalid()
  const maxTools = options.maxTools === undefined ? 64 : options.maxTools
  if (!Number.isInteger(maxTools) || maxTools < 1 || maxTools > 256) invalid()
  const include = options.include === undefined ? undefined : new Set(options.include)
  const exclude = options.exclude === undefined ? undefined : new Set(options.exclude)
  if (include && (include.size > 256 || [...include].some((entry) => typeof entry !== 'string' || !entry))) invalid()
  if (exclude && (exclude.size > 256 || [...exclude].some((entry) => typeof entry !== 'string' || !entry))) invalid()
  if (options.reviewer !== undefined && typeof options.reviewer !== 'function') invalid()
  if (options.reconcile !== undefined && typeof options.reconcile !== 'function') invalid()
  if (options.idempotencyKey !== undefined && typeof options.idempotencyKey !== 'function') invalid()
  if (options.summary !== undefined && typeof options.summary !== 'function' && typeof options.summary !== 'string') invalid()

  async function request(who: Principal | undefined, query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new AppError('ABORTED')
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), timeoutMs)
    const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
    const requestHeaders: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json', ...headers }
    if (options.token) {
      let token: unknown
      try {
        token = await options.token(who, combined)
      } catch {
        token = undefined
      }
      if (typeof token !== 'string' || !token || token.length > 4096 || /[\s\r\n]/.test(token)) throw new AppError('DENIED', 'GraphQL credentials')
      requestHeaders.authorization = 'Bearer ' + token
    }
    let response: Response
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({ query, variables }),
        signal: combined,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
      })
    } catch (error) {
      if (signal?.aborted || deadline.signal.aborted) throw new AppError('ABORTED')
      if (error instanceof AppError) throw error
      throw new AppError('TOOL_FAILED', 'GraphQL request')
    } finally {
      clearTimeout(timer)
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {})
      if (response.status === 401 || response.status === 403) throw new AppError('DENIED', 'GraphQL credentials')
      if (response.status === 404) throw new AppError('NOT_CONFIGURED', 'GraphQL endpoint')
      throw new AppError('TOOL_FAILED', 'GraphQL request')
    }
    return readJson(response, maxResponseBytes)
  }

  const schemaPayload = await request(undefined, INTROSPECTION_QUERY, {}) as Record<string, unknown>
  const schema = extractSchema(schemaPayload)
  const operations: { kind: GraphQLOperation; field: FieldDef }[] = []
  if (schema.query) {
    const type = schema.types.get(schema.query)
    for (const field of type?.fields ?? []) if (field?.name) operations.push({ kind: 'query', field })
  }
  if (schema.mutation) {
    const type = schema.types.get(schema.mutation)
    for (const field of type?.fields ?? []) if (field?.name) operations.push({ kind: 'mutation', field })
  }
  const names = new Set<string>()
  for (const { field } of operations) if (field.name) names.add(field.name)
  const duplicates = new Set<string>()
  for (const { field } of operations) {
    if (field.name && operations.filter((entry) => entry.field.name === field.name).length > 1) duplicates.add(field.name)
  }
  const tools: GraphQLTool[] = []
  for (const { kind, field } of operations) {
    if (tools.length >= maxTools) break
    if (!field.name || !FIELD_NAME.test(field.name) || field.name.startsWith('__')) continue
    const key = kind + '.' + field.name
    if (include && !include.has(field.name) && !include.has(key)) continue
    if (exclude && (exclude.has(field.name) || exclude.has(key))) continue
    const args = (field.args ?? []).slice(0, MAX_ARGS)
    if (args.some((arg) => !arg?.name || !FIELD_NAME.test(arg.name))) continue
    const shape: Record<string, z.ZodTypeAny> = {}
    for (const arg of args) {
      const name = arg.name!
      shape[name] = isRequired(arg.type) ? argSchema(arg.type, schema.types) : argSchema(arg.type, schema.types).optional()
    }
    const inputSchema = z.object(shape)
    const toolName = duplicates.has(field.name) ? kind + '_' + field.name : field.name
    if (!TOOL_NAME.test(toolName)) continue
    const queryVars = args.map((arg) => '$' + arg.name + ': ' + typeString(arg.type)).join(', ')
    const callArgs = args.map((arg) => arg.name + ': $' + arg.name).join(', ')
    const selection = selectionFor(field.type, schema.types)
    const opKeyword = kind === 'mutation' ? 'mutation' : 'query'
    const document = opKeyword + (queryVars ? ' (' + queryVars + ')' : '') + ' { ' + field.name + (callArgs ? ' (' + callArgs + ')' : '') + (selection ? ' { ' + selection + ' }' : '') + ' }'
    const assign = (value: unknown, who: Principal, signal?: AbortSignal): Promise<unknown> => {
      return request(who, document, value as Record<string, unknown>, signal).then((payload) => {
        if (!isPlain(payload)) throw new AppError('INVALID_OUTPUT', 'GraphQL response')
        if (Array.isArray(payload.errors) && payload.errors.length) throw new AppError('TOOL_FAILED', 'GraphQL errors')
        const data = isPlain(payload.data) ? payload.data : undefined
        if (!data || !Object.hasOwn(data, field.name!)) throw new AppError('INVALID_OUTPUT', 'GraphQL response')
        return data[field.name!]
      })
    }
    const authorize = (who: Principal, argsInput: Record<string, unknown>) => options.authorize(who, field.name!, kind, argsInput)
    if (kind === 'query') {
      const queryTool = tool({
        name: toolName,
        description: typeof field.description === 'string' && field.description.trim() ? field.description : 'GraphQL query ' + field.name,
        input: inputSchema,
        output: z.unknown(),
        authorize: (who, argsInput) => authorize(who, argsInput),
        execute: async (argsInput, context) => {
          const result = await assign(argsInput, context.principal, context.signal)
          context.signal.throwIfAborted()
          if (result === undefined) throw new AppError('INVALID_OUTPUT', 'GraphQL response')
          return result as never
        },
      })
      tools.push({ ...queryTool, readOnly: true, graphql: { operation: 'query', field: field.name } })
      continue
    }
    if (!options.reviewer) invalid()
    const summary = options.summary === undefined
      ? 'GraphQL mutation ' + field.name
      : typeof options.summary === 'function' ? options.summary : options.summary
    const mutationTool = tool({
      name: toolName,
      description: typeof field.description === 'string' && field.description.trim() ? field.description : 'GraphQL mutation ' + field.name,
      input: inputSchema,
      output: z.unknown(),
      authorize: (who, argsInput) => authorize(who, argsInput),
      approval: {
        required: true,
        summary: typeof summary === 'function' ? (argsInput) => summary(argsInput as Record<string, unknown>) : summary,
        reviewer: (who, argsInput, review) => options.reviewer!(who, field.name!, argsInput as Record<string, unknown>, review),
        reconcile: options.reconcile ?? (() => null),
        ...(options.idempotencyKey && { idempotencyKey: (argsInput, who) => options.idempotencyKey!(argsInput as Record<string, unknown>, who) }),
      },
      execute: async (argsInput, context) => {
        const result = await assign(argsInput, context.principal, context.signal)
        context.signal.throwIfAborted()
        if (result === undefined) throw new AppError('INVALID_OUTPUT', 'GraphQL response')
        return result as never
      },
    })
    tools.push({ ...mutationTool, readOnly: false, graphql: { operation: 'mutation', field: field.name } })
  }
  return tools
}

/** Alias matching the `graphqlTools` spelling. */
export const graphqlTools = createGraphQLTools
