import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { CapabilitySource } from './types.js'

/** Fixed capability audit event types. Events never carry arguments, prompts or results. */
export const CAPABILITY_AUDIT_TYPES = [
  'capability.invoke',
  'capability.deny',
  'capability.error',
  'capability.quota',
] as const
export type CapabilityAuditType = (typeof CAPABILITY_AUDIT_TYPES)[number]
export type CapabilityAuditOutcome = 'ok' | 'denied' | 'error' | 'limited'

/**
 * Bounded capability event. Only identity labels, the tool/provider identity,
 * outcome, an optional safe error code, duration and timestamp are recorded.
 * Arguments, prompts, model output, secrets and other free-form data are rejected.
 */
export interface CapabilityAuditEvent {
  type: CapabilityAuditType
  tenant: string
  user: string
  app?: string
  tool: string
  source: CapabilitySource
  provider: string
  version: string
  outcome: CapabilityAuditOutcome
  code?: string
  durationMs?: number
  at: string
}

export type CapabilityAuditSink = (event: CapabilityAuditEvent) => Promise<void> | void

/**
 * Structural append surface for a host audit journal. The gateway's existing
 * `AuditJournal` records approval/receipt entries for a gateway request and has no
 * generic append; a host that wants capability events in that journal (or another
 * store) should provide this narrow `append` adapter instead. Capabilities never
 * import governance, keeping the layer boundary intact.
 */
export interface CapabilityAuditJournal {
  append(event: CapabilityAuditEvent): Promise<void> | void
}

const label = z.string().trim().min(1).max(128).refine(value => !/[\p{C}]/u.test(value))
const toolName = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
const codeName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/)
const eventSpec = z.strictObject({
  type: z.enum(CAPABILITY_AUDIT_TYPES),
  tenant: label,
  user: label,
  app: z.string().trim().min(1).max(128).refine(value => !/[\p{C}]/u.test(value)).optional(),
  tool: toolName,
  source: z.enum(['native', 'dsh-plugin']),
  provider: label,
  version: label,
  outcome: z.enum(['ok', 'denied', 'error', 'limited']),
  code: codeName.optional(),
  durationMs: z.int().min(0).max(86_400_000).optional(),
  at: z.iso.datetime().optional(),
})

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Invalid capability audit event')
}

/**
 * Validate and bound one capability event. A missing `at` is filled with the
 * current time; unknown fields (including args, prompts and arbitrary data) fail.
 */
export function normalizeCapabilityAuditEvent(value: unknown): CapabilityAuditEvent {
  const parsed = eventSpec.safeParse(value)
  if (!parsed.success) invalid()
  return {
    ...parsed.data,
    at: parsed.data.at ?? new Date().toISOString(),
  } as CapabilityAuditEvent
}

export interface MemoryCapabilityAuditSink {
  (event: CapabilityAuditEvent): void
  readonly events: readonly CapabilityAuditEvent[]
}

/**
 * Bounded in-memory sink for tests and local examples. The newest events are
 * kept; `events` returns a copy. Events are normalized before storage.
 */
export function createMemoryCapabilityAuditSink(max = 1000): MemoryCapabilityAuditSink {
  if (!Number.isSafeInteger(max) || max < 1 || max > 10_000) invalid()
  const events: CapabilityAuditEvent[] = []
  const sink = (event: CapabilityAuditEvent) => {
    events.push(normalizeCapabilityAuditEvent(event))
    if (events.length > max) events.splice(0, events.length - max)
  }
  Object.defineProperty(sink, 'events', {
    get: () => events.slice(),
  })
  return sink as MemoryCapabilityAuditSink
}

/**
 * Adapt the narrow `append` surface of a host journal/store. The adapter
 * normalizes every event and awaits the journal; failures propagate so a caller can
 * use `createSafeCapabilityAuditSink` when audit failure must not fail a tool call.
 */
export function createAuditJournalSink(journal: CapabilityAuditJournal): CapabilityAuditSink {
  if (typeof journal?.append !== 'function') invalid()
  return async event => {
    await journal.append(normalizeCapabilityAuditEvent(event))
  }
}

/**
 * Wrap a sink so a normalization, transport or journal failure never breaks the
 * capability call. The optional observer receives the failure; its own errors are
 * ignored. Runtime should use this wrapper when audit must be best-effort.
 */
export function createSafeCapabilityAuditSink(
  sink: CapabilityAuditSink,
  onError?: (error: unknown) => void,
): CapabilityAuditSink {
  if (typeof sink !== 'function' || (onError !== undefined && typeof onError !== 'function'))
    invalid()
  return async event => {
    try {
      await sink(normalizeCapabilityAuditEvent(event))
    } catch (error) {
      try {
        onError?.(error)
      } catch {
        /* Audit diagnostics must never fail a capability call. */
      }
    }
  }
}
