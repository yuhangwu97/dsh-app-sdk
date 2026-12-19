import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import { tool as businessTool } from '../runtime/tool.js'
import { idInput, invalid, readConnector, type HttpConnectorPolicy } from './base.js'
import {
  bounded, compileOpenApiTools, connectorInputSchema, inspectConnectorApi, projectOpenApiRow,
  safeMappingKey as safeKey, sensitiveMappingKey as sensitive,
} from './openapi.js'

const column = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/).refine(safeKey)
const alias = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/).refine(safeKey)
const scalar = z.union([z.string().max(2048), z.number(), z.boolean(), z.null()])
const ownerKeys = z.strictObject({ tenant: column, user: column, id: column })
export const mappingFields = {
  spec: z.record(z.string(), z.unknown()),
  operationId: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).refine(safeKey),
  inputs: z.array(z.strictObject({
    name: column, from: z.enum(['id', 'tenant', 'user', 'constant', 'page', 'offset', 'size', 'filter']),
    value: z.string().min(1).max(4096).optional(),
  })).max(64),
  pageSize: z.int().min(1).max(50).optional(),
  owner: ownerKeys,
  outputs: z.array(z.strictObject({ field: column, alias })).min(1).max(16),
}
const mapping = z.strictObject(mappingFields)
type Mapping = z.infer<typeof mapping>
export type MappingSummary = Pick<Mapping, 'operationId' | 'owner' | 'outputs'> & {
  array?: boolean
  pageSize?: number
  inputs: Omit<Mapping['inputs'][number], 'value'>[]
}
type RecordIdentity = Principal & { id: string }
const listInput = z.string().max(2000)
const listQuery = z.strictObject({
  page: z.int().min(1).max(1_000_000).default(1),
  filter: z.string().min(1).max(512).optional(),
  id: idInput.optional(),
})
type Query = z.infer<typeof listQuery>

// The tool exposes a single string input. It cannot override server-owned page sizes or identities.
export function parseListInput(value: string): Query {
  if (!listInput.safeParse(value).success) invalid()
  if (!value.trim()) return { page: 1 }
  let source: unknown
  try { source = /^[1-9]\d*$/.test(value) ? { page: Number(value) } : JSON.parse(value) }
  catch { invalid() }
  const result = listQuery.safeParse(source)
  if (!result.success) invalid()
  return result.data
}

function distinct(keys: string[]) {
  return new Set(keys.map(k => k.toLowerCase())).size === keys.length
}

export function identityField(key: string, owner: Mapping['owner']) {
  const compact = (value: string) => value.replace(/[_.-]/g, '').toLowerCase()
  // Also recognize identity keys in nested objects, e.g. meta.employeeId or meta.employee.id.
  const parts = key.split('.')
  const leaf = parts.at(-1)!
  const name = /^(?:id|key|code|slug|uuid)$/i.test(leaf) ? compact(parts.slice(-2).join('')) : compact(leaf)
  if (/^(tenant|org|organisation|organization|company|workspace)(id|key|code|slug|uuid)?$/.test(name)) return 'tenant'
  if (/^(user|reader|employee|staff|member|principal|subject|person|owner|account)(id|key|code|slug|uuid)?$/.test(name)) return 'user'
  if (compact(key) === compact(owner.tenant)) return 'tenant'
  if (compact(key) === compact(owner.user)) return 'user'
}

// Numeric identities must round-trip without truncation or loss of leading zeroes.
function parameter(type: string, value: string, constant: boolean) {
  if (type === 'string') return value
  if (type === 'integer' && Number.isSafeInteger(Number(value)) && String(Number(value)) === value) return Number(value)
  if (constant && type === 'boolean' && (value === 'true' || value === 'false')) return value === 'true'
  if (constant && type === 'number' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value) && Number.isFinite(Number(value)))
    return Number(value)
  invalid()
}

function plan({ spec, operationId, inputs, owner, outputs, pageSize }: Mapping) {
  // Recompile the single reviewed operation. No trust in field lists supplied by a browser.
  const operations = inspectConnectorApi(spec)
  const op = operations[0]
  if (operations.length !== 1 || !op || 'reason' in op || op.method !== 'GET' || op.id !== operationId) invalid()
  const { array, fieldPaths } = op
  const columns = new Set(op.fields)
  const owners = Object.values(owner)
  const names = inputs.map(row => row.name)
  const id = inputs.find(row => row.from === 'id')?.name
  const controls = inputs.map(row => row.from).filter(from => ['page', 'offset', 'size', 'filter', 'id'].includes(from))
  const paged = controls.includes('page') || controls.includes('offset')
  const size = pageSize ?? 20
  if (!distinct(controls) || (controls.includes('page') && controls.includes('offset')) ||
      (!array && (!id || controls.length !== 1 || pageSize !== undefined))) invalid()
  if (!distinct(names) || !distinct(owners) || owners.some(key => !columns.has(key)) ||
      identityField(owner.id, owner) || identityField(owner.user, owner) !== 'user' ||
      identityField(owner.tenant, owner) !== 'tenant' ||
      !distinct(outputs.map(row => row.field)) || !distinct(outputs.map(row => row.alias)) ||
      outputs.some(({ field, alias }) => !columns.has(field) || identityField(field, owner) ||
        identityField(alias, owner) || sensitive(alias))) invalid()

  const parameters = new Map(op.parameters.map(p => [p.name, p]))
  if (op.parameters.some(p => p.required && !names.includes(p.name))) invalid()
  const schema = connectorInputSchema(op.spec, operationId)
  const bindings = inputs.map(({ name, from, value }) => {
    const param = parameters.get(name)
    const bound = identityField(name, owner)
    if (!param || (bound && from !== bound)) invalid()
    if (from === 'constant') {
      if (!value?.trim()) invalid()
      const fixed = parameter(param.type, value, true)
      if (!schema.shape[name].safeParse(fixed).success) invalid()
      return { name, get: () => fixed }
    }
    if (value !== undefined) invalid()
    const { type } = param
    if (from === 'filter') return { name, get: (_: Principal, q: Query) =>
      q.filter === undefined ? undefined : parameter(type, q.filter, true) }
    if (from === 'page' || from === 'offset' || from === 'size') {
      if (type === 'boolean') invalid()
      const pageValue = (page: number) => {
        const n = from === 'page' ? page : from === 'offset' ? (page - 1) * size : size
        return type === 'string' ? String(n) : n
      }
      if (!schema.shape[name].safeParse(pageValue(1)).success) invalid()
      return { name, get: (_: Principal, q: Query) => pageValue(q.page) }
    }
    if (type !== 'string' && type !== 'integer') invalid()
    return { name, get: (who: Principal, q: Query) => parameter(type, from === 'id' ? q.id! : who[from], false) }
  })
  function request(who: RecordIdentity) {
    if (!idInput.safeParse(who.user).success || !idInput.safeParse(who.tenant).success) invalid()
    const query: Query = array ? parseListInput(who.id) : { page: 1, id: who.id }
    if (Boolean(id) !== (query.id !== undefined) || (query.id !== undefined && !idInput.safeParse(query.id).success) ||
        (query.filter !== undefined && !controls.includes('filter')) || (query.page !== 1 && !paged)) invalid()
    const entries = bindings.map(({ name, get }) => [name, get(who, query)] as const)
    const args = Object.fromEntries(entries.filter(([, value]) => value !== undefined))
    if (!schema.safeParse(args).success) invalid()
    return { args, query }
  }
  const fields = [...new Set([...owners, ...outputs.map(row => row.field)])]
  const output = z.object(Object.fromEntries(outputs.map(row => [row.alias, scalar])))
  const limit = controls.includes('size') ? size : 50
  function project(raw: unknown, who: Principal, query: Query, preview = false) {
    if (array !== Array.isArray(raw)) throw new AppError('INVALID_OUTPUT')
    const rows = Array.isArray(raw) ? raw : [raw]
    if (rows.length > limit) throw new AppError('INVALID_OUTPUT')
    const ids: string[] = []
    const items = rows.map(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppError('INVALID_OUTPUT')
      const row = preview ? projectOpenApiRow(value, fieldPaths, fields) : value as Record<string, unknown>
      const identifier = (name: string) => {
        const item = row[name]
        const text = typeof item === 'number' && Number.isSafeInteger(item) ? String(item) : item
        if (!Object.hasOwn(row, name) || typeof text !== 'string' || !idInput.safeParse(text).success)
          throw new AppError('DENIED')
        return text
      }
      const recordId = identifier(owner.id)
      if (identifier(owner.tenant) !== who.tenant || identifier(owner.user) !== who.user ||
          (query.id !== undefined && recordId !== query.id)) throw new AppError('DENIED')
      ids.push(recordId)
      const selected = output.safeParse(Object.fromEntries(outputs.map(({ field, alias }) =>
        [alias, Object.hasOwn(row, field) ? row[field] : undefined])))
      if (!selected.success) throw new AppError('INVALID_OUTPUT')
      return selected.data
    })
    const result = array ? { items, page: query.page } : items[0]
    if (JSON.stringify(result).length > 16000) throw new AppError('INVALID_OUTPUT')
    return { ids, result, items }
  }
  return { ...op, fields, request, id, project, output, size, limit }
}

/** Local sample only. No network request, credential, or live access grant is involved. */
export function previewMappedRecord(config: unknown, sample: unknown, who: RecordIdentity) {
  const parsed = mapping.safeParse(config)
  if (!parsed.success) invalid()
  const read = plan(parsed.data)
  const { query } = read.request(who)
  let row = sample
  for (const name of read.responsePath) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.hasOwn(row, name))
      throw new AppError('INVALID_OUTPUT')
    row = (row as Record<string, unknown>)[name]
  }
  return read.project(row, who, query, true).result
}

type LookupOptions = Mapping & HttpConnectorPolicy & {
  baseURL: string
  /** Trusted in-memory Studio demo only. Returns rows before field projection. */
  exampleRows?: (who: Principal, query: Query) => unknown
  authHeader?: string
  authorizeList?: (who: Principal) => boolean | Promise<boolean>
}

/** Only the input ID or bounded query crosses the Studio tool boundary. The inner OpenAPI tool stays private. */
export function mappedLookup(options: LookupOptions) {
  const { operationId, baseURL, tenant, inputs, owner, outputs, authorize, authorizeList, token, timeoutMs,
    authHeader } = options
  if (authHeader !== undefined && !/^(?:x-api-key|x-access-token)$/i.test(authHeader)) invalid()
  const read = plan(options)
  const allowed = async (who: Principal, id?: string) => {
    try {
      return who.tenant === tenant && (!read.array || await authorizeList?.(who) === true) &&
        (id === undefined || await authorize(who, id) === true)
    } catch { return false }
  }
  const [operation] = compileOpenApiTools({
    tenant, baseURL, spec: read.spec, timeoutMs, include: [operationId],
    fields: { [operationId]: read.fields },
    fieldPaths: { [operationId]: read.fieldPaths },
    ...(read.responsePath.length && { responsePath: { [operationId]: read.responsePath } }),
    authorize: (who, _, args) => allowed(who, read.id ? String(args[read.id]) : undefined),
    async headers(who, _, signal) {
      const credential = await token(who, signal)
      if (typeof credential !== 'string' || credential.length > 8192) throw new AppError('DENIED')
      if (authHeader) {
        if (!/^[!-~]+$/.test(credential)) throw new AppError('DENIED')
        return { [authHeader]: credential }
      }
      if (!/^[A-Za-z0-9._~+/-]+=*$/.test(credential)) throw new AppError('DENIED')
      return { authorization: 'Bearer ' + credential }
    },
  })
  const tool = read.array ? businessTool({
    name: options.name, description: options.description,
    input: z.object({ id: listInput }),
    output: z.object({ items: z.array(read.output).max(read.limit), page: listQuery.shape.page }),
    authorize: who => allowed(who),
    execute({ id }, context) {
      return bounded(context.signal, timeoutMs ?? 5000, async signal => {
        const { principal, checkAccess } = context
        const { args, query } = read.request({ ...principal, id })
        if (query.id !== undefined && !(await allowed(principal, query.id))) throw new AppError('DENIED')
        const example = options.exampleRows
        const value = example ? example(principal, query) : JSON.parse(await operation.invoke(args, { ...context, signal }))
        const page = read.project(value, principal, query, !!example)
        // Never return a partial page on failed ownership checks or missing per-record grants.
        for (const recordId of page.ids) {
          signal.throwIfAborted()
          if (await authorize(principal, recordId) !== true) throw new AppError('DENIED')
        }
        if (!(await allowed(principal))) throw new AppError('DENIED')
        await checkAccess?.()
        return { items: page.items, page: query.page }
      })
    },
  }) : readConnector({
    ...options, output: read.output,
    async read(id, context) {
      const { args, query } = read.request({ ...context.principal, id })
      const example = options.exampleRows
      const value = example ? example(context.principal, query) : JSON.parse(await operation.invoke(args, context))
      return read.project(value, context.principal, query, !!example).result
    },
  })
  const summary: MappingSummary = {
    operationId, inputs: inputs.map(({ name, from }) => ({ name, from })), owner, outputs,
    ...(read.array && { array: true, pageSize: read.size }),
  }
  // Preserve legacy approvals for single-record bearer lookups. Never pin credential values.
  const target = [baseURL, JSON.stringify([read.spec, operationId, inputs, owner, outputs])]
  if (read.array || authHeader) target.push(JSON.stringify([read.array ? read.size : null, authHeader ?? null]))
  return { tool, target, summary: structuredClone(summary) }
}
