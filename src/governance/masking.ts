import { createHash, timingSafeEqual } from 'node:crypto'
import { AppError } from '../contracts/errors.js'
import type { ToolMiddleware, ToolMiddlewareContext } from '../runtime/middleware.js'

/** How a matched sensitive field is transformed. */
export type MaskAction = 'redact' | 'mask_keep_tail' | 'keep_tail' | 'hash' | 'drop'

/** Replacement literal used by `'redact'` and fail-closed fallbacks. */
export const REDACTED_MASK_LITERAL = '[REDACTED]'

/** Configures masking for a field name (any depth) or dot-separated path. */
export interface FieldMaskRule {
  /** Field name (matches at any depth) or dot-separated path (e.g. `"customer.phone"`). */
  readonly field: string
  /** Transformation applied to matched field values. */
  readonly action: MaskAction
  /** Number of trailing Unicode code points kept when action is `'mask_keep_tail'` or `'keep_tail'`. */
  readonly keepTail?: number
}

/** Object input form accepted by {@link createFieldMaskingPolicy}. */
export interface FieldMaskingPolicyInput {
  readonly rules: readonly FieldMaskRule[]
}

/** Immutable field-masking policy applied recursively without mutating inputs. */
export interface FieldMaskingPolicy {
  readonly rules: readonly FieldMaskRule[]
  /** Recursively mask objects and arrays inside `value` without mutating `value`. */
  maskValue(value: unknown): unknown
  /** Recursively mask a plain object without mutating `data`. */
  maskObject<T extends Record<string, unknown>>(data: T): Record<string, unknown>
}

/** Options for {@link fieldMasking} tool middleware. */
export interface FieldMaskingMiddlewareOptions {
  /** Optional middleware name (1..64 chars). Defaults to `'fieldMasking'`. */
  name?: string
  /** Static policy applied to every tool output. Mutually exclusive with `resolve`. */
  policy?: FieldMaskingPolicy
  /** Per-call policy resolver. Throwing or returning an invalid value fails closed with `AppError('DENIED')`. */
  resolve?: (
    ctx: ToolMiddlewareContext,
  ) => FieldMaskingPolicy | null | undefined | Promise<FieldMaskingPolicy | null | undefined>
}

type JsonRecord = Record<string, unknown>

const ALLOWED_RULE_KEYS = ['field', 'action', 'keepTail'] as const
const ALLOWED_MW_KEYS = ['name', 'policy', 'resolve'] as const

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainObject(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\u0000')
}

function boundedName(value: unknown, detail: string): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 64 ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    invalid(detail)
  }
  return value
}

function checkKeys(value: object, allowed: readonly string[], detail: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid(detail)
  }
}

function setOwnProperty(target: JsonRecord, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

function isFieldMaskingPolicy(value: unknown): value is FieldMaskingPolicy {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as FieldMaskingPolicy).rules) &&
    typeof (value as FieldMaskingPolicy).maskValue === 'function' &&
    typeof (value as FieldMaskingPolicy).maskObject === 'function'
  )
}

function validateRule(raw: unknown): FieldMaskRule {
  if (!isPlainObject(raw)) invalid('mask rule must be an object')
  checkKeys(raw, ALLOWED_RULE_KEYS, 'invalid mask rule field')
  if (!validText(raw.field)) invalid('mask rule field required')

  const action = raw.action
  switch (action) {
    case 'redact':
    case 'hash':
    case 'drop': {
      if (raw.keepTail !== undefined) {
        if (!Number.isInteger(raw.keepTail) || (raw.keepTail as number) < 0) {
          invalid('mask keepTail must be non-negative')
        }
      }
      return Object.freeze({
        field: raw.field,
        action,
        ...(raw.keepTail !== undefined && { keepTail: raw.keepTail as number }),
      })
    }
    case 'mask_keep_tail':
    case 'keep_tail': {
      const keepTail = raw.keepTail
      if (keepTail !== undefined && (!Number.isInteger(keepTail) || (keepTail as number) < 0)) {
        invalid('mask keepTail must be non-negative')
      }
      return Object.freeze({
        field: raw.field,
        action,
        ...(keepTail !== undefined && { keepTail: keepTail as number }),
      })
    }
    default:
      invalid('invalid mask action')
  }
}

function matchRule(rules: readonly FieldMaskRule[], key: string, path: string): FieldMaskRule | undefined {
  for (const rule of rules) {
    if (rule.field.includes('.')) {
      if (rule.field === path) return rule
    } else if (rule.field === key) {
      return rule
    }
  }
  return undefined
}

function applyMaskAction(rule: FieldMaskRule, value: unknown): unknown {
  switch (rule.action) {
    case 'redact':
      return REDACTED_MASK_LITERAL
    case 'mask_keep_tail':
    case 'keep_tail': {
      if (value === null || value === undefined) return REDACTED_MASK_LITERAL
      const text = typeof value === 'string' ? value : String(value)
      const runes = Array.from(text)
      const keepTail = rule.keepTail ?? 0
      if (keepTail <= 0) return REDACTED_MASK_LITERAL
      if (runes.length <= keepTail) return '*'.repeat(runes.length)
      return '*'.repeat(runes.length - keepTail) + runes.slice(runes.length - keepTail).join('')
    }
    case 'hash': {
      const payload =
        typeof value === 'string' ? Buffer.from(value, 'utf8') : canonicalValueBytes(value)
      return 'sha256:' + createHash('sha256').update(payload).digest('hex')
    }
    case 'drop':
      return undefined
    default:
      // Fail closed on unrecognized actions.
      return REDACTED_MASK_LITERAL
  }
}

function maskObjectAt(
  rules: readonly FieldMaskRule[],
  data: JsonRecord,
  prefix: string,
  seen: WeakSet<object>,
): JsonRecord {
  if (seen.has(data)) invalid('circular reference in masked value')
  seen.add(data)
  try {
    const out: JsonRecord = {}
    for (const key of Object.keys(data)) {
      const path = prefix ? `${prefix}.${key}` : key
      const val = data[key]
      const rule = matchRule(rules, key, path)
      if (rule) {
        if (rule.action === 'drop') continue
        setOwnProperty(out, key, applyMaskAction(rule, val))
        continue
      }
      setOwnProperty(out, key, maskValueAt(rules, val, path, seen))
    }
    return out
  } finally {
    seen.delete(data)
  }
}

function maskValueAt(
  rules: readonly FieldMaskRule[],
  value: unknown,
  path: string,
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) {
    if (seen.has(value)) invalid('circular reference in masked value')
    seen.add(value)
    try {
      return value.map((item) => maskValueAt(rules, item, path, seen))
    } finally {
      seen.delete(value)
    }
  }
  if (isPlainObject(value)) {
    return maskObjectAt(rules, value, path, seen)
  }
  return value
}

/**
 * Validate rules and construct an immutable {@link FieldMaskingPolicy}.
 *
 * Accepts an array of rules, `{ rules }`, or variadic rules.
 */
export function createFieldMaskingPolicy(
  rulesOrOptions: readonly FieldMaskRule[] | FieldMaskingPolicyInput,
): FieldMaskingPolicy
export function createFieldMaskingPolicy(...rules: FieldMaskRule[]): FieldMaskingPolicy
export function createFieldMaskingPolicy(...args: unknown[]): FieldMaskingPolicy {
  let rawRules: readonly unknown[]
  if (args.length === 0) {
    rawRules = []
  } else if (args.length === 1 && Array.isArray(args[0])) {
    rawRules = args[0]
  } else if (args.length === 1 && isPlainObject(args[0]) && 'rules' in args[0]) {
    checkKeys(args[0], ['rules'], 'invalid field masking policy')
    if (!Array.isArray(args[0].rules)) invalid('mask policy rules must be an array')
    rawRules = args[0].rules
  } else {
    rawRules = args
  }

  const rules = Object.freeze(rawRules.map(validateRule))

  const policy: FieldMaskingPolicy = {
    rules,
    maskValue(value: unknown): unknown {
      return maskValueAt(rules, value, '', new WeakSet<object>())
    },
    maskObject<T extends Record<string, unknown>>(data: T): Record<string, unknown> {
      if (!isPlainObject(data)) invalid('maskObject requires a plain object')
      return maskObjectAt(rules, data, '', new WeakSet<object>())
    },
  }
  return Object.freeze(policy)
}

function resolveRules(policyOrRules: FieldMaskingPolicy | readonly FieldMaskRule[]): readonly FieldMaskRule[] {
  if (isFieldMaskingPolicy(policyOrRules)) return policyOrRules.rules
  if (Array.isArray(policyOrRules)) return createFieldMaskingPolicy(policyOrRules).rules
  invalid('expected a FieldMaskingPolicy or array of FieldMaskRule')
}

/** Recursively mask objects and arrays inside `value` without mutating `value`. */
export function maskValue(
  policy: FieldMaskingPolicy | readonly FieldMaskRule[],
  value: unknown,
): unknown {
  const rules = resolveRules(policy)
  return maskValueAt(rules, value, '', new WeakSet<object>())
}

/** Recursively mask a plain object without mutating `data`. */
export function maskObject<T extends Record<string, unknown>>(
  policy: FieldMaskingPolicy | readonly FieldMaskRule[],
  data: T,
): Record<string, unknown> {
  const rules = resolveRules(policy)
  if (!isPlainObject(data)) invalid('maskObject requires a plain object')
  return maskObjectAt(rules, data, '', new WeakSet<object>())
}

function canonicalizeValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'function' || typeof value === 'symbol') return String(value)

  if (typeof value === 'object') {
    if (seen.has(value)) invalid('circular reference in canonical value')
    seen.add(value)
    try {
      if (value instanceof Date) return value.toISOString()
      if (Array.isArray(value)) {
        return value.map((item) => canonicalizeValue(item, seen))
      }
      if (value instanceof Map) {
        const entries = Array.from(value.entries()).map(
          ([k, v]) => [String(k), v] as const,
        )
        entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        const out: JsonRecord = {}
        for (const [k, v] of entries) {
          setOwnProperty(out, k, canonicalizeValue(v, seen))
        }
        return out
      }
      if (value instanceof Set) {
        return Array.from(value).map((item) => canonicalizeValue(item, seen))
      }
      if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
        const jsonVal = (value as { toJSON: () => unknown }).toJSON()
        if (jsonVal !== value) return canonicalizeValue(jsonVal, seen)
      }
      const source = value as JsonRecord
      const out: JsonRecord = {}
      for (const key of Object.keys(source).sort()) {
        const entry = source[key]
        if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') {
          continue
        }
        setOwnProperty(out, key, canonicalizeValue(entry, seen))
      }
      return out
    } finally {
      seen.delete(value)
    }
  }
  return String(value)
}

function canonicalValueBytes(value: unknown): Buffer {
  const normalized = canonicalizeValue(value, new WeakSet<object>())
  return Buffer.from(JSON.stringify(normalized), 'utf8')
}

/**
 * Compute a deterministic canonical SHA-256 hex digest over `parts`.
 *
 * Key order in plain objects is normalized lexicographically so equivalent
 * policy structures produce identical fingerprints across TS and Go SDKs.
 */
export function policyFingerprint(...parts: unknown[]): string {
  const data = canonicalValueBytes(parts)
  return createHash('sha256').update(data).digest('hex')
}

/**
 * Compare `expected` and `actual` fingerprints in constant time.
 *
 * Throws `AppError('DENIED')` if either value is empty/invalid or they do not match.
 */
export function verifyPolicyFingerprint(expected: string, actual: string): void {
  if (!validText(expected) || !validText(actual)) {
    throw new AppError('DENIED', 'policy fingerprint mismatch')
  }
  const expectedBuf = Buffer.from(expected, 'utf8')
  const actualBuf = Buffer.from(actual, 'utf8')
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    throw new AppError('DENIED', 'policy fingerprint mismatch')
  }
}

/**
 * Tool middleware compatible with `wrapTool` that masks JSON tool outputs
 * before they reach the model or UI.
 *
 * Accepts a static {@link FieldMaskingPolicy}, a per-call resolver function,
 * or {@link FieldMaskingMiddlewareOptions}. Resolver errors fail closed with
 * `AppError('DENIED')`.
 */
export function fieldMasking(
  policyOrResolverOrOptions:
    | FieldMaskingPolicy
    | ((
        ctx: ToolMiddlewareContext,
      ) => FieldMaskingPolicy | null | undefined | Promise<FieldMaskingPolicy | null | undefined>)
    | FieldMaskingMiddlewareOptions,
): ToolMiddleware {
  let name = 'fieldMasking'
  let staticPolicy: FieldMaskingPolicy | undefined
  let resolve: FieldMaskingMiddlewareOptions['resolve']

  if (isFieldMaskingPolicy(policyOrResolverOrOptions)) {
    staticPolicy = policyOrResolverOrOptions
  } else if (typeof policyOrResolverOrOptions === 'function') {
    resolve = policyOrResolverOrOptions
  } else if (isPlainObject(policyOrResolverOrOptions)) {
    checkKeys(policyOrResolverOrOptions, ALLOWED_MW_KEYS, 'Invalid fieldMasking middleware')
    if (policyOrResolverOrOptions.name !== undefined) {
      name = boundedName(policyOrResolverOrOptions.name, 'Invalid fieldMasking middleware')
    }
    const hasPolicy = policyOrResolverOrOptions.policy !== undefined
    const hasResolve = policyOrResolverOrOptions.resolve !== undefined
    if (hasPolicy === hasResolve) {
      invalid('Invalid fieldMasking middleware')
    }
    if (hasPolicy) {
      if (!isFieldMaskingPolicy(policyOrResolverOrOptions.policy)) {
        invalid('Invalid fieldMasking middleware')
      }
      staticPolicy = policyOrResolverOrOptions.policy
    } else {
      if (typeof policyOrResolverOrOptions.resolve !== 'function') {
        invalid('Invalid fieldMasking middleware')
      }
      resolve = policyOrResolverOrOptions.resolve as FieldMaskingMiddlewareOptions['resolve']
    }
  } else {
    invalid('Invalid fieldMasking middleware')
  }

  return {
    name,
    async wrap(ctx, next) {
      if (ctx.signal.aborted) throw new AppError('ABORTED')

      let activePolicy: FieldMaskingPolicy | null | undefined = staticPolicy
      if (resolve) {
        try {
          activePolicy = await resolve(ctx)
        } catch (error) {
          if (ctx.signal.aborted) throw new AppError('ABORTED')
          if (error instanceof AppError) throw new AppError(error.code, ctx.tool)
          throw new AppError('DENIED', ctx.tool)
        }
        if (activePolicy !== null && activePolicy !== undefined && !isFieldMaskingPolicy(activePolicy)) {
          throw new AppError('DENIED', ctx.tool)
        }
      }

      const result = await next()
      if (!activePolicy || activePolicy.rules.length === 0) return result

      let decoded: unknown
      try {
        decoded = JSON.parse(result)
      } catch {
        // Non-JSON plain text tool output is returned unchanged (aligned with Go SDK).
        return result
      }

      const masked = activePolicy.maskValue(decoded)
      const encoded = JSON.stringify(masked)
      if (typeof encoded !== 'string') {
        throw new AppError('INVALID_OUTPUT', ctx.tool)
      }
      return encoded
    },
  }
}
