// Bounded parallel + streaming tool execution helper.
//
// This module executes a plan of tool calls through each tool's public
// `invoke(args, context)` path (or a host-provided approval scope for
// approval-gated tools). It never bypasses authorization, approval policies,
// receipts or wrapped middleware: those stay inside `invoke` / the approval
// scope. It never retries or deduplicates calls on its own; callers that need
// retry/cache/idempotency use the tool's middleware or business-key contract.
import { AppError } from '../contracts/errors.js'
import type { Context, Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { redactMiddlewareValue } from './middleware.js'

type JsonRecord = Record<string, unknown>
type MaybePromise<T> = T | Promise<T>

export const TOOL_EXECUTION_MAX_CALLS = 64
export const TOOL_EXECUTION_MAX_CONCURRENCY = 8
export const TOOL_EXECUTION_MAX_TIMEOUT_MS = 300_000
export const TOOL_EXECUTION_MAX_DEADLINE_MS = 600_000
export const TOOL_EXECUTION_MAX_EVENT_BYTES = 65_536
export const TOOL_EXECUTION_DEFAULT_EVENT_BYTES = 4096
export const TOOL_EXECUTION_DEFAULT_PROGRESS_LIMIT = 32
export const TOOL_EXECUTION_MAX_PROGRESS_LIMIT = 256
export const TOOL_EXECUTION_DEFAULT_ABORT_GRACE_MS = 25
export const TOOL_EXECUTION_MAX_ABORT_GRACE_MS = 1000

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/
const CALL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainObject(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function bounded(value: unknown, max: number, detail: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function checkKeys(value: object, allowed: readonly string[], detail: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(detail)
}

function integerIn(value: unknown, min: number, max: number, detail: string): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) invalid(detail)
  return value as number
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ToolCallInput {
  /** Stable call id (1..128 chars); defaults to `call-<index>`. */
  id?: string
  /** Tool name. `name` is accepted as an alias. */
  tool?: string
  name?: string
  args?: unknown
  /** Per-call timeout override (1..300000 ms). */
  timeoutMs?: number
}

export interface NormalizedToolCall {
  id: string
  tool: string
  args: unknown
  timeoutMs?: number
}

/** Extra context property available to tool handlers for partial/progress output. */
export type ToolProgressSink = (progress: unknown) => void

export type ToolExecutionContext = Context & { onProgress?: ToolProgressSink }

export type ToolCallStatus = 'succeeded' | 'failed' | 'aborted' | 'skipped'

export interface ToolCallResult {
  callId: string
  index: number
  tool: string
  status: ToolCallStatus
  /** Full tool output (never redacted/truncated) for succeeded calls. */
  output?: string
  /** Bounded error code only; no args/output/secrets. */
  error?: { code: string; timedOut?: boolean }
  /** Set only for calls that actually started. */
  startedAt?: number
  durationMs: number
}

export interface ToolExecutionSummary {
  total: number
  succeeded: number
  failed: number
  aborted: number
  skipped: number
  /** True when the run was stopped by signal, deadline or fail-fast. */
  cancelled: boolean
  durationMs: number
}

export interface ToolExecutionResult {
  /** Deterministic input-call order, regardless of completion order/parallelism. */
  results: ToolCallResult[]
  summary: ToolExecutionSummary
}

export interface ToolStreamEventBase {
  seq: number
  callId: string
  index: number
  tool: string
}
export interface ToolStartEvent extends ToolStreamEventBase {
  type: 'tool:start'
  startedAt: number
}
export interface ToolProgressEvent extends ToolStreamEventBase {
  type: 'tool:progress'
  /** Redacted, bounded partial progress payload. */
  progress: unknown
  truncated?: boolean
}
export interface ToolResultEvent extends ToolStreamEventBase {
  type: 'tool:result'
  startedAt: number
  durationMs: number
  /** Redacted, bounded copy of the output; the returned result keeps full output. */
  output: string
  outputBytes: number
  outputTruncated: boolean
}
export interface ToolErrorEvent extends ToolStreamEventBase {
  type: 'tool:error'
  status: 'failed' | 'aborted'
  startedAt: number
  durationMs: number
  errorCode: string
  timedOut?: boolean
}
export interface RunCompleteEvent {
  type: 'run:complete'
  seq: number
  summary: ToolExecutionSummary
}

export type ToolStreamEvent = ToolStartEvent | ToolProgressEvent | ToolResultEvent | ToolErrorEvent | RunCompleteEvent
type ToolEventDraft = ToolStreamEvent extends infer E ? (E extends object ? Omit<E, 'seq'> : never) : never

export interface ApprovalScope {
  /** Host-owned approval execution path; must run approval/authorize/receipts itself and return the tool result string. */
  execute(call: NormalizedToolCall, tool: BusinessTool, context: ToolExecutionContext): MaybePromise<string>
}

export interface ToolExecutionOptions {
  /** Authenticated principal passed to every tool invocation. */
  principal: Principal
  /** External cancellation signal; aborts running tools and marks unstarted calls aborted. */
  signal?: AbortSignal
  /** Forwarded to tool context (authorization/access re-check). */
  checkAccess?: () => Promise<void>
  /** Bounded parallelism; default 1 (sequential). `maxConcurrency` is an alias. */
  concurrency?: number
  maxConcurrency?: number
  /** Maximum calls accepted for this plan; default 64. Exceeding it fails closed with INVALID_INPUT. */
  maxToolCalls?: number
  /** Default per-tool timeout (1..300000 ms); overridden by call.timeoutMs. */
  timeoutMs?: number
  /** Overall deadline (1..600000 ms) after which running/unstarted calls abort. */
  deadlineMs?: number
  /** Continue after a failed call (default true); false stops scheduling and aborts running calls. */
  continueOnError?: boolean
  /** Host-owned approval scope for tools with `requiresApproval: true`. */
  approvalScope?: ApprovalScope | ((call: NormalizedToolCall, tool: BusinessTool, context: ToolExecutionContext) => MaybePromise<string>)
  /** Alias for `approvalScope` as a function. */
  executeApproved?: (call: NormalizedToolCall, tool: BusinessTool, context: ToolExecutionContext) => MaybePromise<string>
  /** Per-call events (tool:start/progress/result/error + run:complete); best-effort, no args/secrets. */
  onEvent?: (event: ToolStreamEvent) => MaybePromise<void>
  /** Maximum progress events accepted per call (0..256; default 32). Extra progress is ignored. */
  maxProgressPerCall?: number
  /** Maximum bytes for redacted event progress/output payloads (256..65536; default 4096). */
  maxEventBytes?: number
  /** Grace wait for started promises after abort/timeout before returning (0..1000 ms; default 25). */
  abortGraceMs?: number
}

interface ValidatedOptions {
  principal: Principal
  signal?: AbortSignal
  checkAccess?: () => Promise<void>
  concurrency: number
  maxToolCalls: number
  timeoutMs?: number
  deadlineMs?: number
  continueOnError: boolean
  approvalExecute?: (call: NormalizedToolCall, tool: BusinessTool, context: ToolExecutionContext) => MaybePromise<string>
  onEvent?: (event: ToolStreamEvent) => MaybePromise<void>
  maxProgressPerCall: number
  maxEventBytes: number
  abortGraceMs: number
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function validatePrincipal(value: unknown): Principal {
  if (!isPlainObject(value)) invalid('Invalid tool execution principal')
  const tenant = value.tenant
  const user = value.user
  if (typeof tenant !== 'string' || !tenant.trim() || tenant.length > 256 || typeof user !== 'string' || !user.trim() || user.length > 256)
    invalid('Invalid tool execution principal')
  return { tenant, user }
}

function validateSignal(value: unknown): AbortSignal | undefined {
  if (value === undefined) return undefined
  if (
    value === null ||
    typeof value !== 'object' ||
    typeof (value as AbortSignal).aborted !== 'boolean' ||
    typeof (value as AbortSignal).addEventListener !== 'function' ||
    typeof (value as AbortSignal).removeEventListener !== 'function'
  )
    invalid('Invalid tool execution signal')
  return value as AbortSignal
}

function validateTools(input: unknown): Map<string, BusinessTool> {
  const map = new Map<string, BusinessTool>()
  const entries: unknown[] = Array.isArray(input)
    ? input
    : isPlainObject(input)
      ? Object.values(input)
      : []
  if ((!Array.isArray(input) && !isPlainObject(input)) || entries.length > 64)
    invalid('Invalid tool execution tools')
  for (const tool of entries) {
    if (!isPlainObject(tool)) invalid('Invalid tool execution tools')
    const name = bounded(tool.name, 128, 'Invalid tool execution tools')
    if (!TOOL_NAME.test(name)) invalid('Invalid tool execution tools')
    if (typeof tool.invoke !== 'function' || typeof tool.description !== 'string' || !isPlainObject(tool.parameters))
      invalid('Invalid tool execution tools')
    if (map.has(name)) invalid('Duplicate tool name')
    map.set(name, tool as unknown as BusinessTool)
  }
  return map
}

function validateCalls(input: unknown, maxCalls: number): NormalizedToolCall[] {
  if (!Array.isArray(input) || input.length > TOOL_EXECUTION_MAX_CALLS)
    invalid('Invalid tool execution calls')
  if (input.length > maxCalls) invalid('Tool call budget exceeded')
  const calls: NormalizedToolCall[] = []
  const ids = new Set<string>()
  for (let index = 0; index < input.length; index++) {
    const raw = input[index]
    if (!isPlainObject(raw)) invalid('Invalid tool execution calls')
    checkKeys(raw, ['id', 'tool', 'name', 'args', 'timeoutMs'], 'Invalid tool execution calls')
    if (raw.tool !== undefined && raw.name !== undefined) invalid('Invalid tool execution calls')
    const tool = bounded(raw.tool ?? raw.name, 128, 'Invalid tool execution calls')
    if (!TOOL_NAME.test(tool)) invalid('Invalid tool execution calls')
    const id = raw.id === undefined ? 'call-' + index : bounded(raw.id, 128, 'Invalid tool execution calls')
    if (!CALL_ID.test(id) || ids.has(id)) invalid('Invalid tool execution calls')
    ids.add(id)
    let timeoutMs: number | undefined
    if (raw.timeoutMs !== undefined)
      timeoutMs = integerIn(raw.timeoutMs, 1, TOOL_EXECUTION_MAX_TIMEOUT_MS, 'Invalid tool execution calls')
    calls.push({
      id,
      tool,
      args: raw.args === undefined ? {} : raw.args,
      ...(timeoutMs !== undefined && { timeoutMs }),
    })
  }
  return calls
}

function validateOptions(options: unknown): ValidatedOptions {
  if (!isPlainObject(options)) invalid('Invalid tool execution options')
  checkKeys(
    options,
    [
      'principal',
      'signal',
      'checkAccess',
      'concurrency',
      'maxConcurrency',
      'maxToolCalls',
      'timeoutMs',
      'deadlineMs',
      'continueOnError',
      'approvalScope',
      'executeApproved',
      'onEvent',
      'maxProgressPerCall',
      'maxEventBytes',
      'abortGraceMs',
    ],
    'Invalid tool execution options',
  )
  const principal = validatePrincipal(options.principal)
  const signal = validateSignal(options.signal)
  if (options.checkAccess !== undefined && typeof options.checkAccess !== 'function')
    invalid('Invalid tool execution options')
  let concurrency = 1
  if (options.concurrency !== undefined && options.maxConcurrency !== undefined && options.concurrency !== options.maxConcurrency)
    invalid('Invalid tool execution options')
  if (options.concurrency !== undefined || options.maxConcurrency !== undefined)
    concurrency = integerIn(
      options.concurrency ?? options.maxConcurrency,
      1,
      TOOL_EXECUTION_MAX_CONCURRENCY,
      'Invalid tool execution options',
    )
  const maxToolCalls =
    options.maxToolCalls === undefined
      ? TOOL_EXECUTION_MAX_CALLS
      : integerIn(options.maxToolCalls, 1, TOOL_EXECUTION_MAX_CALLS, 'Invalid tool execution options')
  const timeoutMs =
    options.timeoutMs === undefined
      ? undefined
      : integerIn(options.timeoutMs, 1, TOOL_EXECUTION_MAX_TIMEOUT_MS, 'Invalid tool execution options')
  const deadlineMs =
    options.deadlineMs === undefined
      ? undefined
      : integerIn(options.deadlineMs, 1, TOOL_EXECUTION_MAX_DEADLINE_MS, 'Invalid tool execution options')
  if (options.continueOnError !== undefined && typeof options.continueOnError !== 'boolean')
    invalid('Invalid tool execution options')
  if (options.onEvent !== undefined && typeof options.onEvent !== 'function')
    invalid('Invalid tool execution options')
  if (options.approvalScope !== undefined && options.executeApproved !== undefined)
    invalid('Invalid tool execution options')
  let approvalExecute:
    | ((call: NormalizedToolCall, tool: BusinessTool, context: ToolExecutionContext) => MaybePromise<string>)
    | undefined
  if (options.executeApproved !== undefined) {
    if (typeof options.executeApproved !== 'function') invalid('Invalid tool execution options')
    approvalExecute = options.executeApproved as typeof approvalExecute
  } else if (options.approvalScope !== undefined) {
    if (typeof options.approvalScope === 'function') {
      approvalExecute = options.approvalScope as typeof approvalExecute
    } else {
      if (!isPlainObject(options.approvalScope)) invalid('Invalid tool execution options')
      checkKeys(options.approvalScope, ['execute'], 'Invalid tool execution options')
      if (typeof options.approvalScope.execute !== 'function') invalid('Invalid tool execution options')
      approvalExecute = options.approvalScope.execute.bind(options.approvalScope) as typeof approvalExecute
    }
  }
  const maxProgressPerCall =
    options.maxProgressPerCall === undefined
      ? TOOL_EXECUTION_DEFAULT_PROGRESS_LIMIT
      : integerIn(options.maxProgressPerCall, 0, TOOL_EXECUTION_MAX_PROGRESS_LIMIT, 'Invalid tool execution options')
  const maxEventBytes =
    options.maxEventBytes === undefined
      ? TOOL_EXECUTION_DEFAULT_EVENT_BYTES
      : integerIn(options.maxEventBytes, 256, TOOL_EXECUTION_MAX_EVENT_BYTES, 'Invalid tool execution options')
  const abortGraceMs =
    options.abortGraceMs === undefined
      ? TOOL_EXECUTION_DEFAULT_ABORT_GRACE_MS
      : integerIn(options.abortGraceMs, 0, TOOL_EXECUTION_MAX_ABORT_GRACE_MS, 'Invalid tool execution options')
  return {
    principal,
    ...(signal && { signal }),
    ...(options.checkAccess && { checkAccess: options.checkAccess as () => Promise<void> }),
    concurrency,
    maxToolCalls,
    ...(timeoutMs !== undefined && { timeoutMs }),
    ...(deadlineMs !== undefined && { deadlineMs }),
    continueOnError: options.continueOnError !== false,
    ...(approvalExecute && { approvalExecute }),
    ...(options.onEvent && { onEvent: options.onEvent as (event: ToolStreamEvent) => MaybePromise<void> }),
    maxProgressPerCall,
    maxEventBytes,
    abortGraceMs,
  }
}

// ---------------------------------------------------------------------------
// Event payload bounds
// ---------------------------------------------------------------------------

function redactAndBoundText(output: string, maxBytes: number): { output: string; bytes: number; truncated: boolean } {
  const bytes = Buffer.byteLength(output)
  let redacted: unknown
  try {
    redacted = redactMiddlewareValue(output)
  } catch {
    redacted = '[unserializable]'
  }
  let text = typeof redacted === 'string' ? redacted : JSON.stringify(redacted) ?? '[unserializable]'
  if (text.length > 512 * 1024) text = text.slice(0, 512 * 1024)
  let truncated = false
  if (Buffer.byteLength(text) > maxBytes) {
    text = Buffer.from(text).subarray(0, maxBytes).toString('utf8')
    truncated = true
  }
  return { output: text, bytes, truncated }
}

function redactAndBoundProgress(value: unknown, maxBytes: number): { progress: unknown; truncated: boolean } {
  let redacted: unknown
  try {
    redacted = redactMiddlewareValue(value)
  } catch {
    redacted = '[unserializable]'
  }
  if (typeof redacted === 'string') {
    let text = redacted
    let truncated = false
    if (Buffer.byteLength(text) > maxBytes) {
      text = Buffer.from(text).subarray(0, maxBytes).toString('utf8')
      truncated = true
    }
    return { progress: text, truncated }
  }
  let text: string
  try {
    text = JSON.stringify(redacted) ?? 'null'
  } catch {
    return { progress: '[unserializable]', truncated: true }
  }
  if (Buffer.byteLength(text) > maxBytes) return { progress: '[truncated]', truncated: true }
  try {
    return { progress: JSON.parse(text), truncated: false }
  } catch {
    return { progress: '[unserializable]', truncated: true }
  }
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') timer.unref()
  })
}

// ---------------------------------------------------------------------------
// Core execution
// ---------------------------------------------------------------------------

async function runCore(
  toolsInput: unknown,
  callsInput: unknown,
  optionsInput: unknown,
  deliver: (event: ToolStreamEvent) => void,
): Promise<ToolExecutionResult> {
  const options = validateOptions(optionsInput)
  const tools = validateTools(toolsInput)
  const calls = validateCalls(callsInput, options.maxToolCalls)
  const startedRun = performance.now()
  const stop = new AbortController()
  const external = options.signal
  let stopReason: 'external' | 'deadline' | 'fail-fast' | null = null
  if (external?.aborted) stopReason = 'external'
  const runSignal = external ? AbortSignal.any([external, stop.signal]) : stop.signal
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  if (options.deadlineMs !== undefined) {
    deadlineTimer = setTimeout(() => {
      if (stopReason === null) stopReason = 'deadline'
      stop.abort()
    }, options.deadlineMs)
    if (typeof deadlineTimer === 'object' && 'unref' in deadlineTimer && typeof deadlineTimer.unref === 'function')
      deadlineTimer.unref()
  }
  const onExternalAbort = () => {
    if (stopReason === null) stopReason = 'external'
    stop.abort()
  }
  external?.addEventListener('abort', onExternalAbort, { once: true })

  let seq = 0
  const emit = (draft: ToolEventDraft): void => {
    try {
      deliver({ ...(draft as Record<string, unknown>), seq: ++seq } as ToolStreamEvent)
    } catch {
      // Event delivery is best-effort and never changes execution results.
    }
  }

  const results: (ToolCallResult | undefined)[] = new Array(calls.length)
  const pending = new Set<Promise<unknown>>()
  const startedAtRun = Date.now()

  const finishResult = (index: number, result: ToolCallResult): ToolCallResult => {
    results[index] = result
    return result
  }

  async function runOne(index: number, call: NormalizedToolCall): Promise<ToolCallResult> {
    if (runSignal.aborted) {
      return finishResult(index, {
        callId: call.id,
        index,
        tool: call.tool,
        status: stopReason === 'fail-fast' ? 'skipped' : 'aborted',
        error: { code: 'ABORTED' },
        durationMs: 0,
      })
    }
    const startedAt = Date.now()
    const startedPerf = performance.now()
    emit({ type: 'tool:start', callId: call.id, index, tool: call.tool, startedAt })
    let closed = false
    let progressCount = 0
    const onProgress: ToolProgressSink = (value) => {
      if (closed || progressCount >= options.maxProgressPerCall) return
      progressCount++
      const bounded = redactAndBoundProgress(value, options.maxEventBytes)
      emit({
        type: 'tool:progress',
        callId: call.id,
        index,
        tool: call.tool,
        progress: bounded.progress,
        ...(bounded.truncated && { truncated: true }),
      })
    }
    const finish = (
      status: ToolCallStatus,
      extra: { output?: string; error?: { code: string; timedOut?: boolean } },
    ): ToolCallResult => {
      closed = true
      const durationMs = Math.round((performance.now() - startedPerf) * 1000) / 1000
      if (status === 'succeeded' && extra.output !== undefined) {
        const bounded = redactAndBoundText(extra.output, options.maxEventBytes)
        emit({
          type: 'tool:result',
          callId: call.id,
          index,
          tool: call.tool,
          startedAt,
          durationMs,
          output: bounded.output,
          outputBytes: bounded.bytes,
          outputTruncated: bounded.truncated,
        })
      } else {
        const errorCode = extra.error?.code ?? (status === 'aborted' ? 'ABORTED' : 'TOOL_FAILED')
        emit({
          type: 'tool:error',
          callId: call.id,
          index,
          tool: call.tool,
          status: status === 'aborted' ? 'aborted' : 'failed',
          startedAt,
          durationMs,
          errorCode,
          ...(extra.error?.timedOut ? { timedOut: true } : {}),
        })
      }
      return finishResult(index, {
        callId: call.id,
        index,
        tool: call.tool,
        status,
        ...(extra.output !== undefined && { output: extra.output }),
        ...(extra.error && { error: extra.error }),
        startedAt,
        durationMs,
      })
    }

    const tool = tools.get(call.tool)
    if (!tool) {
      return finish('failed', { error: { code: 'NOT_FOUND' } })
    }
    if (tool.requiresApproval === true && !options.approvalExecute) {
      // Never call tool.invoke directly for approval-gated tools: without a host
      // approval scope the call fails closed with the same code as invokeWithoutApprovals.
      return finish('failed', { error: { code: 'NOT_CONFIGURED' } })
    }
    const controller = new AbortController()
    const callSignal = AbortSignal.any([runSignal, controller.signal])
    const context: ToolExecutionContext = {
      principal: options.principal,
      signal: callSignal,
      ...(options.checkAccess && { checkAccess: options.checkAccess }),
      onProgress,
    }
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    let invokePromise: Promise<string>
    try {
      const invoke =
        tool.requiresApproval === true
          ? options.approvalExecute!(call, tool, context)
          : tool.invoke(call.args, context)
      invokePromise = Promise.resolve(invoke)
    } catch (error) {
      invokePromise = Promise.reject(error)
    }
    const tracked = invokePromise.catch(() => {})
    pending.add(tracked)
    void tracked.finally(() => pending.delete(tracked))
    type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown }
    const outcome = await new Promise<Outcome>((resolve) => {
      let done = false
      const settle = (value: Outcome): void => {
        if (done) return
        done = true
        if (timer) clearTimeout(timer)
        if (onAbort) callSignal.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const timeoutMs = call.timeoutMs ?? options.timeoutMs
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort()
          settle({ ok: false, error: new AppError('ABORTED') })
        }, timeoutMs)
      }
      onAbort = () => {
        controller.abort()
        settle({ ok: false, error: new AppError('ABORTED') })
      }
      if (callSignal.aborted) onAbort()
      else callSignal.addEventListener('abort', onAbort, { once: true })
      invokePromise.then(
        (value) => settle({ ok: true, value }),
        (error) => settle({ ok: false, error }),
      )
    })
    if (outcome.ok) {
      if (typeof outcome.value !== 'string')
        return finish('failed', { error: { code: 'INVALID_OUTPUT' } })
      return finish('succeeded', { output: outcome.value })
    }
    const aborted =
      timedOut ||
      callSignal.aborted ||
      (outcome.error instanceof AppError && outcome.error.code === 'ABORTED')
    if (aborted) {
      await Promise.race([tracked, delay(options.abortGraceMs)])
      return finish('aborted', { error: { code: 'ABORTED', ...(timedOut ? { timedOut: true } : {}) } })
    }
    const code = outcome.error instanceof AppError ? outcome.error.code : 'TOOL_FAILED'
    return finish('failed', { error: { code } })
  }

  let nextIndex = 0
  const worker = async (): Promise<void> => {
    while (true) {
      if (stopReason !== null) break
      const index = nextIndex
      if (index >= calls.length) break
      nextIndex++
      if (runSignal.aborted) {
        if (stopReason === null) stopReason = 'external'
        break
      }
      const call = calls[index]
      const result = await runOne(index, call)
      if (result.status === 'failed' && !options.continueOnError) {
        if (stopReason === null) stopReason = 'fail-fast'
        stop.abort()
        break
      }
    }
  }
  const workerCount = Math.min(options.concurrency, calls.length)
  try {
    await Promise.all(Array.from({ length: workerCount }, () => worker()))
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer)
    external?.removeEventListener('abort', onExternalAbort)
  }
  for (let index = 0; index < calls.length; index++) {
    if (results[index] !== undefined) continue
    const call = calls[index]
    const skipped = (stopReason as string | null) === 'fail-fast'
    results[index] = {
      callId: call.id,
      index,
      tool: call.tool,
      status: skipped ? 'skipped' : 'aborted',
      error: { code: 'ABORTED' },
      durationMs: 0,
    }
  }
  // Wait briefly for started tool promises to settle after abort/timeout; JS
  // promises cannot be force-cancelled, but their rejections are always handled.
  if (pending.size > 0) await Promise.race([Promise.allSettled([...pending]), delay(options.abortGraceMs)])
  const finalResults = results as ToolCallResult[]
  let succeeded = 0
  let failed = 0
  let aborted = 0
  let skipped = 0
  for (const result of finalResults) {
    if (result.status === 'succeeded') succeeded++
    else if (result.status === 'failed') failed++
    else if (result.status === 'aborted') aborted++
    else skipped++
  }
  const summary: ToolExecutionSummary = {
    total: calls.length,
    succeeded,
    failed,
    aborted,
    skipped,
    cancelled: stopReason !== null,
    durationMs: Math.round((performance.now() - startedRun) * 1000) / 1000,
  }
  emit({ type: 'run:complete', summary })
  void startedAtRun
  return { results: finalResults, summary }
}

function eventSink(
  onEvent: ToolExecutionOptions['onEvent'],
): { deliver: (event: ToolStreamEvent) => void; flush: () => Promise<void> } {
  let chain: Promise<void> = Promise.resolve()
  return {
    deliver(event) {
      if (!onEvent) return
      chain = chain.then(() => onEvent(event)).catch(() => {})
    },
    flush: () => chain,
  }
}

/**
 * Execute a plan of tool calls with bounded concurrency, deterministic result
 * ordering, per-call error capture, per-tool/overall timeouts and cancellation.
 *
 * - Direct tools run through `tool.invoke(args, context)` so authorize,
 *   receipts/idempotency and wrapTool middleware stay intact.
 * - Tools with `requiresApproval: true` never run through direct `invoke` here;
 *   provide `approvalScope`/`executeApproved` (host-owned approval path) or the
 *   call fails closed with NOT_CONFIGURED ('approval' required).
 * - No implicit retry, cache or dedupe: duplicate calls execute separately;
 *   duplicate call ids are rejected.
 */
export async function executeTools(
  tools: readonly BusinessTool[] | Record<string, BusinessTool>,
  calls: readonly ToolCallInput[],
  options: ToolExecutionOptions,
): Promise<ToolExecutionResult> {
  const sink = eventSink(options?.onEvent)
  const result = await runCore(tools, calls, options, sink.deliver)
  await sink.flush()
  return result
}

/** Alias of executeTools. */
export const runTools = executeTools

/**
 * Streaming form of executeTools: yields tool:start/progress/result/error and a
 * final run:complete event in emission order (seq), and returns the same
 * ToolExecutionResult when the iterator completes. Breaking out of the loop
 * aborts running/unstarted calls and waits for started invocations (bounded by
 * abortGraceMs) before finishing.
 */
export async function* streamTools(
  tools: readonly BusinessTool[] | Record<string, BusinessTool>,
  calls: readonly ToolCallInput[],
  options: ToolExecutionOptions,
): AsyncGenerator<ToolStreamEvent, ToolExecutionResult> {
  if (!isPlainObject(options)) invalid('Invalid tool execution options')
  const controller = new AbortController()
  const external = validateSignal(options.signal)
  const signal = external ? AbortSignal.any([external, controller.signal]) : controller.signal
  const queue: ToolStreamEvent[] = []
  let notify: (() => void) | undefined
  let done = false
  let outcome: ToolExecutionResult | undefined
  let failure: unknown
  const onEvent = options.onEvent
  let chain: Promise<void> = Promise.resolve()
  const deliver = (event: ToolStreamEvent): void => {
    queue.push(event)
    if (onEvent) chain = chain.then(() => onEvent(event)).catch(() => {})
    const wake = notify
    notify = undefined
    wake?.()
  }
  const runPromise = runCore(tools, calls, { ...options, signal }, deliver).then(
    (result) => {
      outcome = result
    },
    (error) => {
      failure = error
    },
  ).finally(() => {
    done = true
    const wake = notify
    notify = undefined
    wake?.()
  })
  try {
    while (true) {
      if (queue.length > 0) {
        yield queue.shift() as ToolStreamEvent
        continue
      }
      if (done) break
      await new Promise<void>((resolve) => {
        notify = resolve
      })
    }
    await runPromise
    if (failure !== undefined) throw failure
    return outcome as ToolExecutionResult
  } finally {
    controller.abort()
    await runPromise.catch(() => {})
    await chain
  }
}

/** Alias of streamTools. */
export const executeToolStream = streamTools
