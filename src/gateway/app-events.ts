import type { AskResult, RunResult } from '../contracts/app.js'
import type { PendingApproval } from '../orchestration/tool-approval.js'
import type { RuntimeEvent } from '../runtime/events.js'

export type AppOptions = { signal?: AbortSignal; thread?: string; query?: string }
export type CompletedRun = { status: 'completed' } & RunResult & Pick<AskResult, 'citations'>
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
