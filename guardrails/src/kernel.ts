import { createHash, randomUUID } from 'node:crypto'
import { GuardrailError, type GuardrailErrorCode } from './errors.js'
import {
  cloneJson,
  fail,
  isPlainObject,
  MAX_ARGS_BYTES,
  MAX_SUMMARY_CHARS,
  MAX_TOOL_DESCRIPTION,
  MAX_TOOL_NAME,
  measureOutput,
  normalizeArgs,
  normalizeLimits,
  SECRET_KEY,
  type MaybePromise,
  validateIdempotencyKey,
} from './internal.js'
import { identity, type GuardrailPrincipal } from './principal.js'
import { createMemoryReceiptStore, type Receipt, type ReceiptStore } from './stores.js'
import { defaultSummary } from './summary.js'

export type { GuardrailPrincipal } from './principal.js'
export type { Receipt, ReceiptStatus, ReceiptStore } from './stores.js'

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'unknown'
export type GuardrailDecision = 'approve' | 'reject'
export type AuditEventType = 'invoke' | 'deny' | 'approval' | 'execute' | 'receipt' | 'reconcile'

export interface GuardrailApprovalPolicy<I = Record<string, unknown>> {
  /** Default true for writes. Evaluated once on the validated snapshot; false permits direct execution. */
  required?: true | ((input: I, principal: GuardrailPrincipal) => MaybePromise<boolean>)
  /** Optional host predicate, ANDed with the kernel rule: same tenant and reviewer !== owner. */
  reviewer?: (reviewer: GuardrailPrincipal, request: ApprovalView) => MaybePromise<boolean>
  /** Bounded, redacted reviewer text; defaults to the built-in redacted excerpt. */
  summary?: (input: I, principal: GuardrailPrincipal) => MaybePromise<string>
  /** Required for writes: stable business key, never an args hash. */
  idempotencyKey: (input: I, principal: GuardrailPrincipal) => MaybePromise<string>
}

export interface ExecuteContext {
  principal: GuardrailPrincipal
  /** Business key validated by the kernel and scoped to tenant/tool in the receipt key. */
  idempotencyKey: string
  receiptKey: string
  requestId: string
  signal?: AbortSignal
}

export interface ReconcileContext<I = Record<string, unknown>> {
  principal: GuardrailPrincipal
  requestId: string
  tool: string
  input: I
  key: string
  idempotencyKey: string
}

export type ReconcileResult<O = unknown> = { status: 'completed'; output: O } | { status: 'failed' } | null

export interface GuardrailTool<I = Record<string, unknown>, O = unknown> {
  name: string
  description?: string
  /** Conservative annotation: only `readOnly === true` with `destructive !== true` is a read. */
  readOnly?: boolean
  destructive?: boolean
  authorize(principal: GuardrailPrincipal, input: I): MaybePromise<boolean>
  approval?: GuardrailApprovalPolicy<I>
  /** Read-only outcome check; must not call execute/tools/call. Default returns null. */
  reconcile?: (context: ReconcileContext<I>) => MaybePromise<ReconcileResult<O>>
  /**
   * Perform the operation once. For writes, throw `GuardrailError` normally to mark the
   * outcome unknown (pending receipt + reconcile), or `{ knownFailure: true }` only when
   * the business system confirmed non-commitment.
   */
  execute(input: I, context: ExecuteContext): MaybePromise<O>
}

export interface ApprovalRequest {
  id: string
  tool: string
  tenant: string
  owner: GuardrailPrincipal
  inputSnapshot: Record<string, unknown>
  /** SHA-256 of the canonical argument snapshot; never raw arguments. */
  argsHash?: string
  businessKey: string
  summary: string
  receiptKey: string
  status: ApprovalStatus
  executionStarted: boolean
  createdAt: string
  updatedAt: string
  decision?: { by: GuardrailPrincipal; decision: GuardrailDecision; at: string }
}

/** Reviewer-facing request metadata; deliberately contains no raw arguments. */
export interface ApprovalView {
  requestId: string
  tool: string
  tenant: string
  owner: GuardrailPrincipal
  summary: string
  status: ApprovalStatus
  createdAt: string
  updatedAt: string
}

export interface AuditEvent {
  type: AuditEventType
  at: string
  tenant?: string
  user?: string
  tool?: string
  requestId?: string
  /** Hashed receipt key only; never a raw business key, argument or secret. */
  key?: string
  decision?: 'requested' | 'approved' | 'rejected'
  status?: string
  code?: string
  readOnly?: boolean
  replayed?: boolean
}

export type AuditSink = (event: AuditEvent) => void | Promise<void>

type AuditInput = Omit<AuditEvent, 'at'>

export interface GuardrailCallOptions {
  signal?: AbortSignal
}

export interface ToolDescription {
  name: string
  readOnly: boolean
  destructive: boolean
  description?: string
}

export interface WriteGuardrailOptions {
  tools: readonly GuardrailTool<any, any>[]
  /** If set, only principals with this tenant are allowed. */
  tenant?: string
  receiptStore?: ReceiptStore
  audit?: AuditSink
  maxOutputBytes?: number
  maxArgsBytes?: number
  maxApprovals?: number
  maxAuditEvents?: number
}

export type GuardrailCallResult =
  | { status: 'completed'; tool: string; readOnly?: true; output: unknown; receipt?: Receipt; idempotent?: boolean; requestId?: string }
  | { status: 'failed'; tool: string; error?: GuardrailErrorCode; receipt?: Receipt; idempotent?: boolean; requestId?: string }
  | { status: 'pending_approval'; tool: string; requestId: string; approval: ApprovalView; reused?: boolean }
  | { status: 'pending'; tool: string; receipt?: Receipt; requestId?: string; needsReconcile?: true }
  | { status: 'rejected'; tool: string; requestId: string }

export type GuardrailDecisionResult =
  | { status: 'rejected'; requestId: string; tool: string }
  | { status: 'completed'; requestId: string; tool: string; output: unknown; receipt: Receipt; idempotent?: boolean }
  | { status: 'failed'; requestId: string; tool: string; error?: GuardrailErrorCode; receipt?: Receipt; idempotent?: boolean }
  | { status: 'unknown'; requestId: string; tool: string; error: GuardrailErrorCode; receipt: Receipt; needsReconcile: true }
  | { status: 'pending'; requestId: string; tool: string; receipt?: Receipt; needsReconcile: true }

export type GuardrailReconcileResult =
  | { status: 'completed'; requestId: string; tool: string; output: unknown; receipt: Receipt }
  | { status: 'failed'; requestId: string; tool: string; receipt: Receipt }
  | { status: 'pending'; requestId: string; tool: string; receipt?: Receipt; needsReconcile: true }

export type GuardrailResumeResult =
  | { status: 'pending_approval'; requestId: string; tool: string; approval: ApprovalView }
  | { status: 'rejected'; requestId: string; tool: string }
  | GuardrailDecisionResult

export interface WriteGuardrail {
  readonly toolNames: readonly string[]
  describeTools(): ToolDescription[]
  call(
    principal: GuardrailPrincipal,
    toolName: string,
    input: unknown,
    options?: GuardrailCallOptions,
  ): Promise<GuardrailCallResult>
  decide(
    principal: GuardrailPrincipal,
    requestId: string,
    decision: GuardrailDecision,
    options?: GuardrailCallOptions,
  ): Promise<GuardrailDecisionResult>
  reconcile(
    principal: GuardrailPrincipal,
    requestId: string,
    options?: GuardrailCallOptions,
  ): Promise<GuardrailReconcileResult>
  resume(
    principal: GuardrailPrincipal,
    requestId: string,
    options?: GuardrailCallOptions,
  ): Promise<GuardrailResumeResult>
  auditEvents(): AuditEvent[]
  approvals(): ApprovalView[]
}

type AnyTool = GuardrailTool<any, any>

function receiptKeyFor(tenant: string, tool: string, businessKey: string): string {
  return createHash('sha256').update(JSON.stringify([tenant, tool, businessKey])).digest('hex')
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (isPlainObject(value)) {
    // Secret-like fields (token/secret/password/apiKey/authorization/...) are not
    // part of the business identity: a retry may omit or rotate them. All other
    // keys, including nested business fields, are hashed deterministically.
    return '{' + Object.keys(value).sort().filter((key) => !SECRET_KEY.test(key))
      .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

function fingerprintSnapshot(snapshot: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalJson(snapshot)).digest('hex')
}

/**
 * Deterministic fingerprint of canonical argument JSON (object keys sorted, arrays
 * in order). The raw arguments are never stored by the receipt store; only this
 * SHA-256 hex digest is bound to a receipt/approval for same-key reuse detection.
 */
export function argsFingerprint(input: unknown, maxArgsBytes = MAX_ARGS_BYTES): string {
  return fingerprintSnapshot(normalizeArgs(input, maxArgsBytes))
}

function normalizeOptions(options: unknown): {
  signal?: AbortSignal
} {
  if (options === undefined) return {}
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid call options')
  for (const key of Object.keys(options)) {
    if (key !== 'signal') fail('INVALID_INPUT', 'Invalid call options')
  }
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal))
    fail('INVALID_INPUT', 'Invalid call signal')
  const signal = options.signal as AbortSignal | undefined
  return signal === undefined ? {} : { signal }
}

function validateTool(tool: unknown, seen: Set<string>): AnyTool {
  if (!isPlainObject(tool)) fail('INVALID_INPUT', 'Invalid guardrail tool')
  const name = boundedToolName(tool.name)
  if (seen.has(name)) fail('INVALID_INPUT', 'Duplicate guardrail tool name')
  seen.add(name)
  if (typeof tool.authorize !== 'function' || typeof tool.execute !== 'function')
    fail('INVALID_INPUT', 'Guardrail tool requires authorize and execute')
  if (tool.readOnly !== undefined && typeof tool.readOnly !== 'boolean')
    fail('INVALID_INPUT', 'Invalid guardrail tool readOnly')
  if (tool.destructive !== undefined && typeof tool.destructive !== 'boolean')
    fail('INVALID_INPUT', 'Invalid guardrail tool destructive')
  if (tool.description !== undefined && typeof tool.description !== 'string')
    fail('INVALID_INPUT', 'Invalid guardrail tool description')
  if (tool.reconcile !== undefined && typeof tool.reconcile !== 'function')
    fail('INVALID_INPUT', 'Invalid guardrail tool reconcile')
  const readOnly = tool.readOnly === true && tool.destructive !== true
  if (!readOnly) {
    if (!isPlainObject(tool.approval) || typeof tool.approval.idempotencyKey !== 'function')
      fail('INVALID_INPUT', 'Write guardrail tool requires approval.idempotencyKey')
    const { required, reviewer, summary } = tool.approval
    if (required !== undefined && required !== true && typeof required !== 'function')
      fail('INVALID_INPUT', 'Invalid approval.required')
    if (reviewer !== undefined && typeof reviewer !== 'function')
      fail('INVALID_INPUT', 'Invalid approval.reviewer')
    if (summary !== undefined && typeof summary !== 'function')
      fail('INVALID_INPUT', 'Invalid approval.summary')
  }
  return tool as unknown as AnyTool
}

function boundedToolName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_TOOL_NAME || /[\u0000-\u001f\u007f]/.test(value))
    fail('INVALID_INPUT', 'Invalid guardrail tool name')
  return value
}

/**
 * Create a framework-agnostic write guardrail over host tools.
 *
 * Read tools execute after authorization. Write tools default to approval, require a
 * business idempotency key, claim a pending receipt by CAS, execute once, and store a
 * completed/failed receipt; a lost reply remains pending and is resolved only by a
 * read-only reconcile. Audit events never include arguments, output or secrets.
 */
export function createWriteGuardrail(options: WriteGuardrailOptions): WriteGuardrail {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid guardrail options')
  const allowed = new Set([
    'tools', 'tenant', 'receiptStore', 'audit', 'maxOutputBytes', 'maxArgsBytes', 'maxApprovals', 'maxAuditEvents',
  ])
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', 'Invalid guardrail options')
  }
  if (!Array.isArray(options.tools)) fail('INVALID_INPUT', 'Invalid guardrail tools')
  const seen = new Set<string>()
  const toolList = options.tools.map((tool) => validateTool(tool, seen))
  const toolIndex = new Map(toolList.map((tool) => [tool.name, tool]))
  const tenant =
    options.tenant === undefined
      ? undefined
      : (() => {
          if (typeof options.tenant !== 'string' || !options.tenant.trim() || options.tenant.length > 256 || /[\u0000-\u001f\u007f]/.test(options.tenant))
            fail('INVALID_INPUT', 'Invalid guardrail tenant')
          return options.tenant
        })()
  if (options.audit !== undefined && typeof options.audit !== 'function')
    fail('INVALID_INPUT', 'Invalid audit sink')
  const receiptStore = options.receiptStore ?? createMemoryReceiptStore()
  if (!isPlainObject(receiptStore) || typeof receiptStore.read !== 'function' || typeof receiptStore.compareAndSwap !== 'function')
    fail('INVALID_INPUT', 'Invalid receipt store')
  const limits = normalizeLimits(options)
  const auditEvents: AuditEvent[] = []
  const requests = new Map<string, ApprovalRequest>()
  const requestByKey = new Map<string, ApprovalRequest>()

  function isReadOnly(tool: AnyTool): boolean {
    return tool.readOnly === true && tool.destructive !== true
  }

  function recordAudit(event: AuditInput): void {
    if (!isPlainObject(event) || !['invoke', 'deny', 'approval', 'execute', 'receipt', 'reconcile'].includes(event.type)) {
      fail('INVALID_INPUT', 'Invalid audit event')
    }
    const clean: AuditEvent = {
      type: event.type,
      at: new Date().toISOString(),
      ...(typeof event.tenant === 'string' && { tenant: event.tenant }),
      ...(typeof event.user === 'string' && { user: event.user }),
      ...(typeof event.tool === 'string' && { tool: event.tool }),
      ...(typeof event.requestId === 'string' && { requestId: event.requestId }),
      ...(typeof event.key === 'string' && { key: event.key }),
      ...(typeof event.decision === 'string' && { decision: event.decision }),
      ...(typeof event.status === 'string' && { status: event.status }),
      ...(typeof event.code === 'string' && { code: event.code }),
      ...(typeof event.readOnly === 'boolean' && { readOnly: event.readOnly }),
      ...(typeof event.replayed === 'boolean' && { replayed: event.replayed }),
    }
    auditEvents.push(clean)
    if (auditEvents.length > limits.maxAuditEvents) auditEvents.shift()
    if (options.audit) {
      try {
        void Promise.resolve(options.audit({ ...clean })).catch(() => {})
      } catch {
        /* audit is best-effort and never fails an operation */
      }
    }
  }

  function deny(principal: GuardrailPrincipal | undefined, tool: string | undefined, code: GuardrailErrorCode, readOnly?: boolean): void {
    recordAudit({
      type: 'deny',
      ...(principal && { tenant: principal.tenant, user: principal.user }),
      ...(typeof tool === 'string' && { tool }),
      code,
      ...(readOnly !== undefined && { readOnly }),
    })
  }

  function checkTenant(principal: GuardrailPrincipal, tool: string | undefined): void {
    if (tenant !== undefined && principal.tenant !== tenant) {
      deny(principal, tool, 'DENIED')
      throw new GuardrailError('DENIED')
    }
  }

  async function authorizeTool(tool: AnyTool, principal: GuardrailPrincipal, input: Record<string, unknown>, readOnly: boolean): Promise<void> {
    let allowed = false
    try {
      allowed = (await tool.authorize(principal, cloneJson(input, 'INVALID_INPUT', 'Invalid tool arguments'))) === true
    } catch {
      allowed = false
    }
    if (!allowed) {
      deny(principal, tool.name, 'DENIED', readOnly)
      throw new GuardrailError('DENIED')
    }
  }

  async function resolveBusinessKey(tool: AnyTool, principal: GuardrailPrincipal, input: Record<string, unknown>): Promise<string> {
    let key: unknown
    try {
      key = await tool.approval!.idempotencyKey(cloneJson(input, 'INVALID_INPUT', 'Invalid tool arguments'), principal)
    } catch {
      key = undefined
    }
    try {
      return validateIdempotencyKey(key)
    } catch {
      deny(principal, tool.name, 'INVALID_INPUT', false)
      throw new GuardrailError('INVALID_INPUT', 'Missing or invalid business idempotency key')
    }
  }

  async function buildSummary(tool: AnyTool, principal: GuardrailPrincipal, input: Record<string, unknown>): Promise<string> {
    if (tool.approval?.summary) {
      let summary: unknown
      try {
        summary = await tool.approval.summary(cloneJson(input, 'INVALID_INPUT', 'Invalid tool arguments'), principal)
      } catch {
        summary = undefined
      }
      if (typeof summary === 'string' && summary.trim()) return summary.trim().slice(0, MAX_SUMMARY_CHARS)
    }
    return defaultSummary(tool.name, input)
  }

  function approvalView(request: ApprovalRequest): ApprovalView {
    return {
      requestId: request.id,
      tool: request.tool,
      tenant: request.tenant,
      owner: { ...request.owner },
      summary: request.summary,
      status: request.status,
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
    }
  }

  async function executeApproved(
    principal: GuardrailPrincipal,
    request: ApprovalRequest,
    tool: AnyTool,
    sendOptions: { signal?: AbortSignal },
  ): Promise<GuardrailDecisionResult> {
    const signal = sendOptions.signal
    if (signal?.aborted) throw new GuardrailError('ABORTED')
    const existing = await receiptStore.read(request.receiptKey)
    if (existing?.argsHash !== undefined && request.argsHash !== undefined && existing.argsHash !== request.argsHash) {
      deny(principal, request.tool, 'INVALID_INPUT', false)
      throw new GuardrailError('INVALID_INPUT', 'Idempotency key reuse with different arguments')
    }
    if (existing) {
      if (existing.status === 'completed') {
        request.status = 'executed'
        recordAudit({
          type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, key: request.receiptKey, status: 'completed', replayed: true,
        })
        return {
          status: 'completed', requestId: request.id, tool: request.tool,
          output: existing.output, receipt: existing, idempotent: true,
        }
      }
      if (existing.status === 'failed') {
        request.status = 'failed'
        recordAudit({
          type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, key: request.receiptKey, status: 'failed', replayed: true,
        })
        return { status: 'failed', requestId: request.id, tool: request.tool, receipt: existing, idempotent: true }
      }
      request.executionStarted = true
      request.status = 'unknown'
      return {
        status: 'pending', requestId: request.id, tool: request.tool,
        receipt: existing, needsReconcile: true,
      }
    }
    if (request.executionStarted) {
      request.status = 'unknown'
      return { status: 'pending', requestId: request.id, tool: request.tool, needsReconcile: true }
    }
    const now = new Date().toISOString()
    const claimed = await receiptStore.compareAndSwap(
      request.receiptKey,
      null,
      {
        key: request.receiptKey,
        tool: request.tool,
        tenant: request.tenant,
        user: request.owner.user,
        status: 'pending',
        output: null,
        createdAt: now,
        updatedAt: now,
        revision: 0,
        ...(request.argsHash !== undefined && { argsHash: request.argsHash }),
        requestId: request.id,
      },
    )
    if (claimed === false) {
      const raced = await receiptStore.read(request.receiptKey)
      if (raced?.status === 'completed') {
        request.status = 'executed'
        return {
          status: 'completed', requestId: request.id, tool: request.tool,
          output: raced.output, receipt: raced, idempotent: true,
        }
      }
      if (raced?.status === 'failed') {
        request.status = 'failed'
        return { status: 'failed', requestId: request.id, tool: request.tool, receipt: raced, idempotent: true }
      }
      request.executionStarted = true
      request.status = 'unknown'
      return {
        status: 'pending', requestId: request.id, tool: request.tool,
        ...(raced && { receipt: raced }), needsReconcile: true,
      }
    }
    request.executionStarted = true
    request.updatedAt = new Date().toISOString()
    recordAudit({
      type: 'execute', tenant: principal.tenant, user: principal.user, tool: request.tool,
      requestId: request.id, key: request.receiptKey, readOnly: false,
    })
    let output: unknown
    let failure: unknown
    let threw = false
    try {
      output = await tool.execute(cloneJson(request.inputSnapshot, 'INVALID_OUTPUT', 'Invalid approved snapshot'), {
        principal,
        idempotencyKey: request.businessKey,
        receiptKey: request.receiptKey,
        requestId: request.id,
        signal,
      })
    } catch (error) {
      threw = true
      failure = error
    }
    if (threw || output === undefined) {
      const code: GuardrailErrorCode =
        failure instanceof GuardrailError ? (failure.code as GuardrailErrorCode) : 'TOOL_FAILED'
      if (failure instanceof GuardrailError && failure.knownFailure === true) {
        const next = await receiptStore.compareAndSwap(
          request.receiptKey,
          claimed,
          { ...claimed, status: 'failed', output: null, updatedAt: new Date().toISOString() },
        )
        const stored = next === false ? await receiptStore.read(request.receiptKey) : next
        request.status = 'failed'
        recordAudit({
          type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, key: request.receiptKey, status: 'failed', code,
        })
        return {
          status: 'failed', requestId: request.id, tool: request.tool, error: code,
          ...(stored && { receipt: stored }),
        }
      }
      request.status = 'unknown'
      recordAudit({
        type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
        requestId: request.id, key: request.receiptKey, status: 'pending', code,
      })
      if (signal?.aborted) throw new GuardrailError('ABORTED')
      if (code === 'INVALID_OUTPUT') throw new GuardrailError('INVALID_OUTPUT', 'Output is invalid or exceeds limit')
      return {
        status: 'unknown', requestId: request.id, tool: request.tool, error: code,
        receipt: claimed, needsReconcile: true,
      }
    }
    try {
      measureOutput(output, limits.maxOutputBytes)
    } catch (error) {
      const code = error instanceof GuardrailError ? (error.code as GuardrailErrorCode) : 'INVALID_OUTPUT'
      request.status = 'unknown'
      recordAudit({
        type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
        requestId: request.id, key: request.receiptKey, status: 'pending', code,
      })
      throw new GuardrailError('INVALID_OUTPUT', 'Output is invalid or exceeds limit')
    }
    const next = await receiptStore.compareAndSwap(
      request.receiptKey,
      claimed,
      { ...claimed, status: 'completed', output, updatedAt: new Date().toISOString() },
    )
    const stored = next === false ? await receiptStore.read(request.receiptKey) : next
    if (!stored || stored.status !== 'completed') {
      request.status = 'unknown'
      return { status: 'pending', requestId: request.id, tool: request.tool, needsReconcile: true }
    }
    request.status = 'executed'
    request.updatedAt = new Date().toISOString()
    recordAudit({
      type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
      requestId: request.id, key: request.receiptKey, status: 'completed',
    })
    return { status: 'completed', requestId: request.id, tool: request.tool, output: stored.output, receipt: stored }
  }

  return {
    get toolNames() {
      return toolList.map((tool) => tool.name)
    },
    describeTools() {
      return toolList.map((tool) => ({
        name: tool.name,
        readOnly: isReadOnly(tool),
        destructive: tool.destructive === true,
        ...(tool.description !== undefined && { description: tool.description.slice(0, MAX_TOOL_DESCRIPTION) }),
      }))
    },
    async call(principalInput, toolName, input, callOptions) {
      const principal = identity(principalInput)
      const sendOptions = normalizeOptions(callOptions)
      if (sendOptions.signal?.aborted) throw new GuardrailError('ABORTED')
      const tool = typeof toolName === 'string' ? toolIndex.get(toolName) : undefined
      checkTenant(principal, typeof toolName === 'string' ? toolName : undefined)
      if (!tool) {
        deny(principal, typeof toolName === 'string' ? toolName : undefined, 'NOT_FOUND')
        throw new GuardrailError('NOT_FOUND')
      }
      let snapshot: Record<string, unknown>
      try {
        snapshot = normalizeArgs(input, limits.maxArgsBytes)
      } catch (error) {
        deny(principal, tool.name, 'INVALID_INPUT', isReadOnly(tool))
        throw error
      }
      const readOnly = isReadOnly(tool)
      await authorizeTool(tool, principal, snapshot, readOnly)
      if (readOnly) {
        recordAudit({ type: 'invoke', tenant: principal.tenant, user: principal.user, tool: tool.name, readOnly: true })
        let output: unknown
        try {
          output = await tool.execute(cloneJson(snapshot), { principal, idempotencyKey: '', receiptKey: '', requestId: '', signal: sendOptions.signal })
          measureOutput(output, limits.maxOutputBytes)
        } catch (error) {
          const code: GuardrailErrorCode = error instanceof GuardrailError ? (error.code as GuardrailErrorCode) : 'TOOL_FAILED'
          recordAudit({
            type: 'receipt', tenant: principal.tenant, user: principal.user, tool: tool.name,
            status: 'failed', code, readOnly: true,
          })
          if (error instanceof GuardrailError) throw error
          throw new GuardrailError('TOOL_FAILED')
        }
        recordAudit({
          type: 'receipt', tenant: principal.tenant, user: principal.user, tool: tool.name,
          status: 'completed', readOnly: true,
        })
        return { status: 'completed', tool: tool.name, readOnly: true, output }
      }
      const businessKey = await resolveBusinessKey(tool, principal, snapshot)
      const receiptKey = receiptKeyFor(principal.tenant, tool.name, businessKey)
      const argsHash = fingerprintSnapshot(snapshot)
      const existing = await receiptStore.read(receiptKey)
      // Legacy receipts written before argument binding have no argsHash; they keep
      // idempotent replay compatibility. New receipts reject a different snapshot.
      if (existing?.argsHash !== undefined && existing.argsHash !== argsHash) {
        deny(principal, tool.name, 'INVALID_INPUT', false)
        throw new GuardrailError('INVALID_INPUT', 'Idempotency key reuse with different arguments')
      }
      if (existing) {
        if (existing.status === 'completed') {
          recordAudit({
            type: 'receipt', tenant: principal.tenant, user: principal.user, tool: tool.name,
            key: receiptKey, status: 'completed', replayed: true,
          })
          return { status: 'completed', tool: tool.name, output: existing.output, receipt: existing, idempotent: true }
        }
        if (existing.status === 'failed') {
          recordAudit({
            type: 'receipt', tenant: principal.tenant, user: principal.user, tool: tool.name,
            key: receiptKey, status: 'failed', replayed: true,
          })
          return { status: 'failed', tool: tool.name, receipt: existing, idempotent: true }
        }
        return { status: 'pending', tool: tool.name, receipt: existing, needsReconcile: true }
      }
      const existingRequest = requestByKey.get(receiptKey)
      if (existingRequest?.argsHash !== undefined && existingRequest.argsHash !== argsHash) {
        deny(principal, tool.name, 'INVALID_INPUT', false)
        throw new GuardrailError('INVALID_INPUT', 'Idempotency key reuse with different arguments')
      }
      if (existingRequest) {
        if (existingRequest.status === 'rejected')
          return { status: 'rejected', tool: tool.name, requestId: existingRequest.id }
        if (existingRequest.status === 'pending') {
          recordAudit({ type: 'invoke', tenant: principal.tenant, user: principal.user, tool: tool.name, readOnly: false })
          return {
            status: 'pending_approval', tool: tool.name, requestId: existingRequest.id,
            approval: approvalView(existingRequest), reused: true,
          }
        }
        return { status: 'pending', tool: tool.name, requestId: existingRequest.id, needsReconcile: true }
      }
      // Evaluate the approval predicate once on the validated snapshot. Errors or
      // non-boolean answers fail closed; false is an explicit host decision to
      // execute directly (still with a business key, receipt CAS and audit).
      let required = true
      if (typeof tool.approval!.required === 'function') {
        try {
          const decision = await tool.approval!.required(cloneJson(snapshot), principal)
          if (typeof decision !== 'boolean') throw new Error('non-boolean')
          required = decision
        } catch {
          deny(principal, tool.name, 'INVALID_INPUT', false)
          throw new GuardrailError('INVALID_INPUT', 'Invalid approval predicate')
        }
      }
      if (requests.size >= limits.maxApprovals) throw new GuardrailError('TENANT_BUSY', 'Approval store is full')
      const summary = await buildSummary(tool, principal, snapshot)
      const now = new Date().toISOString()
      if (!required) {
        const direct: ApprovalRequest = {
          id: randomUUID(),
          tool: tool.name,
          tenant: principal.tenant,
          owner: { ...principal },
          inputSnapshot: snapshot,
          argsHash,
          businessKey,
          summary,
          receiptKey,
          status: 'approved',
          executionStarted: false,
          createdAt: now,
          updatedAt: now,
          decision: { by: { ...principal }, decision: 'approve', at: now },
        }
        requests.set(direct.id, direct)
        requestByKey.set(receiptKey, direct)
        recordAudit({ type: 'invoke', tenant: principal.tenant, user: principal.user, tool: tool.name, readOnly: false })
        const executed = await executeApproved(principal, direct, tool, sendOptions)
        if (executed.status === 'completed') return { ...executed, requestId: direct.id }
        if (executed.status === 'failed') return { ...executed, requestId: direct.id }
        if (executed.status === 'unknown')
          return { status: 'pending', tool: tool.name, requestId: direct.id, receipt: executed.receipt, needsReconcile: true }
        if (executed.status === 'pending')
          return {
            status: 'pending', tool: tool.name, requestId: direct.id,
            ...(executed.receipt && { receipt: executed.receipt }), needsReconcile: true,
          }
        return { status: 'pending', tool: tool.name, requestId: direct.id, needsReconcile: true }
      }
      const request: ApprovalRequest = {
        id: randomUUID(),
        tool: tool.name,
        tenant: principal.tenant,
        owner: { ...principal },
        inputSnapshot: snapshot,
        argsHash,
        businessKey,
        summary,
        receiptKey,
        status: 'pending',
        executionStarted: false,
        createdAt: now,
        updatedAt: now,
      }
      requests.set(request.id, request)
      requestByKey.set(receiptKey, request)
      recordAudit({ type: 'invoke', tenant: principal.tenant, user: principal.user, tool: tool.name, readOnly: false })
      recordAudit({
        type: 'approval', tenant: principal.tenant, user: principal.user, tool: tool.name,
        requestId: request.id, decision: 'requested', status: 'pending',
      })
      return { status: 'pending_approval', tool: tool.name, requestId: request.id, approval: approvalView(request) }
    },
    async decide(principalInput, requestId, decision, callOptions) {
      const principal = identity(principalInput)
      const sendOptions = normalizeOptions(callOptions)
      if (sendOptions.signal?.aborted) throw new GuardrailError('ABORTED')
      if (decision !== 'approve' && decision !== 'reject') fail('INVALID_INPUT', 'Invalid approval decision')
      const request = typeof requestId === 'string' ? requests.get(requestId) : undefined
      checkTenant(principal, request?.tool)
      if (!request) {
        deny(principal, undefined, 'NOT_FOUND')
        throw new GuardrailError('NOT_FOUND')
      }
      const tool = toolIndex.get(request.tool)!
      if (principal.tenant !== request.tenant || principal.user === request.owner.user) {
        deny(principal, request.tool, 'DENIED', false)
        throw new GuardrailError('DENIED')
      }
      if (tool.approval?.reviewer) {
        let allowed = false
        try {
          allowed = (await tool.approval.reviewer(principal, approvalView(request))) === true
        } catch {
          allowed = false
        }
        if (!allowed) {
          deny(principal, request.tool, 'DENIED', false)
          throw new GuardrailError('DENIED')
        }
      }
      if (request.status === 'rejected') {
        if (decision === 'reject') return { status: 'rejected', requestId: request.id, tool: request.tool }
        deny(principal, request.tool, 'DENIED', false)
        throw new GuardrailError('DENIED')
      }
      if (decision === 'reject') {
        if (request.status !== 'pending') {
          deny(principal, request.tool, 'DENIED', false)
          throw new GuardrailError('DENIED')
        }
        request.status = 'rejected'
        request.decision = { by: { ...principal }, decision: 'reject', at: new Date().toISOString() }
        request.updatedAt = new Date().toISOString()
        recordAudit({
          type: 'approval', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, decision: 'rejected', status: 'rejected',
        })
        return { status: 'rejected', requestId: request.id, tool: request.tool }
      }
      if (request.status === 'pending') {
        request.status = 'approved'
        request.decision = { by: { ...principal }, decision: 'approve', at: new Date().toISOString() }
        request.updatedAt = new Date().toISOString()
        recordAudit({
          type: 'approval', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, decision: 'approved', status: 'approved',
        })
      }
      return executeApproved(principal, request, tool, sendOptions)
    },
    async reconcile(principalInput, requestId, callOptions) {
      const principal = identity(principalInput)
      const sendOptions = normalizeOptions(callOptions)
      if (sendOptions.signal?.aborted) throw new GuardrailError('ABORTED')
      const request = typeof requestId === 'string' ? requests.get(requestId) : undefined
      checkTenant(principal, request?.tool)
      if (!request) {
        deny(principal, undefined, 'NOT_FOUND')
        throw new GuardrailError('NOT_FOUND')
      }
      const tool = toolIndex.get(request.tool)!
      if (principal.tenant !== request.tenant) {
        deny(principal, request.tool, 'DENIED', false)
        throw new GuardrailError('DENIED')
      }
      await authorizeTool(tool, principal, request.inputSnapshot, false)
      const existing = await receiptStore.read(request.receiptKey)
      if (existing?.status === 'completed') {
        recordAudit({
          type: 'reconcile', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, key: request.receiptKey, status: 'completed', replayed: true,
        })
        return { status: 'completed', requestId: request.id, tool: request.tool, output: existing.output, receipt: existing }
      }
      if (existing?.status === 'failed') {
        recordAudit({
          type: 'reconcile', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, key: request.receiptKey, status: 'failed', replayed: true,
        })
        return { status: 'failed', requestId: request.id, tool: request.tool, receipt: existing }
      }
      let resolved: ReconcileResult<unknown> = null
      if (tool.reconcile) {
        try {
          resolved = await tool.reconcile({
            principal,
            requestId: request.id,
            tool: request.tool,
            input: cloneJson(request.inputSnapshot, 'INVALID_OUTPUT', 'Invalid reconcile arguments'),
            key: request.receiptKey,
            idempotencyKey: request.businessKey,
          })
        } catch {
          resolved = null
        }
      }
      if (resolved === null || resolved === undefined) {
        recordAudit({
          type: 'reconcile', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, key: request.receiptKey, status: 'pending',
        })
        return {
          status: 'pending', requestId: request.id, tool: request.tool,
          ...(existing && { receipt: existing }), needsReconcile: true,
        }
      }
      if (!isPlainObject(resolved) || (resolved.status !== 'completed' && resolved.status !== 'failed'))
        fail('INVALID_OUTPUT', 'Invalid reconcile result')
      const final = resolved as { status: 'completed' | 'failed'; output?: unknown }
      let output: unknown = null
      if (final.status === 'completed') {
        if (final.output === undefined) fail('INVALID_OUTPUT', 'Invalid reconcile result')
        measureOutput(final.output, limits.maxOutputBytes)
        output = final.output
      }
      const expected = existing ?? null
      const next = await receiptStore.compareAndSwap(request.receiptKey, expected, {
        key: request.receiptKey,
        tool: request.tool,
        tenant: request.tenant,
        user: request.owner.user,
        status: final.status,
        output,
        createdAt: expected?.createdAt ?? request.createdAt,
        updatedAt: new Date().toISOString(),
        revision: 0,
        ...((expected?.argsHash ?? request.argsHash) !== undefined && { argsHash: expected?.argsHash ?? request.argsHash }),
        requestId: existing?.requestId ?? request.id,
      })
      if (next === false) {
        const raced = await receiptStore.read(request.receiptKey)
        if (raced) {
          request.status = raced.status === 'completed' ? 'executed' : raced.status === 'failed' ? 'failed' : 'unknown'
          recordAudit({
            type: 'reconcile', tenant: principal.tenant, user: principal.user, tool: request.tool,
            requestId: request.id, key: request.receiptKey, status: raced.status,
          })
          if (raced.status === 'completed')
            return { status: 'completed', requestId: request.id, tool: request.tool, output: raced.output, receipt: raced }
          if (raced.status === 'failed')
            return { status: 'failed', requestId: request.id, tool: request.tool, receipt: raced }
          return {
            status: 'pending', requestId: request.id, tool: request.tool,
            receipt: raced, needsReconcile: true,
          }
        }
        fail('INVALID_OUTPUT', 'Receipt store compare-and-swap failed')
      }
      request.status = next.status === 'completed' ? 'executed' : next.status === 'failed' ? 'failed' : 'unknown'
      request.updatedAt = new Date().toISOString()
      recordAudit({
        type: 'reconcile', tenant: principal.tenant, user: principal.user, tool: request.tool,
        requestId: request.id, key: request.receiptKey, status: next.status,
      })
      recordAudit({
        type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
        requestId: request.id, key: request.receiptKey, status: next.status,
      })
      if (next.status === 'completed')
        return { status: 'completed', requestId: request.id, tool: request.tool, output: next.output, receipt: next }
      if (next.status === 'failed')
        return { status: 'failed', requestId: request.id, tool: request.tool, receipt: next }
      return { status: 'pending', requestId: request.id, tool: request.tool, receipt: next, needsReconcile: true }
    },
    async resume(principalInput, requestId, callOptions) {
      const principal = identity(principalInput)
      const sendOptions = normalizeOptions(callOptions)
      if (sendOptions.signal?.aborted) throw new GuardrailError('ABORTED')
      const request = typeof requestId === 'string' ? requests.get(requestId) : undefined
      checkTenant(principal, request?.tool)
      if (!request) throw new GuardrailError('NOT_FOUND')
      const tool = toolIndex.get(request.tool)!
      if (principal.tenant !== request.tenant || principal.user === request.owner.user) {
        deny(principal, request.tool, 'DENIED', false)
        throw new GuardrailError('DENIED')
      }
      await authorizeTool(tool, principal, request.inputSnapshot, false)
      if (request.status === 'pending')
        return { status: 'pending_approval', requestId: request.id, tool: request.tool, approval: approvalView(request) }
      if (request.status === 'rejected') return { status: 'rejected', requestId: request.id, tool: request.tool }
      return executeApproved(principal, request, tool, sendOptions)
    },
    auditEvents() {
      return auditEvents.map((event) => ({ ...event }))
    },
    approvals() {
      return [...requests.values()].map(approvalView)
    },
  }
}
