import { GuardrailError, type GuardrailErrorCode } from './errors.js'
import { identity, type GuardrailPrincipal } from './principal.js'

export type MaybePromise<T> = T | Promise<T>

export const MAX_ARGS_BYTES = 8 * 1024
export const MAX_OUTPUT_BYTES = 16 * 1024
export const MAX_OUTPUT_BYTES_LIMIT = 64 * 1024
export const MAX_SUMMARY_CHARS = 512
export const MAX_IDEMPOTENCY_KEY_CHARS = 256
export const DEFAULT_TIMEOUT_MS = 15_000
export const MAX_TIMEOUT_MS = 60_000
export const MAX_AUDIT_EVENTS = 500
export const MAX_APPROVALS = 500
export const MAX_TOOLS = 200
export const MAX_TOOL_PAGES = 20
export const MAX_TOOL_NAME = 128
export const MAX_TOOL_DESCRIPTION = 2048
export const MAX_TOOL_POLICY_NAMES = 64
export const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/
export const SECRET_KEY = /(?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|session[-_]?id)/i

export function fail(code: GuardrailErrorCode, detail?: string): never {
  throw new GuardrailError(code, detail)
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Non-narrowing plain-object assertion for already-typed option objects. */
export function assertPlainObject(value: unknown, detail: string): void {
  if (!isPlainObject(value)) fail('INVALID_INPUT', detail)
}

export function cloneJson<T>(value: T, code: GuardrailErrorCode = 'INVALID_INPUT', detail?: string): T {
  let text: string | undefined
  try {
    text = JSON.stringify(value)
  } catch {
    fail(code, detail)
  }
  if (typeof text !== 'string') fail(code, detail)
  try {
    return JSON.parse(text) as T
  } catch {
    fail(code, detail)
  }
}

export function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

export function boundedString(value: unknown, max: number, detail: string, code: GuardrailErrorCode = 'INVALID_INPUT'): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    fail(code, detail)
  return value
}

/** Measure an output value: strings are measured as raw UTF-8 bytes; other JSON values as serialized JSON. */
export function measureOutput(value: unknown, maxBytes: number): void {
  if (value === undefined) fail('INVALID_OUTPUT', 'Missing output')
  let text: string | undefined
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    fail('INVALID_OUTPUT', 'Output is not JSON-serializable')
  }
  if (typeof text !== 'string') fail('INVALID_OUTPUT', 'Output is not JSON-serializable')
  if (byteLength(text) > maxBytes) fail('INVALID_OUTPUT', 'Output exceeds limit')
}

export interface NormalizeArgsOptions {
  maxArgsBytes: number
}

/** Validate and clone plain JSON object arguments; bounds fail closed. */
export function normalizeArgs(input: unknown, maxArgsBytes: number): Record<string, unknown> {
  const snapshot = cloneJson(input, 'INVALID_INPUT', 'Invalid tool arguments')
  if (!isPlainObject(snapshot)) fail('INVALID_INPUT', 'Invalid tool arguments')
  const text = JSON.stringify(snapshot)
  if (byteLength(text) > maxArgsBytes) fail('INVALID_INPUT', 'Tool arguments exceed limit')
  return snapshot
}

/** Demo-only default: args.idempotencyKey, else 'order:' + args.orderId. Hosts should supply a callback. */
export function defaultIdempotencyKey(_tool: string, args: Record<string, unknown>, _principal: unknown): string | undefined {
  if (typeof args.idempotencyKey === 'string' && args.idempotencyKey.trim()) return args.idempotencyKey.trim()
  if (typeof args.orderId === 'string' && args.orderId.trim()) return 'order:' + args.orderId.trim()
  return undefined
}

export function validateIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !IDEMPOTENCY_PATTERN.test(value))
    fail('INVALID_INPUT', 'Missing or invalid business idempotency key')
  return value
}

export function normalizeLimits(options: {
  maxOutputBytes?: number
  maxArgsBytes?: number
  maxApprovals?: number
  maxAuditEvents?: number
}): { maxOutputBytes: number; maxArgsBytes: number; maxApprovals: number; maxAuditEvents: number } {
  const maxOutputBytes = options.maxOutputBytes === undefined ? MAX_OUTPUT_BYTES : options.maxOutputBytes
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 256 || maxOutputBytes > MAX_OUTPUT_BYTES_LIMIT)
    fail('INVALID_INPUT', 'Invalid output limit')
  const maxArgsBytes = options.maxArgsBytes === undefined ? MAX_ARGS_BYTES : options.maxArgsBytes
  if (!Number.isInteger(maxArgsBytes) || maxArgsBytes < 128 || maxArgsBytes > MAX_OUTPUT_BYTES_LIMIT)
    fail('INVALID_INPUT', 'Invalid argument limit')
  const maxApprovals = options.maxApprovals === undefined ? MAX_APPROVALS : options.maxApprovals
  if (!Number.isInteger(maxApprovals) || maxApprovals < 1 || maxApprovals > 10_000)
    fail('INVALID_INPUT', 'Invalid approval limit')
  const maxAuditEvents = options.maxAuditEvents === undefined ? MAX_AUDIT_EVENTS : options.maxAuditEvents
  if (!Number.isInteger(maxAuditEvents) || maxAuditEvents < 1 || maxAuditEvents > 10_000)
    fail('INVALID_INPUT', 'Invalid audit limit')
  return { maxOutputBytes, maxArgsBytes, maxApprovals, maxAuditEvents }
}

/** Resolve a host-bound principal or a context-provided one; invalid/missing identity fails with DENIED. */
export async function resolveBoundPrincipal<C = unknown>(
  bound: GuardrailPrincipal | ((context: C) => MaybePromise<GuardrailPrincipal>) | undefined,
  context?: C,
  fallback?: unknown,
): Promise<GuardrailPrincipal> {
  const value = bound === undefined ? (fallback === undefined ? undefined : fallback) : typeof bound === 'function' ? await bound(context as C) : bound
  return identity(value)
}
