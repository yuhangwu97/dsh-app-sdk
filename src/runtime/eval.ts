/**
 * Offline evaluation / benchmark SDK.
 *
 * An eval definition is a list of cases plus a model (`HostModel`/`scripted(...)`/
 * `cassetteModel(...)`/raw DSH script) or an injectable `run` function. Cases are
 * executed one at a time through `createAgent` by default, then checked with
 * structural expectations (tool calls/order/receipts/text/regex/JSON schema/
 * usage/latency budgets), an optional injectable `judge`, and optional aggregate
 * thresholds. Reports are deterministic and safe by default: inputs, tool args,
 * tool results, model output text and judge reasons are omitted unless opted in,
 * and all emitted strings pass through secret redaction.
 */
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { AppError } from '../contracts/errors.js'
import type { Model, ModelUsage } from '../contracts/model.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { createAgent, type AgentOptions } from './agent.js'

const MAX_BASELINE_BYTES = 4 * 1024 * 1024
const DEFAULT_PRINCIPAL: Principal = Object.freeze({ tenant: 'eval', user: 'eval' })
const REDACTED = '[redacted]'
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:api[_-]?key|token|secret|password|passwd|authorization)\s*[:=]\s*["']?[^\s,;"']{4,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
]

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface EvalUsageLimits {
  maxTokens?: number
  maxInputTokens?: number
  maxOutputTokens?: number
  maxCost?: number
  maxModelCalls?: number
}

export interface EvalLatencyLimits {
  maxMs?: number
  maxLatencyMs?: number
  maxDurationMs?: number
}

export interface EvalToolCallLimits {
  exact?: string[]
  includes?: string[]
  order?: string[]
  once?: string | string[]
  count?: Record<string, number>
  not?: string | string[]
}

export interface EvalReceiptExpectation {
  tool: string
  result?: unknown
  equals?: unknown
  output?: unknown
  contains?: string | string[]
  schema?: EvalSchema
  resultSchema?: EvalSchema
}

export interface EvalTextExpectation {
  exact?: string
  equals?: string
  contains?: string | string[]
  notContains?: string | string[]
  startsWith?: string
  endsWith?: string
  regex?: RegExp | string | (RegExp | string)[]
  pattern?: RegExp | string
  minLength?: number
  maxLength?: number
  json?: unknown
  jsonSchema?: EvalSchema
  schema?: EvalSchema
  output?: EvalSchema | unknown
}

export type EvalSchema =
  | { safeParse: (value: unknown) => { success: boolean } }
  | Record<string, unknown>

export interface EvalJudgeContext {
  /** Original case input. */
  input: string
  /** Expectation object from the case, if any. */
  expected: EvalExpectation | undefined
  /** Actual output text (primitive string). */
  actual: string
  text: string
  output: string
  expectedText?: string
  actualText: string
  /** Full run outcome for structural judges (host-trusted; never copied to reports). */
  actualResult: Record<string, unknown>
  caseId: string
  id: string
  name?: string
  index: number
  usage: ModelUsage | null
  modelCalls: number
  durationMs: number
  toolCalls: readonly { tool: string; args?: Record<string, unknown>; result?: string }[]
  receipts: readonly string[]
  tools: readonly string[]
  /** Model configured on the eval definition (if any); never called by the SDK. */
  model?: Model
}

export type EvalJudgeResult =
  | boolean
  | number
  | { pass?: boolean; score?: number; reason?: string }

export type EvalJudge = (context: EvalJudgeContext) => EvalJudgeResult | Promise<EvalJudgeResult>

export interface EvalExpectation {
  tools?: string[] | EvalToolCallLimits
  toolCalls?: string[] | EvalToolCallLimits
  expectToolCall?:
    | string
    | (string | { tool?: string; name?: string; args?: unknown })[]
    | { tool?: string; name?: string; args?: unknown }
    | ((result: Record<string, unknown>) => unknown)
  order?: string[] | { tools?: string[]; order?: string[] }
  expectOrder?: string[] | { tools?: string[]; order?: string[] }
  once?: string | string[]
  exactlyOnce?: string | string[]
  count?: Record<string, number>
  not?: string | string[]
  receipts?: EvalReceiptInput
  receipt?: EvalReceiptInput
  expectReceipt?: EvalReceiptInput
  toolResults?: EvalReceiptInput
  text?: string | EvalTextExpectation
  exact?: string
  contains?: string | string[]
  notContains?: string | string[]
  regex?: RegExp | string | (RegExp | string)[]
  json?: unknown
  schema?: EvalSchema
  outputSchema?: EvalSchema
  /** JSON schema/zod schema (or, for plain non-schema values, expected parsed output). */
  output?: EvalSchema | unknown
  usage?: EvalUsageLimits
  latency?: EvalLatencyLimits | number
  maxTokens?: number
  maxInputTokens?: number
  maxOutputTokens?: number
  maxCost?: number
  maxModelCalls?: number
  maxLatencyMs?: number
  maxDurationMs?: number
  judge?: EvalJudge
  judgePassScore?: number
}

export type EvalReceiptInput =
  | string
  | EvalReceiptExpectation
  | (string | EvalReceiptExpectation)[]
  | Record<string, EvalReceiptExpectation | string | true>

export interface EvalCase {
  id?: string
  name?: string
  input: string
  expected?: EvalExpectation
  /** Alias for `expected`. */
  expect?: EvalExpectation
  /** `true` skips the case; a string is a redacted skip reason. */
  skip?: boolean | string
  metadata?: Record<string, unknown>
  principal?: Principal
  who?: Principal
  maxTokens?: number
  maxInputTokens?: number
  maxOutputTokens?: number
  maxCost?: number
  maxModelCalls?: number
  maxLatencyMs?: number
  maxDurationMs?: number
  judge?: EvalJudge
  run?: EvalRun
}

export interface EvalThresholds {
  /** Minimum pass rate over evaluated cases (0..1; default 1 when thresholds are used). */
  minPassRate?: number
  /** Alias for `minPassRate`. */
  passRate?: number
  /** Minimum average score over evaluated cases (0..1; default 0). */
  minScore?: number
  /** Alias for `minScore`. */
  score?: number
  maxTokens?: number
  maxCost?: number
  /** Total wall duration budget for the eval run. */
  maxDurationMs?: number
  /** Per-case latency budget (all evaluated cases must be at or below). */
  maxLatencyMs?: number
  maxModelCalls?: number
}

export interface EvalRates {
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion?: number
}

export interface EvalRunContext {
  input: string
  case: EvalCase
  id: string
  name?: string
  index: number
  expected?: EvalExpectation
  principal: Principal
  signal: AbortSignal
  model?: Model
  tools: BusinessTool[]
  agentOptions?: Omit<AgentOptions, 'model' | 'tools'>
}

export interface EvalToolCallOutcome {
  tool: string
  args?: Record<string, unknown>
  result?: string
  output?: unknown
}

export type EvalRunResult =
  | string
  | {
      text?: string
      receipts?: (string | { tool?: string; name?: string; result?: string; output?: unknown })[]
      executedTools?: string[]
      toolCalls?: EvalToolCallOutcome[]
      calls?: EvalToolCallOutcome[]
      toolResults?: EvalToolCallOutcome[]
      tools?: string[]
      tokens?: number
      usage?: ModelUsage | null
      modelCalls?: number
      durationMs?: number
      cost?: number
      output?: unknown
      data?: unknown
      trace?: unknown
      [key: string]: unknown
    }

export type EvalRun = (context: EvalRunContext) => EvalRunResult | Promise<EvalRunResult>

export interface EvalDefinition {
  name?: string
  description?: string
  cases: EvalCase[]
  /** Alias for `cases` (dataset form). */
  dataset?: EvalCase[]
  model?: Model
  tools?: BusinessTool[]
  agentOptions?: Omit<AgentOptions, 'model' | 'tools'> & { model?: Model; tools?: BusinessTool[] }
  principal?: Principal
  run?: EvalRun
  judge?: EvalJudge
  judgePassScore?: number
  thresholds?: EvalThresholds
  rates?: EvalRates
  cost?: (context: { usage: ModelUsage | null; toolCalls: readonly EvalToolCallOutcome[]; caseId: string }) => number | null
  /** Optional model name/route passed to a host judge; never called by the eval SDK. */
  judgeModel?: Model
}

export interface EvalRunOptions {
  model?: Model
  tools?: BusinessTool[]
  principal?: Principal
  run?: EvalRun
  judge?: EvalJudge
  judgePassScore?: number
  thresholds?: EvalThresholds
  rates?: EvalRates
  cost?: EvalDefinition['cost']
  includeInput?: boolean
  includeActual?: boolean
  includeArgs?: boolean
  includeResults?: boolean
  includeOutput?: boolean
  includeJudgeReason?: boolean
  includeReason?: boolean
  includeTrace?: boolean
  /** Include every optional detail (input, actual text/output/args/results, judge reason, trace). */
  includeDetails?: boolean
  include?: boolean
  /** Extra literal secrets / patterns to redact from the report. */
  redact?: (string | RegExp)[]
  secrets?: (string | RegExp)[]
  /** Baseline report (or path to a baseline JSON file) to compare against. */
  baseline?: EvalReport | string
  /** Path to write the current report JSON to (atomic, 0600, ≤4 MiB). */
  saveBaseline?: string
}

export interface EvalUsageSummary {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cacheReadTokens: number | null
}

export interface EvalCaseReport {
  id: string
  name?: string
  status: 'passed' | 'failed' | 'skipped'
  score?: number
  ok?: boolean
  expected?: Record<string, unknown>
  actual?: Record<string, unknown>
  input?: string
  judge?: { pass: boolean; score: number; reason?: string }
  errors?: string[]
  usage?: ModelUsage | null
  modelCalls?: number
  durationMs?: number
  cost?: number | null
  tokens?: number
  trace?: unknown
  reason?: string
}

export interface EvalSummary {
  total: number
  passed: number
  failed: number
  skipped: number
  evaluated: number
  passRate: number
  score: number
  ok: boolean
  tokens: number
  usage: EvalUsageSummary | null
  cost: number | null
  durationMs: number
  modelCalls: number
}

export interface EvalThresholdReport {
  minPassRate: number
  minScore: number
  maxTokens?: number
  maxCost?: number
  maxDurationMs?: number
  maxLatencyMs?: number
  maxModelCalls?: number
  failures: string[]
}

export interface EvalReport {
  version: 1
  name: string
  description?: string
  ok: boolean
  summary: EvalSummary
  thresholds?: EvalThresholdReport
  cases: EvalCaseReport[]
  comparison?: EvalComparison
}

export type EvalCaseChange = 'improved' | 'regressed' | 'unchanged' | 'added' | 'removed'

export interface EvalComparisonCase {
  id: string
  name?: string
  status: EvalCaseChange
  baseline: { status: string; score?: number } | null
  current: { status: string; score?: number } | null
  scoreDelta?: number
}

export interface EvalComparison {
  status: 'improved' | 'regressed' | 'unchanged'
  ok: boolean
  hasRegression: boolean
  improved: number
  regressed: number
  unchanged: number
  added: number
  removed: number
  cases: EvalComparisonCase[]
  summary: {
    total: number
    status: 'improved' | 'regressed' | 'unchanged'
    ok: boolean
    improved: number
    regressed: number
    unchanged: number
    added: number
    removed: number
    baseline: { total: number; passed: number; failed: number; skipped: number; passRate: number; score: number; ok?: boolean; tokens?: number }
    current: { total: number; passed: number; failed: number; skipped: number; passRate: number; score: number; ok?: boolean; tokens?: number }
    passRateDelta: number
    scoreDelta: number
    tokensDelta: number | null
  }
}

export interface EvalFormatOptions {
  format?: 'json' | 'markdown'
  pretty?: boolean
  redact?: (string | RegExp)[]
  secrets?: (string | RegExp)[]
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function invalid(detail?: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function nonBlank(value: unknown, detail: string): string {
  if (typeof value !== 'string' || !value.trim()) invalid(detail)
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

function unitInterval(value: unknown, detail: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) invalid(detail)
  return value
}

function stringList(value: unknown, detail: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !entry.trim()))
    invalid(detail)
  return [...value] as string[]
}

function stringOrList(value: unknown, detail: string): void {
  if (typeof value === 'string') {
    if (!value.trim()) invalid(detail)
    return
  }
  stringList(value, detail)
}

function compilePattern(value: unknown, detail: string): RegExp {
  if (value instanceof RegExp) return new RegExp(value.source, value.flags)
  if (typeof value !== 'string' || !value) invalid(detail)
  const literal = /^\/([\s\S]*)\/([a-z]*)$/.exec(value)
  try {
    return literal ? new RegExp(literal[1], literal[2]) : new RegExp(value)
  } catch {
    return invalid(detail)
  }
}

function patternList(value: unknown, detail: string): RegExp[] {
  const list = Array.isArray(value) ? value : [value]
  return list.map((entry) => compilePattern(entry, detail))
}

function isZodLike(value: unknown): value is { safeParse: (input: unknown) => { success: boolean } } {
  return value !== null && typeof value === 'object' && typeof (value as { safeParse?: unknown }).safeParse === 'function'
}

const JSON_SCHEMA_KEYS = new Set([
  'type', 'properties', 'required', 'items', 'enum', 'const', 'anyOf', 'oneOf', 'allOf',
  'not', '$schema', 'additionalProperties', 'pattern', 'minimum', 'maximum',
  'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'minItems',
  'maxItems', 'uniqueItems', 'multipleOf', 'minProperties', 'maxProperties',
])

function looksLikeJsonSchema(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false
  if (isZodLike(value)) return false
  return Object.keys(value).some((key) => JSON_SCHEMA_KEYS.has(key))
}

function validateUsageLimits(value: unknown, detail: string): void {
  if (!isPlainObject(value)) invalid(detail)
  for (const key of ['maxTokens', 'maxInputTokens', 'maxOutputTokens', 'maxCost'] as const)
    if (value[key] !== undefined) nonNegative(value[key], detail)
  if (value.maxModelCalls !== undefined) nonNegativeInteger(value.maxModelCalls, detail)
}

function validateLatency(value: unknown, detail: string): void {
  if (typeof value === 'number') {
    nonNegative(value, detail)
    return
  }
  if (!isPlainObject(value)) invalid(detail)
  for (const key of ['maxMs', 'maxLatencyMs', 'maxDurationMs'] as const)
    if (value[key] !== undefined) nonNegative(value[key], detail)
}

function validateSchemaLike(value: unknown, detail: string): void {
  if (isZodLike(value) || isPlainObject(value) || typeof value === 'string') return
  invalid(detail)
}

function validateReceiptItem(value: unknown, detail: string): void {
  if (typeof value === 'string') {
    nonBlank(value, detail)
    return
  }
  if (!isPlainObject(value)) invalid(detail)
  const tool = value.tool ?? value.name
  if (tool !== undefined) nonBlank(tool, detail)
  if (value.contains !== undefined)
    for (const entry of Array.isArray(value.contains) ? value.contains : [value.contains])
      if (typeof entry !== 'string' || !entry) invalid(detail)
  for (const key of ['schema', 'resultSchema'] as const)
    if (value[key] !== undefined) validateSchemaLike(value[key], detail)
}

function validateReceiptInput(value: unknown, detail: string): void {
  if (typeof value === 'string') {
    nonBlank(value, detail)
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value) validateReceiptItem(entry, detail)
    return
  }
  if (!isPlainObject(value)) invalid(detail)
  if (value.tool !== undefined || value.name !== undefined) {
    validateReceiptItem(value, detail)
    return
  }
  for (const [tool, spec] of Object.entries(value)) {
    nonBlank(tool, detail)
    if (spec === true || typeof spec === 'string') continue
    validateReceiptItem(spec, detail)
  }
}

function validateToolExpectation(value: unknown, detail: string): void {
  if (Array.isArray(value)) {
    stringList(value, detail)
    return
  }
  if (!isPlainObject(value)) invalid(detail)
  for (const key of ['exact', 'includes', 'order'] as const)
    if (value[key] !== undefined) stringList(value[key], detail)
  if (value.once !== undefined) stringOrList(value.once, detail)
  if (value.not !== undefined) stringOrList(value.not, detail)
  if (value.count !== undefined) {
    if (!isPlainObject(value.count)) invalid(detail)
    for (const count of Object.values(value.count)) nonNegativeInteger(count, detail)
  }
}

function orderList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string')
  if (!isPlainObject(value)) return []
  const list = value.tools ?? value.order
  return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === 'string') : []
}

function validateOrder(value: unknown, detail: string): void {
  if (Array.isArray(value)) {
    stringList(value, detail)
    return
  }
  if (!isPlainObject(value)) invalid(detail)
  const list = value.tools ?? value.order
  if (list !== undefined) stringList(list, detail)
}

function validateTextExpectation(value: unknown, detail: string): void {
  if (typeof value === 'string' || value instanceof RegExp) return
  if (!isPlainObject(value)) invalid(detail)
  for (const key of ['exact', 'equals', 'startsWith', 'endsWith'] as const)
    if (value[key] !== undefined && typeof value[key] !== 'string') invalid(detail)
  for (const key of ['contains', 'notContains'] as const)
    if (value[key] !== undefined) stringOrList(value[key], detail)
  if (value.regex !== undefined) patternList(value.regex, detail)
  if (value.pattern !== undefined) compilePattern(value.pattern, detail)
  for (const key of ['minLength', 'maxLength'] as const)
    if (value[key] !== undefined) nonNegativeInteger(value[key], detail)
  for (const key of ['schema', 'jsonSchema', 'output'] as const)
    if (value[key] !== undefined) validateSchemaLike(value[key], detail)
}

function validateExpectation(value: unknown, detail: string): void {
  if (!isPlainObject(value)) invalid(detail)
  if (value.tools !== undefined) validateToolExpectation(value.tools, detail)
  if (value.toolCalls !== undefined) validateToolExpectation(value.toolCalls, detail)
  if (value.expectToolCall !== undefined) {
    const entry = value.expectToolCall
    if (typeof entry === 'function') {
      // Custom predicate/assertion function.
    } else if (typeof entry === 'string') {
      stringList([entry], detail)
    } else if (Array.isArray(entry)) {
      for (const item of entry) {
        if (typeof item === 'string') nonBlank(item, detail)
        else if (isPlainObject(item)) {
          const tool = item.tool ?? item.name
          if (tool !== undefined) nonBlank(tool, detail)
          else invalid(detail)
        } else invalid(detail)
      }
    } else if (isPlainObject(entry)) {
      const tool = entry.tool ?? entry.name
      if (tool !== undefined) nonBlank(tool, detail)
      else invalid(detail)
    } else invalid(detail)
  }
  if (value.order !== undefined) validateOrder(value.order, detail)
  if (value.expectOrder !== undefined) validateOrder(value.expectOrder, detail)
  for (const key of ['once', 'exactlyOnce'] as const)
    if (value[key] !== undefined) stringOrList(value[key], detail)
  if (value.not !== undefined) stringOrList(value.not, detail)
  if (value.count !== undefined) {
    if (!isPlainObject(value.count)) invalid(detail)
    for (const count of Object.values(value.count)) nonNegativeInteger(count, detail)
  }
  for (const key of ['receipts', 'receipt', 'expectReceipt', 'toolResults'] as const)
    if (value[key] !== undefined) validateReceiptInput(value[key], detail)
  if (value.text !== undefined) validateTextExpectation(value.text, detail)
  if (value.exact !== undefined && (typeof value.exact !== 'string' || !value.exact.trim())) invalid(detail)
  for (const key of ['contains', 'notContains'] as const)
    if (value[key] !== undefined) stringOrList(value[key], detail)
  if (value.regex !== undefined) patternList(value.regex, detail)
  for (const key of ['schema', 'outputSchema'] as const)
    if (value[key] !== undefined) validateSchemaLike(value[key], detail)
  if (value.output !== undefined) validateSchemaLike(value.output, detail)
  if (value.usage !== undefined) validateUsageLimits(value.usage, detail)
  if (value.latency !== undefined) validateLatency(value.latency, detail)
  for (const key of ['maxTokens', 'maxInputTokens', 'maxOutputTokens', 'maxCost'] as const)
    if (value[key] !== undefined) nonNegative(value[key], detail)
  if (value.maxModelCalls !== undefined) nonNegativeInteger(value.maxModelCalls, detail)
  for (const key of ['maxLatencyMs', 'maxDurationMs'] as const)
    if (value[key] !== undefined) nonNegative(value[key], detail)
  if (value.judge !== undefined && typeof value.judge !== 'function') invalid(detail)
  if (value.judgePassScore !== undefined) unitInterval(value.judgePassScore, detail)
}

function validateThresholds(value: unknown, detail: string): void {
  if (!isPlainObject(value)) invalid(detail)
  for (const key of ['minPassRate', 'passRate', 'minScore', 'score'] as const)
    if (value[key] !== undefined) unitInterval(value[key], detail)
  for (const key of ['maxTokens', 'maxCost', 'maxDurationMs', 'maxLatencyMs'] as const)
    if (value[key] !== undefined) nonNegative(value[key], detail)
  if (value.maxModelCalls !== undefined) nonNegativeInteger(value.maxModelCalls, detail)
}

function validateRates(value: unknown, detail: string): void {
  if (!isPlainObject(value)) invalid(detail)
  nonNegative(value.inputPerMillion, detail)
  nonNegative(value.outputPerMillion, detail)
  if (value.cacheReadPerMillion !== undefined) nonNegative(value.cacheReadPerMillion, detail)
}

function validatePrincipal(value: unknown, detail: string): void {
  if (!isPlainObject(value)) invalid(detail)
  nonBlank(value.tenant, detail)
  nonBlank(value.user, detail)
}

function validateCase(caseDef: unknown, detail: string): EvalCase {
  if (!isPlainObject(caseDef)) invalid(detail)
  nonBlank(caseDef.input, detail)
  if (caseDef.id !== undefined) nonBlank(caseDef.id, detail)
  if (caseDef.name !== undefined) nonBlank(caseDef.name, detail)
  if (caseDef.skip !== undefined && typeof caseDef.skip !== 'boolean' && typeof caseDef.skip !== 'string')
    invalid(detail)
  if (caseDef.expected !== undefined) validateExpectation(caseDef.expected, detail)
  if (caseDef.expect !== undefined) validateExpectation(caseDef.expect, detail)
  for (const key of ['principal', 'who'] as const)
    if (caseDef[key] !== undefined) validatePrincipal(caseDef[key], detail)
  for (const key of ['maxTokens', 'maxInputTokens', 'maxOutputTokens', 'maxCost'] as const)
    if (caseDef[key] !== undefined) nonNegative(caseDef[key], detail)
  if (caseDef.maxModelCalls !== undefined) nonNegativeInteger(caseDef.maxModelCalls, detail)
  for (const key of ['maxLatencyMs', 'maxDurationMs'] as const)
    if (caseDef[key] !== undefined) nonNegative(caseDef[key], detail)
  if (caseDef.judge !== undefined && typeof caseDef.judge !== 'function') invalid(detail)
  if (caseDef.run !== undefined && typeof caseDef.run !== 'function') invalid(detail)
  if (caseDef.metadata !== undefined && !isPlainObject(caseDef.metadata)) invalid(detail)
  return caseDef as unknown as EvalCase
}

export function defineEval(definition: unknown): EvalDefinition {
  if (!isPlainObject(definition)) invalid('Eval definition must be an object')
  const detail = 'Invalid eval definition'
  const rawCases = definition.cases ?? definition.dataset
  if (!Array.isArray(rawCases) || rawCases.length === 0) invalid('Eval definition requires at least one case')
  const cases = rawCases.map((entry, index) => validateCase(entry, 'Invalid eval case at index ' + index))
  const ids = new Set<string>()
  cases.forEach((caseDef, index) => {
    const id = caseDef.id ?? caseDef.name ?? 'case-' + (index + 1)
    if (ids.has(id)) invalid('Duplicate eval case id')
    ids.add(id)
  })
  if (definition.name !== undefined) nonBlank(definition.name, detail)
  if (definition.description !== undefined) nonBlank(definition.description, detail)
  if (definition.model !== undefined) validateModelValue(definition.model, detail)
  if (definition.tools !== undefined) {
    if (!Array.isArray(definition.tools)) invalid(detail)
    for (const tool of definition.tools) validateToolValue(tool, detail)
  }
  if (definition.agentOptions !== undefined) {
    if (!isPlainObject(definition.agentOptions)) invalid(detail)
    if (definition.agentOptions.tools !== undefined) {
      if (!Array.isArray(definition.agentOptions.tools)) invalid(detail)
      for (const tool of definition.agentOptions.tools) validateToolValue(tool, detail)
    }
    if (definition.agentOptions.model !== undefined) validateModelValue(definition.agentOptions.model, detail)
  }
  if (definition.principal !== undefined) validatePrincipal(definition.principal, detail)
  if (definition.run !== undefined && typeof definition.run !== 'function') invalid(detail)
  if (definition.judge !== undefined && typeof definition.judge !== 'function') invalid(detail)
  if (definition.judgePassScore !== undefined) unitInterval(definition.judgePassScore, detail)
  if (definition.thresholds !== undefined) validateThresholds(definition.thresholds, detail)
  if (definition.rates !== undefined) validateRates(definition.rates, detail)
  if (definition.cost !== undefined && typeof definition.cost !== 'function') invalid(detail)
  if (definition.judgeModel !== undefined) validateModelValue(definition.judgeModel, detail)
  const frozen: EvalDefinition = {
    ...definition,
    cases: cases.map((caseDef) => {
      const expected = caseDef.expected ?? caseDef.expect
      const { expect: _expect, ...rest } = caseDef
      return Object.freeze({ ...rest, ...(expected !== undefined && { expected }) })
    }),
  }
  return Object.freeze(frozen)
}

function validateModelValue(value: unknown, detail: string): void {
  if (typeof value === 'string') return
  if (!isPlainObject(value)) invalid(detail)
}

function validateToolValue(value: unknown, detail: string): void {
  if (!isPlainObject(value) || typeof value.name !== 'string' || !value.name.trim() ||
      typeof value.invoke !== 'function')
    invalid(detail)
}

function validateRunOptions(options: unknown): EvalRunOptions {
  if (options === undefined) return {}
  if (!isPlainObject(options)) invalid('Invalid eval options')
  const detail = 'Invalid eval options'
  if (options.model !== undefined) validateModelValue(options.model, detail)
  if (options.tools !== undefined) {
    if (!Array.isArray(options.tools)) invalid(detail)
    for (const tool of options.tools) validateToolValue(tool, detail)
  }
  if (options.principal !== undefined) validatePrincipal(options.principal, detail)
  if (options.run !== undefined && typeof options.run !== 'function') invalid(detail)
  if (options.judge !== undefined && typeof options.judge !== 'function') invalid(detail)
  if (options.judgePassScore !== undefined) unitInterval(options.judgePassScore, detail)
  if (options.thresholds !== undefined) validateThresholds(options.thresholds, detail)
  if (options.rates !== undefined) validateRates(options.rates, detail)
  if (options.cost !== undefined && typeof options.cost !== 'function') invalid(detail)
  for (const key of ['redact', 'secrets'] as const) {
    if (options[key] === undefined) continue
    if (!Array.isArray(options[key])) invalid(detail)
    for (const entry of options[key] as unknown[]) {
      if (typeof entry === 'string' && entry.length) continue
      if (entry instanceof RegExp) continue
      invalid(detail)
    }
  }
  for (const key of [
    'includeInput', 'includeActual', 'includeArgs', 'includeResults', 'includeOutput',
    'includeJudgeReason', 'includeReason', 'includeTrace', 'includeDetails', 'include',
  ] as const) {
    if (options[key] !== undefined && typeof options[key] !== 'boolean') invalid(detail)
  }
  if (options.baseline !== undefined && typeof options.baseline !== 'string' && !isPlainObject(options.baseline))
    invalid(detail)
  if (options.saveBaseline !== undefined) nonBlank(options.saveBaseline, detail)
  return options as EvalRunOptions
}

// ---------------------------------------------------------------------------
// JSON schema subset validation
// ---------------------------------------------------------------------------

function typeName(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function matchesType(value: unknown, type: unknown): boolean {
  if (Array.isArray(type)) return type.some((entry) => matchesType(value, entry))
  switch (type) {
    case 'object': return isPlainObject(value)
    case 'array': return Array.isArray(value)
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'integer': return typeof value === 'number' && Number.isSafeInteger(value)
    case 'boolean': return typeof value === 'boolean'
    case 'null': return value === null
    default: return false
  }
}

function jsonSchemaErrors(value: unknown, schema: unknown, path: string, errors: string[], depth = 0): boolean {
  if (depth > 64) {
    errors.push(path + ': schema nesting too deep')
    return false
  }
  if (schema === true || schema === undefined) return true
  if (schema === false) {
    errors.push(path + ': no value allowed')
    return false
  }
  if (!isPlainObject(schema)) {
    errors.push(path + ': invalid schema')
    return false
  }
  const before = errors.length
  if (schema.type !== undefined && !matchesType(value, schema.type))
    errors.push(path + ': expected type ' + (Array.isArray(schema.type) ? schema.type.join('|') : String(schema.type)))
  if (schema.const !== undefined && !deepEqual(value, schema.const))
    errors.push(path + ': expected constant value')
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || !schema.enum.some((entry) => deepEqual(value, entry)))
      errors.push(path + ': value not in enum')
  }
  if (schema.allOf !== undefined && Array.isArray(schema.allOf)) {
    for (const subschema of schema.allOf) jsonSchemaErrors(value, subschema, path, errors, depth + 1)
  }
  if (schema.anyOf !== undefined && Array.isArray(schema.anyOf)) {
    const ok = schema.anyOf.some((subschema) => {
      const nested: string[] = []
      return jsonSchemaErrors(value, subschema, path, nested, depth + 1)
    })
    if (!ok) errors.push(path + ': did not match anyOf')
  }
  if (schema.oneOf !== undefined && Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter((subschema) => {
      const nested: string[] = []
      return jsonSchemaErrors(value, subschema, path, nested, depth + 1)
    }).length
    if (matches !== 1) errors.push(path + ': did not match exactly one oneOf schema')
  }
  if (schema.not !== undefined) {
    const nested: string[] = []
    if (jsonSchemaErrors(value, schema.not, path, nested, depth + 1))
      errors.push(path + ': matched forbidden not schema')
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && typeof schema.minLength === 'number' && value.length < schema.minLength)
      errors.push(path + ': shorter than minLength')
    if (schema.maxLength !== undefined && typeof schema.maxLength === 'number' && value.length > schema.maxLength)
      errors.push(path + ': longer than maxLength')
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern).test(value)) errors.push(path + ': does not match pattern')
      } catch {
        errors.push(path + ': invalid pattern')
      }
    }
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (typeof schema.minimum === 'number' && value < schema.minimum) errors.push(path + ': below minimum')
    if (typeof schema.maximum === 'number' && value > schema.maximum) errors.push(path + ': above maximum')
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum)
      errors.push(path + ': not above exclusiveMinimum')
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum)
      errors.push(path + ': not below exclusiveMaximum')
    if (typeof schema.multipleOf === 'number' && schema.multipleOf > 0) {
      const quotient = value / schema.multipleOf
      if (Math.abs(quotient - Math.round(quotient)) > 1e-9) errors.push(path + ': not a multipleOf value')
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && typeof schema.minItems === 'number' && value.length < schema.minItems)
      errors.push(path + ': fewer items than minItems')
    if (schema.maxItems !== undefined && typeof schema.maxItems === 'number' && value.length > schema.maxItems)
      errors.push(path + ': more items than maxItems')
    if (schema.uniqueItems === true) {
      const unique = new Set(value.map((entry) => JSON.stringify(entry)))
      if (unique.size !== value.length) errors.push(path + ': items are not unique')
    }
    const items = schema.items
    if (items !== undefined) {
      if (Array.isArray(items)) {
        value.forEach((entry, index) => {
          if (index < items.length)
            jsonSchemaErrors(entry, items[index], path + '[' + index + ']', errors, depth + 1)
        })
      } else {
        value.forEach((entry, index) =>
          jsonSchemaErrors(entry, items, path + '[' + index + ']', errors, depth + 1))
      }
    }
  }
  if (isPlainObject(value)) {
    if (schema.minProperties !== undefined && typeof schema.minProperties === 'number' &&
        Object.keys(value).length < schema.minProperties)
      errors.push(path + ': fewer properties than minProperties')
    if (schema.maxProperties !== undefined && typeof schema.maxProperties === 'number' &&
        Object.keys(value).length > schema.maxProperties)
      errors.push(path + ': more properties than maxProperties')
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && !Object.hasOwn(value, key))
          errors.push(path + '.' + key + ': required property missing')
      }
    }
    const properties = isPlainObject(schema.properties) ? schema.properties : {}
    for (const [key, entry] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) {
        jsonSchemaErrors(entry, properties[key], path + '.' + key, errors, depth + 1)
      } else if (schema.additionalProperties === false) {
        errors.push(path + '.' + key + ': additional property not allowed')
      } else if (isPlainObject(schema.additionalProperties)) {
        jsonSchemaErrors(entry, schema.additionalProperties, path + '.' + key, errors, depth + 1)
      }
    }
  }
  return errors.length === before
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((entry, index) => deepEqual(entry, b[index]))
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    return keysA.length === keysB.length && keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
  }
  return false
}

function checkSchemaValue(value: unknown, schema: unknown, label: string, errors: string[]): boolean {
  if (isZodLike(schema)) {
    try {
      const parsed = schema.safeParse(value)
      if (parsed && parsed.success) return true
    } catch {
      // Fall through to a fixed error.
    }
    errors.push(label + ': schema mismatch')
    return false
  }
  if (looksLikeJsonSchema(schema)) {
    const nested: string[] = []
    const ok = jsonSchemaErrors(value, schema, '$', nested)
    if (ok) return true
    for (const entry of nested.slice(0, 8)) errors.push(label + ': ' + entry)
    return false
  }
  if (deepEqual(value, schema)) return true
  errors.push(label + ': value mismatch')
  return false
}

// ---------------------------------------------------------------------------
// Case execution
// ---------------------------------------------------------------------------

interface NormalizedToolCall {
  tool: string
  args?: Record<string, unknown>
  result?: string
  output?: unknown
}

interface CaseOutcome {
  text: string
  receipts: string[]
  executedTools: string[]
  toolCalls: NormalizedToolCall[]
  usage: ModelUsage | null
  modelCalls: number
  durationMs: number
  cost: number | null
  output?: unknown
  hasOutput: boolean
  trace?: unknown
}

function cloneArgs(value: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(value)) return undefined
  try {
    return structuredClone(value)
  } catch {
    return undefined
  }
}

function toolNameOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value
  if (!isPlainObject(value)) return undefined
  const name = value.tool ?? value.name
  return typeof name === 'string' && name.trim() ? name : undefined
}

function normalizeToolCalls(value: unknown): NormalizedToolCall[] {
  if (!Array.isArray(value)) return []
  const calls: NormalizedToolCall[] = []
  for (const entry of value) {
    const tool = toolNameOf(entry)
    if (!tool) continue
    if (isPlainObject(entry)) {
      const call: NormalizedToolCall = { tool }
      if (entry.args !== undefined) call.args = cloneArgs(entry.args)
      if (entry.result !== undefined) call.result = typeof entry.result === 'string' ? entry.result : JSON.stringify(entry.result)
      if (entry.output !== undefined) {
        call.output = entry.output
        if (call.result === undefined) call.result = typeof entry.output === 'string' ? entry.output : JSON.stringify(entry.output)
      }
      calls.push(call)
    } else calls.push({ tool })
  }
  return calls
}

function normalizeUsage(value: unknown): ModelUsage | null {
  if (value === null || value === undefined) return null
  if (!isPlainObject(value)) return null
  const input = value.inputTokens
  const output = value.outputTokens
  const total = value.totalTokens ?? (typeof input === 'number' && typeof output === 'number' ? input + output : undefined)
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0) return null
  if (typeof output !== 'number' || !Number.isSafeInteger(output) || output < 0) return null
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total !== input + output) return null
  const cache = value.cacheReadTokens
  const cacheReadTokens = cache === null || cache === undefined
    ? null
    : typeof cache === 'number' && Number.isSafeInteger(cache) && cache >= 0 && cache <= input
      ? cache
      : null
  return { inputTokens: input, outputTokens: output, totalTokens: total, cacheReadTokens }
}

function computeCost(usage: ModelUsage | null, rates: EvalRates | undefined, fallback: number | null | undefined): number | null {
  if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback >= 0) return fallback
  if (!usage || !rates) return null
  const cost = (
    usage.inputTokens * rates.inputPerMillion +
    usage.outputTokens * rates.outputPerMillion +
    (usage.cacheReadTokens ?? 0) * (rates.cacheReadPerMillion ?? 0)
  ) / 1_000_000
  return Number.isFinite(cost) ? cost : null
}

function normalizeOutcome(raw: EvalRunResult, measuredMs: number, captured: NormalizedToolCall[], rates: EvalRates | undefined): CaseOutcome {
  if (typeof raw === 'string') {
    return {
      text: raw,
      receipts: [],
      executedTools: [],
      toolCalls: captured,
      usage: null,
      modelCalls: 0,
      durationMs: measuredMs,
      cost: null,
      hasOutput: false,
    }
  }
  if (!isPlainObject(raw)) {
    // A non-object value (for example an array) is treated as structured output only.
    return {
      text: '', receipts: [], executedTools: [], toolCalls: captured, usage: null, modelCalls: 0,
      durationMs: measuredMs, cost: null, output: raw, hasOutput: true,
    }
  }
  const text = typeof raw.text === 'string' ? raw.text : ''
  const calls = normalizeToolCalls(raw.toolCalls ?? raw.calls ?? raw.toolResults)
  const toolCalls = calls.length ? calls : captured
  const receiptsRaw = Array.isArray(raw.receipts) ? raw.receipts : []
  const receipts = [...new Set(receiptsRaw.map(toolNameOf).filter((name): name is string => name !== undefined))]
  const executedRaw = Array.isArray(raw.executedTools) ? raw.executedTools : Array.isArray(raw.tools) ? raw.tools : []
  const executedTools = executedRaw.filter((entry): entry is string => typeof entry === 'string')
  const finalExecuted = executedTools.length
    ? executedTools
    : receipts.length
      ? receipts
      : toolCalls.map((call) => call.tool)
  let usage = normalizeUsage(raw.usage)
  if (usage === null && typeof raw.tokens === 'number' && Number.isSafeInteger(raw.tokens) && raw.tokens >= 0) {
    usage = { inputTokens: 0, outputTokens: raw.tokens, totalTokens: raw.tokens, cacheReadTokens: null }
  }
  const modelCalls = typeof raw.modelCalls === 'number' && Number.isSafeInteger(raw.modelCalls) && raw.modelCalls >= 0
    ? raw.modelCalls
    : 0
  const durationMs = typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0
    ? raw.durationMs
    : measuredMs
  const hasOutput = Object.hasOwn(raw, 'data') || Object.hasOwn(raw, 'output')
  const output = Object.hasOwn(raw, 'data') ? raw.data : raw.output
  const cost = computeCost(usage, rates, typeof raw.cost === 'number' ? raw.cost : undefined)
  return {
    text, receipts, executedTools: finalExecuted, toolCalls, usage, modelCalls, durationMs, cost,
    ...(hasOutput && { output }),
    hasOutput,
    ...(raw.trace !== undefined && { trace: raw.trace }),
  }
}

function mergeTools(def: EvalDefinition, options: EvalRunOptions): BusinessTool[] {
  const merged = new Map<string, BusinessTool>()
  for (const tool of [...(options.tools ?? []), ...(def.tools ?? []), ...(def.agentOptions?.tools ?? [])]) {
    if (!merged.has(tool.name)) merged.set(tool.name, tool)
  }
  return [...merged.values()]
}

function wrappedTools(tools: BusinessTool[], captured: NormalizedToolCall[]): BusinessTool[] {
  return tools.map((original) => ({
    ...original,
    async invoke(args, context) {
      const result = await original.invoke(args, context)
      captured.push({
        tool: original.name,
        ...(cloneArgs(args) !== undefined && { args: cloneArgs(args) }),
        result: typeof result === 'string' ? result : String(result),
      })
      return result
    },
  }))
}

async function defaultRun(
  model: Model,
  tools: BusinessTool[],
  agentOptions: Omit<AgentOptions, 'model' | 'tools'> | undefined,
  principal: Principal,
  input: string,
  signal: AbortSignal,
): Promise<EvalRunResult> {
  const captured: NormalizedToolCall[] = []
  const wrapped = wrappedTools(tools, captured)
  const rest: Record<string, unknown> = { ...((agentOptions ?? {}) as Record<string, unknown>) }
  delete rest.model
  delete rest.tools
  const agent = createAgent({ ...(rest as Omit<AgentOptions, 'model' | 'tools'>), model, tools: wrapped })
  try {
    const result = await agent.run(input, principal, signal)
    return { ...result, toolCalls: captured }
  } catch (error) {
    if (captured.length && error instanceof AppError) {
      // Preserve the partial tool inventory for diagnostics without changing the error.
      const failure = new AppError(error.code, error.message.replace(new RegExp('^' + error.code + ' · '), ''))
      ;(failure as AppError & { partialToolCalls?: NormalizedToolCall[] }).partialToolCalls = captured
      throw failure
    }
    throw error
  }
}

// ---------------------------------------------------------------------------
// Expectations
// ---------------------------------------------------------------------------

function parseJsonText(text: string): { ok: true; value: unknown } | { ok: false } {
  const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i.exec(text)
  try {
    return { ok: true, value: JSON.parse(fenced?.[1] ?? text) }
  } catch {
    return { ok: false }
  }
}

function receiptItems(value: unknown): EvalReceiptExpectation[] {
  const items: EvalReceiptExpectation[] = []
  const add = (entry: unknown) => {
    if (typeof entry === 'string') items.push({ tool: entry })
    else if (isPlainObject(entry)) {
      const tool = entry.tool ?? entry.name
      if (typeof tool === 'string') items.push({ ...(entry as object), tool } as EvalReceiptExpectation)
      else {
        for (const [name, spec] of Object.entries(entry)) {
          if (spec === true) items.push({ tool: name })
          else if (typeof spec === 'string') items.push({ tool: name, contains: spec })
          else if (isPlainObject(spec)) items.push({ ...(spec as object), tool: name } as EvalReceiptExpectation)
        }
      }
    }
  }
  if (Array.isArray(value)) value.forEach(add)
  else if (isPlainObject(value) && value.tool === undefined && value.name === undefined &&
      !Object.hasOwn(value, 'contains') && !Object.hasOwn(value, 'result') &&
      !Object.hasOwn(value, 'equals') && !Object.hasOwn(value, 'output') && !Object.hasOwn(value, 'schema'))
    Object.entries(value).forEach(([name, spec]) => add({ [name]: spec }))
  else add(value)
  return items
}

function includesAll(actual: readonly string[], expected: readonly string[]): string[] {
  const missing: string[] = []
  for (const name of expected) if (!actual.includes(name)) missing.push(name)
  return missing
}

function inOrder(actual: readonly string[], expected: readonly string[]): boolean {
  let position = 0
  for (const name of expected) {
    while (position < actual.length && actual[position] !== name) position += 1
    if (position >= actual.length) return false
    position += 1
  }
  return true
}

function countOf(actual: readonly string[], name: string): number {
  return actual.reduce((count, entry) => count + (entry === name ? 1 : 0), 0)
}

function toolExpectationErrors(value: string[] | EvalToolCallLimits, actual: readonly string[], label: string): string[] {
  const errors: string[] = []
  if (Array.isArray(value)) {
    if (!deepEqual(actual, value))
      errors.push(label + ': expected exact tool sequence [' + value.join(', ') + '], got [' + actual.join(', ') + ']')
    return errors
  }
  if (value.exact !== undefined && !deepEqual(actual, value.exact))
    errors.push(label + ': expected exact tool sequence [' + value.exact.join(', ') + '], got [' + actual.join(', ') + ']')
  if (value.includes !== undefined) {
    const missing = includesAll(actual, value.includes)
    if (missing.length) errors.push(label + ': missing tool calls [' + missing.join(', ') + ']')
  }
  if (value.order !== undefined && !inOrder(actual, value.order))
    errors.push(label + ': tool calls out of order; expected order [' + value.order.join(', ') + ']')
  for (const name of value.once === undefined ? [] : Array.isArray(value.once) ? value.once : [value.once]) {
    const count = countOf(actual, name)
    if (count !== 1) errors.push(label + ': expected tool ' + name + ' exactly once, got ' + count)
  }
  for (const [name, expected] of Object.entries(value.count ?? {})) {
    const count = countOf(actual, name)
    if (count !== expected) errors.push(label + ': expected tool ' + name + ' ' + expected + ' time(s), got ' + count)
  }
  for (const name of value.not === undefined ? [] : Array.isArray(value.not) ? value.not : [value.not]) {
    const count = countOf(actual, name)
    if (count > 0) errors.push(label + ': forbidden tool call ' + name + ' was executed')
  }
  return errors
}

function textExpectationErrors(expected: EvalExpectation, actualText: string): string[] {
  const errors: string[] = []
  const checks: EvalTextExpectation[] = []
  if (typeof expected.text === 'string') checks.push({ exact: expected.text })
  else if (expected.text instanceof RegExp) checks.push({ regex: expected.text })
  else if (isPlainObject(expected.text)) checks.push(expected.text as EvalTextExpectation)
  const top: EvalTextExpectation = {}
  if (expected.exact !== undefined) top.exact = expected.exact
  if (expected.contains !== undefined) top.contains = expected.contains
  if (expected.notContains !== undefined) top.notContains = expected.notContains
  if (expected.regex !== undefined) top.regex = expected.regex
  if (Object.keys(top).length) checks.push(top)
  for (const check of checks) {
    const exact = check.exact ?? check.equals
    if (exact !== undefined && actualText !== exact) errors.push('text: exact match failed')
    for (const needle of check.contains === undefined ? [] : Array.isArray(check.contains) ? check.contains : [check.contains])
      if (!actualText.includes(needle)) errors.push('text: missing required substring')
    for (const needle of check.notContains === undefined ? [] : Array.isArray(check.notContains) ? check.notContains : [check.notContains])
      if (actualText.includes(needle)) errors.push('text: contains forbidden substring')
    if (check.startsWith !== undefined && !actualText.startsWith(check.startsWith))
      errors.push('text: missing required prefix')
    if (check.endsWith !== undefined && !actualText.endsWith(check.endsWith))
      errors.push('text: missing required suffix')
    if (check.regex !== undefined) {
      for (const pattern of patternList(check.regex, 'Invalid eval expectation')) {
        if (!pattern.test(actualText)) errors.push('text: regex match failed')
      }
    }
    if (check.pattern !== undefined) {
      if (!compilePattern(check.pattern, 'Invalid eval expectation').test(actualText))
        errors.push('text: regex match failed')
    }
    if (check.minLength !== undefined && actualText.length < check.minLength)
      errors.push('text: shorter than minLength')
    if (check.maxLength !== undefined && actualText.length > check.maxLength)
      errors.push('text: longer than maxLength')
    if (check.json !== undefined || check.schema !== undefined || check.jsonSchema !== undefined || check.output !== undefined) {
      const parsed = parseJsonText(actualText)
      if (!parsed.ok) errors.push('text: not valid JSON')
      else {
        if (check.json !== undefined && !deepEqual(parsed.value, check.json))
          errors.push('text: JSON value mismatch')
        if (check.schema !== undefined) checkSchemaValue(parsed.value, check.schema, 'text', errors)
        if (check.jsonSchema !== undefined) checkSchemaValue(parsed.value, check.jsonSchema, 'text', errors)
        if (check.output !== undefined) checkSchemaValue(parsed.value, check.output, 'text', errors)
      }
    }
  }
  return errors
}

function parsedText(text: string, errors: string[]): { ok: true; value: unknown } | { ok: false; value: undefined } {
  const parsed = parseJsonText(text)
  if (!parsed.ok) {
    if (!errors.includes('output: not valid JSON')) errors.push('output: not valid JSON')
    return { ok: false, value: undefined }
  }
  return parsed
}

function functionalErrors(value: unknown, actualText: string, errors: string[]): boolean {
  if (isZodLike(value) || looksLikeJsonSchema(value)) {
    const parsed = parsedText(actualText, errors)
    if (!parsed.ok) return false
    checkSchemaValue(parsed.value, value, 'output', errors)
    return parsed.ok
  }
  const parsed = parsedText(actualText, errors)
  if (!parsed.ok) return false
  if (!deepEqual(parsed.value, value)) errors.push('output: expected value mismatch')
  return true
}

function currentUsageLimits(caseDef: EvalCase, expected: EvalExpectation | undefined): RequiredLimitSet {
  const usage = expected?.usage
  const latency = expected?.latency
  const limits: RequiredLimitSet = {
    maxTokens: expected?.maxTokens ?? usage?.maxTokens ?? caseDef.maxTokens,
    maxInputTokens: expected?.maxInputTokens ?? usage?.maxInputTokens ?? caseDef.maxInputTokens,
    maxOutputTokens: expected?.maxOutputTokens ?? usage?.maxOutputTokens ?? caseDef.maxOutputTokens,
    maxCost: expected?.maxCost ?? usage?.maxCost ?? caseDef.maxCost,
    maxModelCalls: expected?.maxModelCalls ?? usage?.maxModelCalls ?? caseDef.maxModelCalls,
    maxLatencyMs: expected?.maxLatencyMs ?? caseDef.maxLatencyMs ??
      (typeof latency === 'number' ? latency : latency?.maxLatencyMs ?? latency?.maxDurationMs ?? latency?.maxMs),
    maxDurationMs: expected?.maxDurationMs ?? (typeof latency === 'number' ? latency : latency?.maxDurationMs ?? latency?.maxMs),
  }
  return limits
}

interface RequiredLimitSet {
  maxTokens?: number
  maxInputTokens?: number
  maxOutputTokens?: number
  maxCost?: number
  maxModelCalls?: number
  maxLatencyMs?: number
  maxDurationMs?: number
}

function limitErrors(limits: RequiredLimitSet, outcome: CaseOutcome): string[] {
  const errors: string[] = []
  if (limits.maxTokens !== undefined || limits.maxInputTokens !== undefined || limits.maxOutputTokens !== undefined) {
    if (!outcome.usage) errors.push('usage: usage unavailable')
    else {
      if (limits.maxTokens !== undefined && outcome.usage.totalTokens > limits.maxTokens)
        errors.push('usage: maxTokens limit exceeded (' + outcome.usage.totalTokens + ' > ' + limits.maxTokens + ')')
      if (limits.maxInputTokens !== undefined && outcome.usage.inputTokens > limits.maxInputTokens)
        errors.push('usage: maxInputTokens limit exceeded (' + outcome.usage.inputTokens + ' > ' + limits.maxInputTokens + ')')
      if (limits.maxOutputTokens !== undefined && outcome.usage.outputTokens > limits.maxOutputTokens)
        errors.push('usage: maxOutputTokens limit exceeded (' + outcome.usage.outputTokens + ' > ' + limits.maxOutputTokens + ')')
    }
  }
  if (limits.maxCost !== undefined) {
    if (outcome.cost === null) errors.push('usage: cost unavailable')
    else if (outcome.cost > limits.maxCost)
      errors.push('usage: maxCost limit exceeded (' + outcome.cost + ' > ' + limits.maxCost + ')')
  }
  if (limits.maxModelCalls !== undefined && outcome.modelCalls > limits.maxModelCalls)
    errors.push('usage: maxModelCalls limit exceeded (' + outcome.modelCalls + ' > ' + limits.maxModelCalls + ')')
  const latency = limits.maxLatencyMs ?? limits.maxDurationMs
  if (latency !== undefined && outcome.durationMs > latency)
    errors.push('latency: limit exceeded (' + outcome.durationMs + 'ms > ' + latency + 'ms)')
  return errors
}

function expectationErrors(
  caseDef: EvalCase,
  expected: EvalExpectation | undefined,
  outcome: CaseOutcome,
): string[] {
  const errors: string[] = []
  const actualTools = outcome.executedTools.length ? outcome.executedTools : outcome.receipts
  const actualReceipts = outcome.receipts.length ? outcome.receipts : actualTools
  if (expected) {
    if (expected.tools !== undefined) errors.push(...toolExpectationErrors(expected.tools, actualTools, 'tools'))
    if (expected.toolCalls !== undefined) errors.push(...toolExpectationErrors(expected.toolCalls, actualTools, 'toolCalls'))
    if (expected.expectToolCall !== undefined) {
      const entry = expected.expectToolCall
      const expectedNames: string[] = []
      const checkArgs = (item: { tool?: string; name?: string; args?: unknown }) => {
        const tool = item.tool ?? item.name
        if (typeof tool !== 'string') return
        expectedNames.push(tool)
        if (item.args !== undefined) {
          const call = outcome.toolCalls.find((candidate) => candidate.tool === tool)
          if (!call || call.args === undefined) errors.push('expectToolCall: args unavailable for ' + tool)
          else if (!deepEqual(call.args, item.args)) errors.push('expectToolCall: args mismatch for ' + tool)
        }
      }
      if (typeof entry === 'function') {
        try {
          const result = entry({
            receipts: actualReceipts,
            executedTools: actualTools,
            text: outcome.text,
            toolCalls: outcome.toolCalls,
          })
          if (result === false) errors.push('expectToolCall: failed')
        } catch (error) {
          errors.push('expectToolCall: ' + (error instanceof AppError ? error.message.replace(/^[A-Z_]+ · /, '') : 'failed'))
        }
      } else if (typeof entry === 'string') expectedNames.push(entry)
      else if (Array.isArray(entry)) {
        for (const item of entry) {
          if (typeof item === 'string') expectedNames.push(item)
          else if (isPlainObject(item)) checkArgs(item as { tool?: string; name?: string; args?: unknown })
        }
      } else if (isPlainObject(entry)) checkArgs(entry)
      for (const name of expectedNames)
        if (!actualTools.includes(name)) errors.push('expectToolCall: missing tool call ' + name)
    }
    if (expected.order !== undefined)
      errors.push(...toolExpectationErrors({ order: orderList(expected.order) }, actualTools, 'order'))
    if (expected.expectOrder !== undefined)
      errors.push(...toolExpectationErrors({ order: orderList(expected.expectOrder) }, actualTools, 'expectOrder'))
    for (const key of ['once', 'exactlyOnce'] as const)
      if (expected[key] !== undefined)
        errors.push(...toolExpectationErrors({ once: expected[key] }, actualTools, key))
    if (expected.count !== undefined)
      errors.push(...toolExpectationErrors({ count: expected.count }, actualTools, 'count'))
    if (expected.not !== undefined)
      errors.push(...toolExpectationErrors({ not: expected.not }, actualTools, 'not'))
    for (const key of ['receipts', 'receipt', 'expectReceipt', 'toolResults'] as const) {
      if (expected[key] === undefined) continue
      for (const item of receiptItems(expected[key])) {
        if (!actualReceipts.includes(item.tool))
          errors.push(key + ': missing receipt ' + item.tool)
        const spec = item as EvalReceiptExpectation & { contains?: string | string[]; result?: unknown; equals?: unknown; output?: unknown; schema?: unknown; resultSchema?: unknown }
        if (spec.contains !== undefined || spec.result !== undefined || spec.equals !== undefined ||
            spec.output !== undefined || spec.schema !== undefined || spec.resultSchema !== undefined) {
          const call = outcome.toolCalls.find((candidate) => candidate.tool === item.tool && candidate.result !== undefined)
          if (!call) {
            errors.push(key + ': result unavailable for ' + item.tool)
          } else {
            const resultText = call.result ?? ''
            for (const needle of spec.contains === undefined ? [] : Array.isArray(spec.contains) ? spec.contains : [spec.contains])
              if (!resultText.includes(needle)) errors.push(key + ': result does not contain required text for ' + item.tool)
            const valueSpecs: unknown[] = []
            if (spec.result !== undefined) valueSpecs.push(spec.result)
            if (spec.equals !== undefined) valueSpecs.push(spec.equals)
            if (spec.output !== undefined) valueSpecs.push(spec.output)
            if (valueSpecs.length || spec.schema !== undefined || spec.resultSchema !== undefined) {
              const parsed = parseJsonText(resultText)
              for (const value of valueSpecs) {
                if (parsed.ok) {
                  if (!deepEqual(parsed.value, value)) errors.push(key + ': result value mismatch for ' + item.tool)
                } else if (resultText !== value) errors.push(key + ': result value mismatch for ' + item.tool)
              }
              if (spec.schema !== undefined) {
                if (parsed.ok) checkSchemaValue(parsed.value, spec.schema, key, errors)
                else errors.push(key + ': result is not valid JSON for ' + item.tool)
              }
              if (spec.resultSchema !== undefined) {
                if (parsed.ok) checkSchemaValue(parsed.value, spec.resultSchema, key, errors)
                else errors.push(key + ': result is not valid JSON for ' + item.tool)
              }
            }
          }
        }
      }
    }
    errors.push(...textExpectationErrors(expected, outcome.text))
    if (expected.json !== undefined) {
      const parsed = parsedText(outcome.text, errors)
      if (parsed.ok && !deepEqual(parsed.value, expected.json)) errors.push('json: expected value mismatch')
    }
    if (expected.schema !== undefined) functionalErrors(expected.schema, outcome.text, errors)
    if (expected.outputSchema !== undefined) functionalErrors(expected.outputSchema, outcome.text, errors)
    if (expected.output !== undefined) {
      if (isZodLike(expected.output) || looksLikeJsonSchema(expected.output))
        functionalErrors(expected.output, outcome.text, errors)
      else {
        const parsed = parsedText(outcome.text, errors)
        if (parsed.ok && !deepEqual(parsed.value, expected.output)) errors.push('output: expected value mismatch')
      }
    }
  }
  errors.push(...limitErrors(currentUsageLimits(caseDef, expected), outcome))
  return [...new Set(errors)]
}

// ---------------------------------------------------------------------------
// Judge
// ---------------------------------------------------------------------------

function normalizeJudgeResult(value: unknown, passScore: number): { pass: boolean; score: number; reason?: string } | undefined {
  let pass: boolean | undefined
  let score: number | undefined
  let reason: string | undefined
  if (typeof value === 'boolean') {
    pass = value
    score = value ? 1 : 0
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > 1) return undefined
    score = value
  } else if (isPlainObject(value)) {
    if (value.pass !== undefined && typeof value.pass !== 'boolean') return undefined
    if (value.score !== undefined && (typeof value.score !== 'number' || !Number.isFinite(value.score) || value.score < 0 || value.score > 1))
      return undefined
    if (value.reason !== undefined && typeof value.reason !== 'string') return undefined
    pass = value.pass
    score = value.score
    reason = value.reason
    if (pass === undefined && score === undefined) return undefined
  } else return undefined
  if (score === undefined) score = pass ? 1 : 0
  if (pass === undefined) pass = score >= passScore - 1e-12
  return { pass, score, ...(reason !== undefined && { reason }) }
}

// ---------------------------------------------------------------------------
// Report construction / redaction
// ---------------------------------------------------------------------------

function defaultRedactors(extra: readonly (string | RegExp)[] = []): ((text: string) => string) {
  const literals = extra.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
  const patterns = extra.filter((entry): entry is RegExp => entry instanceof RegExp)
  return (text: string) => {
    let next = text
    for (const literal of literals) next = next.split(literal).join(REDACTED)
    for (const pattern of patterns) {
      const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'
      next = next.replace(new RegExp(pattern.source, flags), REDACTED)
    }
    for (const pattern of SECRET_PATTERNS) next = next.replace(pattern, REDACTED)
    return next
  }
}

function redactValue(value: unknown, redact: (text: string) => string, depth = 0): unknown {
  if (depth > 64) return '[truncated]'
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, redact, depth + 1))
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) copy[key] = redactValue(entry, redact, depth + 1)
    return copy
  }
  return value
}

function sanitizeSchemaValue(value: unknown, depth = 0): unknown {
  if (depth > 16) return '[schema]'
  if (isZodLike(value)) return { schema: 'custom' }
  if (value instanceof RegExp) return value.toString()
  if (typeof value === 'function') return undefined
  if (Array.isArray(value)) return value.map((entry) => sanitizeSchemaValue(entry, depth + 1))
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      const next = sanitizeSchemaValue(entry, depth + 1)
      if (next !== undefined) copy[key] = next
    }
    return copy
  }
  return value
}

function describeExpectation(expected: EvalExpectation): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const copyKnown = (keys: readonly string[], target: Record<string, unknown> = out) => {
    for (const key of keys) {
      if (expected[key as keyof EvalExpectation] === undefined) continue
      const value = expected[key as keyof EvalExpectation]
      if (typeof value === 'function') continue
      const sanitized = sanitizeSchemaValue(value)
      if (sanitized !== undefined) target[key] = sanitized
    }
  }
  copyKnown([
    'tools', 'toolCalls', 'expectToolCall', 'order', 'expectOrder', 'once', 'exactlyOnce', 'count', 'not',
    'receipts', 'receipt', 'expectReceipt', 'toolResults', 'text', 'exact', 'contains',
    'notContains', 'regex', 'json', 'schema', 'outputSchema', 'output', 'usage', 'latency',
    'maxTokens', 'maxInputTokens', 'maxOutputTokens', 'maxCost', 'maxModelCalls',
    'maxLatencyMs', 'maxDurationMs', 'judgePassScore',
  ])
  if (expected.judge !== undefined) out.judge = 'custom'
  return out
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

function roundScore(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

function aggregateUsage(cases: readonly EvalCaseReport[]): EvalUsageSummary | null {
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens: number | null = 0
  let any = false
  for (const entry of cases) {
    if (!entry.usage) continue
    any = true
    inputTokens += entry.usage.inputTokens
    outputTokens += entry.usage.outputTokens
    if (entry.usage.cacheReadTokens === null) cacheReadTokens = null
    else if (cacheReadTokens !== null) cacheReadTokens += entry.usage.cacheReadTokens
  }
  if (!any) return null
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cacheReadTokens }
}

function isEvalReportLike(value: unknown): value is EvalReport {
  if (!isPlainObject(value) || !Array.isArray(value.cases)) return false
  return value.cases.every((entry) => isPlainObject(entry) &&
    typeof entry.id === 'string' &&
    (entry.status === 'passed' || entry.status === 'failed' || entry.status === 'skipped'))
}

function collectRedactors(options: { redact?: (string | RegExp)[]; secrets?: (string | RegExp)[] }): (string | RegExp)[] {
  return [...(options.redact ?? []), ...(options.secrets ?? [])]
}

// ---------------------------------------------------------------------------
// runEval
// ---------------------------------------------------------------------------

/** Detect positional `run(input, context)` callbacks while keeping `run(context)` support. */
function runTakesInput(run: EvalRun): boolean {
  try {
    const source = Function.prototype.toString.call(run).trim()
    const match = /^(?:async\s+)?(?:function\b[^(]*\(([^)]*)\)|\(([^)]*)\)|([A-Za-z_$][\w$]*)\s*=>)/.exec(source)
    const params = match ? (match[1] ?? match[2] ?? match[3] ?? '') : ''
    const first = params.split(',')[0]?.trim() ?? ''
    if (!first || first.startsWith('{') || first.startsWith('[')) return false
    if (/^(?:context|ctx|options|opts|case|caseDef|evaluation)$/i.test(first)) return false
    return true
  } catch {
    return false
  }
}

export async function runEval(definition: unknown, inputOptions?: EvalRunOptions): Promise<EvalReport> {
  const def = defineEval(definition)
  const options = validateRunOptions(inputOptions)
  const includeAll = options.include === true || options.includeDetails === true
  const includeInput = includeAll || options.includeInput === true
  const includeActual = includeAll || options.includeActual === true
  const includeArgs = includeAll || options.includeArgs === true
  const includeResults = includeAll || options.includeResults === true
  const includeOutput = includeAll || options.includeOutput === true
  const includeJudgeReason = includeAll || options.includeJudgeReason === true || options.includeReason === true
  const includeTrace = includeAll || options.includeTrace === true
  const run = options.run ?? def.run
  const model = options.model ?? def.model ?? def.agentOptions?.model
  const hasRunnable = def.cases.some((caseDef) => !(caseDef.skip === true || typeof caseDef.skip === 'string'))
  if (!run && !model && hasRunnable)
    throw new AppError('NOT_CONFIGURED', 'Eval requires a model or an injectable run function')
  const tools = mergeTools(def, options)
  const principal = options.principal ?? def.principal ?? DEFAULT_PRINCIPAL
  const rates = options.rates ?? def.rates
  const costFn = options.cost ?? def.cost
  const thresholds = options.thresholds ?? def.thresholds
  const judgePassScore = options.judgePassScore ?? def.judgePassScore ?? 0.5
  const redact = defaultRedactors(collectRedactors(options))

  const started = performance.now()
  const cases: EvalCaseReport[] = []
  for (let index = 0; index < def.cases.length; index += 1) {
    const caseDef = def.cases[index]
    const id = caseDef.id ?? caseDef.name ?? 'case-' + (index + 1)
    const name = caseDef.name
    const expected = caseDef.expected
    const expectedReport = expected === undefined ? undefined : describeExpectation(expected)
    const base: Pick<EvalCaseReport, 'id' | 'name'> = { id, ...(name !== undefined && { name }) }
    if (caseDef.skip !== undefined && caseDef.skip !== false) {
      cases.push({
        ...base,
        status: 'skipped',
        ...(expectedReport !== undefined && { expected: expectedReport }),
        ...(typeof caseDef.skip === 'string' && { reason: caseDef.skip }),
      })
      continue
    }
    const casePrincipal = identity(caseDef.who ?? caseDef.principal ?? principal)
    const caseJudge = caseDef.judge ?? expected?.judge ?? options.judge ?? def.judge
    const caseJudgePassScore = expected?.judgePassScore ?? judgePassScore
    const caseModel = def.judgeModel ?? model
    const signal = new AbortController().signal
    const caseStarted = performance.now()
    let outcome: CaseOutcome
    let errors: string[] = []
    let partial: NormalizedToolCall[] = []
    try {
      const runner = caseDef.run ?? run
      const runContext: EvalRunContext = {
        input: caseDef.input,
        case: caseDef,
        id,
        ...(name !== undefined && { name }),
        index,
        ...(expected !== undefined && { expected }),
        principal: casePrincipal,
        signal,
        ...(model !== undefined && { model }),
        tools,
        ...(def.agentOptions !== undefined && {
          agentOptions: (() => {
            const { model: _model, tools: _tools, ...rest } = def.agentOptions!
            return rest
          })(),
        }),
      }
      const raw: EvalRunResult = runner
        ? await (runTakesInput(runner)
            ? (runner as unknown as (input: string, context: EvalRunContext) => EvalRunResult | Promise<EvalRunResult>)(caseDef.input, runContext)
            : runner(runContext))
        : await defaultRun(model as Model, tools, def.agentOptions, casePrincipal, caseDef.input, signal)
      const measured = performance.now() - caseStarted
      outcome = normalizeOutcome(raw, measured, partial, rates)
      if (outcome.cost === null && costFn) {
        const custom = costFn({ usage: outcome.usage, toolCalls: outcome.toolCalls, caseId: id })
        if (typeof custom === 'number' && Number.isFinite(custom) && custom >= 0)
          outcome = { ...outcome, cost: custom }
      }
    } catch (error) {
      const measured = performance.now() - caseStarted
      partial = (error as { partialToolCalls?: NormalizedToolCall[] })?.partialToolCalls ?? []
      errors.push(error instanceof AppError ? error.code + ' · ' + error.message.replace(new RegExp('^' + error.code + ' · '), '') : 'RUNTIME_FAILED')
      outcome = {
        text: '', receipts: [], executedTools: partial.map((call) => call.tool), toolCalls: partial,
        usage: null, modelCalls: 0, durationMs: measured, cost: null, hasOutput: false,
      }
    }
    let structuralErrors = errors.length ? [] : expectationErrors(caseDef, expected, outcome)
    let judgeResult: { pass: boolean; score: number; reason?: string } | undefined
    let judgeErrors: string[] = []
    if (caseJudge && errors.length === 0) {
      try {
        const expectedText = typeof expected?.text === 'string'
          ? expected.text
          : expected?.exact
        const rawJudge = await caseJudge({
          input: caseDef.input,
          expected,
          actual: outcome.text,
          text: outcome.text,
          output: outcome.text,
          ...(expectedText !== undefined && { expectedText }),
          actualText: outcome.text,
          actualResult: {
            text: outcome.text,
            tools: outcome.executedTools,
            receipts: outcome.receipts,
            toolCalls: outcome.toolCalls,
            usage: outcome.usage,
            modelCalls: outcome.modelCalls,
            durationMs: roundMs(outcome.durationMs),
            ...(outcome.hasOutput && { output: outcome.output }),
            ...(outcome.cost !== null && { cost: outcome.cost }),
          },
          caseId: id,
          id,
          ...(name !== undefined && { name }),
          index,
          usage: outcome.usage,
          modelCalls: outcome.modelCalls,
          durationMs: roundMs(outcome.durationMs),
          toolCalls: outcome.toolCalls,
          receipts: outcome.receipts,
          tools: outcome.executedTools,
          ...(caseModel !== undefined && { model: caseModel }),
        })
        judgeResult = normalizeJudgeResult(rawJudge, caseJudgePassScore)
        if (!judgeResult) judgeErrors.push('judge: invalid result')
      } catch (error) {
        judgeErrors.push('judge: ' + (error instanceof AppError ? error.code : 'failed'))
        judgeResult = { pass: false, score: 0 }
      }
    }
    const passed = errors.length === 0 && structuralErrors.length === 0 && judgeErrors.length === 0 &&
      (judgeResult === undefined || judgeResult.pass)
    const score = judgeResult !== undefined && judgeErrors.length === 0
      ? judgeResult.score
      : passed ? 1 : 0
    const allErrors = [...errors, ...structuralErrors, ...judgeErrors]
    if (judgeResult && !judgeResult.pass && judgeErrors.length === 0) allErrors.push('judge: did not pass')
    const actualReport: Record<string, unknown> = {
      tools: outcome.executedTools,
      receipts: outcome.receipts,
      modelCalls: outcome.modelCalls,
      usage: outcome.usage,
      durationMs: roundMs(outcome.durationMs),
      cost: outcome.cost,
      textLength: outcome.text.length,
      ...(outcome.hasOutput && { outputType: typeName(outcome.output) }),
    }
    if (includeInput) actualReport.input = caseDef.input
    if (includeActual) {
      actualReport.text = outcome.text
      if (outcome.hasOutput) actualReport.output = outcome.output
    }
    if (includeActual || includeArgs || includeResults) {
      actualReport.toolCalls = outcome.toolCalls.map((call) => ({
        tool: call.tool,
        ...((includeActual || includeArgs) && call.args !== undefined && { args: call.args }),
        ...((includeActual || includeResults) && call.result !== undefined && { result: call.result }),
      }))
    }
    if (includeTrace && outcome.trace !== undefined) actualReport.trace = outcome.trace
    const caseReport: EvalCaseReport = {
      ...base,
      status: passed ? 'passed' : 'failed',
      score: roundScore(score),
      ok: passed,
      ...(expectedReport !== undefined && { expected: expectedReport }),
      actual: actualReport,
      ...(judgeResult && {
        judge: {
          pass: judgeResult.pass,
          score: roundScore(judgeResult.score),
          ...(includeJudgeReason && judgeResult.reason !== undefined && { reason: judgeResult.reason }),
        },
      }),
      ...(allErrors.length && { errors: allErrors }),
      usage: outcome.usage,
      modelCalls: outcome.modelCalls,
      durationMs: roundMs(outcome.durationMs),
      cost: outcome.cost,
      tokens: outcome.usage?.totalTokens ?? 0,
      ...(includeTrace && outcome.trace !== undefined && { trace: outcome.trace }),
    }
    if (includeInput) (caseReport as EvalCaseReport & { input?: string }).input = caseDef.input
    cases.push(caseReport)
  }
  const durationMs = roundMs(performance.now() - started)
  const total = cases.length
  const passed = cases.filter((entry) => entry.status === 'passed').length
  const failed = cases.filter((entry) => entry.status === 'failed').length
  const skipped = cases.filter((entry) => entry.status === 'skipped').length
  const evaluated = passed + failed
  const passRate = evaluated === 0 ? 1 : passed / evaluated
  const scores = cases.filter((entry) => entry.status !== 'skipped').map((entry) => entry.score ?? 0)
  const score = scores.length === 0 ? 1 : scores.reduce((sum, value) => sum + value, 0) / scores.length
  const usage = aggregateUsage(cases)
  const tokens = usage?.totalTokens ?? 0
  const cost = costFn
    ? costFn({ usage, toolCalls: [], caseId: '' })
    : computeCost(usage ?? null, rates, undefined)
  const modelCalls = cases.reduce((sum, entry) => sum + (entry.modelCalls ?? 0), 0)
  const minPassRate = thresholds?.minPassRate ?? thresholds?.passRate ?? 1
  const minScore = thresholds?.minScore ?? thresholds?.score ?? 0
  const thresholdFailures: string[] = []
  if (passRate + 1e-12 < minPassRate)
    thresholdFailures.push('minPassRate: ' + roundScore(passRate) + ' < ' + minPassRate)
  if (score + 1e-12 < minScore)
    thresholdFailures.push('minScore: ' + roundScore(score) + ' < ' + minScore)
  if (thresholds?.maxTokens !== undefined && tokens > thresholds.maxTokens)
    thresholdFailures.push('maxTokens: ' + tokens + ' > ' + thresholds.maxTokens)
  if (thresholds?.maxCost !== undefined) {
    if (cost === null) thresholdFailures.push('maxCost: cost unavailable')
    else if (cost > thresholds.maxCost) thresholdFailures.push('maxCost: ' + cost + ' > ' + thresholds.maxCost)
  }
  if (thresholds?.maxDurationMs !== undefined && durationMs > thresholds.maxDurationMs)
    thresholdFailures.push('maxDurationMs: ' + durationMs + ' > ' + thresholds.maxDurationMs)
  if (thresholds?.maxLatencyMs !== undefined) {
    for (const entry of cases) {
      if (entry.status === 'skipped') continue
      if ((entry.durationMs ?? 0) > thresholds.maxLatencyMs)
        thresholdFailures.push('maxLatencyMs: ' + entry.id + ' ' + entry.durationMs + ' > ' + thresholds.maxLatencyMs)
    }
  }
  if (thresholds?.maxModelCalls !== undefined && modelCalls > thresholds.maxModelCalls)
    thresholdFailures.push('maxModelCalls: ' + modelCalls + ' > ' + thresholds.maxModelCalls)
  const thresholdReport: EvalThresholdReport | undefined = thresholds === undefined
    ? undefined
    : {
        minPassRate,
        minScore,
        ...(thresholds.maxTokens !== undefined && { maxTokens: thresholds.maxTokens }),
        ...(thresholds.maxCost !== undefined && { maxCost: thresholds.maxCost }),
        ...(thresholds.maxDurationMs !== undefined && { maxDurationMs: thresholds.maxDurationMs }),
        ...(thresholds.maxLatencyMs !== undefined && { maxLatencyMs: thresholds.maxLatencyMs }),
        ...(thresholds.maxModelCalls !== undefined && { maxModelCalls: thresholds.maxModelCalls }),
        failures: thresholdFailures,
      }
  const ok = thresholdFailures.length === 0
  let report: EvalReport = {
    version: 1,
    name: def.name ?? 'eval',
    ...(def.description !== undefined && { description: def.description }),
    ok,
    summary: {
      total, passed, failed, skipped, evaluated,
      passRate: roundScore(passRate),
      score: roundScore(score),
      ok,
      tokens,
      usage,
      cost,
      durationMs,
      modelCalls,
    },
    ...(thresholdReport !== undefined && { thresholds: thresholdReport }),
    cases,
  }
  if (options.baseline !== undefined) {
    const baseline = typeof options.baseline === 'string'
      ? await loadEvalBaseline(options.baseline)
      : options.baseline
    report = { ...report, comparison: compareEval(baseline, report) }
  }
  const redactedReport = redactValue(report, redact) as EvalReport
  if (options.saveBaseline !== undefined) await saveEvalBaseline(options.saveBaseline, redactedReport)
  return redactedReport
}

// ---------------------------------------------------------------------------
// compareEval
// ---------------------------------------------------------------------------

function reportCaseMap(report: unknown, label: string): Map<string, { status: string; score?: number; name?: string }> {
  let parsed = report
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return invalid('Invalid ' + label + ' report')
    }
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.cases)) invalid('Invalid ' + label + ' report')
  const map = new Map<string, { status: string; score?: number; name?: string }>()
  for (const entry of parsed.cases) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id.trim()) invalid('Invalid ' + label + ' report')
    if (entry.status !== 'passed' && entry.status !== 'failed' && entry.status !== 'skipped')
      invalid('Invalid ' + label + ' report')
    if (map.has(entry.id)) invalid('Invalid ' + label + ' report')
    map.set(entry.id, {
      status: entry.status,
      ...(typeof entry.score === 'number' && Number.isFinite(entry.score) && { score: entry.score }),
      ...(typeof entry.name === 'string' && { name: entry.name }),
    })
  }
  return map
}

function caseChange(baseline: { status: string; score?: number }, current: { status: string; score?: number }): EvalCaseChange {
  if (baseline.status === current.status) {
    if (baseline.status === 'skipped') return 'unchanged'
    const before = baseline.score ?? (baseline.status === 'passed' ? 1 : 0)
    const after = current.score ?? (current.status === 'passed' ? 1 : 0)
    if (after > before + 1e-9) return 'improved'
    if (after < before - 1e-9) return 'regressed'
    return 'unchanged'
  }
  if (baseline.status === 'failed' && current.status === 'passed') return 'improved'
  if (baseline.status === 'passed' && current.status === 'failed') return 'regressed'
  if (baseline.status === 'skipped' && current.status === 'passed') return 'improved'
  return 'unchanged'
}

function summarizeReport(report: unknown): EvalComparison['summary']['baseline'] {
  if (!isPlainObject(report)) return { total: 0, passed: 0, failed: 0, skipped: 0, passRate: 1, score: 1 }
  const summary = isPlainObject(report.summary) ? report.summary : undefined
  const cases = Array.isArray(report.cases) ? report.cases : []
  if (summary &&
      typeof summary.passed === 'number' && typeof summary.failed === 'number' &&
      typeof summary.skipped === 'number') {
    const total = typeof summary.total === 'number' ? summary.total : cases.length
    return {
      total,
      passed: summary.passed,
      failed: summary.failed,
      skipped: summary.skipped,
      passRate: typeof summary.passRate === 'number' ? summary.passRate : 1,
      score: typeof summary.score === 'number' ? summary.score : 1,
      ...(typeof summary.ok === 'boolean' && { ok: summary.ok }),
      ...(typeof summary.tokens === 'number' && { tokens: summary.tokens }),
    }
  }
  const passed = cases.filter((entry) => isPlainObject(entry) && entry.status === 'passed').length
  const failed = cases.filter((entry) => isPlainObject(entry) && entry.status === 'failed').length
  const skipped = cases.filter((entry) => isPlainObject(entry) && entry.status === 'skipped').length
  const evaluated = passed + failed
  return {
    total: cases.length,
    passed,
    failed,
    skipped,
    passRate: evaluated === 0 ? 1 : passed / evaluated,
    score: evaluated === 0 ? 1 : passed / evaluated,
    ...(typeof report.ok === 'boolean' && { ok: report.ok }),
  }
}

export function compareEval(baselineReport: unknown, currentReport: unknown): EvalComparison {
  const baseline = reportCaseMap(baselineReport, 'baseline')
  const current = reportCaseMap(currentReport, 'current')
  const cases: EvalComparisonCase[] = []
  let improved = 0
  let regressed = 0
  let unchanged = 0
  let added = 0
  let removed = 0
  for (const [id, currentEntry] of current) {
    const baselineEntry = baseline.get(id)
    if (!baselineEntry) {
      added += 1
      cases.push({
        id,
        ...(currentEntry.name !== undefined && { name: currentEntry.name }),
        status: 'added',
        baseline: null,
        current: { status: currentEntry.status, ...(currentEntry.score !== undefined && { score: currentEntry.score }) },
      })
      continue
    }
    const status = caseChange(baselineEntry, currentEntry)
    if (status === 'improved') improved += 1
    else if (status === 'regressed') regressed += 1
    else unchanged += 1
    const before = baselineEntry.score ?? (baselineEntry.status === 'passed' ? 1 : 0)
    const after = currentEntry.score ?? (currentEntry.status === 'passed' ? 1 : 0)
    cases.push({
      id,
      ...((currentEntry.name ?? baselineEntry.name) !== undefined && { name: currentEntry.name ?? baselineEntry.name }),
      status,
      baseline: { status: baselineEntry.status, ...(baselineEntry.score !== undefined && { score: baselineEntry.score }) },
      current: { status: currentEntry.status, ...(currentEntry.score !== undefined && { score: currentEntry.score }) },
      scoreDelta: roundScore(after - before),
    })
  }
  for (const [id, baselineEntry] of baseline) {
    if (current.has(id)) continue
    removed += 1
    cases.push({
      id,
      ...(baselineEntry.name !== undefined && { name: baselineEntry.name }),
      status: 'removed',
      baseline: { status: baselineEntry.status, ...(baselineEntry.score !== undefined && { score: baselineEntry.score }) },
      current: null,
    })
  }
  const baselineSummary = summarizeReport(baselineReport)
  const currentSummary = summarizeReport(currentReport)
  const overall: EvalComparison['status'] = regressed > 0 ? 'regressed' : improved > 0 ? 'improved' : 'unchanged'
  const tokensDelta = typeof baselineSummary.tokens === 'number' && typeof currentSummary.tokens === 'number'
    ? currentSummary.tokens - baselineSummary.tokens
    : null
  return {
    status: overall,
    ok: regressed === 0,
    hasRegression: regressed > 0,
    improved,
    regressed,
    unchanged,
    added,
    removed,
    cases,
    summary: {
      total: cases.length, status: overall, ok: regressed === 0,
      improved, regressed, unchanged, added, removed,
      baseline: baselineSummary,
      current: currentSummary,
      passRateDelta: roundScore(currentSummary.passRate - baselineSummary.passRate),
      scoreDelta: roundScore(currentSummary.score - baselineSummary.score),
      tokensDelta,
    },
  }
}

// ---------------------------------------------------------------------------
// Report formatting
// ---------------------------------------------------------------------------

function markdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

export function formatEvalReport(report: unknown, input?: 'json' | 'markdown' | 'md' | EvalFormatOptions): string {
  if (!isEvalReportLike(report)) invalid('Invalid eval report')
  let options: EvalFormatOptions
  if (typeof input === 'string') options = { format: input === 'md' ? 'markdown' : input }
  else if (input === undefined) options = {}
  else if (isPlainObject(input)) options = input as EvalFormatOptions
  else return invalid('Invalid eval format options')
  const extra = collectRedactors({ redact: options.redact, secrets: options.secrets })
  const value = extra.length ? redactValue(report, defaultRedactors(extra)) : report
  if ((options.format ?? 'json') === 'json') {
    return JSON.stringify(value, null, options.pretty === false ? 0 : 2) + '\n'
  }
  if (options.format !== 'markdown') return invalid('Invalid eval format')
  const summary = report.summary
  const lines: string[] = []
  lines.push('# Eval: ' + markdownCell(String(report.name ?? 'eval')))
  lines.push('')
  if (report.description) lines.push(markdownCell(report.description), '')
  lines.push('- **ok**: ' + String(report.ok))
  lines.push('- **cases**: ' + summary.total + ' (passed ' + summary.passed + ', failed ' + summary.failed + ', skipped ' + summary.skipped + ')')
  lines.push('- **pass rate**: ' + roundScore(summary.passRate * 100) + '%')
  lines.push('- **score**: ' + summary.score)
  lines.push('- **tokens**: ' + summary.tokens)
  lines.push('- **duration**: ' + summary.durationMs + ' ms')
  if (summary.cost !== null) lines.push('- **cost**: ' + summary.cost)
  if (report.thresholds && report.thresholds.failures.length)
    lines.push('- **threshold failures**: ' + report.thresholds.failures.join('; '))
  if (report.comparison) {
    lines.push('')
    lines.push('## Comparison vs baseline')
    lines.push('')
    lines.push('- **status**: ' + report.comparison.status)
    lines.push('- **improved**: ' + report.comparison.improved + ', **regressed**: ' + report.comparison.regressed +
      ', **unchanged**: ' + report.comparison.unchanged + ', **added**: ' + report.comparison.added +
      ', **removed**: ' + report.comparison.removed)
  }
  lines.push('')
  lines.push('| Case | Status | Score | Duration | Tokens | Errors |')
  lines.push('| --- | --- | --- | --- | --- | --- |')
  for (const entry of report.cases) {
    lines.push('| ' + [
      markdownCell(entry.id),
      entry.status,
      entry.score === undefined ? '' : String(entry.score),
      entry.durationMs === undefined ? '' : entry.durationMs + ' ms',
      String(entry.tokens ?? entry.usage?.totalTokens ?? ''),
      markdownCell((entry.errors ?? []).join('; ')),
    ].join(' | ') + ' |')
  }
  if (report.cases.some((entry) => entry.judge)) {
    lines.push('')
    lines.push('## Judge')
    lines.push('')
    for (const entry of report.cases) {
      if (!entry.judge) continue
      lines.push('- `' + entry.id + '`: pass=' + entry.judge.pass + ', score=' + entry.judge.score +
        (entry.judge.reason !== undefined ? ', reason=' + markdownCell(entry.judge.reason) : ''))
    }
  }
  return lines.join('\n') + '\n'
}

// ---------------------------------------------------------------------------
// Baseline save/load (bounded, atomic, 0600, no symlinks/non-regular/corrupt)
// ---------------------------------------------------------------------------

async function readBoundedJson(file: string, detail: string): Promise<unknown> {
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > MAX_BASELINE_BYTES) return invalid(detail)
    const buffer = Buffer.alloc(stat.size + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size !== stat.size) invalid(detail)
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(buffer.subarray(0, size)))
  } catch (error) {
    if (error instanceof AppError) throw error
    return invalid(detail)
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function writeAtomicJson(file: string, data: string, detail: string): Promise<void> {
  if (Buffer.byteLength(data) > MAX_BASELINE_BYTES) invalid(detail)
  const target = resolve(file)
  try {
    const existing = await lstat(target).catch(() => null)
    if (existing !== null && !existing.isFile()) invalid(detail)
  } catch {
    invalid(detail)
  }
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const temp = target + '.' + process.pid + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, data, { mode: 0o600, flag: 'wx' })
    await rename(temp, target)
  } catch {
    await rm(temp, { force: true }).catch(() => {})
    invalid(detail)
  }
}

/** Load and validate a bounded baseline report (≤4 MiB, regular file, no symlinks). */
export async function loadEvalBaseline(file: string): Promise<EvalReport> {
  if (typeof file !== 'string' || !file.trim()) invalid('Expected an eval baseline file')
  const value = await readBoundedJson(resolve(file), 'Expected eval baseline JSON (regular file, ≤4 MiB)')
  if (!isEvalReportLike(value)) invalid('Expected eval baseline JSON (regular file, ≤4 MiB)')
  reportCaseMap(value, 'baseline')
  return value as EvalReport
}

/** Atomically save a bounded baseline report (0600, ≤4 MiB, rejects symlinks/non-regular files). */
export async function saveEvalBaseline(file: string, report: unknown): Promise<void> {
  if (typeof file !== 'string' || !file.trim()) invalid('Expected an eval baseline file')
  if (!isEvalReportLike(report)) invalid('Expected an eval report')
  reportCaseMap(report, 'baseline')
  const data = JSON.stringify(report, null, 2) + '\n'
  await writeAtomicJson(file, data, 'Expected eval baseline file (atomic, 0600, ≤4 MiB)')
}

/** Atomically write an eval report/output JSON file (0600, ≤4 MiB). */
export async function writeEvalOutput(file: string, report: unknown): Promise<void> {
  if (typeof file !== 'string' || !file.trim()) invalid('Expected an eval output file')
  if (!isEvalReportLike(report)) invalid('Expected an eval report')
  reportCaseMap(report, 'output')
  await writeAtomicJson(file, JSON.stringify(report, null, 2) + '\n', 'Expected eval output file (atomic, 0600, ≤4 MiB)')
}

// Static convenience helpers on runEval without adding extra module exports to the
// bounded /testing value surface.
export const runEvalWithBaseline = Object.assign(runEval, {
  saveBaseline: saveEvalBaseline,
  loadBaseline: loadEvalBaseline,
})
