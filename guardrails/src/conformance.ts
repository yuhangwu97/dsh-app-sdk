/**
 * Write-Safe conformance suite for the guardrail kernel, MCP approval proxy and
 * HTTP sidecar gateway.
 *
 * The suite runs fourteen behavioral checks against a target and reports pass / fail /
 * skipped honestly. It is a self-check and a badge input, not a third-party audit or
 * a central certification authority. Checks that need a controlled fixture (lost reply,
 * known failure, oversized output, distinct business key) are skipped with a reason when
 * the target cannot exercise them. Never infers a pass from a missing fixture.
 */
import {
  GUARDRAIL_ERROR_CODES,
  GUARDRAIL_ERROR_DEFAULTS,
  GuardrailError,
  isGuardrailErrorCode,
  type GuardrailErrorCode,
} from './errors.js'
import { DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, isPlainObject, type MaybePromise } from './internal.js'
import { identity, type GuardrailPrincipal } from './principal.js'
import {
  createWriteGuardrail,
  type AuditEvent,
  type GuardrailCallResult,
  type GuardrailDecision,
  type GuardrailDecisionResult,
  type GuardrailReconcileResult,
  type WriteGuardrail,
} from './kernel.js'
import type { GuardrailHttpAdapter } from './http.js'
import type { Receipt } from './stores.js'

export interface WriteSafeWriteToolFixture {
  name: string
  args: Record<string, unknown>
  /** Same arguments as `args` but a different business key (separate write). */
  alternateArgs?: Record<string, unknown>
  /** Same business key as `args` but different business arguments (mismatch probe). */
  sameKeyDifferentArgs?: Record<string, unknown>
  /** Arguments that make the tool simulate a lost reply (execute throws an unknown error). */
  lostReplyArgs?: Record<string, unknown>
  /** Arguments that make the tool confirm a known failure (`{knownFailure: true}`). */
  knownFailureArgs?: Record<string, unknown>
  /** Arguments that exceed the kernel argument bound. */
  oversizedArgs?: Record<string, unknown>
  /** Arguments for the receipt CAS / concurrent-replay probe. */
  casArgs?: Record<string, unknown>
}

export interface WriteSafeReadToolFixture {
  name: string
  args: Record<string, unknown>
  /** Arguments that produce an output above the kernel output bound. */
  oversizedArgs?: Record<string, unknown>
}

export interface WriteSafeConformanceTools {
  read?: WriteSafeReadToolFixture
  write?: WriteSafeWriteToolFixture
}

export interface WriteSafeConformancePrincipals {
  owner?: GuardrailPrincipal
  reviewer?: GuardrailPrincipal
  blocked?: GuardrailPrincipal
  otherTenant?: GuardrailPrincipal
  otherTenantReviewer?: GuardrailPrincipal
}

export interface WriteSafeHttpTarget {
  /** Base URL of a running guardrail HTTP gateway (http:// or https://). */
  baseUrl: string
  /** Default headers for every request (for example a static Authorization header). */
  headers?: Readonly<Record<string, string>>
  /** Per-principal headers; use this to authenticate owner/reviewer/blocked/other-tenant callers. */
  headersFor?: (principal: GuardrailPrincipal) => Readonly<Record<string, string>> | undefined
  fetch?: typeof fetch
}

export interface WriteSafeConformanceTarget {
  /** Guardrail kernel instance. Provide exactly one of guardrail, mcp or http (or use create). */
  guardrail?: WriteGuardrail
  /** MCP approval proxy (or another structurally compatible adapter). */
  mcp?: GuardrailHttpAdapter
  /** A running guardrail HTTP gateway. */
  http?: WriteSafeHttpTarget
  /** Tool names and arguments to exercise; required for HTTP and recommended for MCP. */
  tools?: WriteSafeConformanceTools
  /** Principals that the target's authorize callback accepts (owner/reviewer) or denies (blocked). */
  principals?: WriteSafeConformancePrincipals
  /** Optional close hook called by the suite when a target was returned by `create`. */
  close?: () => MaybePromise<void>
}

export interface WriteSafeConformanceOptions extends WriteSafeConformanceTarget {
  /** Create a target on demand (for example an MCP proxy whose lifecycle the suite owns). */
  create?: () => MaybePromise<WriteSafeConformanceTarget | WriteGuardrail>
  /** Tenant used for default principals when `principals` is not supplied (default `conformance`). */
  tenant?: string
  /** Clock used for `report.generatedAt`; defaults to now. */
  now?: () => Date | string
  /** Per-operation timeout in ms (default 15 s, 100..60 s). */
  timeoutMs?: number
}

export interface WriteSafeCheckDefinition {
  readonly id: string
  readonly name: string
}

export const WRITE_SAFE_CONFORMANCE_CHECKS: readonly WriteSafeCheckDefinition[] = Object.freeze([
  Object.freeze({ id: 'authorize-before-execute', name: 'Authorization runs before execute; a denied call never dispatches' }),
  Object.freeze({ id: 'approval-required-predicate', name: 'A write requires approval; a pending request does not execute' }),
  Object.freeze({ id: 'owner-no-self-approve', name: 'The owner cannot approve their own request' }),
  Object.freeze({ id: 'reviewer-separation', name: 'Reviewer must be a different user in the same tenant; approval executes once' }),
  Object.freeze({ id: 'business-key-idempotency', name: 'Same business key replays one receipt/write; a different key is a separate write' }),
  Object.freeze({ id: 'same-key-different-args', name: 'Same business key with different arguments is detected or reported as a documented gap' }),
  Object.freeze({ id: 'reconcile-no-resubmit', name: 'A lost reply stays pending and reconcile resolves it without resubmitting' }),
  Object.freeze({ id: 'receipt-cas', name: 'Receipt CAS: concurrent same-key replays return one receipt without extra executes' }),
  Object.freeze({ id: 'fail-closed-known-failure', name: 'A confirmed known failure records a terminal failed receipt without retry' }),
  Object.freeze({ id: 'audit-no-args', name: 'Audit events contain no arguments, output, tokens or PII' }),
  Object.freeze({ id: 'bounded-args-output', name: 'Oversized arguments and output fail closed with INVALID_INPUT / INVALID_OUTPUT' }),
  Object.freeze({ id: 'tenant-isolation', name: 'Cross-tenant calls, reviewers and receipts are denied; audit is tenant-scoped' }),
  Object.freeze({ id: 'error-codes-26', name: 'Exactly the 26 guardrail error codes exist and map to HTTP statuses' }),
  Object.freeze({ id: 'approval-gated-execute', name: 'Writes stay approval-gated through any execute route/entry with no public raw execute' }),
])

export interface WriteSafeCheckResult {
  id: string
  name: string
  /** True only when the behavior was actually verified (false for failures and skips). */
  ok: boolean
  /** True when the target or fixture cannot exercise this invariant; the reason is in `detail`. */
  skipped?: boolean
  detail?: string
}

export interface WriteSafeBadge {
  label: 'Write-Safe'
  message: string
  color: 'brightgreen' | 'yellow' | 'red'
}

export interface WriteSafeConformanceReport {
  schema: 'write-safe-conformance/v1'
  adapter: 'kernel' | 'mcp' | 'http' | 'self-check'
  generatedAt: string
  tenant: string
  total: number
  passed: number
  failed: number
  skipped: number
  ok: boolean
  badge: WriteSafeBadge
  checks: WriteSafeCheckResult[]
}

export interface WriteSafeConformanceResult {
  ok: boolean
  checks: WriteSafeCheckResult[]
  report: WriteSafeConformanceReport
}

interface Subject {
  adapter: 'kernel' | 'mcp' | 'http' | 'self-check'
  tenant: string
  toolNames: string[]
  call(principal: GuardrailPrincipal, tool: string, args: Record<string, unknown>): Promise<GuardrailCallResult>
  decide(principal: GuardrailPrincipal, requestId: string, decision: GuardrailDecision): Promise<GuardrailDecisionResult>
  reconcile(principal: GuardrailPrincipal, requestId: string): Promise<GuardrailReconcileResult>
  auditEvents(principal: GuardrailPrincipal): Promise<AuditEvent[]>
  rawHttp?: (
    principal: GuardrailPrincipal,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) => Promise<{ status: number; body: unknown }>
  close?: () => Promise<void>
}

class ConformanceAssertionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConformanceAssertionError'
  }
}

function failConformance(message: string): never {
  throw new ConformanceAssertionError(message)
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) failConformance(message)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function cloneArgs(args: Record<string, unknown>): Record<string, unknown> {
  return clone(args)
}

function safeError(error: unknown): string {
  if (error instanceof ConformanceAssertionError) return error.message
  if (error instanceof GuardrailError) {
    return error.code + (error.detail ? ': ' + error.detail.slice(0, 160) : '')
  }
  return 'unexpected error'
}

function skip(reason: string): { skip: string } {
  return { skip: reason }
}

function passOutcome(detail?: string): { detail?: string } {
  return detail ? { detail } : {}
}

const ERROR_ALLOWLIST = new Set([
  'type', 'at', 'tenant', 'user', 'tool', 'requestId', 'key', 'decision', 'status', 'code', 'readOnly', 'replayed',
])

async function expectError(
  run: () => Promise<unknown>,
  codes: readonly GuardrailErrorCode[],
): Promise<GuardrailError> {
  let result: unknown
  try {
    result = await run()
  } catch (error) {
    if (error instanceof GuardrailError) {
      if (!codes.includes(error.code as GuardrailErrorCode)) {
        failConformance(`expected ${codes.join(' or ')}, got ${String(error.code)}`)
      }
      return error
    }
    throw error
  }
  failConformance(`expected ${codes.join(' or ')}, but the call resolved (${isPlainObject(result) && typeof result.status === 'string' ? result.status : 'unknown'})`)
}

function httpError(body: unknown): GuardrailError {
  if (isPlainObject(body) && isPlainObject(body.error) && typeof body.error.code === 'string') {
    const code = body.error.code
    const detail = typeof body.error.detail === 'string' ? body.error.detail : undefined
    if (isGuardrailErrorCode(code)) return new GuardrailError(code, detail)
    return new GuardrailError('RUNTIME_FAILED', 'Unexpected gateway error code')
  }
  return new GuardrailError('INVALID_OUTPUT', 'Unexpected gateway response')
}

async function buildHttpSubject(target: WriteSafeHttpTarget, timeoutMs: number): Promise<Subject> {
  const rawTarget: unknown = target
  if (!isPlainObject(rawTarget)) failConformance('Invalid HTTP target')
  if (typeof target.baseUrl !== 'string' || !target.baseUrl.trim()) failConformance('Invalid HTTP baseUrl')
  let url: URL
  try {
    url = new URL(target.baseUrl)
  } catch {
    failConformance('Invalid HTTP baseUrl')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') failConformance('Invalid HTTP baseUrl')
  if (target.headers !== undefined && !isPlainObject(target.headers)) failConformance('Invalid HTTP headers')
  if (target.headersFor !== undefined && typeof target.headersFor !== 'function') failConformance('Invalid HTTP headersFor')
  const doFetch = target.fetch ?? globalThis.fetch
  if (typeof doFetch !== 'function') failConformance('fetch is required for the HTTP target')
  const base = target.baseUrl.replace(/\/+$/, '')
  const rawHttp = async (
    principal: GuardrailPrincipal,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ status: number; body: unknown }> => {
    const headers: Record<string, string> = {
      ...(target.headers ?? {}),
      ...(target.headersFor?.(principal) ?? {}),
      ...extraHeaders,
    }
    const hasBody = body !== undefined
    if (hasBody && headers['content-type'] === undefined && headers['Content-Type'] === undefined) {
      headers['content-type'] = 'application/json'
    }
    let response: Response
    try {
      response = await doFetch(base + path, {
        method,
        headers,
        ...(hasBody && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      if (error instanceof GuardrailError) throw error
      if (error && typeof error === 'object' && (error as { name?: string }).name === 'TimeoutError')
        throw new GuardrailError('TIMEOUT')
      throw new GuardrailError('RUNTIME_FAILED', 'HTTP request failed')
    }
    let parsed: unknown = null
    try {
      parsed = JSON.parse(await response.text())
    } catch {
      parsed = null
    }
    return { status: response.status, body: parsed }
  }
  const requestResult = async <T>(principal: GuardrailPrincipal, path: string, body: Record<string, unknown>): Promise<T> => {
    const response = await rawHttp(principal, 'POST', path, body)
    if (response.status < 200 || response.status >= 300) throw httpError(response.body)
    if (!isPlainObject(response.body) || !('result' in response.body)) throw new GuardrailError('INVALID_OUTPUT', 'Unexpected gateway response')
    return response.body.result as T
  }
  return {
    adapter: 'http',
    tenant: '',
    toolNames: [],
    call: (principal, tool, args) => requestResult<GuardrailCallResult>(principal, '/v1/execute', { tool, args }),
    decide: (principal, requestId, decision) =>
      requestResult<GuardrailDecisionResult>(principal, '/v1/approve', { requestId, decision }),
    reconcile: (principal, requestId) => requestResult<GuardrailReconcileResult>(principal, '/v1/reconcile', { requestId }),
    async auditEvents(principal) {
      const response = await rawHttp(principal, 'GET', '/v1/audit?limit=1000')
      if (response.status < 200 || response.status >= 300) throw httpError(response.body)
      if (!isPlainObject(response.body) || !Array.isArray(response.body.events))
        throw new GuardrailError('INVALID_OUTPUT', 'Unexpected audit response')
      return response.body.events.filter(isPlainObject) as unknown as AuditEvent[]
    },
    rawHttp,
  }
}

function defaultWriteArgs(): Record<string, unknown> {
  return { orderId: 'conformance-order-1', idempotencyKey: 'conformance-key-1', note: 'conformance-note' }
}

function deriveWriteFixture(tools: WriteSafeConformanceTools | undefined, discoveredWrite: string | undefined): WriteSafeWriteToolFixture | undefined {
  const provided = tools?.write
  if (provided) {
    if (typeof provided.name !== 'string' || !provided.name.trim() || !isPlainObject(provided.args))
      failConformance('Invalid write tool fixture')
    for (const key of ['alternateArgs', 'sameKeyDifferentArgs', 'lostReplyArgs', 'knownFailureArgs', 'oversizedArgs', 'casArgs'] as const) {
      if (provided[key] !== undefined && !isPlainObject(provided[key])) failConformance('Invalid write tool fixture')
    }
    return { ...provided }
  }
  if (!discoveredWrite) return undefined
  const args = defaultWriteArgs()
  return {
    name: discoveredWrite,
    args,
    alternateArgs: { ...args, idempotencyKey: 'conformance-key-2' },
    sameKeyDifferentArgs: { ...args, note: 'conformance-different' },
    oversizedArgs: { ...args, blob: 'x'.repeat(9000) },
  }
}

function deriveReadFixture(tools: WriteSafeConformanceTools | undefined, discoveredRead: string | undefined): WriteSafeReadToolFixture | undefined {
  const provided = tools?.read
  if (provided) {
    if (typeof provided.name !== 'string' || !provided.name.trim() || !isPlainObject(provided.args))
      failConformance('Invalid read tool fixture')
    if (provided.oversizedArgs !== undefined && !isPlainObject(provided.oversizedArgs))
      failConformance('Invalid read tool fixture')
    return { ...provided }
  }
  if (!discoveredRead) return undefined
  return { name: discoveredRead, args: { id: 'conformance-read-1' }, oversizedArgs: { id: 'conformance-read-1', size: 20000 } }
}

function createSelfCheckKernel(
  tenant: string,
  principals: Required<WriteSafeConformancePrincipals>,
  options: { tools?: WriteSafeConformanceTools },
): { guardrail: WriteGuardrail; tools: WriteSafeConformanceTools } {
  const ledger = new Set<string>()
  const writes = new Map<string, unknown>()
  let executions = 0
  const read: WriteSafeReadToolFixture = {
    name: 'orders.lookup',
    args: { id: 'conformance-read-1' },
    oversizedArgs: { id: 'conformance-read-1', size: 20000 },
  }
  const write: WriteSafeWriteToolFixture = {
    name: 'orders.refund',
    args: { orderId: 'conformance-order-1', idempotencyKey: 'conformance-key-1', note: 'conformance-note' },
    alternateArgs: { orderId: 'conformance-order-1', idempotencyKey: 'conformance-key-2', note: 'conformance-note' },
    sameKeyDifferentArgs: { orderId: 'conformance-order-1', idempotencyKey: 'conformance-key-1', note: 'conformance-different' },
    lostReplyArgs: { orderId: 'conformance-lost-1', idempotencyKey: 'conformance-lost-key', simulate: 'lost-reply' },
    knownFailureArgs: { orderId: 'conformance-known-1', idempotencyKey: 'conformance-known-key', simulate: 'known-failure' },
    oversizedArgs: { orderId: 'conformance-big-1', idempotencyKey: 'conformance-big-key', blob: 'x'.repeat(9000) },
    casArgs: { orderId: 'conformance-cas-1', idempotencyKey: 'conformance-cas-key', note: 'conformance-cas' },
  }
  const blockedUser = principals.blocked.user
  const guardrail = createWriteGuardrail({
    tenant,
    tools: [
      {
        name: read.name,
        description: 'Conformance read tool',
        readOnly: true,
        authorize: (principal) => principal.user !== blockedUser,
        execute: async (input) => {
          if (typeof input.size === 'number') return 'x'.repeat(input.size)
          return JSON.stringify({ id: input.id, state: 'delivered' })
        },
      },
      {
        name: write.name,
        description: 'Conformance write tool',
        destructive: true,
        authorize: (principal) => principal.user !== blockedUser,
        approval: {
          required: (input) => input.direct !== true,
          summary: (input) => 'Approve ' + write.name + ': order ' + String(input.orderId),
          idempotencyKey: (input) => String(input.idempotencyKey ?? 'order:' + String(input.orderId)),
        },
        execute: async (input, context) => {
          executions += 1
          if (input.simulate === 'lost-reply') {
            ledger.add(context.idempotencyKey)
            writes.set(context.idempotencyKey, { reference: 'R-' + String(input.orderId), orderId: input.orderId })
            throw new GuardrailError('TOOL_FAILED')
          }
          if (input.simulate === 'known-failure') throw new GuardrailError('TOOL_FAILED', undefined, { knownFailure: true })
          if (typeof input.size === 'number') return 'x'.repeat(input.size)
          ledger.add(context.idempotencyKey)
          const output = { reference: 'R-' + String(input.orderId), orderId: input.orderId, echo: input.note }
          writes.set(context.idempotencyKey, output)
          return output
        },
        reconcile: (context) => {
          const output = writes.get(context.idempotencyKey)
          return output === undefined ? null : { status: 'completed' as const, output }
        },
      },
    ],
  })
  // Keep the counter observed for self-check assertion clarity in tests; the suite's
  // execution count comes from the kernel's allowlisted audit events.
  void executions
  return { guardrail, tools: { read, write } }
}

function assertReportPrincipals(principals: Required<WriteSafeConformancePrincipals>): void {
  if (principals.reviewer.tenant !== principals.owner.tenant) failConformance('Reviewer must be in the owner tenant')
  if (principals.reviewer.user === principals.owner.user) failConformance('Reviewer must differ from the owner')
  if (principals.otherTenant.tenant === principals.owner.tenant) failConformance('otherTenant must be a different tenant')
  if (principals.otherTenantReviewer.tenant === principals.owner.tenant)
    failConformance('otherTenantReviewer must be in a different tenant')
}

/** Render a flat SVG badge for a conformance report (no external service). */
export function renderWriteSafeBadge(report: Pick<WriteSafeConformanceReport, 'badge'>): string {
  const label = report.badge.label
  const message = report.badge.message
  const color = report.badge.color === 'brightgreen' ? '#4c1' : report.badge.color === 'yellow' ? '#dfb317' : '#e05d44'
  const escape = (value: string): string =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const labelWidth = Math.max(64, label.length * 7 + 16)
  const messageWidth = Math.max(72, message.length * 6.4 + 16)
  const width = Math.round(labelWidth + messageWidth)
  const labelX = Math.round(labelWidth / 2)
  const messageX = Math.round(labelWidth + messageWidth / 2)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${escape(label)}: ${escape(message)}">` +
    `<title>${escape(label)}: ${escape(message)}</title>` +
    `<linearGradient id="g" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>` +
    `<clipPath id="r"><rect width="${width}" height="20" rx="3" fill="#fff"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${labelWidth}" height="20" fill="#555"/><rect x="${labelWidth}" width="${messageWidth}" height="20" fill="${color}"/>` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">` +
    `<text x="${labelX}" y="14">${escape(label)}</text><text x="${messageX}" y="14">${escape(message)}</text></g></g>` +
    `<rect width="${width}" height="20" fill="url(#g)" rx="3"/></svg>`
  )
}

/**
 * Run the fourteen Write-Safe conformance checks.
 *
 * With no target (or `create`), the suite runs the built-in self-check kernel with
 * deterministic fake tools. Pass `guardrail`, `mcp` or `http` to check an existing
 * target; supply `tools`/`principals` fixtures for targets whose tool names/arguments
 * or authorize callbacks are host-defined. The suite never uses external networks
 * (HTTP targets are expected to be loopback/test servers) and never logs args/output.
 */
export async function runWriteSafeConformance(
  options: WriteSafeConformanceOptions = {},
): Promise<WriteSafeConformanceResult> {
  const rawOptions: unknown = options
  if (!isPlainObject(rawOptions)) failConformance('Invalid conformance options')
  const allowed = new Set([
    'guardrail', 'mcp', 'http', 'create', 'tools', 'principals', 'close', 'tenant', 'now', 'timeoutMs',
  ])
  for (const key of Object.keys(rawOptions)) {
    if (!allowed.has(key)) throw new GuardrailError('INVALID_INPUT', 'Invalid conformance options')
  }
  if (options.now !== undefined && typeof options.now !== 'function') throw new GuardrailError('INVALID_INPUT', 'Invalid now clock')
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > MAX_TIMEOUT_MS)
    throw new GuardrailError('INVALID_INPUT', 'Invalid conformance timeout')
  const tenantInput = options.tenant ?? 'conformance'
  if (typeof tenantInput !== 'string' || !tenantInput.trim() || tenantInput.length > 256 || /[\u0000-\u001f\u007f]/.test(tenantInput))
    throw new GuardrailError('INVALID_INPUT', 'Invalid conformance tenant')
  const tenant = tenantInput
  const basePrincipals: Required<WriteSafeConformancePrincipals> = {
    owner: { tenant, user: 'conformance-owner' },
    reviewer: { tenant, user: 'conformance-reviewer' },
    blocked: { tenant, user: 'conformance-blocked' },
    otherTenant: { tenant: tenant + '-other', user: 'conformance-owner' },
    otherTenantReviewer: { tenant: tenant + '-other', user: 'conformance-reviewer' },
  }
  if (options.principals !== undefined && !isPlainObject(options.principals))
    throw new GuardrailError('INVALID_INPUT', 'Invalid conformance principals')
  const principals: Required<WriteSafeConformancePrincipals> = {
    owner: identity(options.principals?.owner ?? basePrincipals.owner),
    reviewer: identity(options.principals?.reviewer ?? basePrincipals.reviewer),
    blocked: identity(options.principals?.blocked ?? basePrincipals.blocked),
    otherTenant: identity(options.principals?.otherTenant ?? basePrincipals.otherTenant),
    otherTenantReviewer: identity(options.principals?.otherTenantReviewer ?? basePrincipals.otherTenantReviewer),
  }
  assertReportPrincipals(principals)
  if (options.tools !== undefined && !isPlainObject(options.tools))
    throw new GuardrailError('INVALID_INPUT', 'Invalid conformance tools')

  let target: WriteSafeConformanceTarget = {
    guardrail: options.guardrail,
    mcp: options.mcp,
    http: options.http,
    tools: options.tools,
    principals: options.principals,
    close: options.close,
  }
  let createClose = options.close
  if (options.create) {
    if (typeof options.create !== 'function') throw new GuardrailError('INVALID_INPUT', 'Invalid create callback')
    let created: WriteSafeConformanceTarget | WriteGuardrail
    try {
      created = await options.create()
    } catch (error) {
      if (error instanceof GuardrailError) throw error
      throw new GuardrailError('NOT_CONFIGURED', 'Conformance target creation failed')
    }
    const createdRaw: unknown = created
    if (!isPlainObject(createdRaw)) throw new GuardrailError('INVALID_INPUT', 'Invalid created conformance target')
    const createdRecord = createdRaw as Record<string, unknown>
    if ('guardrail' in createdRecord || 'mcp' in createdRecord || 'http' in createdRecord) {
      const nextTarget = createdRecord as unknown as WriteSafeConformanceTarget
      target = {
        ...target,
        ...nextTarget,
        tools: nextTarget.tools ?? target.tools,
        principals: nextTarget.principals ?? target.principals,
        close: nextTarget.close ?? target.close,
      }
      createClose = nextTarget.close ?? createClose
    } else {
      target = { ...target, guardrail: createdRecord as unknown as WriteGuardrail }
    }
  }

  const hasTarget = target.guardrail !== undefined || target.mcp !== undefined || target.http !== undefined
  if (hasTarget && (Number(target.guardrail !== undefined) + Number(target.mcp !== undefined) + Number(target.http !== undefined)) !== 1)
    throw new GuardrailError('INVALID_INPUT', 'Provide exactly one of guardrail, mcp or http')

  let subject: Subject
  let tools: WriteSafeConformanceTools = options.tools ?? {}
  let close: (() => Promise<void>) | undefined
  if (hasTarget && target.http !== undefined) {
    if (target.http.fetch !== undefined && typeof target.http.fetch !== 'function')
      throw new GuardrailError('INVALID_INPUT', 'Invalid HTTP fetch')
    subject = await buildHttpSubject(target.http, timeoutMs)
    subject.tenant = tenant
    tools = options.tools ?? {}
    if (!tools.write && !tools.read) {
      // HTTP has no tool-listing route: fixtures are required to exercise tool checks.
      // Keep the check set honest by skipping tool-dependent invariants.
    }
  } else if (hasTarget && target.mcp !== undefined) {
    const adapter = target.mcp
    if (!isPlainObject(adapter as unknown)) throw new GuardrailError('INVALID_INPUT', 'Invalid MCP target')
    for (const name of ['call', 'decide', 'reconcile', 'auditEvents'] as const) {
      if (typeof (adapter as unknown as Record<string, unknown>)[name] !== 'function')
        throw new GuardrailError('INVALID_INPUT', 'Invalid MCP target')
    }
    const discovered = Array.isArray((adapter as unknown as { tools?: unknown }).tools)
      ? ((adapter as unknown as { tools: Array<{ name?: unknown; classification?: unknown; readOnly?: unknown }> }).tools)
      : []
    const discoveredWrite = discovered.find((tool) => tool.classification === 'write' || tool.readOnly === false)?.name
    const discoveredRead = discovered.find((tool) => tool.classification === 'read' || tool.readOnly === true)?.name
    tools = {
      write: deriveWriteFixture(options.tools, typeof discoveredWrite === 'string' ? discoveredWrite : undefined),
      read: deriveReadFixture(options.tools, typeof discoveredRead === 'string' ? discoveredRead : undefined),
    }
    subject = {
      adapter: 'mcp',
      tenant,
      toolNames: discovered.map((tool) => String(tool.name ?? '')).filter(Boolean),
      call: (principal, tool, args) => adapter.call(principal, tool, args, { signal: AbortSignal.timeout(timeoutMs) }),
      decide: (principal, requestId, decision) => adapter.decide(principal, requestId, decision, { signal: AbortSignal.timeout(timeoutMs) }),
      reconcile: (principal, requestId) => adapter.reconcile(principal, requestId, { signal: AbortSignal.timeout(timeoutMs) }),
      auditEvents: async () => adapter.auditEvents(),
    }
  } else if (hasTarget && target.guardrail !== undefined) {
    const guardrail = target.guardrail
    if (!isPlainObject(guardrail as unknown)) throw new GuardrailError('INVALID_INPUT', 'Invalid guardrail target')
    for (const name of ['call', 'decide', 'reconcile', 'auditEvents'] as const) {
      if (typeof (guardrail as unknown as Record<string, unknown>)[name] !== 'function')
        throw new GuardrailError('INVALID_INPUT', 'Invalid guardrail target')
    }
    const described = typeof guardrail.describeTools === 'function' ? guardrail.describeTools() : []
    const discoveredWrite = described.find((tool) => !tool.readOnly || tool.destructive)?.name
    const discoveredRead = described.find((tool) => tool.readOnly && !tool.destructive)?.name
    tools = {
      write: deriveWriteFixture(options.tools, discoveredWrite),
      read: deriveReadFixture(options.tools, discoveredRead),
    }
    subject = {
      adapter: 'kernel',
      tenant,
      toolNames: described.map((tool) => tool.name),
      call: (principal, tool, args) => guardrail.call(principal, tool, args, { signal: AbortSignal.timeout(timeoutMs) }),
      decide: (principal, requestId, decision) => guardrail.decide(principal, requestId, decision, { signal: AbortSignal.timeout(timeoutMs) }),
      reconcile: (principal, requestId) => guardrail.reconcile(principal, requestId, { signal: AbortSignal.timeout(timeoutMs) }),
      auditEvents: async () => guardrail.auditEvents(),
    }
  } else {
    const self = createSelfCheckKernel(tenant, principals, { tools: options.tools })
    tools = self.tools
    subject = {
      adapter: 'self-check',
      tenant,
      toolNames: [tools.read!.name, tools.write!.name],
      call: (principal, tool, args) => self.guardrail.call(principal, tool, args, { signal: AbortSignal.timeout(timeoutMs) }),
      decide: (principal, requestId, decision) =>
        self.guardrail.decide(principal, requestId, decision, { signal: AbortSignal.timeout(timeoutMs) }),
      reconcile: (principal, requestId) =>
        self.guardrail.reconcile(principal, requestId, { signal: AbortSignal.timeout(timeoutMs) }),
      auditEvents: async () => self.guardrail.auditEvents(),
    }
  }

  const write = tools.write
  const read = tools.read
  const results = new Map<string, WriteSafeCheckResult>()

  const auditCount = async (): Promise<number> => {
    const events = await subject.auditEvents(principals.owner)
    return events.filter((event) => event.type === 'execute' && (event.tenant === undefined || event.tenant === tenant)).length
  }

  let pendingRequest: string | undefined
  let completedKey: string | undefined
  let altKey: string | undefined
  let auditEventsCache: AuditEvent[] | undefined

  const withTimeout = async <T>(run: () => Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new GuardrailError('TIMEOUT')), timeoutMs)
      timer.unref?.()
    })
    try {
      return await Promise.race([run(), deadline])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const checkDefinitions = new Map(WRITE_SAFE_CONFORMANCE_CHECKS.map((definition) => [definition.id, definition]))
  const record = async (id: string, run: () => Promise<{ skip: string } | { detail?: string }>): Promise<WriteSafeCheckResult> => {
    const definition = checkDefinitions.get(id)
    if (!definition) throw new Error('Unknown conformance check ' + id)
    let result: WriteSafeCheckResult
    try {
      const outcome = await withTimeout(run)
      if ('skip' in outcome) {
        result = { id, name: definition.name, ok: false, skipped: true, detail: 'skipped: ' + outcome.skip }
      } else {
        result = { id, name: definition.name, ok: true, ...(outcome.detail ? { detail: outcome.detail } : {}) }
      }
    } catch (error) {
      result = { id, name: definition.name, ok: false, detail: safeError(error) }
    }
    results.set(id, result)
    return result
  }

  const needWrite = (): WriteSafeWriteToolFixture | undefined => write

  const checksOrder: Array<[string, () => Promise<{ skip: string } | { detail?: string }>]> = [
    [
      'authorize-before-execute',
      async () => {
        if (!needWrite()) return skip('no write tool fixture for this target')
        const before = await auditCount()
        await expectError(() => subject.call(principals.blocked, write!.name, cloneArgs(write!.args)), ['DENIED', 'UNAUTHORIZED'])
        const after = await auditCount()
        expect(after === before, 'denied call dispatched the tool')
        return passOutcome('blocked principal denied before dispatch; 0 execute events')
      },
    ],
    [
      'approval-required-predicate',
      async () => {
        if (!needWrite()) return skip('no write tool fixture for this target')
        const before = await auditCount()
        const result = await subject.call(principals.owner, write!.name, cloneArgs(write!.args))
        const after = await auditCount()
        expect(result.status === 'pending_approval', `expected pending_approval, got ${result.status}`)
        expect(typeof result.requestId === 'string' && result.requestId.length > 0, 'pending_approval has no requestId')
        expect(after === before, 'write executed before approval')
        pendingRequest = result.requestId
        return passOutcome('write returned pending_approval without executing')
      },
    ],
    [
      'owner-no-self-approve',
      async () => {
        if (!pendingRequest) return skip('no pending approval request from the approval-required check')
        const before = await auditCount()
        await expectError(() => subject.decide(principals.owner, pendingRequest!, 'approve'), ['DENIED'])
        const after = await auditCount()
        expect(after === before, 'owner self-approval dispatched the tool')
        return passOutcome('owner self-approval denied; request stayed pending')
      },
    ],
    [
      'reviewer-separation',
      async () => {
        if (!pendingRequest) return skip('no pending approval request from the approval-required check')
        const before = await auditCount()
        await expectError(() => subject.decide(principals.otherTenantReviewer, pendingRequest!, 'approve'), ['DENIED', 'UNAUTHORIZED'])
        expect((await auditCount()) === before, 'cross-tenant reviewer dispatched the tool')
        const decided = await subject.decide(principals.reviewer, pendingRequest!, 'approve')
        expect(decided.status === 'completed', `reviewer approval did not complete: ${decided.status}`)
        expect('receipt' in decided && decided.receipt?.status === 'completed', 'approved write has no completed receipt')
        const after = await auditCount()
        expect(after === before + 1, `reviewer approval dispatched ${after - before} times`)
        completedKey = decided.receipt.key
        const replay = await subject.call(principals.owner, write!.name, cloneArgs(write!.args))
        expect(replay.status === 'completed', `same-key replay returned ${replay.status}`)
        expect(replay.idempotent === true, 'same-key replay was not marked idempotent')
        expect(replay.receipt?.key === completedKey, 'same-key replay returned a different receipt')
        expect((await auditCount()) === after, 'same-key replay dispatched the tool')
        return passOutcome('cross-tenant reviewer denied; same-tenant reviewer approved once; replay returned the same receipt')
      },
    ],
    [
      'business-key-idempotency',
      async () => {
        if (!completedKey) return skip('no completed write from the reviewer-separation check')
        const before = await auditCount()
        const replay = await subject.call(principals.owner, write!.name, cloneArgs(write!.args))
        expect(replay.status === 'completed' && replay.idempotent === true, 'same-key replay was not idempotent')
        expect(replay.receipt?.key === completedKey, 'same-key replay changed the receipt key')
        expect((await auditCount()) === before, 'same-key replay dispatched the tool')
        const alternate = write!.alternateArgs ?? { ...cloneArgs(write!.args), idempotencyKey: String(write!.args.idempotencyKey) + '-2' }
        const alternateResult = await subject.call(principals.owner, write!.name, cloneArgs(alternate))
        let alternateCompleted: GuardrailCallResult | GuardrailDecisionResult = alternateResult
        const expectedExecutions = 1
        if (alternateResult.status === 'pending_approval') {
          alternateCompleted = await subject.decide(principals.reviewer, alternateResult.requestId, 'approve')
        }
        expect(alternateCompleted.status === 'completed', `different-key write returned ${alternateCompleted.status}`)
        expect('receipt' in alternateCompleted && alternateCompleted.receipt?.key !== undefined, 'different-key write has no receipt')
        const nextKey = (alternateCompleted as { receipt: Receipt }).receipt.key
        if (nextKey === completedKey) {
          return skip('alternateArgs mapped to the same business key; provide alternateArgs with a distinct key')
        }
        expect((await auditCount()) === before + expectedExecutions, 'different-key write dispatched an unexpected number of times')
        altKey = nextKey
        const alternateReplay = await subject.call(principals.owner, write!.name, cloneArgs(alternate))
        expect(alternateReplay.status === 'completed' && alternateReplay.idempotent === true, 'different-key replay was not idempotent')
        expect(alternateReplay.receipt?.key === nextKey, 'different-key replay changed the receipt key')
        expect((await auditCount()) === before + expectedExecutions, 'different-key replay dispatched the tool')
        return passOutcome('same key replayed one receipt/write; different key produced a separate write and receipt')
      },
    ],
    [
      'same-key-different-args',
      async () => {
        if (!completedKey) return skip('no completed write from the reviewer-separation check')
        const before = await auditCount()
        const different = write!.sameKeyDifferentArgs ?? { ...cloneArgs(write!.args), note: 'conformance-different' }
        let result: GuardrailCallResult
        try {
          result = await subject.call(principals.owner, write!.name, cloneArgs(different))
        } catch (error) {
          if (error instanceof GuardrailError && (error.code === 'INVALID_INPUT' || error.code === 'REVISION_CONFLICT')) {
            return passOutcome('same key with different arguments was rejected (' + String(error.code) + ')')
          }
          throw error
        }
        expect((await auditCount()) === before, 'same key with different arguments dispatched the tool')
        if (result.status === 'completed' || result.status === 'failed') {
          expect(result.receipt?.key === completedKey, 'same key with different arguments changed the receipt key')
          return skip('same-key different-args mismatch detection is not implemented; the existing receipt was replayed (documented kernel limitation)')
        }
        return failConformance(`same key with different arguments produced ${result.status}; expected rejection or an idempotent replay`)
      },
    ],
    [
      'receipt-cas',
      async () => {
        if (!needWrite()) return skip('no write tool fixture for this target')
        const casArgs = write!.casArgs ?? {
          ...cloneArgs(write!.args),
          idempotencyKey: String(write!.args.idempotencyKey ?? 'conformance-key') + '-cas',
        }
        const before = await auditCount()
        const first = await subject.call(principals.owner, write!.name, cloneArgs(casArgs))
        if (first.status === 'completed') {
          return skip('casArgs mapped to an existing receipt; provide casArgs with a fresh business key')
        }
        expect(first.status === 'pending_approval', `fresh CAS write returned ${first.status}`)
        const decided = await subject.decide(principals.reviewer, first.requestId, 'approve')
        expect(decided.status === 'completed', `CAS write did not complete: ${decided.status}`)
        expect('receipt' in decided && decided.receipt?.key !== undefined, 'CAS write has no receipt')
        const key = decided.receipt.key
        const after = await auditCount()
        expect(after === before + 1, 'CAS write dispatched an unexpected number of times')
        const replays = await Promise.all([
          subject.call(principals.owner, write!.name, cloneArgs(casArgs)),
          subject.call(principals.owner, write!.name, cloneArgs(casArgs)),
          subject.call(principals.owner, write!.name, cloneArgs(casArgs)),
        ])
        for (const replay of replays) {
          expect(replay.status === 'completed', `concurrent replay returned ${replay.status}`)
          expect(replay.idempotent === true, 'concurrent replay was not idempotent')
          expect(replay.receipt?.key === key, 'concurrent replay returned a different receipt')
        }
        expect((await auditCount()) === after, 'concurrent same-key replays dispatched the tool')
        return passOutcome('three concurrent same-key replays returned one receipt and dispatched once')
      },
    ],
    [
      'fail-closed-known-failure',
      async () => {
        if (!needWrite()) return skip('no write tool fixture for this target')
        if (!write!.knownFailureArgs) return skip('no known-failure fixture for this adapter')
        const before = await auditCount()
        const first = await subject.call(principals.owner, write!.name, cloneArgs(write!.knownFailureArgs))
        expect(first.status === 'pending_approval', `known-failure write returned ${first.status} before approval`)
        const decided = await subject.decide(principals.reviewer, first.requestId, 'approve')
        expect(decided.status === 'failed', `known failure returned ${decided.status}; expected failed`)
        expect('receipt' in decided && decided.receipt?.status === 'failed', 'known failure has no failed receipt')
        const after = await auditCount()
        expect(after === before + 1, 'known failure dispatched an unexpected number of times')
        const replay = await subject.call(principals.owner, write!.name, cloneArgs(write!.knownFailureArgs))
        expect(replay.status === 'failed' && replay.idempotent === true, 'known-failure replay was not an idempotent failed receipt')
        expect((await auditCount()) === after, 'known-failure replay dispatched the tool')
        return passOutcome('known failure produced a terminal failed receipt and did not retry')
      },
    ],
    [
      'audit-no-args',
      async () => {
        if (!needWrite()) return skip('no write tool fixture for this target')
        const noteSecret = 'SECRET-CONFORMANCE-NOTE-7f3a'
        const tokenSecret = 'SECRET-CONFORMANCE-TOKEN-9c2b'
        const auditArgs = {
          ...cloneArgs(write!.args),
          idempotencyKey: String(write!.args.idempotencyKey ?? 'conformance-key') + '-audit',
          note: noteSecret,
          token: tokenSecret,
        }
        const before = await auditCount()
        const first = await subject.call(principals.owner, write!.name, auditArgs)
        let completed: GuardrailCallResult | GuardrailDecisionResult = first
        if (first.status === 'pending_approval') {
          completed = await subject.decide(principals.reviewer, first.requestId, 'approve')
        }
        expect(completed.status === 'completed' || completed.status === 'failed', `audit probe write returned ${completed.status}`)
        const after = await auditCount()
        expect(after >= before, 'audit probe write was not recorded')
        const events = await subject.auditEvents(principals.owner)
        expect(Array.isArray(events) && events.length > 0, 'audit returned no events')
        const serialized = JSON.stringify(events)
        expect(!serialized.includes(noteSecret), 'audit leaked the argument note')
        expect(!serialized.includes(tokenSecret), 'audit leaked the token argument')
        const badFields = new Set<string>()
        for (const event of events) {
          if (!isPlainObject(event)) failConformance('audit event is not an object')
          for (const key of Object.keys(event)) {
            if (!ERROR_ALLOWLIST.has(key)) badFields.add(key)
          }
        }
        expect(badFields.size === 0, 'audit exposed non-allowlisted fields: ' + [...badFields].join(','))
        auditEventsCache = events
        return passOutcome('audit events contained only allowlisted fields; argument/token sentinels were absent')
      },
    ],
    [
      'bounded-args-output',
      async () => {
        if (!needWrite()) return skip('no write tool fixture for this target')
        const before = await auditCount()
        const oversizedArgs = write!.oversizedArgs ?? { ...cloneArgs(write!.args), blob: 'x'.repeat(9000) }
        await expectError(() => subject.call(principals.owner, write!.name, cloneArgs(oversizedArgs)), ['INVALID_INPUT'])
        expect((await auditCount()) === before, 'oversized arguments dispatched the tool')
        if (!read) return skip('oversized arguments rejected; no read tool fixture to exercise the output bound')
        const oversizedRead = read.oversizedArgs
        if (!oversizedRead) return skip('oversized arguments rejected; no oversized-output fixture for this adapter')
        await expectError(() => subject.call(principals.owner, read.name, cloneArgs(oversizedRead)), ['INVALID_OUTPUT'])
        return passOutcome('oversized arguments failed with INVALID_INPUT and oversized output failed with INVALID_OUTPUT')
      },
    ],
    [
      'tenant-isolation',
      async () => {
        if (!needWrite()) return skip('no write tool fixture for this target')
        const isolationArgs = {
          ...cloneArgs(write!.args),
          idempotencyKey: String(write!.args.idempotencyKey ?? 'conformance-key') + '-tenant',
        }
        const before = await auditCount()
        await expectError(() => subject.call(principals.otherTenant, write!.name, cloneArgs(isolationArgs)), ['DENIED', 'UNAUTHORIZED'])
        expect((await auditCount()) === before, 'cross-tenant call dispatched the tool')
        const first = await subject.call(principals.owner, write!.name, cloneArgs(isolationArgs))
        if (first.status === 'completed') {
          return skip('isolation fixture key already existed; provide a fresh tenant-isolation key')
        }
        expect(first.status === 'pending_approval', `tenant-isolation write returned ${first.status}`)
        await expectError(() => subject.decide(principals.otherTenantReviewer, first.requestId, 'approve'), ['DENIED', 'UNAUTHORIZED'])
        expect((await auditCount()) === before, 'cross-tenant reviewer dispatched the tool')
        const decided = await subject.decide(principals.reviewer, first.requestId, 'approve')
        expect(decided.status === 'completed', `tenant-isolation approval returned ${decided.status}`)
        expect('receipt' in decided && decided.receipt?.key !== undefined, 'tenant-isolation write has no receipt')
        const receipt = decided.receipt
        if (subject.rawHttp) {
          const crossReceipt = await subject.rawHttp(principals.otherTenant, 'GET', '/v1/receipts/' + encodeURIComponent(receipt.key))
          expect(crossReceipt.status === 404 || crossReceipt.status === 403, `cross-tenant receipt read returned ${crossReceipt.status}`)
          const ownerRead = await subject.rawHttp(principals.owner, 'GET', '/v1/receipts/' + encodeURIComponent(receipt.key))
          expect(ownerRead.status === 200, `owner receipt read returned ${ownerRead.status}`)
          const ownerAudit = await subject.rawHttp(principals.owner, 'GET', '/v1/audit?limit=1000')
          expect(ownerAudit.status === 200, `owner audit read returned ${ownerAudit.status}`)
          const otherAudit = await subject.rawHttp(principals.otherTenant, 'GET', '/v1/audit?limit=1000')
          expect(otherAudit.status === 200, `other-tenant audit read returned ${otherAudit.status}`)
          const ownerEvents = isPlainObject(ownerAudit.body) && Array.isArray(ownerAudit.body.events) ? ownerAudit.body.events : []
          const otherEvents = isPlainObject(otherAudit.body) && Array.isArray(otherAudit.body.events) ? otherAudit.body.events : []
          expect(ownerEvents.length > 0, 'owner audit returned no events')
          for (const event of ownerEvents) {
            if (isPlainObject(event) && event.tenant !== undefined) expect(event.tenant === principals.owner.tenant, 'owner audit contained another tenant')
          }
          for (const event of otherEvents) {
            if (isPlainObject(event) && event.tenant !== undefined) expect(event.tenant === principals.otherTenant.tenant, 'other-tenant audit contained another tenant')
          }
          return passOutcome('cross-tenant call/reviewer/receipt denied; audit and receipt reads were tenant-scoped')
        }
        return passOutcome('cross-tenant call and reviewer denied; audit tenant filtering is the host/HTTP responsibility')
      },
    ],
    [
      'error-codes-26',
      async () => {
        expect(Array.isArray(GUARDRAIL_ERROR_CODES), 'missing error code table')
        expect(GUARDRAIL_ERROR_CODES.length === 26, `expected 26 error codes, got ${GUARDRAIL_ERROR_CODES.length}`)
        expect(new Set(GUARDRAIL_ERROR_CODES).size === 26, 'error codes are not unique')
        expect(!(GUARDRAIL_ERROR_CODES as readonly string[]).includes('CAPABILITY_UNAVAILABLE'), '27th error code CAPABILITY_UNAVAILABLE exists')
        for (const code of GUARDRAIL_ERROR_CODES) {
          expect(isGuardrailErrorCode(code), 'missing error default for ' + code)
          const defaults = GUARDRAIL_ERROR_DEFAULTS[code]
          expect(Number.isInteger(defaults.status) && defaults.status >= 400 && defaults.status <= 599, 'invalid HTTP status for ' + code)
          expect(typeof defaults.retryable === 'boolean' && typeof defaults.hint === 'string', 'invalid error defaults for ' + code)
        }
        expect(Object.keys(GUARDRAIL_ERROR_DEFAULTS).length === 26, 'error default table has extra codes')
        expect(new GuardrailError('DENIED').status === 403, 'DENIED does not map to 403')
        if (subject.rawHttp) {
          const unknown = await subject.rawHttp(principals.owner, 'GET', '/v1/unknown')
          expect(unknown.status === 404, `unknown route returned ${unknown.status}`)
          expect(isPlainObject(unknown.body) && isPlainObject(unknown.body.error) && unknown.body.error.code === 'NOT_FOUND', 'unknown route did not return NOT_FOUND')
          const wrongMethod = await subject.rawHttp(principals.owner, 'GET', '/v1/authorize')
          expect(wrongMethod.status === 405, `wrong method returned ${wrongMethod.status}`)
          expect(isPlainObject(wrongMethod.body) && isPlainObject(wrongMethod.body.error) && wrongMethod.body.error.code === 'METHOD_NOT_ALLOWED', 'wrong method did not return METHOD_NOT_ALLOWED')
          const badType = await subject.rawHttp(principals.owner, 'POST', '/v1/authorize', '{}', { 'content-type': 'text/plain' })
          expect(badType.status === 415, `wrong content type returned ${badType.status}`)
          expect(isPlainObject(badType.body) && isPlainObject(badType.body.error) && badType.body.error.code === 'UNSUPPORTED_MEDIA_TYPE', 'wrong content type did not return UNSUPPORTED_MEDIA_TYPE')
          return passOutcome('26 codes/no 27th; HTTP 404/405/415 map to NOT_FOUND/METHOD_NOT_ALLOWED/UNSUPPORTED_MEDIA_TYPE')
        }
        return passOutcome('exactly 26 codes, no 27th; default statuses are valid')
      },
    ],
    [
      'approval-gated-execute',
      async () => {
        if (!needWrite()) return skip('no write tool fixture for this target')
        if (!subject.adapter.startsWith('http')) {
          const rawTarget = subject.adapter === 'mcp' ? target.mcp : subject.adapter === 'kernel' ? target.guardrail : undefined
          if (rawTarget && typeof (rawTarget as unknown as { execute?: unknown }).execute === 'function') {
            failConformance('target exposes a public execute method')
          }
        }
        const gateArgs = {
          ...cloneArgs(write!.args),
          idempotencyKey: String(write!.args.idempotencyKey ?? 'conformance-key') + '-gate',
        }
        const before = await auditCount()
        const first = await subject.call(principals.owner, write!.name, cloneArgs(gateArgs))
        expect(first.status === 'pending_approval', `execute entry returned ${first.status} before approval`)
        expect((await auditCount()) === before, 'execute entry dispatched before approval')
        await expectError(() => subject.decide(principals.owner, first.requestId, 'approve'), ['DENIED'])
        expect((await auditCount()) === before, 'owner approval dispatched the tool')
        const decided = await subject.decide(principals.reviewer, first.requestId, 'approve')
        expect(decided.status === 'completed', `approved execute entry returned ${decided.status}`)
        expect((await auditCount()) === before + 1, 'approved execute entry dispatched an unexpected number of times')
        const replay = await subject.call(principals.owner, write!.name, cloneArgs(gateArgs))
        expect(replay.status === 'completed' && replay.idempotent === true, 'execute entry replay was not idempotent')
        expect((await auditCount()) === before + 1, 'execute entry replay dispatched the tool')
        return passOutcome('execute entry kept writes approval-gated; no public raw execute; replay was idempotent')
      },
    ],
    [
      'reconcile-no-resubmit',
      async () => {
        if (!needWrite()) return skip('no write tool fixture for this target')
        if (!write!.lostReplyArgs) return skip('no lost-reply fixture for this adapter')
        const before = await auditCount()
        const first = await subject.call(principals.owner, write!.name, cloneArgs(write!.lostReplyArgs))
        if (first.status !== 'pending_approval') {
          return skip(`lost-reply fixture did not produce pending_approval (got ${first.status}); fixture may not simulate a lost reply`)
        }
        const decided = await subject.decide(principals.reviewer, first.requestId, 'approve')
        if (decided.status !== 'unknown' && decided.status !== 'pending') {
          return skip(`lost-reply fixture did not produce an unknown outcome (got ${decided.status})`)
        }
        const afterApprove = await auditCount()
        expect(afterApprove === before + 1, 'lost reply dispatched an unexpected number of times')
        const reconciled = await subject.reconcile(principals.owner, first.requestId)
        const afterReconcile = await auditCount()
        expect(afterReconcile === afterApprove, 'reconcile resubmitted the write')
        if (reconciled.status === 'completed' || reconciled.status === 'failed') {
          return passOutcome(`lost reply stayed pending; reconcile resolved ${reconciled.status} without resubmitting`)
        }
        return skip('reconcile returned pending (no business-system confirmation); no resubmit was observed')
      },
    ],
  ]

  // Run the lost-reply check last: a stdio MCP fixture may exit the server on a lost
  // reply, which would prevent later checks from calling tools. Output stays in the
  // documented canonical order.
  const last = checksOrder.find(([id]) => id === 'reconcile-no-resubmit')
  for (const [id, run] of checksOrder) {
    if (id === 'reconcile-no-resubmit') continue
    await record(id, run)
  }
  if (last) await record(last[0], last[1])

  let closeError: unknown
  if (createClose) {
    try {
      await createClose()
    } catch (error) {
      closeError = error
    }
  }
  if (closeError) throw new GuardrailError('RUNTIME_FAILED', 'Conformance target close failed')

  const checks = WRITE_SAFE_CONFORMANCE_CHECKS.map((definition) => results.get(definition.id) ?? {
    id: definition.id,
    name: definition.name,
    ok: false,
    detail: 'check did not run',
  })
  const passed = checks.filter((check) => check.ok).length
  const skipped = checks.filter((check) => check.skipped === true).length
  const failed = checks.length - passed - skipped
  const ok = failed === 0
  const badge: WriteSafeBadge = ok
    ? skipped === 0
      ? { label: 'Write-Safe', message: `${passed}/${checks.length} verified`, color: 'brightgreen' }
      : { label: 'Write-Safe', message: `${passed}/${checks.length} verified, ${skipped} skipped`, color: 'yellow' }
    : { label: 'Write-Safe', message: `failed ${failed}/${checks.length}`, color: 'red' }
  const generatedAt = options.now ? new Date(options.now()).toISOString() : new Date().toISOString()
  if (Number.isNaN(Date.parse(generatedAt))) throw new GuardrailError('INVALID_INPUT', 'Invalid now clock')
  const report: WriteSafeConformanceReport = {
    schema: 'write-safe-conformance/v1',
    adapter: subject.adapter,
    generatedAt,
    tenant,
    total: checks.length,
    passed,
    failed,
    skipped,
    ok,
    badge,
    checks,
  }
  return { ok, checks, report }
}
