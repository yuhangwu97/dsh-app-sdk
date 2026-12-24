/**
 * MCP approval proxy: wrap one MCP server behind the write guardrail kernel.
 *
 * The proxy classifies tools conservatively, keeps MCP annotations untrusted, requires
 * host approval for writes, executes an approved write once under a business key, stores
 * CAS receipts, reconciles lost replies without resubmitting, and audits without args.
 * It is a client-side wrapper, not a transparent MCP proxy server.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { classifyToolFlags, validateToolPolicy, type ToolPolicy } from './classification.js'
import { GuardrailError } from './errors.js'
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
  MAX_TOOL_PAGES,
  MAX_TOOL_NAME,
  MAX_TOOLS,
  normalizeLimits,
  type MaybePromise,
} from './internal.js'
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
} from './kernel.js'
import { summarizeArgs } from './summary.js'

export type { ApprovalView, AuditEvent, GuardrailCallResult, GuardrailDecisionResult, GuardrailReconcileResult, GuardrailResumeResult } from './kernel.js'
export type { GuardrailPrincipal } from './principal.js'
export { summarizeArgs }

export type McpTransportInput =
  | { command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
  | { url: string }

export interface McpReconcileRequest {
  requestId: string
  tool: string
  args: Record<string, unknown>
  key: string
  idempotencyKey: string
}

export interface McpToolDescriptor {
  name: string
  description: string
  annotations?: Record<string, unknown>
}

export interface McpClassifiedTool {
  name: string
  description?: string
  annotations?: Record<string, unknown>
  classification: 'read' | 'write'
  reason: string
}

export interface McpApprovalProxyOptions {
  transport: McpTransportInput
  /** If set, only principals with this tenant are allowed. */
  tenant?: string
  /** Host authorization for a tool call; false or a throw denies with DENIED. */
  authorize: (principal: GuardrailPrincipal, tool: string, args: Record<string, unknown>) => MaybePromise<boolean>
  /** Optional host predicate ANDed with the kernel rule (same tenant, reviewer !== owner). */
  reviewer?: (principal: GuardrailPrincipal, request: ApprovalView) => MaybePromise<boolean>
  /** Optional reviewer summary callback; defaults to the bounded, secret-key-redacted excerpt. */
  summarize?: (tool: string, args: Record<string, unknown>, principal: GuardrailPrincipal) => MaybePromise<string>
  /** Business idempotency key callback; defaults to the demo args.idempotencyKey / order:<orderId> policy. */
  idempotencyKey?: (tool: string, args: Record<string, unknown>, principal: GuardrailPrincipal) => MaybePromise<string>
  /** Read-only reconcile callback; defaults to null (unknown stays pending). */
  reconcile?: (principal: GuardrailPrincipal, request: McpReconcileRequest) => MaybePromise<ReconcileResult<unknown>>
  readTools?: readonly string[]
  writeTools?: readonly string[]
  receiptStore?: ReceiptStore
  audit?: AuditSink
  maxOutputBytes?: number
  maxArgsBytes?: number
  timeoutMs?: number
}

export interface McpApprovalProxy {
  listTools(): Promise<McpClassifiedTool[]>
  readonly tools: McpClassifiedTool[]
  call(principal: GuardrailPrincipal, tool: string, args: unknown, options?: GuardrailCallOptions): Promise<GuardrailCallResult>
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

/** Conservative MCP classification. Unknown or contradictory annotations mean write. */
export function classifyMcpTool(tool: unknown, policy: ToolPolicy = {}): McpClassifiedTool {
  if (!isPlainObject(tool) || typeof tool.name !== 'string' || !tool.name.trim() || tool.name.length > MAX_TOOL_NAME)
    fail('INVALID_INPUT', 'Invalid MCP tool descriptor')
  if (tool.annotations !== undefined && !isPlainObject(tool.annotations))
    fail('INVALID_INPUT', 'Invalid MCP tool annotations')
  const annotations = (tool.annotations ?? {}) as Record<string, unknown>
  const { readTools, writeTools } = validateToolPolicy(policy)
  if (writeTools.includes(tool.name)) return { name: tool.name, classification: 'write', reason: 'host writeTools policy' }
  if (readTools.includes(tool.name)) return { name: tool.name, classification: 'read', reason: 'host readTools policy' }
  if (annotations.readOnlyHint === true && annotations.destructiveHint !== true)
    return { name: tool.name, classification: 'read', reason: 'MCP readOnlyHint' }
  if (annotations.readOnlyHint === true && annotations.destructiveHint === true)
    return { name: tool.name, classification: 'write', reason: 'contradictory MCP annotations treated as write' }
  if (annotations.readOnlyHint === false || annotations.destructiveHint === true)
    return { name: tool.name, classification: 'write', reason: 'MCP annotations' }
  return { name: tool.name, classification: 'write', reason: 'unknown annotations treated as write' }
}

function validateMcpTransport(value: unknown): { command: string; args: string[]; cwd?: string; env?: Record<string, string> } | { url: string } {
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid MCP transport')
  const allowed = new Set(['command', 'args', 'cwd', 'env', 'url'])
  if (Object.keys(value).some((key) => !allowed.has(key))) fail('INVALID_INPUT', 'Invalid MCP transport')
  if (value.command !== undefined) {
    if (value.url !== undefined) fail('INVALID_INPUT', 'Invalid MCP transport')
    if (typeof value.command !== 'string' || !value.command.trim() || value.command.length > 1024 || /[\u0000-\u001f\u007f]/.test(value.command))
      fail('INVALID_INPUT', 'Invalid MCP transport')
    if (value.args !== undefined) {
      if (!Array.isArray(value.args) || value.args.length > 128) fail('INVALID_INPUT', 'Invalid MCP transport')
      for (const arg of value.args) {
        if (typeof arg !== 'string' || !arg.trim() || arg.length > 4096 || /[\u0000-\u001f\u007f]/.test(arg))
          fail('INVALID_INPUT', 'Invalid MCP transport')
      }
    }
    if (value.cwd !== undefined) {
      if (typeof value.cwd !== 'string' || !value.cwd.trim() || value.cwd.length > 4096 || value.cwd.includes('\u0000'))
        fail('INVALID_INPUT', 'Invalid MCP transport')
    }
    if (value.env !== undefined) {
      if (!isPlainObject(value.env) || Object.keys(value.env).length > 64) fail('INVALID_INPUT', 'Invalid MCP transport')
      for (const [key, envValue] of Object.entries(value.env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || typeof envValue !== 'string' || envValue.length > 4096 || envValue.includes('\u0000'))
          fail('INVALID_INPUT', 'Invalid MCP transport')
      }
    }
    return {
      command: value.command,
      args: [...((value.args as string[] | undefined) ?? [])],
      ...(value.cwd !== undefined && { cwd: value.cwd as string }),
      ...(value.env !== undefined && { env: value.env as Record<string, string> }),
    }
  }
  if (typeof value.url !== 'string' || !value.url.trim() || value.url.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value.url))
    fail('INVALID_INPUT', 'Invalid MCP URL')
  let url: URL
  try {
    url = new URL(value.url)
  } catch {
    fail('INVALID_INPUT', 'Invalid MCP URL')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.hash)
    fail('INVALID_INPUT', 'Invalid MCP URL')
  return { url: url.href }
}

async function connectMcp(transportInput: ReturnType<typeof validateMcpTransport>, timeoutMs: number): Promise<Client> {
  const client = new Client({ name: 'dsh-app-guardrails', version: '0.13.0' })
  const transport =
    'command' in transportInput
      ? new StdioClientTransport({
          command: transportInput.command,
          args: transportInput.args,
          ...(transportInput.cwd !== undefined && { cwd: transportInput.cwd }),
          ...(transportInput.env !== undefined && { env: transportInput.env }),
          stderr: 'ignore',
          maxBufferSize: 4 * 1024 * 1024,
        })
      : new StreamableHTTPClientTransport(new URL(transportInput.url))
  try {
    await client.connect(transport, { timeout: timeoutMs })
  } catch {
    await client.close().catch(() => {})
    throw new GuardrailError('NOT_CONFIGURED', 'MCP server unavailable')
  }
  return client
}

async function listAllTools(client: Client, timeoutMs: number): Promise<McpToolDescriptor[]> {
  const tools: McpToolDescriptor[] = []
  const seen = new Set<string>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    let result
    try {
      result = await client.listTools(cursor === undefined ? undefined : { cursor }, { timeout: timeoutMs })
    } catch {
      throw new GuardrailError('NOT_CONFIGURED', 'MCP server did not list tools')
    }
    const rows = result?.tools
    if (!Array.isArray(rows) || rows.length > MAX_TOOLS - tools.length)
      throw new GuardrailError('INVALID_OUTPUT', 'MCP tool list')
    for (const row of rows) {
      if (!isPlainObject(row) || typeof row.name !== 'string' || !row.name.trim() || row.name.length > MAX_TOOL_NAME || seen.has(row.name))
        throw new GuardrailError('INVALID_OUTPUT', 'MCP tool list')
      seen.add(row.name)
      tools.push({
        name: row.name,
        description:
          typeof row.description === 'string' && row.description.trim()
            ? row.description.trim().slice(0, MAX_TOOL_DESCRIPTION)
            : '',
        ...(isPlainObject(row.annotations) && { annotations: cloneJson(row.annotations, 'INVALID_OUTPUT', 'MCP annotations') }),
      })
    }
    const next = result?.nextCursor
    if (typeof next !== 'string' || !next) return tools
    if (cursors.has(next)) throw new GuardrailError('INVALID_OUTPUT', 'MCP tool list did not advance')
    cursors.add(next)
    cursor = next
  }
  throw new GuardrailError('INVALID_OUTPUT', 'MCP tool list is too large')
}

interface ExtractedMcpOutput {
  failed: boolean
  output: string
}

function extractMcpOutput(result: unknown, maxBytes: number): ExtractedMcpOutput {
  if (!isPlainObject(result)) fail('INVALID_OUTPUT', 'MCP result')
  if (result.isError === true) return { failed: true, output: '' }
  if (result.isError !== undefined && result.isError !== false) fail('INVALID_OUTPUT', 'MCP result')
  let text = ''
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (!isPlainObject(block)) fail('INVALID_OUTPUT', 'MCP result')
      if (block.type === 'text') {
        if (typeof block.text !== 'string') fail('INVALID_OUTPUT', 'MCP result')
        text += block.text
      }
    }
  }
  if (!text && result.structuredContent !== undefined) {
    try {
      text = JSON.stringify(result.structuredContent)
    } catch {
      fail('INVALID_OUTPUT', 'MCP result')
    }
  }
  if (typeof text !== 'string') fail('INVALID_OUTPUT', 'MCP result')
  if (byteLength(text) > maxBytes) fail('INVALID_OUTPUT', 'MCP output exceeds limit')
  return { failed: false, output: text }
}

/**
 * Connect to one MCP server and expose a guardrailed tool surface.
 * The caller must close() the proxy.
 */
export async function createMcpApprovalProxy(options: McpApprovalProxyOptions): Promise<McpApprovalProxy> {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid approval proxy options')
  const allowed = new Set([
    'transport', 'tenant', 'authorize', 'reviewer', 'summarize', 'idempotencyKey', 'reconcile',
    'readTools', 'writeTools', 'receiptStore', 'audit', 'maxOutputBytes', 'maxArgsBytes', 'timeoutMs',
  ])
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', 'Invalid approval proxy options')
  }
  if (typeof options.authorize !== 'function') fail('INVALID_INPUT', 'An authorize callback is required')
  for (const field of ['reviewer', 'summarize', 'idempotencyKey', 'reconcile', 'audit'] as const) {
    if (options[field] !== undefined && typeof options[field] !== 'function')
      fail('INVALID_INPUT', 'Invalid approval proxy ' + field)
  }
  if (options.tenant !== undefined && (typeof options.tenant !== 'string' || !options.tenant.trim() || options.tenant.length > 256 || /[\u0000-\u001f\u007f]/.test(options.tenant)))
    fail('INVALID_INPUT', 'Invalid proxy tenant')
  const policy = validateToolPolicy({ readTools: options.readTools, writeTools: options.writeTools })
  const limits = normalizeLimits({ maxOutputBytes: options.maxOutputBytes, maxArgsBytes: options.maxArgsBytes })
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > MAX_TIMEOUT_MS)
    fail('INVALID_INPUT', 'Invalid proxy timeout')
  if (limits.maxOutputBytes > MAX_OUTPUT_BYTES_LIMIT) fail('INVALID_INPUT', 'Invalid output limit')
  if (
    options.receiptStore !== undefined &&
    (!isPlainObject(options.receiptStore) ||
      typeof options.receiptStore.read !== 'function' ||
      typeof options.receiptStore.compareAndSwap !== 'function')
  )
    fail('INVALID_INPUT', 'Invalid receipt store')
  const transport = validateMcpTransport(options.transport)
  const client = await connectMcp(transport, timeoutMs)
  let toolList: McpToolDescriptor[]
  try {
    toolList = await listAllTools(client, timeoutMs)
  } catch (error) {
    await client.close().catch(() => {})
    throw error
  }
  const classified = toolList.map((tool) => classifyMcpTool(tool, policy))
  const presentation = classified.map((item, index) => ({
    ...toolList[index],
    classification: item.classification,
    reason: item.reason,
  }))

  async function callMcp(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new GuardrailError('ABORTED')
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), timeoutMs)
    const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
    try {
      return await client.callTool({ name, arguments: args }, { timeout: timeoutMs, signal: combined })
    } catch {
      if (signal?.aborted || deadline.signal.aborted) throw new GuardrailError('ABORTED')
      throw new GuardrailError('TOOL_FAILED')
    } finally {
      clearTimeout(timer)
    }
  }

  const kernelTools: GuardrailTool[] = toolList.map((tool, index) => {
    const readOnly = classified[index].classification === 'read'
    const destructive = tool.annotations?.destructiveHint === true
    const execute: GuardrailTool['execute'] = async (input, context) => {
      const args = input as Record<string, unknown>
      const raw = await callMcp(tool.name, args, context.signal)
      const extracted = extractMcpOutput(raw, limits.maxOutputBytes)
      if (extracted.failed) throw new GuardrailError('TOOL_FAILED', undefined, readOnly ? {} : { knownFailure: true })
      return extracted.output
    }
    const base: GuardrailTool = {
      name: tool.name,
      description: tool.description,
      readOnly,
      destructive,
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
  let closed = false

  return {
    async listTools() {
      return presentation.map((tool) => ({ ...tool }))
    },
    get tools() {
      return presentation.map((tool) => ({ ...tool }))
    },
    call(principal, tool, args, callOptions) {
      return guardrail.call(principal, tool, args, callOptions)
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
      if (closed) return
      closed = true
      await client.close().catch(() => {})
    },
  }
}

// Keep the shared classification helper reachable for adapters that classify flags,
// without importing the MCP client into the root or other adapters.
export { classifyToolFlags }
