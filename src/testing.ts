import type { HostModel, HostStepResult, ModelUsage, Step } from './contracts/model.js'

export type {
  ModelRequest, Step, Script, HostModel, HostStep, HostStepRequest, HostStepResult,
} from './contracts/model.js'
export type { CassetteMode, CassetteModelOptions, CassetteUpstream } from './runtime/cassette.js'
export type {
  EvalCase, EvalCaseChange, EvalCaseReport, EvalComparison, EvalComparisonCase, EvalDefinition,
  EvalExpectation, EvalFormatOptions, EvalJudge, EvalJudgeContext, EvalJudgeResult,
  EvalLatencyLimits, EvalRates, EvalReceiptExpectation, EvalReceiptInput, EvalReport,
  EvalRun, EvalRunContext, EvalRunOptions, EvalRunResult, EvalSchema, EvalSummary,
  EvalTextExpectation, EvalThresholdReport, EvalThresholds, EvalToolCallLimits,
  EvalToolCallOutcome, EvalUsageLimits, EvalUsageSummary,
} from './runtime/eval.js'
export { frames } from './runtime/script-frames.js'
export { cassetteModel, recordModel, replayModel, expectToolCall } from './runtime/cassette.js'
export { defineEval, runEval, compareEval, formatEvalReport } from './runtime/eval.js'

// Same synthetic per-call usage that `frames()` reports for scripted DSH models, so
// usage/trace accounting stays comparable when scripted runs on the host path.
const SCRIPTED_USAGE: ModelUsage = Object.freeze({
  inputTokens: 10,
  outputTokens: 5,
  totalTokens: 15,
  cacheReadTokens: null,
})

/**
 * Build a host model (`protocol: 'host'`) from a fixed list of steps. Each model request
 * consumes the step matching the number of tool results already collected in the run
 * (`results.length`), so concurrent runs and reused models do not share an index. Steps run
 * through the in-process host runtime and need no optional DSH dependency; works in
 * `createAgent` and `createApp` (including tool approvals and lost-reply recovery).
 * Steps beyond the list yield `'No more scripted steps'`.
 */
export function scripted(...steps: Step[]): HostModel {
  return {
    protocol: 'host',
    name: 'scripted',
    step: (request): HostStepResult => {
      const index = Array.isArray(request.results) ? request.results.length : 0
      const next = steps[index] ?? 'No more scripted steps'
      if (typeof next === 'string') return { text: next, usage: { ...SCRIPTED_USAGE } }
      return { tool: next.tool, args: next.args, usage: { ...SCRIPTED_USAGE } }
    },
  }
}
