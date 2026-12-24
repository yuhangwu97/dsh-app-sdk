/**
 * Structural Dify HTTP guardrail client.
 *
 * Dify's public API is workflow/app-oriented; this adapter targets a small JSON
 * tool-gateway shape over HTTP (`GET {toolsPath}` returns `{ tools: [...] }`,
 * `POST {callPath}` accepts `{ tool, input }` and returns `{ output }` or
 * `{ isError: true }`). A host can put a workflow wrapper behind that shape.
 * It uses `fetch` (injectable) and is tested only against a fake fetch: no Dify
 * server, no network, and no claim of compatibility with a specific Dify version.
 */
import { classifyToolFlags, validateToolPolicy, type ToolPolicy } from '../classification.js'
import { GuardrailError } from '../errors.js'
import {
  byteLength,
  cloneJson,
  DEFAULT_TIMEOUT_MS,
  defaultIdempotencyKey,
  fail,
  isPlainObject,
  MAX_OUTPUT_BYTES_LIMIT,
  MAX_TIMEOUT_MS,
  MAX_TOOL_DESCRIPTION,
  MAX_TOOL_NAME,
  MAX_TOOLS,
  normalizeLimits,
  type MaybePromise,
} from '../internal.js'
import {
  createWriteGuardrail,
  type ApprovalView,
  type AuditEvent,
  type AuditSink,
  type GuardrailApprovalPolicy,
  type GuardrailCallOptions,
  type GuardrailCallResult,
  type GuardrailDecision,
  type GuardrailDecisionResult,
  type GuardrailPrincipal,
  type GuardrailReconcileResult,
  type GuardrailResumeResult,
  type GuardrailTool,
  type ReconcileResult,
  type ReceiptStore,
} from '../kernel.js'

export interface DifyReconcileRequest {
  requestId: string
  tool: string
  args: Record<string, unknown>
  key: string
  idempotencyKey: string
}

export interface DifyToolDescriptor {
  name: string
  description?: string
  readOnly?: boolean
  destructive?: boolean
  inputSchema?: unknown
}

export interface DifyClassifiedTool {
  name: string
  description: string
  inputSchema?: unknown
  classification: 'read' | 'write'
  reason: string
}

export interface DifyGuardrailOptions {
  /** Base URL of the JSON tool gateway (http/https, no credentials or hash). */
  baseURL: string
  /** Optional bearer token; sent only in the Authorization header and never audited. */
  apiKey?: string
  /** Injectable fetch for offline tests; defaults to global fetch. */
  fetch?: typeof fetch
  toolsPath?: string
  callPath?: string
  timeoutMs?: number
  tenant?: string
  authorize: (principal: GuardrailPrincipal, tool: string, args: Record<string, unknown>) => MaybePromise<boolean>
  reviewer?: (principal: GuardrailPrincipal, request: ApprovalView) => MaybePromise<boolean>
  summarize?: (tool: string, args: Record<string, unknown>, principal: GuardrailPrincipal) => MaybePromise<string>
  idempotencyKey?: (tool: string, args: Record<string, unknown>, principal: GuardrailPrincipal) => MaybePromise<string>
  reconcile?: (principal: GuardrailPrincipal, request: DifyReconcileRequest) => MaybePromise<ReconcileResult<unknown>>
  readTools?: readonly string[]
  writeTools?: readonly string[]
  receiptStore?: ReceiptStore
  audit?: AuditSink
  maxOutputBytes?: number
  maxArgsBytes?: number
}

export interface DifyGuardrailClient {
  listTools(): Promise<DifyClassifiedTool[]>
  call(principal: GuardrailPrincipal, tool: string, input: unknown, options?: GuardrailCallOptions): Promise<GuardrailCallResult>
  decide(
    principal: GuardrailPrincipal,
    requestId: string,
    decision: GuardrailDecision,
    options?: GuardrailCallOptions,
  ): Promise<GuardrailDecisionResult>
  reconcile(principal: GuardrailPrincipal, requestId: string, options?: GuardrailCallOptions): Promise<GuardrailReconcileResult>
  resume(principal: GuardrailPrincipal, requestId: string, options?: GuardrailCallOptions): Promise<GuardrailResumeResult>
  auditEvents(): AuditEvent[]
  approvals(): ApprovalView[]
  close(): Promise<void>
}

function joinUrl(baseURL: string, path: string): string {
  return baseURL.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '')
}

function validatePath(value: unknown, fallback: string, field: string): string {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f\s]/.test(value))
    fail('INVALID_INPUT', 'Invalid ' + field)
  return value
}

function validateBaseURL(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value))
    fail('INVALID_INPUT', 'Invalid Dify baseURL')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    fail('INVALID_INPUT', 'Invalid Dify baseURL')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.hash)
    fail('INVALID_INPUT', 'Invalid Dify baseURL')
  return url.href.replace(/\/+$/, '')
}

export async function createDifyGuardrail(options: DifyGuardrailOptions): Promise<DifyGuardrailClient> {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid Dify guardrail options')
  const allowed = new Set([
    'baseURL', 'apiKey', 'fetch', 'toolsPath', 'callPath', 'timeoutMs', 'tenant', 'authorize', 'reviewer',
    'summarize', 'idempotencyKey', 'reconcile', 'readTools', 'writeTools', 'receiptStore', 'audit',
    'maxOutputBytes', 'maxArgsBytes',
  ])
  for (const key of Object.keys(options)) if (!allowed.has(key)) fail('INVALID_INPUT', 'Invalid Dify guardrail options')
  if (typeof options.authorize !== 'function') fail('INVALID_INPUT', 'An authorize callback is required')
  for (const field of ['reviewer', 'summarize', 'idempotencyKey', 'reconcile', 'audit'] as const) {
    if (options[field] !== undefined && typeof options[field] !== 'function')
      fail('INVALID_INPUT', 'Invalid Dify guardrail ' + field)
  }
  if (options.fetch !== undefined && typeof options.fetch !== 'function') fail('INVALID_INPUT', 'Invalid fetch')
  const fetchImpl = options.fetch ?? fetch
  const baseURL = validateBaseURL(options.baseURL)
  if (options.apiKey !== undefined) {
    if (typeof options.apiKey !== 'string' || !options.apiKey.trim() || options.apiKey.length > 4096 || /[\u0000-\u001f\u007f]/.test(options.apiKey))
      fail('INVALID_INPUT', 'Invalid Dify apiKey')
  }
  const toolsPath = validatePath(options.toolsPath, '/tools', 'toolsPath')
  const callPath = validatePath(options.callPath, '/tools/call', 'callPath')
  if (options.tenant !== undefined && (typeof options.tenant !== 'string' || !options.tenant.trim() || options.tenant.length > 256 || /[\u0000-\u001f\u007f]/.test(options.tenant)))
    fail('INVALID_INPUT', 'Invalid guardrail tenant')
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > MAX_TIMEOUT_MS) fail('INVALID_INPUT', 'Invalid Dify timeout')
  const policy = validateToolPolicy({ readTools: options.readTools, writeTools: options.writeTools })
  const limits = normalizeLimits({ maxOutputBytes: options.maxOutputBytes, maxArgsBytes: options.maxArgsBytes })
  if (limits.maxOutputBytes > MAX_OUTPUT_BYTES_LIMIT) fail('INVALID_INPUT', 'Invalid output limit')
  if (
    options.receiptStore !== undefined &&
    (!isPlainObject(options.receiptStore) ||
      typeof options.receiptStore.read !== 'function' ||
      typeof options.receiptStore.compareAndSwap !== 'function')
  )
    fail('INVALID_INPUT', 'Invalid receipt store')

  function headers(): Record<string, string> {
    return {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(options.apiKey !== undefined && { authorization: 'Bearer ' + options.apiKey }),
    }
  }

  async function request(path: string, init: { method: string; body?: unknown; signal?: AbortSignal }): Promise<Response> {
    if (init.signal?.aborted) throw new GuardrailError('ABORTED')
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), timeoutMs)
    const combined = init.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal
    try {
      return await fetchImpl(joinUrl(baseURL, path), {
        method: init.method,
        headers: headers(),
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
        signal: combined,
      })
    } catch {
      if (init.signal?.aborted || deadline.signal.aborted) throw new GuardrailError('ABORTED')
      throw new GuardrailError('TOOL_FAILED')
    } finally {
      clearTimeout(timer)
    }
  }

  // 1) Discover tools.
  let rawTools: unknown
  try {
    const response = await request(toolsPath, { method: 'GET' })
    if (!response.ok) throw new GuardrailError('NOT_CONFIGURED', 'Dify tool list unavailable')
    rawTools = await response.json()
  } catch (error) {
    if (error instanceof GuardrailError) throw error
    throw new GuardrailError('NOT_CONFIGURED', 'Dify tool list unavailable')
  }
  const rows = isPlainObject(rawTools) ? rawTools.tools : rawTools
  if (!Array.isArray(rows) || rows.length > MAX_TOOLS) throw new GuardrailError('INVALID_OUTPUT', 'Dify tool list')
  const toolList: DifyToolDescriptor[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (!isPlainObject(row) || typeof row.name !== 'string' || !row.name.trim() || row.name.length > MAX_TOOL_NAME || seen.has(row.name))
      throw new GuardrailError('INVALID_OUTPUT', 'Dify tool list')
    seen.add(row.name)
    if (row.description !== undefined && typeof row.description !== 'string')
      throw new GuardrailError('INVALID_OUTPUT', 'Dify tool list')
    if (row.readOnly !== undefined && typeof row.readOnly !== 'boolean')
      throw new GuardrailError('INVALID_OUTPUT', 'Dify tool list')
    if (row.destructive !== undefined && typeof row.destructive !== 'boolean')
      throw new GuardrailError('INVALID_OUTPUT', 'Dify tool list')
    toolList.push({
      name: row.name,
      description: typeof row.description === 'string' ? row.description.trim().slice(0, MAX_TOOL_DESCRIPTION) : '',
      ...(row.readOnly !== undefined && { readOnly: row.readOnly }),
      ...(row.destructive !== undefined && { destructive: row.destructive }),
      ...(row.inputSchema !== undefined && { inputSchema: cloneJson(row.inputSchema, 'INVALID_OUTPUT', 'Dify inputSchema') }),
    })
  }
  const classified = toolList.map((tool) => {
    const result = classifyToolFlags(
      { name: tool.name, readOnlyHint: tool.readOnly, destructiveHint: tool.destructive },
      policy as ToolPolicy,
    )
    return {
      name: tool.name,
      description: tool.description ?? '',
      ...(tool.inputSchema !== undefined && { inputSchema: tool.inputSchema }),
      classification: result.classification,
      reason: result.reason,
    }
  })

  async function callDify(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ failed: boolean; output: unknown }> {
    let response: Response
    try {
      response = await request(callPath, { method: 'POST', body: { tool, input: args }, signal })
    } catch (error) {
      if (error instanceof GuardrailError) throw error
      throw new GuardrailError('TOOL_FAILED')
    }
    if (!response.ok) throw new GuardrailError('TOOL_FAILED')
    let text: string
    try {
      text = await response.text()
    } catch {
      throw new GuardrailError('TOOL_FAILED')
    }
    if (byteLength(text) > limits.maxOutputBytes) throw new GuardrailError('INVALID_OUTPUT', 'Dify output exceeds limit')
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    if (isPlainObject(parsed)) {
      if (parsed.isError === true) return { failed: true, output: null }
      if (parsed.isError !== undefined && parsed.isError !== false) throw new GuardrailError('INVALID_OUTPUT', 'Dify result')
      if (Object.hasOwn(parsed, 'output')) return { failed: false, output: parsed.output }
      return { failed: false, output: parsed }
    }
    if (parsed !== undefined) return { failed: false, output: parsed }
    return { failed: false, output: text }
  }

  const kernelTools: GuardrailTool[] = toolList.map((tool, index) => {
    const readOnly = classified[index].classification === 'read'
    const execute: GuardrailTool['execute'] = async (input, context) => {
      const result = await callDify(tool.name, input as Record<string, unknown>, context.signal)
      if (result.failed) throw new GuardrailError('TOOL_FAILED', undefined, readOnly ? {} : { knownFailure: true })
      return result.output
    }
    const base: GuardrailTool = {
      name: tool.name,
      description: tool.description ?? '',
      readOnly,
      destructive: tool.destructive === true,
      authorize: (principal, input) => options.authorize(principal, tool.name, input as Record<string, unknown>),
      execute,
    }
    if (readOnly) return base
    const approval: GuardrailApprovalPolicy = {
      idempotencyKey: options.idempotencyKey
        ? (input, principal) => options.idempotencyKey!(tool.name, input as Record<string, unknown>, principal)
        : (input) => defaultIdempotencyKey(tool.name, input as Record<string, unknown>, undefined) as unknown as string,
      ...(options.reviewer && { reviewer: (principal, view) => options.reviewer!(principal, view) }),
      ...(options.summarize && {
        summary: (input, principal) => options.summarize!(tool.name, input as Record<string, unknown>, principal),
      }),
    }
    return {
      ...base,
      approval,
      ...(options.reconcile && {
        reconcile: (context: Parameters<NonNullable<GuardrailTool['reconcile']>>[0]) =>
          options.reconcile!(context.principal, {
            requestId: context.requestId,
            tool: context.tool,
            args: context.input as Record<string, unknown>,
            key: context.key,
            idempotencyKey: context.idempotencyKey,
          }),
      }),
    }
  })

  const guardrail = createWriteGuardrail({
    tools: kernelTools,
    ...(options.tenant !== undefined && { tenant: options.tenant }),
    ...(options.receiptStore !== undefined && { receiptStore: options.receiptStore }),
    ...(options.audit !== undefined && { audit: options.audit }),
    maxOutputBytes: limits.maxOutputBytes,
    maxArgsBytes: limits.maxArgsBytes,
  })

  return {
    async listTools() {
      return classified.map((tool) => ({ ...tool }))
    },
    call(principal, tool, input, callOptions) {
      return guardrail.call(principal, tool, input, callOptions)
    },
    decide(principal, requestId, decision, callOptions) {
      return guardrail.decide(principal, requestId, decision, callOptions)
    },
    reconcile(principal, requestId, callOptions) {
      return guardrail.reconcile(principal, requestId, callOptions)
    },
    resume(principal, requestId, callOptions) {
      return guardrail.resume(principal, requestId, callOptions)
    },
    auditEvents() {
      return guardrail.auditEvents()
    },
    approvals() {
      return guardrail.approvals()
    },
    async close() {
      /* stateless fetch client; nothing to close */
    },
  }
}

/** Alias kept for hosts that name the client after the approval flow. */
export const createDifyApprovalClient = createDifyGuardrail
