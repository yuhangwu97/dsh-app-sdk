/**
 * Durable saga orchestration: ordered steps with reverse-order compensation,
 * bounded retries, per-step idempotency keys, host-driven timers/signals,
 * optional reconcile for uncertain writes, and a bounded per-run event log.
 *
 * Everything is persisted through the existing `CheckpointStore` (CAS), so
 * definitions are recreated on any host and `resume`/`status`/`signal`/`cancel`
 * operate on checkpoint state only. No DSH runtime, network or timer daemon is
 * started: timers and signals advance only when the host advances its clock,
 * delivers a signal, or calls `resume`.
 */
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import { memoryCheckpointStore } from './checkpoint.js'

type MaybePromise<T> = T | Promise<T>

const MAX_ID = 256
const MAX_NAME = 64
const MAX_INPUT_BYTES = 64 * 1024
const MAX_RESULT_BYTES = 64 * 1024
const MAX_SIGNAL_BYTES = 16 * 1024
const MAX_ROW_BYTES = 512 * 1024
const MAX_EVENTS_DEFAULT = 200
const MAX_EVENTS_CAP = 5000
const MAX_SIGNALS = 32
const DEFAULT_PRINCIPAL: Principal = Object.freeze({ tenant: 'local', user: 'local' })
const NON_RETRYABLE = new Set([
  'ABORTED', 'DENIED', 'INVALID_INPUT', 'INVALID_OUTPUT', 'UNEXPECTED_TOOL',
  'NOT_CONFIGURED', 'MODEL_LIMIT', 'MISSING_RECEIPT', 'REVISION_CONFLICT',
])

export type SagaStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'compensated' | 'rolled_back'
export type SagaFinalStatus = 'completed' | 'failed' | 'compensated' | 'rolled_back' | 'waiting'
export type SagaAction = 'step' | 'compensate' | 'wait' | 'reconcile' | 'cancel' | 'signal'
export type SagaEventStatus =
  | 'started' | 'completed' | 'failed' | 'waiting' | 'cancelled' | 'received'
export type SagaErrorPhase = 'action' | 'compensation' | 'wait' | 'reconcile' | 'cancel'

export interface SagaRetry {
  /** Number of retries after the first attempt (max attempts = retries + 1). */
  retries: number
  /** Host-driven backoff; only waits when a `sleep` function is injected. */
  backoffMs?: number
  /** Optional override; return false to stop retrying this error. */
  retryable?: (error: unknown) => boolean
}

export interface SagaTimerSpec {
  delayMs?: number
  /** Absolute clock value: a number, Date or ISO-8601 string. */
  until?: number | Date | string
  timeoutMs?: number
}

export interface SagaSignalSpec {
  name: string
  timeoutMs?: number
}

export interface SagaWaitFor {
  timer?: number | SagaTimerSpec
  signal?: string | SagaSignalSpec
  timeoutMs?: number
  delayMs?: number
  until?: number | Date | string
}

export interface SagaAccess {
  saga: string
  name: string
  version: string
  runId: string
  owner: Principal
  principal: Principal
  who: Principal
  tenant: string
  user: string
  action: 'run' | 'resume' | 'status' | 'events' | 'cancel' | 'rollback' | 'signal' | 'step'
  step?: string
}

export interface SagaStepContext<I = unknown> {
  saga: string
  name: string
  version: string
  runId: string
  owner: Principal
  principal: Principal
  input: I
  step: string
  stepName: string
  stepIndex: number
  attempt: number
  idempotencyKey: string
  signal: AbortSignal
  results: unknown[]
  outputs: Record<string, unknown>
  previous: unknown
  last?: unknown
  waitValue?: unknown
  waitValues: unknown[]
  payload?: unknown
  checkAccess(): Promise<void>
  now(): number
}

export interface SagaReconcileContext<I = unknown> extends SagaStepContext<I> {
  error: unknown
  errorCode: string
  errorMessage: string
  phase: 'reconcile'
}

export interface SagaStep<I = unknown> {
  name?: string
  action?: (context: SagaStepContext<I>) => MaybePromise<unknown>
  compensate?: (context: SagaStepContext<I>, result: unknown) => MaybePromise<unknown>
  retry?: SagaRetry
  compensateRetry?: SagaRetry
  idempotencyKey?: string | ((input: I, context?: Partial<SagaStepContext<I>>) => string)
  reconcile?: (context: SagaReconcileContext<I>) => MaybePromise<unknown | null | undefined>
  waitFor?: number | string | SagaWaitFor
  waitForTimer?: number | SagaTimerSpec
  waitForSignal?: string | SagaSignalSpec
  sleep?: number | SagaTimerSpec
  timer?: number | SagaTimerSpec
  wait?: number | string | SagaWaitFor
  signal?: string | SagaSignalSpec
  timeoutMs?: number
}

export interface SagaClock {
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => MaybePromise<unknown>
  setTimeout?: (callback: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

export interface SagaConfig<I = unknown> {
  name: string
  version?: string
  store?: CheckpointStore
  steps: SagaStep<I>[]
  authorize?: (access: SagaAccess) => MaybePromise<boolean>
  /** Host reconcile hook for uncertain step actions; return the committed result or null. */
  reconcile?: (context: SagaReconcileContext<I>) => MaybePromise<unknown | null | undefined>
  /** Host-driven clock/timer hooks (no real timers are used for waits by default). */
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => MaybePromise<unknown>
  timer?: SagaClock
  clock?: SagaClock
  /** Fallback compensation retry when a step has no `compensateRetry`/`retry`. */
  compensationRetry?: SagaRetry
  maxEvents?: number
}

export interface SagaRunOptions<I = unknown> {
  principal?: Principal
  owner?: Principal
  who?: Principal
  signal?: AbortSignal
  /** Explicit run id; reusing it resumes/returns the existing run idempotently. */
  runId?: string
  idempotencyKey?: string
  input?: I
}

export interface SagaResumeOptions {
  principal?: Principal
  owner?: Principal
  who?: Principal
  signal?: AbortSignal
}

export interface SagaEvent {
  step: string
  action: SagaAction
  status: SagaEventStatus
  attempt: number
  timestamp: number
  errorCode?: string
}

export interface SagaErrorRecord {
  step: string
  phase: SagaErrorPhase
  code: string
  message: string
  attempt: number
}

export interface SagaCompensationRecord {
  step: string
  status: 'compensated' | 'failed'
  attempts: number
  errorCode?: string
}

export interface SagaWaitingFor {
  kind: 'timer' | 'signal'
  step: string
  stepIndex: number
  name?: string
  dueAt?: number
  timeoutAt?: number
  since: number
}

export interface SagaRunResult {
  runId: string
  status: SagaFinalStatus
  results: unknown[]
  outputs: Record<string, unknown>
  byStep: Record<string, unknown>
  result?: unknown
  compensations?: SagaCompensationRecord[]
  errors?: SagaErrorRecord[]
  waitingFor?: SagaWaitingFor
  step?: string
  attempt?: number
  cancelled?: boolean
  compensated?: boolean
  rolledBack?: boolean
  events?: never
}

export interface SagaDefinition<I = unknown> {
  readonly name: string
  readonly version: string
  readonly stepNames: readonly string[]
  run(input: I, options?: SagaRunOptions<I> | Principal): Promise<SagaRunResult>
  resume(runId: string, options?: SagaResumeOptions | Principal): Promise<SagaRunResult>
  status(runId: string, options?: SagaResumeOptions | Principal): Promise<SagaRunResult>
  cancel(runId: string, options?: SagaResumeOptions | Principal): Promise<SagaRunResult>
  rollback(runId: string, options?: SagaResumeOptions | Principal): Promise<SagaRunResult>
  signal(runId: string, name: string, payload?: unknown, options?: SagaResumeOptions | Principal): Promise<SagaRunResult>
  events(runId: string, options?: SagaResumeOptions | Principal): Promise<SagaEvent[]>
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function invalid(detail?: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function nonBlank(value: unknown, detail: string, max = MAX_ID): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function nonNegative(value: unknown, detail: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid(detail)
  return value
}

function nonNegativeInteger(value: unknown, detail: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid(detail)
  return value
}

function assertJsonCompatible(value: unknown, detail: string, seen = new Set<unknown>()): void {
  if (value === null || value === undefined) return
  const type = typeof value
  if (type === 'string' || type === 'boolean') return
  if (type === 'number') {
    if (!Number.isFinite(value)) invalid(detail)
    return
  }
  if (type !== 'object') invalid(detail)
  const object = value as object
  if (seen.has(object)) invalid(detail)
  seen.add(object)
  try {
    if (Array.isArray(value)) {
      for (const entry of value) assertJsonCompatible(entry, detail, seen)
      return
    }
    if (!isPlainRecord(value)) invalid(detail)
    for (const entry of Object.values(value)) assertJsonCompatible(entry, detail, seen)
  } finally {
    seen.delete(object)
  }
}

function snapshotJson(value: unknown, detail: string, maxBytes: number): unknown {
  assertJsonCompatible(value, detail)
  let copy: unknown
  try {
    const raw = JSON.stringify(value === undefined ? null : value)
    if (raw === undefined) invalid(detail)
    copy = JSON.parse(raw)
  } catch (error) {
    if (error instanceof AppError) throw error
    invalid(detail)
  }
  if (Buffer.byteLength(JSON.stringify(copy)) > maxBytes) invalid(detail)
  return copy
}

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function sha256(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function validateRetry(value: unknown, detail: string): SagaRetry {
  if (!isPlainRecord(value)) invalid(detail)
  const retries = nonNegativeInteger(value.retries, detail)
  const backoffMs = value.backoffMs === undefined ? 0 : nonNegative(value.backoffMs, detail)
  if (value.retryable !== undefined && typeof value.retryable !== 'function') invalid(detail)
  return {
    retries,
    backoffMs,
    ...(value.retryable !== undefined && { retryable: value.retryable as (error: unknown) => boolean }),
  }
}

// ---------------------------------------------------------------------------
// Step normalization & wait helpers
// ---------------------------------------------------------------------------

const WAIT_STEP = Symbol('dsh.saga.waitStep')

type NormalizedWait =
  | { kind: 'timer'; delayMs?: number; until?: number; timeoutMs?: number }
  | { kind: 'signal'; name: string; timeoutMs?: number }

interface NormalizedStep<I = unknown> {
  name: string
  action?: (context: SagaStepContext<I>) => MaybePromise<unknown>
  compensate?: (context: SagaStepContext<I>, result: unknown) => MaybePromise<unknown>
  retry?: SagaRetry
  compensateRetry?: SagaRetry
  idempotencyKey?: string | ((input: I, context?: Partial<SagaStepContext<I>>) => string)
  reconcile?: (context: SagaReconcileContext<I>) => MaybePromise<unknown | null | undefined>
  waits: NormalizedWait[]
  timeoutMs?: number
}

function validateTimerSpec(value: unknown, detail: string): { delayMs?: number; until?: number; timeoutMs?: number } {
  if (typeof value === 'number') {
    nonNegative(value, detail)
    return { delayMs: value }
  }
  if (value instanceof Date) {
    const time = value.getTime()
    if (!Number.isFinite(time)) invalid(detail)
    return { until: time }
  }
  if (typeof value === 'string') {
    const time = Date.parse(value)
    if (!Number.isFinite(time)) invalid(detail)
    return { until: time }
  }
  if (!isPlainRecord(value)) invalid(detail)
  const spec: { delayMs?: number; until?: number; timeoutMs?: number } = {}
  if (value.delayMs !== undefined) spec.delayMs = nonNegative(value.delayMs, detail)
  if (value.until !== undefined) {
    if (value.until instanceof Date) {
      const time = value.until.getTime()
      if (!Number.isFinite(time)) invalid(detail)
      spec.until = time
    } else if (typeof value.until === 'string') {
      const time = Date.parse(value.until)
      if (!Number.isFinite(time)) invalid(detail)
      spec.until = time
    } else spec.until = nonNegative(value.until, detail)
  }
  if (spec.delayMs === undefined && spec.until === undefined) invalid(detail)
  if (value.timeoutMs !== undefined) spec.timeoutMs = nonNegative(value.timeoutMs, detail)
  return spec
}

function validateSignalSpec(value: unknown, detail: string): { name: string; timeoutMs?: number } {
  if (typeof value === 'string') return { name: nonBlank(value, detail, 128) }
  if (!isPlainRecord(value)) invalid(detail)
  const name = nonBlank(value.name, detail, 128)
  const timeoutMs = value.timeoutMs === undefined ? undefined : nonNegative(value.timeoutMs, detail)
  return { name, ...(timeoutMs !== undefined && { timeoutMs }) }
}

function normalizeWaitValue(value: unknown, timeoutMs: number | undefined, detail: string): NormalizedWait[] {
  if (typeof value === 'number') {
    nonNegative(value, detail)
    return [{ kind: 'timer', delayMs: value, ...(timeoutMs !== undefined && { timeoutMs }) }]
  }
  if (typeof value === 'string') {
    return [{ kind: 'signal', name: nonBlank(value, detail, 128), ...(timeoutMs !== undefined && { timeoutMs }) }]
  }
  if (value instanceof Date || (typeof value === 'string' && Number.isFinite(Date.parse(value)))) {
    // handled above for strings; Date falls through to timer
    return [{ kind: 'timer', ...validateTimerSpec(value, detail), ...(timeoutMs !== undefined && { timeoutMs }) }]
  }
  if (!isPlainRecord(value)) invalid(detail)
  const defaultTimeout = value.timeoutMs === undefined
    ? timeoutMs
    : nonNegative(value.timeoutMs, detail)
  const waits: NormalizedWait[] = []
  if (value.timer !== undefined) {
    const spec = validateTimerSpec(value.timer, detail)
    waits.push({ kind: 'timer', ...spec, ...(defaultTimeout !== undefined && spec.timeoutMs === undefined && { timeoutMs: defaultTimeout }) })
  }
  if (value.signal !== undefined) {
    const spec = validateSignalSpec(value.signal, detail)
    waits.push({ kind: 'signal', ...spec, ...(defaultTimeout !== undefined && spec.timeoutMs === undefined && { timeoutMs: defaultTimeout }) })
  }
  if (!waits.length) {
    if (value.delayMs !== undefined || value.until !== undefined) {
      const spec = validateTimerSpec(value, detail)
      waits.push({ kind: 'timer', ...spec, ...(defaultTimeout !== undefined && spec.timeoutMs === undefined && { timeoutMs: defaultTimeout }) })
    } else invalid(detail)
  }
  return waits
}

function waitTimeoutOf(step: Record<string, unknown>, detail: string): number | undefined {
  return step.timeoutMs === undefined ? undefined : nonNegative(step.timeoutMs, detail)
}

function normalizeStep(raw: unknown, index: number, usedNames: Set<string>, detail: string): NormalizedStep {
  if (!isPlainRecord(raw)) invalid(detail)
  const marked = (raw as Record<PropertyKey, unknown>)[WAIT_STEP] === true
  const name = raw.name === undefined && marked ? 'wait_' + (index + 1) : nonBlank(raw.name, detail, MAX_NAME)
  if (usedNames.has(name)) invalid('Duplicate saga step name')
  usedNames.add(name)
  if (raw.action !== undefined && typeof raw.action !== 'function') invalid(detail)
  if (raw.compensate !== undefined && typeof raw.compensate !== 'function') invalid(detail)
  if (raw.reconcile !== undefined && typeof raw.reconcile !== 'function') invalid(detail)
  if (raw.idempotencyKey !== undefined && typeof raw.idempotencyKey !== 'string' && typeof raw.idempotencyKey !== 'function')
    invalid(detail)
  if (typeof raw.idempotencyKey === 'string') nonBlank(raw.idempotencyKey, detail)
  const timeoutMs = waitTimeoutOf(raw, detail)
  const waits: NormalizedWait[] = []
  const waitSources: unknown[] = []
  if (raw.waitFor !== undefined) waitSources.push(raw.waitFor)
  if (raw.wait !== undefined) waitSources.push(raw.wait)
  if (raw.waitForTimer !== undefined) waitSources.push({ timer: raw.waitForTimer })
  if (raw.timer !== undefined) waitSources.push({ timer: raw.timer })
  if (raw.sleep !== undefined) waitSources.push({ timer: raw.sleep })
  if (raw.waitForSignal !== undefined) waitSources.push({ signal: raw.waitForSignal })
  if (raw.signal !== undefined) waitSources.push({ signal: raw.signal })
  for (const source of waitSources) waits.push(...normalizeWaitValue(source, timeoutMs, detail))
  const action = raw.action as NormalizedStep['action']
  if (action === undefined && waits.length === 0) invalid(detail)
  return {
    name,
    ...(action !== undefined && { action }),
    ...(raw.compensate !== undefined && { compensate: raw.compensate as NormalizedStep['compensate'] }),
    ...(raw.retry !== undefined && { retry: validateRetry(raw.retry, detail) }),
    ...(raw.compensateRetry !== undefined && { compensateRetry: validateRetry(raw.compensateRetry, detail) }),
    ...(raw.idempotencyKey !== undefined && { idempotencyKey: raw.idempotencyKey as NormalizedStep['idempotencyKey'] }),
    ...(raw.reconcile !== undefined && { reconcile: raw.reconcile as NormalizedStep['reconcile'] }),
    waits,
    ...(timeoutMs !== undefined && { timeoutMs }),
  }
}

/** Build a pure timer step; spread into `{ name, ...waitForTimer(delayMs) }` or pass directly. */
export function waitForTimer(
  spec: number | SagaTimerSpec | Date | string,
  options?: { name?: string; timeoutMs?: number } | number | string,
): SagaStep {
  const { name, timeoutMs } = typeof options === 'number'
    ? { name: undefined, timeoutMs: options }
    : typeof options === 'string'
      ? { name: options, timeoutMs: undefined }
      : { name: options?.name, timeoutMs: options?.timeoutMs }
  if (timeoutMs !== undefined) nonNegative(timeoutMs, 'Invalid waitForTimer options')
  return {
    ...(name !== undefined && { name: nonBlank(name, 'Invalid waitForTimer options', MAX_NAME) }),
    waitForTimer: spec,
    ...(timeoutMs !== undefined && { timeoutMs }),
    [WAIT_STEP]: true,
  } as SagaStep
}

/** Build a pure signal wait step; spread into `{ name, ...waitForSignal('approval') }` or pass directly. */
export function waitForSignal(
  signalName: string,
  options?: { name?: string; timeoutMs?: number } | number | string,
): SagaStep {
  nonBlank(signalName, 'Invalid waitForSignal options', 128)
  const { name, timeoutMs } = typeof options === 'number'
    ? { name: undefined, timeoutMs: options }
    : typeof options === 'string'
      ? { name: options, timeoutMs: undefined }
      : { name: options?.name, timeoutMs: options?.timeoutMs }
  if (timeoutMs !== undefined) nonNegative(timeoutMs, 'Invalid waitForSignal options')
  return {
    ...(name !== undefined && { name: nonBlank(name, 'Invalid waitForSignal options', MAX_NAME) }),
    waitForSignal: signalName,
    ...(timeoutMs !== undefined && { timeoutMs }),
    [WAIT_STEP]: true,
  } as SagaStep
}

/** Build a pure sleep step (host-driven timer wait); alias of `waitForTimer(ms)`. */
export function sleep(delayMs: number, options?: { name?: string; timeoutMs?: number } | number | string): SagaStep {
  nonNegative(delayMs, 'Invalid sleep step')
  return waitForTimer(delayMs, options)
}

function validateConfig(config: unknown): {
  name: string
  version: string
  store: CheckpointStore
  steps: NormalizedStep[]
  authorize?: (access: SagaAccess) => MaybePromise<boolean>
  reconcile?: (context: SagaReconcileContext) => MaybePromise<unknown | null | undefined>
  now: () => number
  sleep?: (ms: number, signal?: AbortSignal) => MaybePromise<unknown>
  setTimeout?: (callback: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  compensationRetry?: SagaRetry
  maxEvents: number
} {
  if (!isPlainRecord(config)) invalid('Invalid saga configuration')
  const name = nonBlank(config.name, 'Invalid saga name', 128)
  const version = config.version === undefined ? '1' : nonBlank(config.version, 'Invalid saga version', 128)
  if (config.store !== undefined) {
    if (!isPlainRecord(config.store) || typeof config.store.read !== 'function' ||
        typeof config.store.compareAndSwap !== 'function')
      invalid('Invalid saga store')
  }
  const store = (config.store as unknown as CheckpointStore | undefined) ?? memoryCheckpointStore()
  if (!Array.isArray(config.steps) || config.steps.length === 0 || config.steps.length > 1000)
    invalid('Invalid saga steps')
  const usedNames = new Set<string>()
  const steps = config.steps.map((step, index) => normalizeStep(step, index, usedNames, 'Invalid saga step at index ' + index))
  if (config.authorize !== undefined && typeof config.authorize !== 'function') invalid('Invalid saga authorize')
  if (config.reconcile !== undefined && typeof config.reconcile !== 'function') invalid('Invalid saga reconcile')
  const timer = isPlainRecord(config.timer) ? config.timer : {}
  const clock = isPlainRecord(config.clock) ? config.clock : {}
  if (config.timer !== undefined && !isPlainRecord(config.timer)) invalid('Invalid saga timer')
  if (config.clock !== undefined && !isPlainRecord(config.clock)) invalid('Invalid saga timer')
  const now = (config.now ?? timer.now ?? clock.now) as (() => number) | undefined
  if (now !== undefined && typeof now !== 'function') invalid('Invalid saga clock')
  const sleepFn = (config.sleep ?? timer.sleep ?? clock.sleep) as ((ms: number, signal?: AbortSignal) => MaybePromise<unknown>) | undefined
  if (sleepFn !== undefined && typeof sleepFn !== 'function') invalid('Invalid saga clock')
  const setTimeoutFn = (timer.setTimeout ?? config.clock?.setTimeout) as ((callback: () => void, ms: number) => unknown) | undefined
  if (setTimeoutFn !== undefined && typeof setTimeoutFn !== 'function') invalid('Invalid saga timer')
  const clearTimeoutFn = (timer.clearTimeout ?? clock.clearTimeout) as ((handle: unknown) => void) | undefined
  if (clearTimeoutFn !== undefined && typeof clearTimeoutFn !== 'function') invalid('Invalid saga timer')
  const compensationRetry = config.compensationRetry === undefined ? undefined : validateRetry(config.compensationRetry, 'Invalid saga compensationRetry')
  let maxEvents = MAX_EVENTS_DEFAULT
  if (config.maxEvents !== undefined) {
    maxEvents = nonNegativeInteger(config.maxEvents, 'Invalid saga maxEvents')
    if (maxEvents < 1 || maxEvents > MAX_EVENTS_CAP) invalid('Invalid saga maxEvents')
  }
  return {
    name, version, store, steps,
    ...(config.authorize !== undefined && { authorize: config.authorize as (access: SagaAccess) => MaybePromise<boolean> }),
    ...(config.reconcile !== undefined && { reconcile: config.reconcile as (context: SagaReconcileContext) => MaybePromise<unknown | null | undefined> }),
    now: now ?? (() => Date.now()),
    ...(sleepFn !== undefined && { sleep: sleepFn }),
    ...(setTimeoutFn !== undefined && { setTimeout: setTimeoutFn }),
    ...(clearTimeoutFn !== undefined && { clearTimeout: clearTimeoutFn }),
    ...(compensationRetry !== undefined && { compensationRetry }),
    maxEvents,
  }
}

// ---------------------------------------------------------------------------
// Checkpoint row schema
// ---------------------------------------------------------------------------

const principalSchema = z.strictObject({
  tenant: z.string().min(1).max(MAX_ID).refine((v) => v.trim() === v && !/[\u0000-\u001f\u007f]/.test(v)),
  user: z.string().min(1).max(MAX_ID).refine((v) => v.trim() === v && !/[\u0000-\u001f\u007f]/.test(v)),
})

const eventSchema = z.strictObject({
  step: z.string().min(1).max(MAX_NAME),
  action: z.enum(['step', 'compensate', 'wait', 'reconcile', 'cancel', 'signal']),
  status: z.enum(['started', 'completed', 'failed', 'waiting', 'cancelled', 'received']),
  attempt: z.number().int().nonnegative(),
  timestamp: z.number(),
  errorCode: z.string().min(1).max(128).optional(),
})

const errorSchema = z.strictObject({
  step: z.string().min(1).max(MAX_NAME),
  phase: z.enum(['action', 'compensation', 'wait', 'reconcile', 'cancel']),
  code: z.string().min(1).max(128),
  message: z.string().max(400),
  attempt: z.number().int().nonnegative(),
})

const compensationSchema = z.strictObject({
  step: z.string().min(1).max(MAX_NAME),
  status: z.enum(['compensated', 'failed']),
  attempts: z.number().int().positive(),
  errorCode: z.string().min(1).max(128).optional(),
})

const waitSchema = z.strictObject({
  stepIndex: z.number().int().nonnegative(),
  waitIndex: z.number().int().nonnegative(),
  kind: z.enum(['timer', 'signal']),
  name: z.string().min(1).max(128).nullable(),
  dueAt: z.number().nullable(),
  timeoutAt: z.number().nullable(),
  since: z.number(),
}).nullable()

const rowSchema = z.strictObject({
  saga: z.string().min(1).max(128),
  version: z.string().min(1).max(128),
  runId: z.string().min(1).max(MAX_ID),
  owner: principalSchema,
  input: z.unknown(),
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  status: z.enum(['running', 'waiting', 'completed', 'failed', 'compensated', 'rolled_back']),
  cursor: z.number().int().nonnegative(),
  results: z.array(z.unknown()).max(1000),
  names: z.array(z.string().min(1).max(MAX_NAME)).max(1000),
  keys: z.array(z.string().min(1).max(MAX_ID)).max(1000),
  compensations: z.array(compensationSchema).max(1000),
  errors: z.array(errorSchema).max(1000),
  events: z.array(eventSchema).max(MAX_EVENTS_CAP),
  wait: waitSchema,
  signals: z.record(z.string().max(128), z.strictObject({ payload: z.unknown(), at: z.number() })),
  failedStep: z.strictObject({ index: z.number().int().nonnegative(), name: z.string().min(1).max(MAX_NAME) }).nullable(),
  attempts: z.number().int().nonnegative(),
  compensationAttempted: z.boolean(),
  cancelled: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
}).refine((row) =>
  row.cursor === row.results.length && row.cursor === row.names.length && row.cursor === row.keys.length,
{ message: 'saga cursor mismatch' })

type Row = z.infer<typeof rowSchema>

// ---------------------------------------------------------------------------
// Helpers over rows
// ---------------------------------------------------------------------------

function pushEvent(row: Row, event: Omit<SagaEvent, 'timestamp'>, timestamp: number, maxEvents: number): void {
  row.events.push({ ...event, timestamp })
  if (row.events.length > maxEvents) row.events.splice(0, row.events.length - maxEvents)
}

function errorInfo(error: unknown): { code: string; message: string } {
  if (error instanceof AppError) return { code: error.code, message: error.message.slice(0, 400) }
  if (error !== null && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string' &&
      /^[A-Z][A-Z0-9_]*$/.test((error as { code: string }).code)) {
    return {
      code: (error as { code: string }).code,
      message: (error instanceof Error ? error.message : String(error)).slice(0, 400),
    }
  }
  return {
    code: 'ACTION_FAILED',
    message: (error instanceof Error ? error.message : String(error)).slice(0, 400),
  }
}

function stepNameAt(steps: readonly NormalizedStep[], index: number): string {
  return steps[index]?.name ?? 'run'
}

function attachNamedResults(results: unknown[], names: readonly string[], outputs: Record<string, unknown>): unknown[] {
  for (let index = 0; index < names.length; index += 1) {
    try {
      Object.defineProperty(results, names[index], {
        value: results[index], enumerable: false, writable: false, configurable: true,
      })
    } catch {
      /* duplicate names are rejected at definition time */
    }
  }
  return results
}

function waitingView(row: Row, steps: readonly NormalizedStep[]): SagaWaitingFor | undefined {
  if (!row.wait) return undefined
  return {
    kind: row.wait.kind,
    step: stepNameAt(steps, row.wait.stepIndex),
    stepIndex: row.wait.stepIndex,
    ...(row.wait.name !== null && { name: row.wait.name }),
    ...(row.wait.dueAt !== null && { dueAt: row.wait.dueAt }),
    ...(row.wait.timeoutAt !== null && { timeoutAt: row.wait.timeoutAt }),
    since: row.wait.since,
  }
}

function rowResult(row: Row, steps: readonly NormalizedStep[]): SagaRunResult {
  const results = attachNamedResults(cloneValue(row.results), row.names, {})
  const outputs: Record<string, unknown> = {}
  row.names.forEach((name, index) => { outputs[name] = results[index] })
  const status: SagaFinalStatus = row.status === 'running' ? 'waiting' : row.status
  const waiting = row.status === 'waiting' || row.status === 'running' ? waitingView(row, steps) : undefined
  const step = row.status === 'waiting' && row.wait
    ? stepNameAt(steps, row.wait.stepIndex)
    : row.status === 'running'
      ? stepNameAt(steps, row.cursor)
      : row.failedStep?.name
  return {
    runId: row.runId,
    status,
    results,
    outputs,
    byStep: outputs,
    ...(row.results.length > 0 && { result: results[row.results.length - 1] }),
    ...(row.compensations.length > 0 && { compensations: cloneValue(row.compensations) }),
    ...(row.errors.length > 0 && { errors: cloneValue(row.errors) }),
    ...(waiting !== undefined && { waitingFor: waiting }),
    ...(step !== undefined && { step }),
    ...(row.attempts > 0 && { attempt: row.attempts }),
    ...(row.cancelled && { cancelled: true }),
    ...(row.status === 'compensated' && { compensated: true }),
    ...(row.status === 'rolled_back' && { rolledBack: true }),
  }
}

// ---------------------------------------------------------------------------
// createSaga
// ---------------------------------------------------------------------------

export function createSaga<I = unknown>(input: SagaConfig<I>): SagaDefinition<I> {
  const config = validateConfig(input)
  const { name, version, store, steps, authorize, reconcile, now, sleep: sleepFn, compensationRetry, maxEvents } = config
  const tenantKey = store.tenant ?? null

  function principalOf(value: unknown, defaultLocal: boolean): Principal | undefined {
    if (value === undefined || value === null) {
      if (defaultLocal) return DEFAULT_PRINCIPAL
      return undefined
    }
    if (isPlainRecord(value) && value.principal !== undefined) return identity(value.principal as Principal)
    if (isPlainRecord(value) && value.owner !== undefined) return identity(value.owner as Principal)
    if (isPlainRecord(value) && value.who !== undefined) return identity(value.who as Principal)
    if (isPlainRecord(value) && value.principal === undefined && value.owner === undefined && value.who === undefined &&
        value.tenant !== undefined && value.user !== undefined) return identity(value as unknown as Principal)
    return identity(value as Principal)
  }

  function assertStoreTenant(who: Principal): void {
    if (store.tenant !== undefined && who.tenant !== store.tenant) throw new AppError('DENIED')
  }

  async function access(who: Principal, action: SagaAccess['action'], runId: string, owner: Principal, step?: string): Promise<void> {
    if (!authorize) return
    let allowed: unknown
    try {
      allowed = await authorize({
        saga: name, name, version, runId, owner, principal: who, who,
        tenant: who.tenant, user: who.user, action,
        ...(step !== undefined && { step }),
      })
    } catch (error) {
      throw error instanceof AppError ? error : new AppError('RUNTIME_FAILED', 'saga authorization failed')
    }
    if (allowed !== true) throw new AppError('DENIED')
  }

  function keyOf(runId: string): string {
    return 'saga.v1.' + sha256([tenantKey, name, runId])
  }

  function decode(raw: string): Row {
    try {
      const parsed: unknown = JSON.parse(raw)
      const result = rowSchema.safeParse(parsed)
      if (result.success) return result.data
    } catch {
      /* never echo checkpoint content */
    }
    throw new AppError('RUNTIME_FAILED', 'invalid saga checkpoint')
  }

  async function load(runId: string): Promise<{ raw: string; row: Row } | null> {
    let raw: string | null
    try {
      raw = await store.read(keyOf(runId))
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('RUNTIME_FAILED', 'saga checkpoint read failed')
    }
    if (raw === null) return null
    const row = decode(raw)
    if (row.saga !== name || row.version !== version || row.runId !== runId)
      throw new AppError('DENIED')
    if (row.owner.tenant !== row.owner.tenant || (store.tenant !== undefined && row.owner.tenant !== store.tenant))
      throw new AppError('DENIED')
    if (row.cursor > steps.length || row.names.some((entry, index) => entry !== steps[index]?.name))
      throw new AppError('RUNTIME_FAILED', 'invalid saga checkpoint')
    return { raw, row }
  }

  async function save(raw: string | null, row: Row, finalizing = false): Promise<string> {
    row.updatedAt = now()
    let encoded: string
    try {
      encoded = JSON.stringify(row)
    } catch {
      invalid('Saga checkpoint is not JSON')
    }
    if (Buffer.byteLength(encoded) > MAX_ROW_BYTES) invalid('Saga checkpoint is too large')
    let saved: boolean
    try {
      saved = await store.compareAndSwap(keyOf(row.runId), raw, encoded)
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('RUNTIME_FAILED', 'saga checkpoint write failed')
    }
    if (!saved) {
      if (finalizing) throw new AppError('RUNTIME_FAILED', 'saga finalization conflict')
      invalid('saga checkpoint conflict')
    }
    return encoded
  }

  function newRow(runId: string, owner: Principal, inputValue: unknown, inputHash: string): Row {
    const timestamp = now()
    return {
      saga: name, version, runId, owner: { tenant: owner.tenant, user: owner.user },
      input: inputValue, inputHash,
      status: 'running', cursor: 0,
      results: [], names: [], keys: [],
      compensations: [], errors: [], events: [],
      wait: null, signals: {},
      failedStep: null, attempts: 0,
      compensationAttempted: false, cancelled: false,
      createdAt: timestamp, updatedAt: timestamp,
    }
  }

  function idempotencyKeyFor(step: NormalizedStep, row: Row, attempt: number): string {
    const base: Partial<SagaStepContext<I>> = {
      saga: name, name, version, runId: row.runId, owner: row.owner, principal: row.owner,
      input: row.input as I, step: step.name, stepName: step.name, stepIndex: row.cursor,
      attempt, results: row.results, outputs: {}, waitValues: [], now,
    }
    if (typeof step.idempotencyKey === 'function') {
      let key: unknown
      try {
        key = step.idempotencyKey(row.input as I, base)
      } catch (error) {
        if (error instanceof AppError) throw error
        invalid('Invalid saga idempotencyKey')
      }
      return nonBlank(key, 'Invalid saga idempotencyKey')
    }
    if (typeof step.idempotencyKey === 'string') return step.idempotencyKey
    return sha256([name, version, row.runId, step.name, row.input])
  }

  function retryPolicy(step: NormalizedStep, retry: SagaRetry | undefined): SagaRetry {
    return retry ?? step.retry ?? { retries: 0, backoffMs: 0 }
  }

  function shouldRetry(step: NormalizedStep, error: unknown, attempt: number, maxAttempts: number): boolean {
    if (attempt >= maxAttempts) return false
    const info = errorInfo(error)
    if (info.code === 'ABORTED') return false
    if (step.retry?.retryable) {
      try {
        return step.retry.retryable(error) === true
      } catch {
        return false
      }
    }
    if (error instanceof AppError && NON_RETRYABLE.has(error.code)) return false
    return true
  }

  function shouldRetryCompensation(step: NormalizedStep, error: unknown, attempt: number, maxAttempts: number): boolean {
    if (attempt >= maxAttempts) return false
    if (errorInfo(error).code === 'ABORTED') return false
    const policy = step.compensateRetry ?? compensationRetry
    if (policy?.retryable) {
      try {
        return policy.retryable(error) === true
      } catch {
        return false
      }
    }
    return true
  }

  function backoffWait(ms: number, callerSignal: AbortSignal | undefined): Promise<void> | undefined {
    if (ms <= 0 || !sleepFn) return undefined
    return Promise.resolve(sleepFn(ms, callerSignal)).then(() => undefined)
  }

  function timeoutHandle(callback: () => void, ms: number): { clear(): void } {
    if (config.setTimeout) {
      const handle = config.setTimeout(callback, ms)
      return { clear: () => { try { if (config.clearTimeout) config.clearTimeout(handle); else if (handle && typeof (handle as { clear?: unknown }).clear === 'function') (handle as { clear: () => void }).clear() } catch { /* best effort */ } } }
    }
    const handle = setTimeout(callback, ms)
    return { clear: () => clearTimeout(handle) }
  }

  function makeContext(
    row: Row,
    step: NormalizedStep,
    attempt: number,
    idempotencyKey: string,
    signal: AbortSignal,
    extra: { waitValue?: unknown; waitValues: unknown[]; checkAccess: () => Promise<void>; phase?: 'action' | 'reconcile' },
  ): SagaStepContext<I> {
    const outputs: Record<string, unknown> = {}
    row.names.forEach((entry, index) => { outputs[entry] = row.results[index] })
    const results = attachNamedResults(cloneValue(row.results), row.names, outputs)
    return {
      saga: name, name, version, runId: row.runId,
      owner: { tenant: row.owner.tenant, user: row.owner.user }, principal: { tenant: row.owner.tenant, user: row.owner.user },
      input: row.input as I,
      step: step.name, stepName: step.name, stepIndex: row.cursor,
      attempt, idempotencyKey, signal,
      results, outputs,
      previous: results[results.length - 1],
      ...(results.length > 0 && { last: results[results.length - 1] }),
      ...(extra.waitValue !== undefined && { waitValue: extra.waitValue, payload: extra.waitValue }),
      waitValues: extra.waitValues,
      checkAccess: extra.checkAccess,
      now,
    }
  }

  function pushFailure(row: Row, record: SagaErrorRecord): void {
    row.errors.push(record)
  }

  /**
   * Run reverse-order compensations for completed steps. Returns the number of
   * executed compensations and whether any failed.
   */
  async function compensateCompleted(
    row: Row,
    callerSignal: AbortSignal | undefined,
    failure: { error: unknown; code: string; message: string } | undefined,
    options: { authorizeSteps: boolean; phase: SagaErrorPhase },
  ): Promise<{ executed: number; failed: boolean }> {
    let executed = 0
    let failed = false
    const signal = callerSignal ?? new AbortController().signal
    for (let index = row.results.length - 1; index >= 0; index -= 1) {
      const step = steps[index]
      if (!step.compensate) continue
      const result = row.results[index]
      const policy = retryPolicy(step, step.compensateRetry ?? compensationRetry)
      const maxAttempts = 1 + policy.retries
      let attempt = 0
      let ok = false
      let lastCode = 'ACTION_FAILED'
      while (attempt < maxAttempts) {
        attempt += 1
        pushEvent(row, { step: step.name, action: 'compensate', status: 'started', attempt }, now(), maxEvents)
        const stepAbort = new AbortController()
        const combined = AbortSignal.any([signal, stepAbort.signal])
        const checkAccess = async () => {
          if (combined.aborted) throw new AppError('ABORTED')
        }
        const key = sha256(['compensate', name, version, row.runId, step.name, row.input])
        const ctx = makeContext(row, step, attempt, key, combined, { waitValues: [], checkAccess })
        try {
          if (combined.aborted) throw new AppError('ABORTED')
          const value = await step.compensate(ctx, cloneValue(result))
          if (value !== undefined) {
            // Compensation return values are not part of the saga result, but must stay bounded JSON.
            snapshotJson(value, 'Invalid saga compensation result', MAX_RESULT_BYTES)
          }
          pushEvent(row, { step: step.name, action: 'compensate', status: 'completed', attempt }, now(), maxEvents)
          row.compensations.push({ step: step.name, status: 'compensated', attempts: attempt })
          executed += 1
          ok = true
          break
        } catch (error) {
          const info = errorInfo(error)
          lastCode = info.code
          pushEvent(row, { step: step.name, action: 'compensate', status: 'failed', attempt, errorCode: info.code }, now(), maxEvents)
          if (!shouldRetryCompensation(step, error, attempt, maxAttempts)) {
            pushFailure(row, {
              step: step.name, phase: 'compensation', code: info.code,
              message: info.message, attempt,
            })
            break
          }
          const wait = backoffWait(policy.backoffMs ?? 0, callerSignal)
          if (wait) await wait
        }
      }
      if (!ok) {
        failed = true
        row.compensations.push({ step: step.name, status: 'failed', attempts: attempt, errorCode: lastCode })
        executed += 1
      }
    }
    if (executed > 0) row.compensationAttempted = true
    void failure
    void options
    return { executed, failed }
  }

  async function finishFailure(
    state: { raw: string; row: Row },
    step: NormalizedStep,
    errorRecord: Omit<SagaErrorRecord, 'step'>,
    callerSignal: AbortSignal | undefined,
    options: { cancelled?: boolean; extraErrors?: Omit<SagaErrorRecord, 'step'>[] } = {},
  ): Promise<SagaRunResult> {
    let { raw, row } = state
    row = row
    pushFailure(row, { step: step.name, ...errorRecord })
    for (const extra of options.extraErrors ?? []) pushFailure(row, { step: step.name, ...extra })
    row.failedStep = { index: row.cursor, name: step.name }
    row.wait = null
    row.attempts = 0
    row.status = 'failed'
    row.updatedAt = now()
    if (options.cancelled) row.cancelled = true
    // Persist the failure before compensating so a crash during compensation can be inspected.
    raw = await save(raw, row, true)
    const result = await compensateCompleted(row, callerSignal, {
      error: undefined, code: errorRecord.code, message: errorRecord.message,
    }, { authorizeSteps: false, phase: 'action' })
    if (options.cancelled) {
      row.status = result.failed ? 'failed' : 'rolled_back'
    } else {
      row.status = result.executed > 0 && !result.failed ? 'compensated' : 'failed'
    }
    row.updatedAt = now()
    await save(raw, row, true)
    return rowResult(row, steps)
  }

  async function runStepAction(
    state: { raw: string; row: Row },
    step: NormalizedStep,
    callerSignal: AbortSignal | undefined,
    waitValue: unknown,
    waitValues: unknown[],
    operationAction: 'run' | 'resume',
  ): Promise<{ kind: 'completed'; state: { raw: string; row: Row } } | { kind: 'failed'; result: SagaRunResult }> {
    let { raw, row } = state
    const signal = callerSignal ?? new AbortController().signal
    const policy = retryPolicy(step, step.retry)
    const maxAttempts = 1 + policy.retries
    // Per-step checks reuse the operation action (run/resume) plus the `step` field so a
    // policy that allows an operation but denies a specific step still fails closed.
    const makeCheckAccess = (currentStep: NormalizedStep, currentRow: Row, combinedSignal: AbortSignal) => async () => {
      if (combinedSignal.aborted) throw new AppError('ABORTED')
      await access(currentRow.owner, operationAction, currentRow.runId, currentRow.owner, currentStep.name)
      if (combinedSignal.aborted) throw new AppError('ABORTED')
    }
    let attempt = 0
    let finalError: unknown
    let finalInfo = { code: 'ACTION_FAILED', message: 'Saga step failed' }
    while (attempt < maxAttempts) {
      attempt += 1
      row.attempts = attempt
      const combined = new AbortController()
      const actionSignal = AbortSignal.any([signal, combined.signal])
      const checkAccess = makeCheckAccess(step, row, actionSignal)
      let key: string
      try {
        key = idempotencyKeyFor(step, row, attempt)
      } catch (error) {
        finalError = error
        finalInfo = errorInfo(error)
        pushEvent(row, { step: step.name, action: 'step', status: 'failed', attempt, errorCode: finalInfo.code }, now(), maxEvents)
        break
      }
      pushEvent(row, { step: step.name, action: 'step', status: 'started', attempt }, now(), maxEvents)
      raw = await save(raw, row, false)
      let timer: { clear(): void } | undefined
      let timeoutPromise: Promise<never> | undefined
      if (step.timeoutMs !== undefined && step.timeoutMs > 0) {
        timeoutPromise = new Promise<never>((_, reject) => {
          timer = timeoutHandle(() => {
            combined.abort()
            reject(new AppError('ABORTED', 'Saga step timed out'))
          }, step.timeoutMs!)
        })
      }
      try {
        await checkAccess()
        const ctx = makeContext(row, step, attempt, key, actionSignal, {
          ...(waitValue !== undefined && { waitValue }),
          waitValues,
          checkAccess,
        })
        if (step.action === undefined) {
          finalError = new AppError('INVALID_INPUT', 'Saga step has no action')
          throw finalError
        }
        const pending = Promise.resolve().then(() => step.action!(ctx))
        const value = timeoutPromise ? await Promise.race([pending, timeoutPromise]) : await pending
        await checkAccess()
        if (actionSignal.aborted) throw new AppError('ABORTED')
        const savedValue = snapshotJson(value, 'Invalid saga step result', MAX_RESULT_BYTES)
        timer?.clear()
        pushEvent(row, { step: step.name, action: 'step', status: 'completed', attempt }, now(), maxEvents)
        row.results.push(savedValue)
        row.names.push(step.name)
        row.keys.push(key)
        row.cursor += 1
        row.attempts = 0
        row.failedStep = null
        row.wait = null
        row.updatedAt = now()
        raw = await save(raw, row, false)
        return { kind: 'completed', state: { raw, row } }
      } catch (error) {
        timer?.clear()
        finalError = error
        const info = errorInfo(error)
        finalInfo = info
        pushEvent(row, { step: step.name, action: 'step', status: 'failed', attempt, errorCode: info.code }, now(), maxEvents)
        if (!shouldRetry(step, error, attempt, maxAttempts)) break
        const wait = backoffWait(policy.backoffMs ?? 0, signal)
        if (wait) await wait
      }
    }

    // Reconcile uncertain actions before failing/compensating; policy/abort errors are final.
    let reconcileError: Omit<SagaErrorRecord, 'step'> | undefined
    if (!NON_RETRYABLE.has(finalInfo.code)) {
      const hook = step.reconcile ?? reconcile
      if (hook) {
        const reconcileSignal = callerSignal ?? new AbortController().signal
        const key = idempotencyKeyFor(step, row, attempt)
        const outputs: Record<string, unknown> = {}
        row.names.forEach((entry, index) => { outputs[entry] = row.results[index] })
        const baseCtx = makeContext(row, step, attempt, key, reconcileSignal, {
          ...(waitValue !== undefined && { waitValue }),
          waitValues,
          checkAccess: async () => { if (reconcileSignal.aborted) throw new AppError('ABORTED') },
        })
        const context: SagaReconcileContext<I> = {
          ...baseCtx,
          results: attachNamedResults(cloneValue(row.results), row.names, outputs),
          error: finalError,
          errorCode: finalInfo.code,
          errorMessage: finalInfo.message,
          phase: 'reconcile',
        }
        try {
          const reconciled = await hook(context)
          if (reconciled !== null && reconciled !== undefined) {
            const savedValue = snapshotJson(reconciled, 'Invalid saga reconcile result', MAX_RESULT_BYTES)
            pushEvent(row, { step: step.name, action: 'reconcile', status: 'completed', attempt }, now(), maxEvents)
            row.results.push(savedValue)
            row.names.push(step.name)
            row.keys.push(key)
            row.cursor += 1
            row.attempts = 0
            row.failedStep = null
            row.wait = null
            row.updatedAt = now()
            raw = await save(raw, row, false)
            return { kind: 'completed', state: { raw, row } }
          }
        } catch (error) {
          const info = errorInfo(error)
          reconcileError = {
            phase: 'reconcile', code: info.code,
            message: info.message, attempt,
          }
        }
      }
    }
    row.updatedAt = now()
    const failed = await finishFailure(
      { raw, row },
      step,
      { phase: 'action', code: finalInfo.code, message: finalInfo.message, attempt },
      callerSignal,
      reconcileError !== undefined ? { extraErrors: [reconcileError] } : {},
    )
    return { kind: 'failed', result: failed }
  }

  async function continueRun(
    state: { raw: string; row: Row },
    callerSignal: AbortSignal | undefined,
    operationAction: 'run' | 'resume',
  ): Promise<SagaRunResult> {
    let raw = state.raw
    let row = state.row
    const signal = callerSignal ?? new AbortController().signal

    for (;;) {
      if (signal.aborted && row.status !== 'waiting') {
        // Abort before taking the next step: fail and compensate completed steps.
        if (row.cursor >= steps.length) {
          row.status = 'completed'
          await save(raw, row, true)
          return rowResult(row, steps)
        }
        const step = steps[row.cursor]
        return finishFailure({ raw, row }, step, {
          phase: 'wait', code: 'ABORTED', message: 'Saga aborted', attempt: row.attempts || 1,
        }, undefined)
      }
      if (row.cursor >= steps.length) {
        row.status = 'completed'
        row.wait = null
        row.updatedAt = now()
        await save(raw, row, true)
        return rowResult(row, steps)
      }
      const step = steps[row.cursor]
      let waitValue: unknown
      const waitValues: unknown[] = []
      let slept = false

      // 1. Waits (timer/signal) before the action, persisted so resume can continue.
      while (true) {
        let waitIndex = 0
        if (row.wait === null) {
          if (step.waits.length === 0) break
          const spec = step.waits[0]
          const timestamp = now()
          const built = buildWaitRow(row, step, spec, 0, timestamp)
          row.wait = built
          const evaluation = evaluateWait(built, row, now())
          if (evaluation.kind === 'satisfied') {
            row.wait = null
            waitIndex = 1
            waitValue = evaluation.value
            waitValues.push(evaluation.value)
          } else if (evaluation.kind === 'timeout') {
            row.wait = null
            return finishFailure({ raw, row }, step, {
              phase: 'wait', code: 'ABORTED', message: 'Saga wait timed out', attempt: 1,
            }, callerSignal)
          } else {
            row.status = 'waiting'
            pushEvent(row, { step: step.name, action: 'wait', status: 'waiting', attempt: 1 }, timestamp, maxEvents)
            raw = await save(raw, row, false)
            if (sleepFn) {
              const remaining = remainingWaitMs(built, now())
              if (remaining !== undefined && remaining > 0) {
                try {
                  await Promise.resolve(sleepFn(remaining, signal))
                } catch (error) {
                  const info = errorInfo(error)
                  return finishFailure({ raw, row }, step, {
                    phase: 'wait', code: info.code, message: info.message, attempt: 1,
                  }, callerSignal)
                }
              }
              const recheck = evaluateWait(built, row, now())
              if (recheck.kind === 'satisfied') {
                row.wait = null
                row.status = 'running'
                waitIndex = 1
                waitValue = recheck.value
                waitValues.push(recheck.value)
              } else if (recheck.kind === 'timeout') {
                row.wait = null
                return finishFailure({ raw, row }, step, {
                  phase: 'wait', code: 'ABORTED', message: 'Saga wait timed out', attempt: 1,
                }, callerSignal)
              } else {
                return rowResult(row, steps)
              }
            } else return rowResult(row, steps)
            const next = step.waits[waitIndex]
            if (next === undefined) break
            continue
          }
          const next = step.waits[waitIndex]
          if (next === undefined) break
          continue
        }
        // Existing persisted wait (resume path): evaluate, sleep once if host provides sleep, or return waiting.
        const persisted = row.wait
        const evaluation = evaluateWait(persisted, row, now())
        if (evaluation.kind === 'satisfied') {
          row.wait = null
          row.status = 'running'
          waitIndex = persisted.waitIndex + 1
          waitValue = evaluation.value
          waitValues.push(evaluation.value)
          if (waitIndex >= step.waits.length) break
          const spec = step.waits[waitIndex]
          const timestamp = now()
          const built = buildWaitRow(row, step, spec, waitIndex, timestamp)
          row.wait = built
          const nextEval = evaluateWait(built, row, now())
          if (nextEval.kind === 'satisfied') {
            row.wait = null
            waitValue = nextEval.value
            waitValues.push(nextEval.value)
            waitIndex += 1
            if (waitIndex >= step.waits.length) break
            continue
          }
          if (nextEval.kind === 'timeout') {
            row.wait = null
            return finishFailure({ raw, row }, step, {
              phase: 'wait', code: 'ABORTED', message: 'Saga wait timed out', attempt: 1,
            }, callerSignal)
          }
          row.status = 'waiting'
          pushEvent(row, { step: step.name, action: 'wait', status: 'waiting', attempt: 1 }, timestamp, maxEvents)
          raw = await save(raw, row, false)
          if (sleepFn && !slept) {
            slept = true
            const remaining = remainingWaitMs(built, now())
            if (remaining !== undefined && remaining > 0) {
              try {
                await Promise.resolve(sleepFn(remaining, signal))
              } catch (error) {
                const info = errorInfo(error)
                return finishFailure({ raw, row }, step, {
                  phase: 'wait', code: info.code, message: info.message, attempt: 1,
                }, callerSignal)
              }
            }
            const recheck = evaluateWait(built, row, now())
            if (recheck.kind === 'satisfied') {
              row.wait = null
              row.status = 'running'
              waitValue = recheck.value
              waitValues.push(recheck.value)
              waitIndex += 1
              if (waitIndex >= step.waits.length) break
              continue
            }
            if (recheck.kind === 'timeout') {
              row.wait = null
              return finishFailure({ raw, row }, step, {
                phase: 'wait', code: 'ABORTED', message: 'Saga wait timed out', attempt: 1,
              }, callerSignal)
            }
            return rowResult(row, steps)
          }
          return rowResult(row, steps)
        }
        if (evaluation.kind === 'timeout') {
          row.wait = null
          return finishFailure({ raw, row }, step, {
            phase: 'wait', code: 'ABORTED', message: 'Saga wait timed out', attempt: 1,
          }, callerSignal)
        }
        // Still waiting: try a single injected sleep, otherwise return the waiting snapshot.
        if (sleepFn && !slept) {
          slept = true
          const remaining = remainingWaitMs(persisted, now())
          if (remaining !== undefined && remaining > 0) {
            try {
              await Promise.resolve(sleepFn(remaining, signal))
            } catch (error) {
              const info = errorInfo(error)
              return finishFailure({ raw, row }, step, {
                phase: 'wait', code: info.code, message: info.message, attempt: 1,
              }, callerSignal)
            }
          }
          continue
        }
        return rowResult(row, steps)
      }

      // 2. Execute the step action (or pure wait result).
      if (step.action === undefined) {
        // Pure wait step: its result is the last waited value ({ timer: true, at } or signal payload).
        if (step.waits.length === 0) {
          return finishFailure({ raw, row }, step, {
            phase: 'action', code: 'INVALID_INPUT', message: 'Saga step has no action', attempt: 1,
          }, callerSignal)
        }
        const timestamp = now()
        const key = idempotencyKeyFor(step, row, 1)
        pushEvent(row, { step: step.name, action: 'step', status: 'started', attempt: 1 }, timestamp, maxEvents)
        const savedValue = snapshotJson(waitValue === undefined ? null : waitValue, 'Invalid saga step result', MAX_RESULT_BYTES)
        pushEvent(row, { step: step.name, action: 'step', status: 'completed', attempt: 1 }, now(), maxEvents)
        row.results.push(savedValue)
        row.names.push(step.name)
        row.keys.push(key)
        row.cursor += 1
        row.attempts = 0
        row.failedStep = null
        row.wait = null
        row.updatedAt = now()
        raw = await save(raw, row, false)
        continue
      }
      row.wait = null
      const stepState = { raw, row }
      const outcome = await runStepAction(stepState, step, callerSignal, waitValue, waitValues, operationAction)
      if (outcome.kind === 'failed') return outcome.result
      raw = outcome.state.raw
      row = outcome.state.row
      continue
    }
  }

  function buildWaitRow(
    row: Row,
    step: NormalizedStep,
    spec: NormalizedWait,
    waitIndex: number,
    timestamp: number,
  ): NonNullable<Row['wait']> {
    if (spec.kind === 'timer') {
      const dueAt = spec.delayMs !== undefined ? timestamp + spec.delayMs : spec.until!
      const timeoutMs = spec.timeoutMs
      return {
        stepIndex: row.cursor, waitIndex, kind: 'timer', name: null,
        dueAt, timeoutAt: timeoutMs === undefined ? null : timestamp + timeoutMs,
        since: timestamp,
      }
    }
    return {
      stepIndex: row.cursor, waitIndex, kind: 'signal', name: spec.name,
      dueAt: null, timeoutAt: spec.timeoutMs === undefined ? null : timestamp + spec.timeoutMs,
      since: timestamp,
    }
  }

  function evaluateWait(
    wait: NonNullable<Row['wait']>,
    row: Row,
    current: number,
  ): { kind: 'satisfied'; value: unknown } | { kind: 'waiting' } | { kind: 'timeout' } {
    if (wait.kind === 'timer') {
      if (wait.dueAt !== null && current >= wait.dueAt) {
        if (wait.timeoutAt !== null && wait.timeoutAt < wait.dueAt) return { kind: 'timeout' }
        return { kind: 'satisfied', value: { timer: true, at: current } }
      }
      if (wait.timeoutAt !== null && current >= wait.timeoutAt) return { kind: 'timeout' }
      return { kind: 'waiting' }
    }
    if (wait.name !== null && Object.hasOwn(row.signals, wait.name))
      return { kind: 'satisfied', value: row.signals[wait.name].payload }
    if (wait.timeoutAt !== null && current >= wait.timeoutAt) return { kind: 'timeout' }
    return { kind: 'waiting' }
  }

  function remainingWaitMs(wait: NonNullable<Row['wait']>, current: number): number | undefined {
    if (wait.kind === 'timer') {
      if (wait.timeoutAt !== null) return Math.max(0, Math.min(wait.dueAt!, wait.timeoutAt) - current)
      return wait.dueAt === null ? undefined : Math.max(0, wait.dueAt - current)
    }
    return wait.timeoutAt === null ? undefined : Math.max(0, wait.timeoutAt - current)
  }

  async function runNew(
    runId: string,
    owner: Principal,
    inputValue: unknown,
    inputHash: string,
    callerSignal: AbortSignal | undefined,
  ): Promise<SagaRunResult> {
    await access(owner, 'run', runId, owner)
    const row = newRow(runId, owner, inputValue, inputHash)
    let raw: string | null = null
    raw = await save(raw, row, false)
    return continueRun({ raw, row }, callerSignal, 'run')
  }

  async function withExisting(
    runId: string,
    options: { principal?: unknown } | Principal | undefined,
    action: 'run' | 'resume' | 'status' | 'events' | 'cancel' | 'rollback' | 'signal',
    callerSignal: AbortSignal | undefined,
  ): Promise<{ raw: string; row: Row; who: Principal | undefined } | null> {
    const who = principalOf(options, false)
    if (who !== undefined) {
      assertStoreTenant(who)
    }
    const loaded = await load(runId)
    if (loaded === null) {
      if (action === 'run') return null
      throw new AppError('DENIED')
    }
    if (who !== undefined) {
      if (loaded.row.owner.tenant !== who.tenant || loaded.row.owner.user !== who.user)
        throw new AppError('DENIED')
      await access(who, action, runId, loaded.row.owner)
    }
    return { ...loaded, who }
  }

  async function run(
    input: I,
    options?: SagaRunOptions<I> | Principal,
  ): Promise<SagaRunResult> {
    const opts = isPlainRecord(options) && !(isPlainRecord(options) && options.tenant !== undefined && options.user !== undefined)
      ? (options as SagaRunOptions<I>)
      : options === undefined ? {} : { principal: options as Principal }
    const who = principalOf(opts, true)!
    assertStoreTenant(who)
    const runId = nonBlank(opts.runId ?? opts.idempotencyKey ?? randomUUID(), 'Invalid saga runId')
    const value = snapshotJson(input, 'Invalid saga input', MAX_INPUT_BYTES)
    const inputHash = sha256(value)
    const existing = await load(runId)
    if (existing !== null) {
      if (existing.row.owner.tenant !== who.tenant || existing.row.owner.user !== who.user)
        throw new AppError('DENIED')
      if (existing.row.inputHash !== inputHash) invalid('Saga run input mismatch')
      await access(who, 'run', runId, existing.row.owner)
      return resumeLoaded({ raw: existing.raw, row: existing.row }, opts.signal, who, 'run')
    }
    return runNew(runId, who, value, inputHash, opts.signal)
  }

  async function resumeLoaded(
    state: { raw: string; row: Row },
    callerSignal: AbortSignal | undefined,
    who: Principal | undefined,
    operationAction: 'run' | 'resume' = 'resume',
  ): Promise<SagaRunResult> {
    let { raw, row } = state
    if (callerSignal?.aborted && row.status !== 'waiting' && row.status !== 'completed') {
      if (row.cursor >= steps.length) {
        row.status = 'completed'
        await save(raw, row, true)
        return rowResult(row, steps)
      }
      return finishFailure({ raw, row }, steps[row.cursor], {
        phase: 'wait', code: 'ABORTED', message: 'Saga aborted', attempt: row.attempts || 1,
      }, undefined)
    }
    if (row.status === 'completed' || row.status === 'compensated' || row.status === 'rolled_back')
      return rowResult(row, steps)
    if (row.status === 'failed') {
      if (row.compensationAttempted) return rowResult(row, steps)
      // Retry the failed step; completed steps are skipped.
      row.status = 'running'
      row.failedStep = null
      row.wait = null
      row.attempts = 0
      row.updatedAt = now()
      raw = await save(raw, row, false)
      return continueRun({ raw, row }, callerSignal, 'resume')
    }
    // waiting / running: continue from the checkpoint (wait evaluation happens in continueRun).
    if (row.status === 'waiting') row.status = 'running'
    else if (row.status === 'running' && row.wait === null && row.cursor >= steps.length) {
      row.status = 'completed'
      await save(raw, row, true)
      return rowResult(row, steps)
    }
    row.updatedAt = now()
    void who
    return continueRun({ raw, row }, callerSignal, 'resume')
  }

  async function resume(
    runId: string,
    options?: SagaResumeOptions | Principal,
  ): Promise<SagaRunResult> {
    const id = nonBlank(runId, 'Invalid saga runId')
    const who = principalOf(options, false)
    if (who !== undefined) assertStoreTenant(who)
    const loaded = await load(id)
    if (loaded === null) throw new AppError('DENIED')
    if (who !== undefined) {
      if (loaded.row.owner.tenant !== who.tenant || loaded.row.owner.user !== who.user)
        throw new AppError('DENIED')
      await access(who, 'resume', id, loaded.row.owner)
    }
    return resumeLoaded(loaded, (options as SagaResumeOptions)?.signal, who, 'resume')
  }

  async function status(
    runId: string,
    options?: SagaResumeOptions | Principal,
  ): Promise<SagaRunResult> {
    const id = nonBlank(runId, 'Invalid saga runId')
    const state = await withExisting(id, options, 'status', undefined)
    if (state === null) throw new AppError('DENIED')
    return rowResult(state.row, steps)
  }

  async function events(
    runId: string,
    options?: SagaResumeOptions | Principal,
  ): Promise<SagaEvent[]> {
    const id = nonBlank(runId, 'Invalid saga runId')
    const state = await withExisting(id, options, 'events', undefined)
    if (state === null) throw new AppError('DENIED')
    return cloneValue(state.row.events)
  }

  async function cancelInternal(
    runId: string,
    options: SagaResumeOptions | Principal | undefined,
    action: 'cancel' | 'rollback',
  ): Promise<SagaRunResult> {
    const id = nonBlank(runId, 'Invalid saga runId')
    const state = await withExisting(id, options, action, (options as SagaResumeOptions)?.signal)
    if (state === null) throw new AppError('DENIED')
    let { raw, row } = state
    if (row.status === 'rolled_back') return rowResult(row, steps)
    const callerSignal = (options as SagaResumeOptions | undefined)?.signal
    row.cancelled = true
    row.wait = null
    row.attempts = 0
    const timestamp = now()
    pushEvent(row, {
      step: row.cursor < steps.length ? stepNameAt(steps, row.cursor) : 'run',
      action: 'cancel', status: 'cancelled', attempt: 1,
    }, timestamp, maxEvents)
    row.updatedAt = timestamp
    raw = await save(raw, row, false)
    const result = await compensateCompleted(row, callerSignal, {
      error: undefined, code: 'ABORTED', message: 'Saga cancelled',
    }, { authorizeSteps: false, phase: 'cancel' })
    row.status = result.failed ? 'failed' : 'rolled_back'
    row.updatedAt = now()
    await save(raw, row, true)
    return rowResult(row, steps)
  }

  async function signal(
    runId: string,
    name: string,
    payload?: unknown,
    options?: SagaResumeOptions | Principal,
  ): Promise<SagaRunResult> {
    const id = nonBlank(runId, 'Invalid saga runId')
    const signalName = nonBlank(name, 'Invalid saga signal name', 128)
    const signalPayload = snapshotJson(payload, 'Invalid saga signal payload', MAX_SIGNAL_BYTES)
    const state = await withExisting(id, options, 'signal', undefined)
    if (state === null) throw new AppError('DENIED')
    let { raw, row } = state
    if (Object.hasOwn(row.signals, signalName)) return rowResult(row, steps)
    if (Object.keys(row.signals).length >= MAX_SIGNALS) invalid('Too many saga signals')
    const timestamp = now()
    row.signals[signalName] = { payload: signalPayload, at: timestamp }
    pushEvent(row, {
      step: row.cursor < steps.length ? stepNameAt(steps, row.cursor) : 'run',
      action: 'signal', status: 'received', attempt: 1,
    }, timestamp, maxEvents)
    row.updatedAt = timestamp
    raw = await save(raw, row, false)
    void raw
    return rowResult(row, steps)
  }

  return Object.freeze({
    name,
    version,
    stepNames: Object.freeze(steps.map((step) => step.name)),
    run,
    resume,
    status,
    cancel: (runId: string, options?: SagaResumeOptions | Principal) => cancelInternal(runId, options, 'cancel'),
    rollback: (runId: string, options?: SagaResumeOptions | Principal) => cancelInternal(runId, options, 'rollback'),
    signal,
    events,
  })
}

/** Alias of `createSaga`. */
export const defineSaga = createSaga
