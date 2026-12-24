#!/usr/bin/env node
/**
 * MCP approval-proxy MVP prototype for the framework-agnostic write guardrail
 * kernel described in docs/write-guardrail-kernel.md.
 *
 * It wraps one MCP server (stdio command or HTTP URL), classifies tools
 * conservatively, requires host approval for writes, executes an approved write
 * once under a tenant/tool-scoped business idempotency key, stores receipts with
 * CAS, reconciles lost replies without resubmitting, and records audit events
 * that never contain tool arguments, outputs, summaries or secrets.
 *
 * This is a prototype, not a production package. See docs/mcp-approval-proxy.md.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { AppError, identity } from '@yuhangwu97/dsh-app-sdk'

export const MAX_ARGS_BYTES = 8 * 1024
export const MAX_OUTPUT_BYTES = 16 * 1024
export const MAX_OUTPUT_BYTES_LIMIT = 64 * 1024
export const MAX_SUMMARY_CHARS = 512
export const MAX_IDEMPOTENCY_KEY_CHARS = 256
export const DEFAULT_TIMEOUT_MS = 15_000
const MAX_TIMEOUT_MS = 60_000
const MAX_AUDIT_EVENTS = 500
const MAX_APPROVALS = 500
const MAX_TOOLS = 200
const MAX_TOOL_PAGES = 20
const MAX_TOOL_NAME = 128
const MAX_TOOL_DESCRIPTION = 2048
const MAX_TOOL_POLICY_NAMES = 64
const AUDIT_TYPES = new Set(['invoke', 'deny', 'approval', 'execute', 'receipt', 'reconcile'])
const RECEIPT_STATUSES = new Set(['completed', 'failed', 'pending'])
const SECRET_KEY = /(?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|session[-_]?id)/i
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function fail(code, detail) {
  throw new AppError(code, detail)
}

function boundedString(value, max, detail, code = 'INVALID_INPUT') {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    fail(code, detail)
  return value
}

function cloneJson(value, code, detail) {
  let text
  try {
    text = JSON.stringify(value)
  } catch {
    fail(code, detail)
  }
  if (typeof text !== 'string') fail(code, detail)
  try {
    return JSON.parse(text)
  } catch {
    fail(code, detail)
  }
}

function byteLength(value) {
  return Buffer.byteLength(value, 'utf8')
}

export function summarizeArgs(args) {
  if (!isPlainObject(args)) return ''
  const parts = []
  for (const key of Object.keys(args).slice(0, 8)) {
    if (SECRET_KEY.test(key)) {
      parts.push(key + '=[redacted]')
      continue
    }
    const value = args[key]
    if (typeof value === 'string') {
      const shown = value.length > 80 ? value.slice(0, 77) + '...' : value
      parts.push(key + '=' + shown)
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      parts.push(key + '=' + String(value))
    } else {
      parts.push(key + '=[object]')
    }
  }
  const text = parts.join(', ')
  return text.length > 300 ? text.slice(0, 297) + '...' : text
}

/** Conservative MCP tool classification. Unknown annotations are writes. */
export function classifyMcpTool(tool, policy = {}) {
  if (!isPlainObject(tool) || typeof tool.name !== 'string' || !tool.name.trim())
    fail('INVALID_INPUT', 'Invalid MCP tool descriptor')
  if (!isPlainObject(policy)) fail('INVALID_INPUT', 'Invalid tool policy')
  const readTools = new Set(policy.readTools ?? [])
  const writeTools = new Set(policy.writeTools ?? [])
  if (readTools.has(tool.name) && writeTools.has(tool.name))
    fail('INVALID_INPUT', 'Conflicting tool policy')
  if (writeTools.has(tool.name)) return { name: tool.name, classification: 'write', reason: 'host writeTools policy' }
  if (readTools.has(tool.name)) return { name: tool.name, classification: 'read', reason: 'host readTools policy' }
  const annotations = isPlainObject(tool.annotations) ? tool.annotations : {}
  if (annotations.readOnlyHint === true && annotations.destructiveHint !== true)
    return { name: tool.name, classification: 'read', reason: 'MCP readOnlyHint' }
  if (annotations.readOnlyHint === true && annotations.destructiveHint === true)
    return { name: tool.name, classification: 'write', reason: 'contradictory MCP annotations treated as write' }
  if (annotations.readOnlyHint === false || annotations.destructiveHint === true)
    return { name: tool.name, classification: 'write', reason: 'MCP annotations' }
  return { name: tool.name, classification: 'write', reason: 'unknown annotations treated as write' }
}

function validateToolPolicyList(value, field) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_TOOL_POLICY_NAMES)
    fail('INVALID_INPUT', 'Invalid ' + field)
  const names = []
  for (const name of value) {
    if (typeof name !== 'string' || !name.trim() || name.length > MAX_TOOL_NAME || names.includes(name))
      fail('INVALID_INPUT', 'Invalid ' + field)
    names.push(name)
  }
  return names
}

export function createMemoryReceiptStore() {
  const receipts = new Map()
  return {
    async read(key) {
      return receipts.has(key) ? { ...receipts.get(key) } : null
    },
    async compareAndSwap(key, expected, next) {
      if (!isPlainObject(next) || !RECEIPT_STATUSES.has(next.status)) fail('INVALID_INPUT', 'Invalid receipt')
      const current = receipts.get(key) ?? null
      if ((current?.revision ?? null) !== (expected?.revision ?? null)) return false
      if (expected !== null && (current === null || expected?.key !== key)) return false
      if (expected === null && current !== null) return false
      const now = new Date().toISOString()
      const receipt = {
        key,
        tool: next.tool,
        tenant: next.tenant,
        user: next.user,
        status: next.status,
        output: next.output ?? null,
        createdAt: current?.createdAt ?? next.createdAt ?? now,
        updatedAt: next.updatedAt ?? now,
        revision: (current?.revision ?? 0) + 1,
      }
      receipts.set(key, receipt)
      return { ...receipt }
    },
  }
}

/** Single-process file receipt store: atomic write, 0600, no cross-process lock. */
export function createFileReceiptStore(file) {
  if (typeof file !== 'string' || !file.trim() || !isAbsolute(file))
    fail('INVALID_INPUT', 'Expected an absolute receipt store path')
  async function load() {
    let raw
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return {}
      fail('INVALID_OUTPUT', 'Receipt store is unreadable')
    }
    try {
      const parsed = JSON.parse(raw)
      if (!isPlainObject(parsed) || parsed.version !== 1 || !isPlainObject(parsed.receipts))
        fail('INVALID_OUTPUT', 'Receipt store is invalid')
      return parsed.receipts
    } catch (error) {
      if (error instanceof AppError) throw error
      fail('INVALID_OUTPUT', 'Receipt store is invalid')
    }
  }
  async function save(receipts) {
    const directory = dirname(file)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temp = join(directory, '.' + basename(file) + '.' + process.pid + '.' + randomUUID() + '.tmp')
    try {
      await writeFile(temp, JSON.stringify({ version: 1, receipts }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } catch {
      await unlink(temp).catch(() => {})
      fail('INVALID_OUTPUT', 'Receipt store write failed')
    }
  }
  return {
    async read(key) {
      const receipts = await load()
      return receipts[key] ? { ...receipts[key] } : null
    },
    async compareAndSwap(key, expected, next) {
      if (!isPlainObject(next) || !RECEIPT_STATUSES.has(next.status)) fail('INVALID_INPUT', 'Invalid receipt')
      const receipts = await load()
      const current = receipts[key] ?? null
      if ((current?.revision ?? null) !== (expected?.revision ?? null)) return false
      if (expected !== null && (current === null || expected?.key !== key)) return false
      if (expected === null && current !== null) return false
      const now = new Date().toISOString()
      const receipt = {
        key,
        tool: next.tool,
        tenant: next.tenant,
        user: next.user,
        status: next.status,
        output: next.output ?? null,
        createdAt: current?.createdAt ?? next.createdAt ?? now,
        updatedAt: next.updatedAt ?? now,
        revision: (current?.revision ?? 0) + 1,
      }
      await save({ ...receipts, [key]: receipt })
      return { ...receipt }
    },
  }
}

function validateTransport(value) {
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid MCP transport')
  const keys = Object.keys(value)
  const keysAllowed = new Set(['command', 'args', 'cwd', 'env', 'url'])
  if (keys.some((key) => !keysAllowed.has(key))) fail('INVALID_INPUT', 'Invalid MCP transport')
  if (value.command !== undefined) {
    if (value.url !== undefined) fail('INVALID_INPUT', 'Invalid MCP transport')
    const command = boundedString(value.command, 1024, 'Invalid MCP transport')
    if (value.args !== undefined) {
      if (!Array.isArray(value.args) || value.args.length > 128) fail('INVALID_INPUT', 'Invalid MCP transport')
      for (const arg of value.args) boundedString(arg, 4096, 'Invalid MCP transport')
    }
    if (value.cwd !== undefined) {
      if (typeof value.cwd !== 'string' || !value.cwd.trim() || value.cwd.length > 4096 || value.cwd.includes('\u0000'))
        fail('INVALID_INPUT', 'Invalid MCP transport')
    }
    if (value.env !== undefined) {
      if (!isPlainObject(value.env) || Object.keys(value.env).length > 64)
        fail('INVALID_INPUT', 'Invalid MCP transport')
      for (const [key, envValue] of Object.entries(value.env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || typeof envValue !== 'string' || envValue.length > 4096 || envValue.includes('\u0000'))
          fail('INVALID_INPUT', 'Invalid MCP transport')
      }
    }
    return { command, args: [...(value.args ?? [])], cwd: value.cwd, env: value.env }
  }
  if (typeof value.url !== 'string' || !value.url.trim() || value.url.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value.url))
    fail('INVALID_INPUT', 'Invalid MCP URL')
  let url
  try {
    url = new URL(value.url)
  } catch {
    fail('INVALID_INPUT', 'Invalid MCP URL')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.hash)
    fail('INVALID_INPUT', 'Invalid MCP URL')
  return { url: url.href }
}

async function connectMcp(transportInput, timeoutMs) {
  const client = new Client({ name: 'dsh-app-guardrails-prototype', version: '0.1.0' })
  const transport =
    transportInput.command !== undefined
      ? new StdioClientTransport({
          command: transportInput.command,
          args: transportInput.args,
          cwd: transportInput.cwd,
          env: transportInput.env,
          stderr: 'ignore',
          maxBufferSize: 4 * 1024 * 1024,
        })
      : new StreamableHTTPClientTransport(new URL(transportInput.url))
  try {
    await client.connect(transport, { timeout: timeoutMs })
  } catch {
    await client.close().catch(() => {})
    throw new AppError('NOT_CONFIGURED', 'MCP server unavailable')
  }
  return client
}

async function listAllTools(client, timeoutMs) {
  const tools = []
  const seen = new Set()
  const cursors = new Set()
  let cursor
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    let result
    try {
      result = await client.listTools(cursor === undefined ? undefined : { cursor }, { timeout: timeoutMs })
    } catch {
      throw new AppError('NOT_CONFIGURED', 'MCP server did not list tools')
    }
    const rows = result?.tools
    if (!Array.isArray(rows) || rows.length > MAX_TOOLS - tools.length)
      throw new AppError('INVALID_OUTPUT', 'MCP tool list')
    for (const row of rows) {
      if (!isPlainObject(row) || typeof row.name !== 'string' || !row.name.trim() || row.name.length > MAX_TOOL_NAME || seen.has(row.name))
        throw new AppError('INVALID_OUTPUT', 'MCP tool list')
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
    if (cursors.has(next)) throw new AppError('INVALID_OUTPUT', 'MCP tool list did not advance')
    cursors.add(next)
    cursor = next
  }
  throw new AppError('INVALID_OUTPUT', 'MCP tool list is too large')
}

function extractMcpOutput(result, maxBytes) {
  if (!isPlainObject(result)) fail('INVALID_OUTPUT', 'MCP result')
  if (result.isError === true) return { failed: true, output: null }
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
  if (byteLength(text) > maxBytes) fail('INVALID_OUTPUT', 'MCP output exceeds limit')
  return { failed: false, output: text }
}

function receiptKeyFor(tenant, tool, businessKey) {
  return createHash('sha256').update(JSON.stringify([tenant, tool, businessKey])).digest('hex')
}

function approvalView(request) {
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

function normalizeSendOptions(options) {
  if (options === undefined) return {}
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid call options')
  for (const key of Object.keys(options)) {
    if (key !== 'signal') fail('INVALID_INPUT', 'Invalid call options')
  }
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal))
    fail('INVALID_INPUT', 'Invalid call signal')
  return options
}

export async function createMcpApprovalProxy(options) {
  if (!isPlainObject(options)) fail('INVALID_INPUT', 'Invalid approval proxy options')
  const allowed = new Set([
    'transport', 'tenant', 'authorize', 'reviewer', 'summarize', 'idempotencyKey', 'reconcile',
    'readTools', 'writeTools', 'receiptStore', 'audit', 'maxOutputBytes', 'maxArgsBytes', 'timeoutMs',
  ])
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', 'Invalid approval proxy options')
  }
  const tenant = options.tenant === undefined ? undefined : boundedString(options.tenant, 128, 'Invalid proxy tenant')
  if (typeof options.authorize !== 'function') fail('INVALID_INPUT', 'An authorize callback is required')
  for (const field of ['reviewer', 'summarize', 'idempotencyKey', 'reconcile', 'audit']) {
    if (options[field] !== undefined && typeof options[field] !== 'function')
      fail('INVALID_INPUT', 'Invalid proxy ' + field)
  }
  const readTools = validateToolPolicyList(options.readTools, 'readTools')
  const writeTools = validateToolPolicyList(options.writeTools, 'writeTools')
  if (readTools.some((name) => writeTools.includes(name)))
    fail('INVALID_INPUT', 'Conflicting tool policy')
  const maxOutputBytes = options.maxOutputBytes === undefined ? MAX_OUTPUT_BYTES : options.maxOutputBytes
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 256 || maxOutputBytes > MAX_OUTPUT_BYTES_LIMIT)
    fail('INVALID_INPUT', 'Invalid output limit')
  const maxArgsBytes = options.maxArgsBytes === undefined ? MAX_ARGS_BYTES : options.maxArgsBytes
  if (!Number.isInteger(maxArgsBytes) || maxArgsBytes < 128 || maxArgsBytes > MAX_OUTPUT_BYTES_LIMIT)
    fail('INVALID_INPUT', 'Invalid argument limit')
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > MAX_TIMEOUT_MS)
    fail('INVALID_INPUT', 'Invalid proxy timeout')
  const receiptStore = options.receiptStore ?? createMemoryReceiptStore()
  if (
    !isPlainObject(receiptStore) ||
    typeof receiptStore.read !== 'function' ||
    typeof receiptStore.compareAndSwap !== 'function'
  ) fail('INVALID_INPUT', 'Invalid receipt store')
  const transportInput = validateTransport(options.transport)
  const client = await connectMcp(transportInput, timeoutMs)
  let toolList
  try {
    toolList = await listAllTools(client, timeoutMs)
  } catch (error) {
    await client.close().catch(() => {})
    throw error
  }
  const toolIndex = new Map(toolList.map((tool) => [tool.name, tool]))
  const policy = { readTools, writeTools }
  const classification = new Map(toolList.map((tool) => [tool.name, classifyMcpTool(tool, policy)]))
  const auditEvents = []
  const requests = new Map()
  const requestByKey = new Map()
  let closed = false

  function recordAudit(event) {
    if (!isPlainObject(event) || !AUDIT_TYPES.has(event.type)) fail('INVALID_INPUT', 'Invalid audit event')
    const clean = {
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
    if (auditEvents.length > MAX_AUDIT_EVENTS) auditEvents.shift()
    if (options.audit) {
      try {
        void Promise.resolve(options.audit({ ...clean })).catch(() => {})
      } catch {
        /* audit is best-effort and never fails an operation */
      }
    }
  }

  function deny(principal, tool, code, readOnly) {
    recordAudit({
      type: 'deny',
      ...(principal && { tenant: principal.tenant, user: principal.user }),
      ...(typeof tool === 'string' && { tool }),
      code,
      ...(readOnly !== undefined && { readOnly }),
    })
  }

  function checkTenant(principal, tool) {
    if (tenant !== undefined && principal.tenant !== tenant) {
      deny(principal, tool, 'DENIED')
      throw new AppError('DENIED')
    }
  }

  function prepareArgs(argsInput) {
    let args
    try {
      args = cloneJson(argsInput, 'INVALID_INPUT', 'Invalid tool arguments')
    } catch (error) {
      throw error
    }
    if (!isPlainObject(args)) fail('INVALID_INPUT', 'Invalid tool arguments')
    const text = JSON.stringify(args)
    if (byteLength(text) > maxArgsBytes) fail('INVALID_INPUT', 'Tool arguments exceed limit')
    return args
  }

  async function authorize(principal, tool, args, readOnly) {
    let allowedResult = false
    try {
      allowedResult = (await options.authorize(principal, tool, args)) === true
    } catch {
      allowedResult = false
    }
    if (!allowedResult) {
      deny(principal, tool, 'DENIED', readOnly)
      throw new AppError('DENIED')
    }
  }

  function reportMcpFailure(principal, tool, request, code, readOnly) {
    recordAudit({
      type: 'receipt',
      tenant: principal.tenant,
      user: principal.user,
      tool,
      ...(request && { requestId: request.id }),
      status: 'failed',
      code,
      ...(readOnly !== undefined && { readOnly }),
    })
  }

  async function callMcp(name, args, signal) {
    if (signal?.aborted) throw new AppError('ABORTED')
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), timeoutMs)
    const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
    try {
      return await client.callTool({ name, arguments: args }, { timeout: timeoutMs, signal: combined })
    } catch {
      if (signal?.aborted) throw new AppError('ABORTED')
      if (deadline.signal.aborted) throw new AppError('ABORTED')
      throw new AppError('TOOL_FAILED')
    } finally {
      clearTimeout(timer)
    }
  }

  async function resolveBusinessKey(principal, tool, args, readOnly) {
    let key
    try {
      if (options.idempotencyKey) {
        key = await options.idempotencyKey(tool, args, principal)
      } else if (typeof args.idempotencyKey === 'string' && args.idempotencyKey.trim()) {
        key = args.idempotencyKey.trim()
      } else if (typeof args.orderId === 'string' && args.orderId.trim()) {
        key = 'order:' + args.orderId.trim()
      }
    } catch {
      key = undefined
    }
    if (typeof key !== 'string' || !IDEMPOTENCY_PATTERN.test(key)) {
      deny(principal, tool, 'INVALID_INPUT', readOnly)
      throw new AppError('INVALID_INPUT', 'Missing business idempotency key')
    }
    return key
  }

  async function buildSummary(principal, tool, args) {
    if (options.summarize) {
      let summary
      try {
        summary = await options.summarize(tool, args, principal)
      } catch {
        summary = undefined
      }
      if (typeof summary === 'string' && summary.trim())
        return summary.trim().slice(0, MAX_SUMMARY_CHARS)
    }
    const excerpt = summarizeArgs(args)
    return ('Approve ' + tool + (excerpt ? ': ' + excerpt : '')).slice(0, MAX_SUMMARY_CHARS)
  }

  async function executeApproved(principal, request, options = {}) {
    const signal = options.signal
    if (signal?.aborted) throw new AppError('ABORTED')
    const existing = await receiptStore.read(request.receiptKey)
    if (existing) {
      if (existing.status === 'completed') {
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
        recordAudit({
          type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, key: request.receiptKey, status: 'failed', replayed: true,
        })
        return { status: 'failed', requestId: request.id, tool: request.tool, receipt: existing, idempotent: true }
      }
      request.executionStarted = true
      return {
        status: 'pending', requestId: request.id, tool: request.tool,
        receipt: existing, needsReconcile: true,
      }
    }
    if (request.executionStarted) {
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
      },
    )
    if (claimed === false) {
      const raced = await receiptStore.read(request.receiptKey)
      if (raced?.status === 'completed')
        return {
          status: 'completed', requestId: request.id, tool: request.tool,
          output: raced.output, receipt: raced, idempotent: true,
        }
      if (raced?.status === 'failed')
        return { status: 'failed', requestId: request.id, tool: request.tool, receipt: raced, idempotent: true }
      return { status: 'pending', requestId: request.id, tool: request.tool, ...(raced && { receipt: raced }), needsReconcile: true }
    }
    request.executionStarted = true
    request.updatedAt = new Date().toISOString()
    recordAudit({
      type: 'execute', tenant: principal.tenant, user: principal.user, tool: request.tool,
      requestId: request.id, key: request.receiptKey, readOnly: false,
    })
    let raw
    let callError = null
    try {
      raw = await callMcp(request.tool, request.args, signal)
    } catch (error) {
      callError = error instanceof AppError ? error : new AppError('TOOL_FAILED')
    }
    if (callError) {
      const code = callError.code === 'ABORTED' ? 'ABORTED' : 'TOOL_FAILED'
      recordAudit({
        type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
        requestId: request.id, key: request.receiptKey, status: 'pending', code,
      })
      if (signal?.aborted) throw new AppError('ABORTED')
      return {
        status: 'unknown', requestId: request.id, tool: request.tool,
        error: code, receipt: claimed, needsReconcile: true,
      }
    }
    let extracted
    try {
      extracted = extractMcpOutput(raw, maxOutputBytes)
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'INVALID_OUTPUT'
      recordAudit({
        type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
        requestId: request.id, key: request.receiptKey, status: 'pending', code,
      })
      throw new AppError(code === 'INVALID_OUTPUT' ? 'INVALID_OUTPUT' : 'TOOL_FAILED')
    }
    if (extracted.failed) {
      const receipt = await receiptStore.compareAndSwap(
        request.receiptKey,
        claimed,
        { ...claimed, status: 'failed', output: null, updatedAt: new Date().toISOString() },
      )
      const stored = receipt === false ? (await receiptStore.read(request.receiptKey)) : receipt
      recordAudit({
        type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
        requestId: request.id, key: request.receiptKey, status: 'failed', code: 'TOOL_FAILED',
      })
      return { status: 'failed', requestId: request.id, tool: request.tool, error: 'TOOL_FAILED', ...(stored && { receipt: stored }) }
    }
    const receipt = await receiptStore.compareAndSwap(
      request.receiptKey,
      claimed,
      { ...claimed, status: 'completed', output: extracted.output, updatedAt: new Date().toISOString() },
    )
    const stored = receipt === false ? (await receiptStore.read(request.receiptKey)) : receipt
    if (!stored || stored.status !== 'completed') {
      return { status: 'pending', requestId: request.id, tool: request.tool, needsReconcile: true }
    }
    request.updatedAt = new Date().toISOString()
    recordAudit({
      type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
      requestId: request.id, key: request.receiptKey, status: 'completed',
    })
    return { status: 'completed', requestId: request.id, tool: request.tool, output: stored.output, receipt: stored }
  }

  return {
    async listTools() {
      return toolList.map((tool) => ({ ...tool, ...classification.get(tool.name) }))
    },
    get tools() {
      return toolList.map((tool) => ({ name: tool.name, ...classification.get(tool.name) }))
    },
    async call(principalInput, toolName, argsInput, callOptions) {
      const principal = identity(principalInput)
      const sendOptions = normalizeSendOptions(callOptions)
      const signal = sendOptions.signal
      if (signal?.aborted) throw new AppError('ABORTED')
      const tool = typeof toolName === 'string' && toolIndex.has(toolName) ? toolIndex.get(toolName) : undefined
      checkTenant(principal, typeof toolName === 'string' ? toolName : undefined)
      if (!tool) {
        deny(principal, typeof toolName === 'string' ? toolName : undefined, 'NOT_FOUND')
        throw new AppError('NOT_FOUND')
      }
      let args
      try {
        args = prepareArgs(argsInput)
      } catch (error) {
        deny(principal, toolName, 'INVALID_INPUT', classification.get(toolName).classification === 'read')
        throw error
      }
      const classified = classification.get(toolName)
      const readOnly = classified.classification === 'read'
      await authorize(principal, toolName, args, readOnly)
      if (readOnly) {
        recordAudit({
          type: 'invoke', tenant: principal.tenant, user: principal.user, tool: toolName, readOnly: true,
        })
        let raw
        try {
          raw = await callMcp(toolName, args, signal)
        } catch (error) {
          const code = error instanceof AppError ? error.code : 'TOOL_FAILED'
          reportMcpFailure(principal, toolName, undefined, code, true)
          if (code === 'ABORTED') throw new AppError('ABORTED')
          throw new AppError('TOOL_FAILED')
        }
        let extracted
        try {
          extracted = extractMcpOutput(raw, maxOutputBytes)
        } catch (error) {
          const code = error instanceof AppError ? error.code : 'INVALID_OUTPUT'
          reportMcpFailure(principal, toolName, undefined, code, true)
          throw new AppError(code === 'INVALID_OUTPUT' ? 'INVALID_OUTPUT' : 'TOOL_FAILED')
        }
        if (extracted.failed) {
          reportMcpFailure(principal, toolName, undefined, 'TOOL_FAILED', true)
          throw new AppError('TOOL_FAILED')
        }
        recordAudit({
          type: 'receipt', tenant: principal.tenant, user: principal.user, tool: toolName,
          status: 'completed', readOnly: true,
        })
        return { status: 'completed', tool: toolName, readOnly: true, output: extracted.output }
      }
      const businessKey = await resolveBusinessKey(principal, toolName, args, false)
      const receiptKey = receiptKeyFor(principal.tenant, toolName, businessKey)
      const existing = await receiptStore.read(receiptKey)
      if (existing) {
        if (existing.status === 'completed') {
          recordAudit({
            type: 'receipt', tenant: principal.tenant, user: principal.user, tool: toolName,
            key: receiptKey, status: 'completed', replayed: true,
          })
          return { status: 'completed', tool: toolName, output: existing.output, receipt: existing, idempotent: true }
        }
        if (existing.status === 'failed') {
          recordAudit({
            type: 'receipt', tenant: principal.tenant, user: principal.user, tool: toolName,
            key: receiptKey, status: 'failed', replayed: true,
          })
          return { status: 'failed', tool: toolName, receipt: existing, idempotent: true }
        }
        return { status: 'pending', tool: toolName, receipt: existing, needsReconcile: true }
      }
      const existingRequest = requestByKey.get(receiptKey)
      if (existingRequest) {
        if (existingRequest.status === 'rejected')
          return { status: 'rejected', tool: toolName, requestId: existingRequest.id }
        if (existingRequest.status === 'pending') {
          recordAudit({
            type: 'invoke', tenant: principal.tenant, user: principal.user, tool: toolName, readOnly: false,
          })
          return {
            status: 'pending_approval', tool: toolName, requestId: existingRequest.id,
            approval: { tool: toolName, summary: existingRequest.summary, owner: { ...existingRequest.owner }, requestedAt: existingRequest.createdAt }, reused: true,
          }
        }
        return { status: 'pending', tool: toolName, requestId: existingRequest.id, needsReconcile: true }
      }
      if (requests.size >= MAX_APPROVALS) throw new AppError('TENANT_BUSY', 'Approval store is full')
      const summary = await buildSummary(principal, toolName, args)
      const now = new Date().toISOString()
      const request = {
        id: randomUUID(),
        tool: toolName,
        args,
        receiptKey,
        tenant: principal.tenant,
        owner: { tenant: principal.tenant, user: principal.user },
        summary,
        status: 'pending',
        executionStarted: false,
        decision: null,
        createdAt: now,
        updatedAt: now,
      }
      requests.set(request.id, request)
      requestByKey.set(receiptKey, request)
      recordAudit({
        type: 'invoke', tenant: principal.tenant, user: principal.user, tool: toolName,
        readOnly: false,
      })
      recordAudit({
        type: 'approval', tenant: principal.tenant, user: principal.user, tool: toolName,
        requestId: request.id, decision: 'requested', status: 'pending',
      })
      return {
        status: 'pending_approval', tool: toolName, requestId: request.id,
        approval: { tool: toolName, summary, owner: { ...principal }, requestedAt: now },
      }
    },
    async decide(principalInput, requestId, decision, callOptions) {
      const principal = identity(principalInput)
      const sendOptions = normalizeSendOptions(callOptions)
      const signal = sendOptions.signal
      if (signal?.aborted) throw new AppError('ABORTED')
      if (decision !== 'approve' && decision !== 'reject') fail('INVALID_INPUT', 'Invalid approval decision')
      const request = typeof requestId === 'string' ? requests.get(requestId) : undefined
      checkTenant(principal, request?.tool)
      if (!request) {
        deny(principal, undefined, 'NOT_FOUND')
        throw new AppError('NOT_FOUND')
      }
      if (principal.tenant !== request.tenant || principal.user === request.owner.user) {
        deny(principal, request.tool, 'DENIED', false)
        throw new AppError('DENIED')
      }
      if (options.reviewer) {
        let allowed = false
        try {
          allowed = (await options.reviewer(principal, approvalView(request))) === true
        } catch {
          allowed = false
        }
        if (!allowed) {
          deny(principal, request.tool, 'DENIED', false)
          throw new AppError('DENIED')
        }
      }
      if (request.status === 'rejected') {
        if (decision === 'reject') return { status: 'rejected', requestId: request.id, tool: request.tool }
        deny(principal, request.tool, 'DENIED', false)
        throw new AppError('DENIED')
      }
      if (decision === 'reject') {
        if (request.status !== 'pending') {
          deny(principal, request.tool, 'DENIED', false)
          throw new AppError('DENIED')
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
      return executeApproved(principal, request, sendOptions)
    },
    async reconcile(principalInput, requestId, callOptions) {
      const principal = identity(principalInput)
      const sendOptions = normalizeSendOptions(callOptions)
      const signal = sendOptions.signal
      if (signal?.aborted) throw new AppError('ABORTED')
      const request = typeof requestId === 'string' ? requests.get(requestId) : undefined
      checkTenant(principal, request?.tool)
      if (!request) {
        deny(principal, undefined, 'NOT_FOUND')
        throw new AppError('NOT_FOUND')
      }
      if (principal.tenant !== request.tenant) {
        deny(principal, request.tool, 'DENIED', false)
        throw new AppError('DENIED')
      }
      await authorize(principal, request.tool, request.args, false)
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
      if (!options.reconcile) {
        recordAudit({
          type: 'reconcile', tenant: principal.tenant, user: principal.user, tool: request.tool,
          requestId: request.id, key: request.receiptKey, status: 'pending',
        })
        return {
          status: 'pending', requestId: request.id, tool: request.tool,
          ...(existing && { receipt: existing }), needsReconcile: true,
        }
      }
      let resolved
      try {
        resolved = await options.reconcile(principal, {
          requestId: request.id,
          tool: request.tool,
          args: cloneJson(request.args, 'INVALID_OUTPUT', 'Invalid reconcile arguments'),
          key: request.receiptKey,
        })
      } catch {
        resolved = null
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
      let output = null
      if (resolved.status === 'completed') {
        if (typeof resolved.output !== 'string') fail('INVALID_OUTPUT', 'Invalid reconcile result')
        if (byteLength(resolved.output) > maxOutputBytes) fail('INVALID_OUTPUT', 'MCP output exceeds limit')
        output = resolved.output
      }
      const expected = existing ?? null
      const next = {
        key: request.receiptKey,
        tool: request.tool,
        tenant: request.tenant,
        user: request.owner.user,
        status: resolved.status,
        output,
        createdAt: expected?.createdAt ?? request.createdAt,
        updatedAt: new Date().toISOString(),
      }
      const stored = await receiptStore.compareAndSwap(request.receiptKey, expected, next)
      if (stored === false) {
        const raced = await receiptStore.read(request.receiptKey)
        if (raced) {
          recordAudit({
            type: 'reconcile', tenant: principal.tenant, user: principal.user, tool: request.tool,
            requestId: request.id, key: request.receiptKey, status: raced.status,
          })
          return {
            status: raced.status, requestId: request.id, tool: request.tool,
            ...(raced.output !== null && { output: raced.output }), receipt: raced,
          }
        }
        fail('INVALID_OUTPUT', 'Receipt store compare-and-swap failed')
      }
      request.updatedAt = new Date().toISOString()
      recordAudit({
        type: 'reconcile', tenant: principal.tenant, user: principal.user, tool: request.tool,
        requestId: request.id, key: request.receiptKey, status: stored.status,
      })
      recordAudit({
        type: 'receipt', tenant: principal.tenant, user: principal.user, tool: request.tool,
        requestId: request.id, key: request.receiptKey, status: stored.status,
      })
      return {
        status: stored.status, requestId: request.id, tool: request.tool,
        ...(stored.output !== null && { output: stored.output }), receipt: stored,
      }
    },
    async resume(principalInput, requestId, callOptions) {
      const principal = identity(principalInput)
      const sendOptions = normalizeSendOptions(callOptions)
      if (sendOptions.signal?.aborted) throw new AppError('ABORTED')
      const request = typeof requestId === 'string' ? requests.get(requestId) : undefined
      checkTenant(principal, request?.tool)
      if (!request) throw new AppError('NOT_FOUND')
      if (principal.tenant !== request.tenant || principal.user === request.owner.user) {
        deny(principal, request.tool, 'DENIED', false)
        throw new AppError('DENIED')
      }
      await authorize(principal, request.tool, request.args, false)
      if (request.status === 'pending') {
        return {
          status: 'pending_approval', requestId: request.id, tool: request.tool,
          approval: { tool: request.tool, summary: request.summary, owner: { ...request.owner }, requestedAt: request.createdAt },
        }
      }
      if (request.status === 'rejected') return { status: 'rejected', requestId: request.id, tool: request.tool }
      return executeApproved(principal, request, sendOptions)
    },
    auditEvents() {
      return auditEvents.map((event) => ({ ...event }))
    },
    approvals() {
      return [...requests.values()].map(approvalView)
    },
    async close() {
      if (closed) return
      closed = true
      await client.close().catch(() => {})
    },
  }
}

// ---------------------------------------------------------------------------
// Offline demo: node examples/guardrails/mcp-approval-proxy.mjs --demo
// ---------------------------------------------------------------------------

async function readLedger(file) {
  try {
    return (await readFile(file, 'utf8'))
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

async function demo() {
  const root = await mkdtemp(join(tmpdir(), 'guardrail-demo-'))
  const ledger = join(root, 'ledger.jsonl')
  const storeFile = join(root, 'receipts.json')
  const fixture = fileURLToPath(new URL('./fixtures/fake-mcp-server.mjs', import.meta.url))
  const owner = { tenant: 'shop', user: 'lin' }
  const reviewer = { tenant: 'shop', user: 'manager' }
  const secretArg = 'super-secret-token'
  const steps = []
  const proxy = await createMcpApprovalProxy({
    transport: { command: process.execPath, args: [fixture, '--ledger', ledger] },
    tenant: 'shop',
    authorize: (principal) => ['lin', 'manager'].includes(principal.user),
    receiptStore: createFileReceiptStore(storeFile),
    reconcile: async (_principal, request) => {
      const lines = await readLedger(ledger)
      const orderId = request.args.orderId
      const found = lines.find((line) => line.tool === request.tool && line.orderId === orderId)
      return found ? { status: 'completed', output: JSON.stringify({ reference: 'R-' + orderId, orderId }) } : null
    },
  })
  try {
    const tools = await proxy.listTools()
    steps.push({ step: 'list-tools', classifications: tools.map((tool) => [tool.name, tool.classification, tool.reason]) })
    const read = await proxy.call(owner, 'orders.lookup', { id: 'A41' })
    steps.push({ step: 'read', status: read.status, output: read.output })
    const pending = await proxy.call(owner, 'orders.write', {
      orderId: 'A41', idempotencyKey: 'refund-A41', amount: 10, note: 'Refund A41', token: secretArg,
    })
    steps.push({ step: 'write-requested', status: pending.status, requestId: pending.requestId, summary: pending.approval.summary })
    let selfApproveDenied = false
    try {
      await proxy.decide(owner, pending.requestId, 'approve')
    } catch (error) {
      selfApproveDenied = error?.code === 'DENIED'
    }
    steps.push({ step: 'owner-self-approve', denied: selfApproveDenied })
    const rejected = await proxy.decide(reviewer, pending.requestId, 'reject')
    steps.push({ step: 'rejected', status: rejected.status, ledgerWrites: (await readLedger(ledger)).length })
    const second = await proxy.call(owner, 'orders.write', {
      orderId: 'A42', idempotencyKey: 'refund-A42', amount: 20, note: 'Refund A42',
    })
    const approved = await proxy.decide(reviewer, second.requestId, 'approve')
    steps.push({ step: 'approved', status: approved.status, output: approved.output, ledgerWrites: (await readLedger(ledger)).length })
    const replayed = await proxy.call(owner, 'orders.write', {
      orderId: 'A42', idempotencyKey: 'refund-A42', amount: 20, note: 'Refund A42',
    })
    steps.push({ step: 'idempotent-replay', status: replayed.status, idempotent: replayed.idempotent === true, ledgerWrites: (await readLedger(ledger)).length })
    const lost = await proxy.call(owner, 'orders.write', {
      orderId: 'A43', idempotencyKey: 'refund-A43', amount: 30, simulate: 'lost-reply',
    })
    const unknown = await proxy.decide(reviewer, lost.requestId, 'approve')
    steps.push({ step: 'lost-reply', status: unknown.status, needsReconcile: unknown.needsReconcile === true, ledgerWrites: (await readLedger(ledger)).length })
    const reconciled = await proxy.reconcile(owner, lost.requestId)
    steps.push({ step: 'reconcile', status: reconciled.status, output: reconciled.output, ledgerWrites: (await readLedger(ledger)).length })
    const audit = proxy.auditEvents()
    const auditText = JSON.stringify(audit)
    return {
      ok: true,
      prototype: 'mcp-approval-proxy MVP',
      steps,
      ledgerWrites: (await readLedger(ledger)).length,
      auditEvents: audit.length,
      auditNoArgs: !auditText.includes(secretArg) && !auditText.includes('Refund A41') && !auditText.includes('"args"'),
      fileReceipt: await readFile(storeFile, 'utf8').then((text) => JSON.parse(text).receipts),
    }
  } finally {
    await proxy.close().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const args = process.argv.slice(2)
  if (args.includes('--demo') || args.length === 0) {
    try {
      console.log(JSON.stringify(await demo(), null, 2))
    } catch (error) {
      console.error(JSON.stringify({ ok: false, code: error?.code ?? 'CHECK_FAILED' }))
      process.exitCode = 1
    }
  } else {
    console.error('Usage: node examples/guardrails/mcp-approval-proxy.mjs --demo')
    process.exitCode = 2
  }
}
