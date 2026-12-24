import type { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Context, Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { bindToolInput, tool } from '../runtime/tool.js'
import { businessHttp, type BusinessHttpOptions } from './business-http.js'
import { businessCatalog } from './business-catalog.js'

const APPROVAL_METADATA_KEY = '__dshBusinessApproval'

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
  /** Optional connector-level approval override forwarded to tool approval; default required: true. */
  approval?: {
    /** `false`/predicate executes the write directly via approval.idempotencyKey (no durable approval record). */
    required?: true | ((input: Fields) => Awaitable<boolean>)
    /** Business idempotency key for direct conditional writes: (input, principal) => stable key. */
    idempotencyKey?: (input: Fields, who: Principal) => Awaitable<string>
  }
  /** Shorthand for approval.idempotencyKey. */
  idempotencyKey?: (input: Fields, who: Principal) => Awaitable<string>
  /** Shorthand for approval.required. */
  required?: true | ((input: Fields) => Awaitable<boolean>)
}

export interface BusinessIdentity {
  authorize: BusinessGateway['authorize']
  reviewer: NonNullable<BusinessGateway['reviewer']>
  bind(who: Principal, operation: BusinessOperation, input: Fields): Promise<Fields>
}

/** The office identity can supply a gateway's required authorization callbacks. */
export type IdentityGateway = Omit<BusinessGateway, 'authorize'> & { authorize?: BusinessGateway['authorize'] }
export type BusinessOptions = { tenant: string } & (BusinessGateway | { operations: BusinessOperations })
type Options = BusinessOptions | (IdentityGateway & { tenant: string })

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
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).some(key =>
        key !== APPROVAL_METADATA_KEY &&
        (typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key))))
    invalid(path)
  return Object.keys(value)
}

function embeddedApproval(options: object): unknown {
  const operations = (options as Record<string, unknown>).operations
  if (!operations || typeof operations !== 'object' || Array.isArray(operations)) return undefined
  return Object.getOwnPropertyDescriptor(operations, APPROVAL_METADATA_KEY)?.value
}

function approvalOptions(
  options: object,
  embedded?: unknown,
): {
  required?: true | ((input: Fields) => Awaitable<boolean>)
  idempotencyKey?: (input: Fields, who: Principal) => Awaitable<string>
} {
  const raw = options as Record<string, unknown>
  const nested = raw.approval
  if (nested !== undefined) {
    if (!nested || typeof nested !== 'object' || Array.isArray(nested) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(nested))) invalid('approval')
    const nestedKeys = keys(nested, 'approval')
    if (nestedKeys.some((key) => key !== 'required' && key !== 'idempotencyKey')) invalid('approval')
  }
  if (embedded !== undefined) {
    if (!embedded || typeof embedded !== 'object' || Array.isArray(embedded) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(embedded))) invalid('approval')
    const embeddedKeys = keys(embedded, 'approval')
    if (embeddedKeys.some((key) => key !== 'required' && key !== 'idempotencyKey')) invalid('approval')
  }
  const nestedConfig = (nested ?? {}) as Record<string, unknown>
  const embeddedConfig = (embedded ?? {}) as Record<string, unknown>
  const pick = (key: 'required' | 'idempotencyKey'): unknown => {
    const values = [raw[key], nestedConfig[key], embeddedConfig[key]].filter((value) => value !== undefined)
    if (values.length > 1) invalid('approval')
    return values[0]
  }
  const required = pick('required')
  const idempotencyKey = pick('idempotencyKey')
  if (required !== undefined && required !== true && typeof required !== 'function') invalid('approval')
  if (idempotencyKey !== undefined && typeof idempotencyKey !== 'function') invalid('approval')
  return {
    ...(required !== undefined && { required: required as true | ((input: Fields) => Awaitable<boolean>) }),
    ...(idempotencyKey !== undefined && {
      idempotencyKey: idempotencyKey as (input: Fields, who: Principal) => Awaitable<string>,
    }),
  }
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

function validateBinding(name: BusinessOperation, binding: Read<Fields> | Write<Fields>) {
  const spec = businessCatalog[name]
  const required = 'message' in spec
    ? ['authorize', 'reviewer', 'execute', 'readReceipt']
    : ['authorize', 'read']
  if (keys(binding, name).length !== required.length ||
      required.some(k => !Object.hasOwn(binding, k) || typeof Reflect.get(binding, k) !== 'function')) invalid(name)
}

function bind(
  tenant: string,
  name: BusinessOperation,
  binding: Read<Fields> | Write<Fields>,
  approval: {
    required?: true | ((input: Fields) => Awaitable<boolean>)
    idempotencyKey?: (input: Fields, who: Principal) => Awaitable<string>
  } = {},
): BusinessTool {
  const spec = businessCatalog[name]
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
    const { required = true, idempotencyKey } = approval
    const project = (raw: unknown) => {
      const parsed = spec.output.safeParse(raw)
      if (!parsed.success) throw new AppError('INVALID_OUTPUT')
      return parsed.data
    }
    return tool({
      ...common, output: spec.output,
      approval: {
        required: required as true | ((input: Fields) => Awaitable<boolean>),
        message: spec.message,
        reviewer: (who, input, review) => who.tenant === tenant && who.user !== review.owner.user &&
          permitted(() => reviewer(who, Object.freeze(input), review)),
        ...(idempotencyKey !== undefined && {
          idempotencyKey: (input: Fields, who: Principal) => idempotencyKey(input, who),
        }),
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

function gatewayBindings(options: IdentityGateway & { tenant: string }, identity?: BusinessIdentity): BusinessOperations {
  const { operations, authorize = identity?.authorize, reviewer = identity?.reviewer } = options
  const fields = [
    'tenant', 'operations', 'authorize', 'reviewer', 'baseURL', 'token', 'timeoutMs',
    'approval', 'idempotencyKey', 'required',
  ]
  if (keys(options, 'gateway').some(key => !fields.includes(key)) ||
      typeof authorize !== 'function' || (reviewer !== undefined && typeof reviewer !== 'function') ||
      !Array.isArray(operations) || !operations.length || new Set(operations).size !== operations.length)
    invalid('gateway')
  const api = businessHttp(options)
  return Object.fromEntries(Array.from(operations, (name: BusinessOperation) => {
    if (typeof name !== 'string' || !Object.hasOwn(businessCatalog, name)) invalid('operations')
    const spec = businessCatalog[name]
    const path = '/' + spec.domain + '/' + name
    const access = (who: Principal, input: Fields) => authorize(who, name, input)
    if (!('message' in spec)) return [name, { authorize: access, read: api.read(path) }]
    if (!reviewer) invalid('reviewer')
    return [name, {
      authorize: access,
      reviewer: (who: Principal, input: Fields, review: Review) => reviewer(who, name, input, review),
      ...api.write(path, path + '/receipts/{idempotencyKey}'),
    }]
  }))
}

/** Normalize an explicit operation list without exposing callbacks to the model.
 * Existing host checks remain mandatory even when office identity is enabled. */
export function businessBindings(options: Options, identity?: BusinessIdentity): BusinessOperations {
  const fields = keys(options, 'config')
  const { tenant } = options
  if (typeof tenant !== 'string' || !tenant.trim()) invalid('tenant')
  if (identity !== undefined && (!identity || typeof identity.bind !== 'function' ||
      typeof identity.authorize !== 'function' || typeof identity.reviewer !== 'function')) invalid('identity')
  const gateway = 'baseURL' in options
  if (!gateway && fields.some(k =>
    k !== 'tenant' && k !== 'operations' && k !== 'approval' && k !== 'idempotencyKey' && k !== 'required')) invalid('config')
  approvalOptions(options, embeddedApproval(options))
  const operations = gateway ? gatewayBindings(options, identity) : options.operations
  const names = keys(operations, 'operations')
  if (!names.length) invalid('operations')
  return Object.fromEntries(names.map(key => {
    if (!Object.hasOwn(businessCatalog, key)) invalid('operations')
    const name = key as BusinessOperation
    const binding = operations[name] as Read<Fields> | Write<Fields>
    validateBinding(name, binding)
    if (!identity) return [name, binding]
    const { authorize } = binding
    const access = gateway && (options.authorize ?? identity.authorize) === identity.authorize
      ? authorize
      : async (who: Principal, input: Fields) =>
          await identity.authorize(who, name, input) === true && authorize(who, input)
    if (!('reviewer' in binding)) return [name, { ...binding, authorize: access }]
    const { reviewer } = binding
    const review = gateway && (options.reviewer ?? identity.reviewer) === identity.reviewer
      ? reviewer
      : async (who: Principal, input: Fields, decision: Review) =>
          await identity.reviewer(who, name, input, decision) === true && reviewer(who, input, decision)
    return [name, { ...binding, authorize: access, reviewer: review }]
  }))
}

export function businessTools(options: Options, identity?: BusinessIdentity): BusinessTool[] {
  const operations = businessBindings(options, identity)
  const approval = approvalOptions(options, embeddedApproval(options))
  const { tenant } = options
  return (Object.keys(operations) as BusinessOperation[]).map(name => {
    const source = bind(tenant, name, operations[name] as Read<Fields> | Write<Fields>, approval)
    if (!identity) return source
    const defaults = ['employeeId', 'costCenter', 'warehouseId'].filter(key => Object.hasOwn(source.parameters, key))
    if (!defaults.length) return source
    const scoped = bindToolInput(source, defaults, async (who, input) => {
      if (who.tenant !== tenant) throw new AppError('DENIED')
      const provided = keys(input, name)
      if (defaults.every(key => provided.includes(key))) return input
      return identity.bind(who, name, input as Fields)
    })
    const hint = defaults.includes('employeeId')
      ? '本人操作请省略 employeeId，由服务端绑定。'
      : `${defaults.join('、')} 可省略，由服务端在有唯一授权选项时补齐。存在多个选项时请用户指定。`
    return { ...scoped, description: source.description + hint }
  })
}
