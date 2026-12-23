import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { tool } from '../runtime/tool.js'
import { buildCapabilityInputSchema } from './schema.js'
import type {
  CapabilityApprovalContext,
  CapabilityApprovalOptions,
  CapabilityApprovalReview,
  CapabilityProvider,
} from './types.js'

/** Hard bound for the JSON-encoded text output of a capability write tool (tool() allows 64 KiB). */
const MAX_OUTPUT_BYTES = 63_000
/** Raw byte bound before JSON escaping, leaving headroom for quotes/newlines/control escapes. */
const MAX_TEXT_BYTES = 30_000
/** Bound for the requester-visible approval summary (the tool runtime also enforces 2048). */
const MAX_SUMMARY_CHARS = 2048
/** Bound for the args JSON excerpt inside the default approval summary. */
const MAX_ARGS_SUMMARY_CHARS = 200
const TRUNCATED = '\n…[truncated]'

function invalidApproval(): never {
  throw new AppError('INVALID_INPUT', 'Invalid capability approval options')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Validated runtime approval wiring. A missing or non-function reviewer is not a
 * construction error: approval-classified tools are blocked fail-closed instead, so
 * capability listing stays usable.
 */
export interface ResolvedCapabilityApproval {
  configured: boolean
  reviewer?: CapabilityApprovalOptions['reviewer']
  reconcile?: CapabilityApprovalOptions['reconcile']
  summary?: CapabilityApprovalOptions['summary']
}

/** Validate runtime approval options; malformed optional callbacks fail closed. */
export function resolveCapabilityApprovalOptions(value: unknown): ResolvedCapabilityApproval {
  if (value === undefined || value === null) return { configured: false }
  if (!isPlainRecord(value)) throw invalidApproval()
  if (value.summary !== undefined && value.summary !== null && typeof value.summary !== 'function')
    throw invalidApproval()
  if (value.reconcile !== undefined && value.reconcile !== null && typeof value.reconcile !== 'function')
    throw invalidApproval()
  const reviewer =
    typeof value.reviewer === 'function'
      ? (value.reviewer as CapabilityApprovalOptions['reviewer'])
      : undefined
  return {
    configured: reviewer !== undefined,
    ...(reviewer !== undefined ? { reviewer } : {}),
    ...(value.reconcile !== undefined && value.reconcile !== null
      ? { reconcile: value.reconcile as CapabilityApprovalOptions['reconcile'] }
      : {}),
    ...(value.summary !== undefined && value.summary !== null
      ? { summary: value.summary as CapabilityApprovalOptions['summary'] }
      : {}),
  }
}

function clipText(value: string, max: number): string {
  if (value.length <= max) return value
  if (max <= 3) return value.slice(0, max)
  return value.slice(0, max - 3) + '...'
}

/**
 * Requester-visible approval text: the host `summary` hook when it returns a
 * non-blank string, otherwise `Approve <tool>` plus a bounded args JSON excerpt.
 * Never throws: a broken summary hook falls back to the bounded default.
 */
export function capabilityApprovalSummary(
  approval: ResolvedCapabilityApproval,
  toolName: string,
  args: Record<string, unknown>,
): string {
  if (approval.summary) {
    try {
      const custom = approval.summary(toolName, args)
      if (typeof custom === 'string' && custom.trim().length > 0)
        return clipText(custom.trim(), MAX_SUMMARY_CHARS)
    } catch {
      // Fall back to the bounded default summary.
    }
  }
  let argsText = ''
  try {
    argsText = JSON.stringify(args) ?? ''
  } catch {
    argsText = ''
  }
  if (argsText.length > MAX_ARGS_SUMMARY_CHARS)
    argsText = argsText.slice(0, MAX_ARGS_SUMMARY_CHARS - 3) + '...'
  const base = argsText === '' || argsText === '{}'
    ? 'Approve ' + toolName
    : 'Approve ' + toolName + ' ' + argsText
  return clipText(base, MAX_SUMMARY_CHARS)
}

/**
 * Bound plugin text for a write tool so the tool runtime's `encode` (z.string() +
 * JSON.stringify + 64 KiB) always succeeds, even for escaping-heavy text. Truncation
 * keeps an explicit marker; the text stays a string (never truncated mid-JSON).
 */
export function boundCapabilityOutput(text: unknown, toolName: string): string {
  if (typeof text !== 'string') throw new AppError('INVALID_OUTPUT', toolName)
  const fits = (value: string) =>
    Buffer.byteLength(value, 'utf8') <= MAX_TEXT_BYTES &&
    Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_OUTPUT_BYTES
  if (fits(text)) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(text.slice(0, middle) + TRUNCATED)) low = middle
    else high = middle - 1
  }
  if (low > 0) return text.slice(0, low) + TRUNCATED
  // Degenerate budget for extremely escaping-heavy text: emit only the fitting prefix.
  let prefixLow = 0
  let prefixHigh = text.length
  while (prefixLow < prefixHigh) {
    const middle = Math.ceil((prefixLow + prefixHigh) / 2)
    if (fits(text.slice(0, middle))) prefixLow = middle
    else prefixHigh = middle - 1
  }
  return text.slice(0, prefixLow)
}

type CapabilityReceipt = { status: 'completed'; output: string } | { status: 'failed' } | null

function boundedReceipt(receipt: unknown, toolName: string): CapabilityReceipt {
  if (receipt === null || receipt === undefined) return null
  if (!isPlainRecord(receipt)) throw new AppError('INVALID_OUTPUT', toolName)
  if (receipt.status === 'failed') return { status: 'failed' }
  if (receipt.status === 'completed')
    return { status: 'completed', output: boundCapabilityOutput(receipt.output, toolName) }
  throw new AppError('INVALID_OUTPUT', toolName)
}

export interface CapabilityWriteToolSpec {
  /** Canonical (possibly aliased) model-facing tool name. */
  name: string
  description: string
  /** Compiled parameter map (also exposed as the tool's JSON Schema parameters). */
  parameters: Record<string, unknown>
  /** App scope for policy resolution. */
  app?: string
  /** Original declared name passed to the provider (differs when a collision alias was assigned). */
  invokeName: string
  provider: CapabilityProvider
  /** Policy + host authorization check; returns false (or throws) when denied. */
  authorize: (principal: Principal, args: Record<string, unknown>) => Promise<boolean>
  approval: ResolvedCapabilityApproval
}

/**
 * Build the approval-gated `tool()` for one write-classified capability tool:
 * policy + host authorization before any draft; explicit summary, reviewer and
 * reconcile callbacks; provider invocation under the approved snapshot; bounded
 * output and receipt text. The returned tool keeps `requiresApproval: true` and the
 * original compiled parameters (enum/const included).
 */
export function createCapabilityWriteTool(spec: CapabilityWriteToolSpec): BusinessTool {
  const { name, approval } = spec
  // Reconcile readers only receive the durable context (no arguments), so remember the
  // most recent args for this run (from reviewer/execute) to pass to the host reconcile hook.
  const argsByRun = new Map<string, Record<string, unknown>>()
  let lastArgs: Record<string, unknown> | undefined
  const remember = (runId: string, args: Record<string, unknown>) => {
    argsByRun.set(runId, args)
    lastArgs = args
  }
  const business = tool({
    name,
    description: spec.description,
    input: buildCapabilityInputSchema(spec.parameters),
    output: z.string(),
    authorize: async (principal, data) => {
      try {
        return await spec.authorize(principal, data as Record<string, unknown>)
      } catch {
        return false
      }
    },
    approval: {
      summary: (data) => capabilityApprovalSummary(approval, name, data as Record<string, unknown>),
      required: true,
      reviewer: async (who, data, review) => {
        const args = data as Record<string, unknown>
        remember(review.runId, args)
        const callback = approval.reviewer
        if (typeof callback !== 'function') return false
        const record: CapabilityApprovalReview = {
          owner: review.owner,
          runId: review.runId,
          decision: review.decision,
        }
        try {
          return (await callback(who, name, args, record)) === true
        } catch {
          return false
        }
      },
      reconcile: async (context) => {
        const callback = approval.reconcile
        if (typeof callback !== 'function') return null
        const args = argsByRun.get(context.runId) ?? lastArgs ?? {}
        let receipt: unknown
        try {
          receipt = await callback({
            principal: context.principal,
            tool: name,
            args,
            runId: context.runId,
            idempotencyKey: context.idempotencyKey,
            signal: context.signal,
            ...(typeof context.checkAccess === 'function' ? { checkAccess: context.checkAccess } : {}),
          })
        } catch (error) {
          if (error instanceof AppError) throw error
          throw new AppError('TOOL_FAILED', name)
        }
        return boundedReceipt(receipt, name)
      },
    },
    async execute(data, context) {
      const args = data as Record<string, unknown>
      remember(context.runId, args)
      await context.checkAccess()
      context.signal.throwIfAborted()
      // The approval snapshot must still pass policy and host authorization before dispatch.
      if (!(await spec.authorize(context.principal, args))) throw new AppError('DENIED', name)
      const text = await spec.provider.invoke(spec.invokeName, args, {
        principal: context.principal,
        ...(spec.app !== undefined ? { app: spec.app } : {}),
        signal: context.signal,
      })
      context.signal.throwIfAborted()
      await context.checkAccess()
      return boundCapabilityOutput(text, name)
    },
  })
  // Keep the original compiled parameter map (enum/const/type fidelity) as the model-facing
  // parameters; the runtime still validates arguments with the strict zod schema above.
  return { ...business, parameters: spec.parameters }
}
