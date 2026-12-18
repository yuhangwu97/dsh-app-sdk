import type { AskResult, RunResult } from '../contracts/app.js'
import type { PendingApproval, RuntimeEvent } from '../contracts/client-events.js'

export type AppOptions = { signal?: AbortSignal; thread?: string; query?: string }
export interface ChatCard {
  readonly tool: string
  readonly data: Readonly<Record<string, string | number | boolean | null>>
}

export function cardKey(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(value) &&
    value !== 'constructor' && value !== 'prototype' && value !== 'toJSON'
}

// Copy a bounded set of scalar values. Neither side spreads arbitrary tool data into UI props.
export function projectCard(tool: unknown, value: unknown, fields?: readonly string[]): ChatCard | undefined {
  if (!cardKey(tool) || !value || typeof value !== 'object' || Array.isArray(value)) return
  const keys = fields ?? Object.keys(value)
  if (!keys.length || keys.length > 16) return
  const data: Record<string, string | number | boolean | null> = {}
  for (const key of keys) {
    if (!cardKey(key) || !Object.hasOwn(value, key)) return
    const field = (value as Record<string, unknown>)[key]
    if (field === null || typeof field === 'boolean' ||
        (typeof field === 'string' && field.length <= 1024) ||
        (typeof field === 'number' && Number.isFinite(field))) data[key] = field
    else return
  }
  return Object.freeze({ tool, data: Object.freeze(data) })
}

export type CompletedRun = { status: 'completed'; cards?: readonly ChatCard[] } & RunResult & Pick<AskResult, 'citations'>
export type AppOutcome = CompletedRun | PendingApproval
export type ProgressEvent = RuntimeEvent | { type: 'knowledge.search' }
export type AppEvent =
  | { type: 'run.start' }
  | ProgressEvent
  | { type: 'citation'; citation: AskResult['citations'][number] }
  | { type: 'usage'; usage: RunResult['usage']; modelCalls: number }
  | { type: 'approval.required'; result: PendingApproval }
  | { type: 'run.finish'; result: CompletedRun }
  | { type: 'run.error'; code: string; status?: number; requestId?: string }

/** Derive protected events only after the complete result passed all checks. */
export function* finalEvents(result: AppOutcome, streamed: boolean): Generator<AppEvent> {
  if (result.status === 'pending_approval') {
    yield { type: 'approval.required', result }
    return
  }
  if (!streamed) yield { type: 'text.delta', text: result.text }
  for (const citation of result.citations) yield { type: 'citation', citation }
  yield { type: 'usage', usage: result.usage, modelCalls: result.modelCalls }
  yield { type: 'run.finish', result }
}
