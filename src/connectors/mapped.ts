import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { idInput, invalid, readConnector, type HttpConnectorPolicy } from './base.js'
import {
  compileOpenApiTools, connectorInputSchema, inspectConnectorApi,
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
    name: column, from: z.enum(['id', 'tenant', 'user', 'constant']),
    value: z.string().min(1).max(4096).optional(),
  })).min(1).max(64),
  owner: ownerKeys,
  outputs: z.array(z.strictObject({ field: column, alias })).min(1).max(16),
}
const mapping = z.strictObject(mappingFields)
type Mapping = z.infer<typeof mapping>
export type MappingSummary = Pick<Mapping, 'operationId' | 'owner' | 'outputs'> & {
  inputs: Omit<Mapping['inputs'][number], 'value'>[]
}
const identity = z.strictObject({ tenant: idInput, user: idInput, id: idInput })
type RecordIdentity = z.infer<typeof identity>

function distinct(keys: string[]) {
  return new Set(keys.map(k => k.toLowerCase())).size === keys.length
}

function identityField(key: string, owner: Mapping['owner']) {
  const compact = (value: string) => value.replace(/[_.-]/g, '').toLowerCase()
  const name = compact(key)
  if (/^(tenant|org|organisation|organization|company|workspace)(id|key|code|slug|uuid)?$/.test(name)) return 'tenant'
  if (/^(user|reader|employee|staff|member|principal|subject|person|owner|account)(id|key|code|slug|uuid)?$/.test(name)) return 'user'
  if (name === compact(owner.tenant)) return 'tenant'
  if (name === compact(owner.user)) return 'user'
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

function plan({ spec, operationId, inputs, owner, outputs }: Mapping) {
  // Recompile the single reviewed operation. No trust in field lists supplied by a browser.
  const operations = inspectConnectorApi(spec)
  const op = operations[0]
  if (operations.length !== 1 || !op || 'reason' in op || op.method !== 'GET' || op.id !== operationId) invalid()
  const columns = new Set(op.fields)
  const owners = Object.values(owner)
  const names = inputs.map(row => row.name)
  const id = inputs.filter(row => row.from === 'id')
  if (!distinct(names) || id.length !== 1 || !distinct(owners) || owners.some(key => !columns.has(key)) ||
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
    if (value !== undefined || (param.type !== 'string' && param.type !== 'integer')) invalid()
    return { name, get: (who: RecordIdentity) => parameter(param.type, who[from], false) }
  })
  function args(who: RecordIdentity) {
    if (!identity.safeParse(who).success) invalid()
    const encoded = Object.fromEntries(bindings.map(({ name, get }) => [name, get(who)]))
    if (!schema.safeParse(encoded).success) invalid()
    return encoded
  }
  const output = z.object(Object.fromEntries(outputs.map(row => [row.alias, scalar])))
  function project(raw: unknown, who: RecordIdentity) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('INVALID_OUTPUT')
    const row = raw as Record<string, unknown>
    for (const key of ['tenant', 'user', 'id'] as const) {
      const value = row[owner[key]]
      if (!Object.hasOwn(row, owner[key]) || !(value === who[key] ||
          (typeof value === 'number' && Number.isSafeInteger(value) && String(value) === who[key])))
        throw new AppError('DENIED')
    }
    const selected = output.safeParse(Object.fromEntries(outputs.map(({ field, alias }) =>
      [alias, Object.hasOwn(row, field) ? row[field] : undefined])))
    if (!selected.success || JSON.stringify(selected.data).length > 16000) throw new AppError('INVALID_OUTPUT')
    return selected.data
  }
  const fields = [...new Set([...owners, ...outputs.map(row => row.field)])]
  return { spec: op.spec, responsePath: op.responsePath, fields, args, id: id[0].name, project, output }
}

/** Local sample only. No network request, credential, or live access grant is involved. */
export function previewMappedRecord(config: unknown, sample: unknown, who: RecordIdentity) {
  const parsed = mapping.safeParse(config)
  if (!parsed.success) invalid()
  const read = plan(parsed.data)
  read.args(who)
  let row = sample
  for (const name of read.responsePath) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.hasOwn(row, name))
      throw new AppError('INVALID_OUTPUT')
    row = (row as Record<string, unknown>)[name]
  }
  return read.project(row, who)
}

/** Only the input ID crosses the Studio tool boundary. The inner OpenAPI tool stays private. */
export function mappedLookup(options: Mapping & HttpConnectorPolicy & { baseURL: string }) {
  const { operationId, baseURL, tenant, inputs, owner, outputs, authorize, token, timeoutMs } = options
  const read = plan(options)
  const [operation] = compileOpenApiTools({
    tenant, baseURL, spec: read.spec, timeoutMs, include: [operationId],
    fields: { [operationId]: read.fields },
    ...(read.responsePath.length && { responsePath: { [operationId]: read.responsePath } }),
    authorize: (who, _, args) => authorize(who, String(args[read.id])),
    async headers(who, _, signal) {
      const credential = await token(who, signal)
      if (typeof credential !== 'string' || credential.length > 8192 || !/^[A-Za-z0-9._~+/-]+=*$/.test(credential))
        throw new AppError('DENIED')
      return { authorization: 'Bearer ' + credential }
    },
  })
  const tool = readConnector({
    ...options, output: read.output,
    async read(id, context) {
      const who = { ...context.principal, id }
      const result = await operation.invoke(read.args(who), context)
      return read.project(JSON.parse(result), who)
    },
  })
  const summary: MappingSummary = { operationId, inputs: inputs.map(({ name, from }) => ({ name, from })), owner, outputs }
  // No token, server-provided examples, or unrelated operations enter the approval identity.
  const target = [baseURL, JSON.stringify([read.spec, operationId, inputs, owner, outputs])]
  return { tool, target, summary: structuredClone(summary) }
}
