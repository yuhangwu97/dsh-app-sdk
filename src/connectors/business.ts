import type { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Context, Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { tool } from '../runtime/tool.js'
import { businessHttp, type BusinessHttpOptions } from './business-http.js'
import { businessCatalog } from './business-catalog.js'

type Catalog = typeof businessCatalog
export type BusinessOperation = keyof Catalog
export type BusinessDomain = Catalog[BusinessOperation]['domain']
export type BusinessInput<K extends BusinessOperation> = Readonly<z.output<Catalog[K]['input']>>
export type BusinessResult<K extends BusinessOperation> = z.output<Catalog[K]['output']>
type Awaitable<T> = T | Promise<T>
type Fields = Readonly<Record<string, string | number>>
type ReadContext = Pick<Context, 'principal' | 'signal' | 'checkAccess'>
type WriteContext = Required<ReadContext> & { runId: string; idempotencyKey: string }
type Review = { owner: Principal; runId: string; decision: 'approve' | 'reject' }
type Receipt = { status: 'completed'; output: unknown } | { status: 'failed' } | null
type Access<I> = { authorize(who: Principal, input: I): Awaitable<boolean> }
type Read<I> = Access<I> & { read(input: I, context: ReadContext): Awaitable<unknown> }
type Write<I> = Access<I> & {
  reviewer(who: Principal, input: I, review: Review): Awaitable<boolean>
  execute(input: I, context: WriteContext): Awaitable<unknown>
  readReceipt(context: WriteContext): Awaitable<Receipt>
}

/** Only explicitly bound operations are installed. The catalog, not a caller flag, fixes the approval requirement. */
export type BusinessOperations = {
  [K in BusinessOperation]?: Catalog[K] extends { message: unknown }
    ? Write<BusinessInput<K>>
    : Read<BusinessInput<K>>
}

/** Convention-based gateway. Only these operation names can reach the server. */
export interface BusinessGateway extends BusinessHttpOptions {
  operations: readonly BusinessOperation[]
  authorize(who: Principal, operation: BusinessOperation, input: Fields): Awaitable<boolean>
  reviewer?(who: Principal, operation: BusinessOperation, input: Fields, review: Review): Awaitable<boolean>
}

export type BusinessOptions = { tenant: string } & (BusinessGateway | { operations: BusinessOperations })

function invalid(path: string): never {
  throw new AppError('INVALID_INPUT', 'business.' + path)
}

/** Return fresh field names for configuration tools without exposing any live policies or credentials. */
export function listBusinessOperations(domain?: BusinessDomain) {
  const names = Object.keys(businessCatalog) as BusinessOperation[]
  const entries = names.filter(name => domain === undefined || businessCatalog[name].domain === domain)
  if (!entries.length) invalid('domain')
  return entries.map(name => {
    const spec = businessCatalog[name]
    return {
      name, domain: spec.domain, description: spec.description,
      path: '/' + spec.domain + '/' + name,
      requiresApproval: 'message' in spec,
      input: Object.keys(spec.input.shape), output: Object.keys(spec.output.shape),
    }
  })
}

function keys(value: unknown, path: string) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).some(key => typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key)))
    invalid(path)
  return Object.keys(value)
}

function validate(name: BusinessOperation, fields: Fields) {
  if (name === 'requestLeave') {
    const span = (Date.parse(String(fields.endDate)) - Date.parse(String(fields.startDate))) / 86_400_000 + 1
    if (!Number.isInteger(span) || span < 1 || Number(fields.days) > span) invalid(name)
  }
  if (name === 'transferStock' && fields.warehouseId === fields.targetWarehouseId) invalid(name)
}

async function permitted(check: () => Awaitable<boolean>) {
  try { return await check() === true } catch { return false }
}

// Adapter failures may include private system details. Keep only the stable error code.
async function call<T>(signal: AbortSignal, operation: () => Awaitable<T>) {
  try {
    signal.throwIfAborted()
    const result = await operation()
    signal.throwIfAborted()
    return result
  } catch (error) {
    throw new AppError(signal.aborted ? 'ABORTED' : error instanceof AppError ? error.code : 'TOOL_FAILED')
  }
}

function bind(tenant: string, name: BusinessOperation, binding: Read<Fields> | Write<Fields>): BusinessTool {
  const spec = businessCatalog[name]
  const required = 'message' in spec
    ? ['authorize', 'reviewer', 'execute', 'readReceipt']
    : ['authorize', 'read']
  if (keys(binding, name).length !== required.length ||
      required.some(k => !Object.hasOwn(binding, k) || typeof Reflect.get(binding, k) !== 'function')) invalid(name)

  const { authorize } = binding
  const allowed = (who: Principal, input: Fields) =>
    who.tenant === tenant && permitted(() => authorize(who, Object.freeze(input)))
  const common = {
    name, description: spec.description, input: spec.input,
    authorize(who: Principal, input: Fields) {
      validate(name, input)
      return allowed(who, input)
    },
  }
  if ('message' in spec) {
    if (!('execute' in binding)) invalid(name)
    const { execute, readReceipt, reviewer } = binding
    const project = (raw: unknown) => {
      const parsed = spec.output.safeParse(raw)
      if (!parsed.success) throw new AppError('INVALID_OUTPUT')
      return parsed.data
    }
    return tool({
      ...common, output: spec.output,
      approval: {
        required: true, message: spec.message,
        reviewer: (who, input, review) => who.tenant === tenant && who.user !== review.owner.user &&
          permitted(() => reviewer(who, Object.freeze(input), review)),
      },
      async execute(input, ctx) {
        return project(await call(ctx.signal, () => execute(Object.freeze(input), ctx)))
      },
      async readReceipt(ctx) {
        const receipt = await call(ctx.signal, () => readReceipt(ctx))
        if (receipt === null) return null
        if (receipt?.status === 'failed') return { status: 'failed' }
        if (receipt?.status !== 'completed') throw new AppError('INVALID_OUTPUT')
        return { status: 'completed', output: project(receipt.output) }
      },
    })
  }
  if (!('read' in binding)) invalid(name)
  const { read } = binding
  return tool({
    ...common, output: spec.output,
    async execute(input, { principal, signal, checkAccess }) {
      const raw = await call(signal, () => read(input, { principal, signal, checkAccess }))
      if (!await allowed(principal, input)) throw new AppError('DENIED')
      await checkAccess?.()
      // Strip unlisted fields and reject a valid row for a different employee, warehouse, SKU, etc.
      const parsed = spec.output.safeParse(raw)
      if (!parsed.success || spec.match.some(k => Reflect.get(parsed.data, k) !== Reflect.get(input, k)))
        throw new AppError('INVALID_OUTPUT')
      return parsed.data
    },
  })
}

function gatewayTools(options: BusinessGateway & { tenant: string }) {
  const { tenant, operations, authorize, reviewer } = options
  const fields = ['tenant', 'operations', 'authorize', 'reviewer', 'baseURL', 'token', 'timeoutMs']
  if (keys(options, 'gateway').some(key => !fields.includes(key)) ||
      typeof authorize !== 'function' || (reviewer !== undefined && typeof reviewer !== 'function') ||
      !Array.isArray(operations) || !operations.length || new Set(operations).size !== operations.length)
    invalid('gateway')
  const api = businessHttp(options)
  return Array.from(operations, (name: BusinessOperation) => {
    if (typeof name !== 'string' || !Object.hasOwn(businessCatalog, name)) invalid('operations')
    const spec = businessCatalog[name]
    const path = '/' + spec.domain + '/' + name
    const access = (who: Principal, input: Fields) => authorize(who, name, input)
    if (!('message' in spec)) return bind(tenant, name, { authorize: access, read: api.read(path) })
    if (!reviewer) invalid('reviewer')
    return bind(tenant, name, {
      authorize: access,
      reviewer: (who, input, review) => reviewer(who, name, input, review),
      ...api.write(path, path + '/receipts/{idempotencyKey}'),
    })
  })
}

export function businessTools(options: BusinessOptions): BusinessTool[] {
  const fields = keys(options, 'config')
  const { tenant } = options
  if (typeof tenant !== 'string' || !tenant.trim()) invalid('tenant')
  if ('baseURL' in options) return gatewayTools(options)
  if (fields.some(k => k !== 'tenant' && k !== 'operations')) invalid('config')
  const { operations } = options
  const names = keys(operations, 'operations')
  if (!names.length) invalid('operations')
  return names.map(key => {
    if (!Object.hasOwn(businessCatalog, key)) invalid('operations')
    const name = key as BusinessOperation
    return bind(tenant, name, operations[name] as Read<Fields> | Write<Fields>)
  })
}
