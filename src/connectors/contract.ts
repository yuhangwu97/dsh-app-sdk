/**
 * Connector breadth helpers: bounded pagination (cursor/page/offset) with an
 * injectable fetch, deterministic write idempotency keys, and structural
 * connector contract tests/sandbox for BusinessOperations/defineConnector.
 *
 * Contract checks are structural and offline: they validate operation shapes,
 * catalog membership, tool/approval bindings and receipt hooks, not vendor
 * behavior or real ERP/HTTP endpoints.
 */
import { createHash } from 'node:crypto'
import { AppError } from '../contracts/errors.js'
import type { Context, Principal } from '../contracts/principal.js'
import type { BusinessOperations } from './business.js'
import { businessTools } from './business.js'
import { businessCatalog } from './business-catalog.js'

type MaybePromise<T> = T | Promise<T>
type Review = { owner: Principal; runId: string; decision: 'approve' | 'reject' }
type WriteContext = {
  principal: Principal
  signal: AbortSignal
  runId: string
  idempotencyKey: string
  checkAccess?: () => Promise<void>
}

const MAX_PAGES_LIMIT = 100
const MAX_ITEMS_LIMIT = 10_000
const OPERATION_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

export interface PaginatorRequest {
  cursor?: string
  page?: number
  offset?: number
  signal?: AbortSignal
}

export interface PaginatorPage<T> {
  items: T[]
  nextCursor?: string | null
  nextPage?: number | null
  nextOffset?: number | null
  total?: number
  hasMore?: boolean
}

export interface PaginatorOptions<T> {
  fetch: (request: PaginatorRequest) => MaybePromise<PaginatorPage<T>>
  mode?: 'cursor' | 'page' | 'offset'
  /** Start cursor/page/offset (cursor default undefined, page default 1, offset default 0). */
  start?: string | number
  maxPages?: number
  maxItems?: number
  signal?: AbortSignal
}

export interface PaginatorStep<T> {
  items: T[]
  done: boolean
}

export interface PaginateResult<T> {
  items: T[]
  pages: number
  truncated: boolean
  nextCursor?: string
  nextPage?: number
  nextOffset?: number
}

export interface Paginator<T> {
  next(): Promise<PaginatorStep<T>>
  collect(): Promise<PaginateResult<T>>
  reset(): void
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Paginator configuration')
}

function validateBoundedInt(value: unknown, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) invalid()
  return value as number
}

/** Collect bounded pages from a cursor/page/offset paginator; fetch is injectable and never retried. */
export function createPaginator<T>(options: PaginatorOptions<T>): Paginator<T> {
  if (!isPlain(options) || typeof options.fetch !== 'function') invalid()
  const mode = options.mode ?? 'cursor'
  if (mode !== 'cursor' && mode !== 'page' && mode !== 'offset') invalid()
  const maxPages = validateBoundedInt(options.maxPages, 1, MAX_PAGES_LIMIT, 10)
  const maxItems = validateBoundedInt(options.maxItems, 1, MAX_ITEMS_LIMIT, 1000)
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) invalid()
  const signal = options.signal
  const fetchPage = options.fetch
  let cursor: string | undefined
  let page = 1
  let offset = 0
  if (mode === 'cursor') {
    if (options.start !== undefined) {
      if (typeof options.start !== 'string' || !options.start || options.start.length > 512 || /[\u0000-\u001f\u007f]/.test(options.start)) invalid()
      cursor = options.start
    }
  } else if (mode === 'page') {
    page = validateBoundedInt(options.start, 1, 1_000_000, 1)
  } else {
    offset = validateBoundedInt(options.start, 0, 1_000_000_000, 0)
  }
  let pageCount = 0
  let totalItems = 0
  const items: T[] = []
  const seenCursors = new Set<string>()
  let done = false
  let truncated = false
  let nextCursor: string | undefined
  let nextPage: number | undefined
  let nextOffset: number | undefined

  function reset(): void {
    cursor = undefined
    page = 1
    offset = 0
    if (mode === 'cursor' && options.start !== undefined && typeof options.start === 'string') cursor = options.start
    if (mode === 'page') page = validateBoundedInt(options.start, 1, 1_000_000, 1)
    if (mode === 'offset') offset = validateBoundedInt(options.start, 0, 1_000_000_000, 0)
    pageCount = 0
    totalItems = 0
    items.length = 0
    seenCursors.clear()
    done = false
    truncated = false
    nextCursor = undefined
    nextPage = undefined
    nextOffset = undefined
  }

  async function next(): Promise<PaginatorStep<T>> {
    if (done) return { items: [], done: true }
    if (signal?.aborted) throw new AppError('ABORTED')
    if (pageCount >= maxPages || totalItems >= maxItems) {
      truncated = true
      done = true
      return { items: [], done: true }
    }
    const request: PaginatorRequest = {
      ...(mode === 'cursor' && cursor !== undefined && { cursor }),
      ...(mode === 'page' && { page }),
      ...(mode === 'offset' && { offset }),
      ...(signal !== undefined && { signal }),
    }
    let response: PaginatorPage<T>
    try {
      response = await fetchPage(request)
    } catch (error) {
      if (signal?.aborted) throw new AppError('ABORTED')
      if (error instanceof AppError) throw error
      throw new AppError('TOOL_FAILED', 'Pagination fetch')
    }
    if (signal?.aborted) throw new AppError('ABORTED')
    if (!isPlain(response) || !Array.isArray(response.items) || response.items.length > MAX_ITEMS_LIMIT)
      throw new AppError('INVALID_OUTPUT', 'Pagination response')
    pageCount += 1
    let pageItems = response.items as T[]
    let reachedLimit = false
    if (totalItems + pageItems.length >= maxItems) {
      pageItems = pageItems.slice(0, Math.max(0, maxItems - totalItems))
      reachedLimit = totalItems + pageItems.length >= maxItems
    }
    items.push(...pageItems)
    totalItems += pageItems.length
    let hasNext = false
    if (mode === 'cursor') {
      const nextValue = response.nextCursor
      if (nextValue !== undefined && nextValue !== null) {
        if (typeof nextValue !== 'string' || !nextValue || nextValue.length > 512 || /[\u0000-\u001f\u007f]/.test(nextValue))
          throw new AppError('INVALID_OUTPUT', 'Pagination cursor')
        if (seenCursors.has(nextValue) || nextValue === cursor)
          throw new AppError('INVALID_OUTPUT', 'Pagination cursor loop')
        seenCursors.add(nextValue)
        nextCursor = nextValue
        hasNext = true
      } else if (response.hasMore === true) {
        throw new AppError('INVALID_OUTPUT', 'Pagination cursor')
      }
    } else if (mode === 'page') {
      let nextValue = response.nextPage
      if (nextValue === undefined || nextValue === null) {
        if (response.hasMore === true) nextValue = page + 1
      }
      if (nextValue !== undefined && nextValue !== null) {
        if (!Number.isInteger(nextValue) || (nextValue as number) <= page || (nextValue as number) > 1_000_000)
          throw new AppError('INVALID_OUTPUT', 'Pagination page')
        nextPage = nextValue as number
        hasNext = true
      }
    } else {
      let nextValue = response.nextOffset
      if (nextValue === undefined || nextValue === null) {
        if (response.hasMore === true) {
          nextValue = pageItems.length > 0 ? offset + pageItems.length : undefined
        } else if (response.hasMore === false) {
          nextValue = undefined
        } else if (typeof response.total === 'number') {
          if (!Number.isInteger(response.total) || response.total < 0) throw new AppError('INVALID_OUTPUT', 'Pagination response')
          const candidate = offset + response.items.length
          if (candidate < response.total && response.items.length > 0) nextValue = candidate
        } else if (response.items.length > 0) {
          nextValue = offset + response.items.length
        }
      }
      if (nextValue !== undefined && nextValue !== null) {
        if (!Number.isInteger(nextValue) || (nextValue as number) <= offset || (nextValue as number) > 1_000_000_000)
          throw new AppError('INVALID_OUTPUT', 'Pagination offset')
        nextOffset = nextValue as number
        hasNext = true
      }
    }
    if (hasNext) {
      if (pageCount >= maxPages || reachedLimit || totalItems >= maxItems) {
        truncated = true
        done = true
      } else if (mode === 'cursor') cursor = nextCursor
      else if (mode === 'page') page = nextPage!
      else offset = nextOffset!
    } else {
      done = true
    }
    return { items: pageItems, done: done || truncated }
  }

  async function collect(): Promise<PaginateResult<T>> {
    while (!done) await next()
    return {
      items: [...items],
      pages: pageCount,
      truncated,
      ...(nextCursor !== undefined && { nextCursor }),
      ...(nextPage !== undefined && { nextPage }),
      ...(nextOffset !== undefined && { nextOffset }),
    }
  }

  return { next, collect, reset }
}

export async function paginate<T>(options: PaginatorOptions<T>): Promise<PaginateResult<T>> {
  return createPaginator(options).collect()
}

/** Deterministic idempotency key for a write: sha256 over [tenant, operation, businessKey]. */
export function idempotencyKey(tenant: string, operation: string, businessKey: string): string {
  const values = [tenant, operation, businessKey]
  if (values.some((value) => typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)))
    invalid()
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

// ---------------------------------------------------------------------------
// Connector contract tests and sandbox
// ---------------------------------------------------------------------------

export interface ConnectorContractCheck {
  name: string
  ok: boolean
  detail?: string
}

export interface ConnectorContractReport {
  ok: boolean
  checks: ConnectorContractCheck[]
}

export interface ConnectorContractOptions {
  /** Tenant used for structural businessTools validation; default 'contract'. */
  tenant?: string
}

const APPROVAL_METADATA_KEY = '__dshBusinessApproval'
const READ_KEYS = ['authorize', 'read'] as const
const WRITE_KEYS = ['authorize', 'reviewer', 'execute', 'readReceipt'] as const

function check(name: string, ok: boolean, detail?: string): ConnectorContractCheck {
  return { name, ok, ...(detail !== undefined && !ok && { detail }) }
}

function operationKind(name: string): 'read' | 'write' | 'unknown' {
  if (!Object.hasOwn(businessCatalog, name)) return 'unknown'
  return Object.hasOwn(businessCatalog[name as keyof typeof businessCatalog], 'message') ? 'write' : 'read'
}

function approvalMetadata(operations: BusinessOperations): { present: boolean; ok: boolean } {
  const descriptor = Object.getOwnPropertyDescriptor(operations, APPROVAL_METADATA_KEY)
  if (!descriptor) return { present: false, ok: true }
  if (descriptor.enumerable) return { present: true, ok: false }
  const value = descriptor.value
  if (!isPlain(value) || Object.keys(value).some((key) => key !== 'required' && key !== 'idempotencyKey'))
    return { present: true, ok: false }
  const required = value.required
  if (required !== undefined && required !== true && typeof required !== 'function') return { present: true, ok: false }
  if (value.idempotencyKey !== undefined && typeof value.idempotencyKey !== 'function') return { present: true, ok: false }
  return { present: true, ok: true }
}

function contractChecks(operations: unknown, options: ConnectorContractOptions = {}): ConnectorContractCheck[] {
  const checks: ConnectorContractCheck[] = []
  const tenant = typeof options.tenant === 'string' && options.tenant.trim() ? options.tenant : 'contract'
  const objectOk = isPlain(operations) && (Object.getPrototypeOf(operations) === Object.prototype || Object.getPrototypeOf(operations) === null)
  checks.push(check('operations-object', objectOk, 'operations must be a plain object'))
  if (!objectOk) return checks
  const names = Object.keys(operations as Record<string, unknown>)
  checks.push(check('operations-non-empty', names.length > 0, 'operations must not be empty'))
  const unknown = names.filter((name) => operationKind(name) === 'unknown')
  checks.push(check('known-operations', unknown.length === 0, unknown.length ? 'unknown operation: ' + unknown.join(',') : undefined))
  const badShapes: string[] = []
  for (const name of names) {
    if (operationKind(name) === 'unknown') continue
    const op = (operations as Record<string, unknown>)[name]
    if (!isPlain(op)) {
      badShapes.push(name)
      continue
    }
    const record = op as Record<string, unknown>
    const keys = Object.keys(record)
    const expected: string[] = operationKind(name) === 'write' ? [...WRITE_KEYS] : [...READ_KEYS]
    if (keys.length !== expected.length || expected.some((key) => typeof record[key] !== 'function') || keys.some((key) => !expected.includes(key)))
      badShapes.push(name)
  }
  checks.push(check('operation-shape', badShapes.length === 0, badShapes.length ? 'invalid read/write binding: ' + badShapes.join(',') : undefined))
  const metadata = approvalMetadata(operations as BusinessOperations)
  checks.push(check('approval-metadata', metadata.ok, 'invalid approval metadata'))
  let toolBindings = false
  let approvalFlags = false
  let toolDetail: string | undefined
  try {
    const tools = businessTools({ tenant, operations: operations as BusinessOperations })
    toolBindings = tools.length === names.length && names.every((name) => tools.some((tool) => tool.name === name))
    const writes = names.filter((name) => operationKind(name) === 'write')
    approvalFlags = writes.every((name) => tools.find((tool) => tool.name === name)?.requiresApproval === true) &&
      names.filter((name) => operationKind(name) === 'read').every((name) => tools.find((tool) => tool.name === name)?.requiresApproval === undefined)
    if (!approvalFlags) toolDetail = 'write tools must require approval and read tools must stay direct'
  } catch {
    toolBindings = false
    approvalFlags = false
    toolDetail = 'businessTools binding failed'
  }
  checks.push(check('tool-bindings', toolBindings, 'tools do not match operations'))
  checks.push(check('approval-flags', approvalFlags, toolDetail))
  const writes = names.filter((name) => operationKind(name) === 'write')
  const receiptsOk = writes.every((name) => {
    const op = (operations as Record<string, Record<string, unknown>>)[name]
    return typeof op.readReceipt === 'function' && typeof op.execute === 'function' && typeof op.reviewer === 'function' && typeof op.authorize === 'function'
  })
  checks.push(check('write-receipts', receiptsOk, 'write operations require reviewer/execute/readReceipt/authorize'))
  return checks
}

/** Throw INVALID_INPUT unless the operations satisfy the structural connector contract; returns the report. */
export function assertConnectorContract(operations: BusinessOperations, options: ConnectorContractOptions = {}): ConnectorContractReport {
  const checks = contractChecks(operations, options)
  const report = { ok: checks.every((entry) => entry.ok), checks }
  if (!report.ok) throw new AppError('INVALID_INPUT', 'Connector contract')
  return report
}

/** Structural connector contract report; never throws for shape failures and makes no network calls. */
export function runConnectorContractTests(operations: BusinessOperations, options: ConnectorContractOptions = {}): ConnectorContractReport {
  const checks = contractChecks(operations, options)
  return { ok: checks.every((entry) => entry.ok), checks }
}

export interface ConnectorSandboxOptions {
  tenant?: string
  principal?: Principal
  now?: () => number
}

export interface ConnectorSandboxCall {
  operation: string
  kind: 'read' | 'write' | 'authorize' | 'reviewer' | 'receipt'
  input?: unknown
}

export interface ConnectorSandbox {
  readonly tenant: string
  readonly principal: Principal
  readonly calls: ConnectorSandboxCall[]
  authorize(operation: string, input: Record<string, unknown>): Promise<boolean>
  reviewer(operation: string, input: Record<string, unknown>): Promise<boolean>
  read(operation: string, input: Record<string, unknown>): Promise<unknown>
  execute(operation: string, input: Record<string, unknown>): Promise<unknown>
  readReceipt(operation: string): Promise<unknown>
}

/**
 * Mock host around a BusinessOperations object for offline contract/integration
 * tests. Calls authorize/reviewer/read/execute/readReceipt with a deterministic
 * sandbox principal, runId and idempotencyKey; records calls; makes no network calls.
 */
export function createConnectorSandbox(operations: BusinessOperations, options: ConnectorSandboxOptions = {}): ConnectorSandbox {
  assertConnectorContract(operations)
  if (!isPlain(options)) invalid()
  if (Object.keys(options).some((key) => !['tenant', 'principal', 'now'].includes(key))) invalid()
  const tenant = options.tenant ?? 'sandbox'
  if (typeof tenant !== 'string' || !tenant.trim() || tenant.length > 256) invalid()
  const rawPrincipal = options.principal as unknown
  if (rawPrincipal !== undefined && (!isPlain(rawPrincipal) || typeof rawPrincipal.tenant !== 'string' || typeof rawPrincipal.user !== 'string' || !rawPrincipal.tenant.trim() || !rawPrincipal.user.trim())) invalid()
  if (options.now !== undefined && typeof options.now !== 'function') invalid()
  const principal: Principal = rawPrincipal === undefined ? { tenant, user: 'sandbox' } : { tenant: rawPrincipal.tenant as string, user: rawPrincipal.user as string }
  const calls: ConnectorSandboxCall[] = []
  const signal = new AbortController().signal
  const context = (): WriteContext => ({
    principal,
    signal,
    runId: 'sandbox-run-1',
    idempotencyKey: idempotencyKey(principal.tenant, 'sandbox', 'sandbox-key').slice(0, 64),
  })
  const operationOf = (name: string): Record<string, unknown> => {
    const op = (operations as Record<string, unknown>)[name]
    if (!isPlain(op)) throw new AppError('INVALID_INPUT', 'Connector sandbox operation')
    return op
  }
  return {
    tenant,
    principal,
    calls,
    async authorize(operation, input) {
      const op = operationOf(operation)
      if (typeof op.authorize !== 'function') throw new AppError('INVALID_INPUT', 'Connector sandbox operation')
      calls.push({ operation, kind: 'authorize', input })
      return (await (op.authorize as (who: Principal, input: Record<string, unknown>) => MaybePromise<boolean>)(principal, input)) === true
    },
    async reviewer(operation, input) {
      const op = operationOf(operation)
      if (typeof op.reviewer !== 'function') throw new AppError('INVALID_INPUT', 'Connector sandbox operation')
      calls.push({ operation, kind: 'reviewer', input })
      return (await (op.reviewer as (who: Principal, input: Record<string, unknown>, review: Review) => MaybePromise<boolean>)(principal, input, { owner: principal, runId: 'sandbox-run-1', decision: 'approve' })) === true
    },
    async read(operation, input) {
      const op = operationOf(operation)
      if (typeof op.read !== 'function') throw new AppError('INVALID_INPUT', 'Connector sandbox operation')
      calls.push({ operation, kind: 'read', input })
      return (op.read as (input: Record<string, unknown>, ctx: Context) => MaybePromise<unknown>)(input, { principal, signal })
    },
    async execute(operation, input) {
      const op = operationOf(operation)
      if (typeof op.execute !== 'function') throw new AppError('INVALID_INPUT', 'Connector sandbox operation')
      calls.push({ operation, kind: 'write', input })
      return (op.execute as (input: Record<string, unknown>, ctx: WriteContext) => MaybePromise<unknown>)(input, context())
    },
    async readReceipt(operation) {
      const op = operationOf(operation)
      if (typeof op.readReceipt !== 'function') throw new AppError('INVALID_INPUT', 'Connector sandbox operation')
      calls.push({ operation, kind: 'receipt' })
      return (op.readReceipt as (ctx: WriteContext) => MaybePromise<unknown>)(context())
    },
  }
}
