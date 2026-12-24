/**
 * Framework-agnostic guardrail policy engine (P0c).
 *
 * Structural, offline, self-contained: conditions -> outcome, approval chains,
 * host-provided budgets, version/revision CAS stores, and optional OPA/Cedar
 * adapters that only talk through an injected fetch. No built-in ledger, no
 * network, no secret/arg echo in reasons or errors.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { GuardrailError } from './errors.js'
import { boundedString, cloneJson, fail, isPlainObject } from './internal.js'

export type GuardrailPolicyOutcome = 'allow' | 'deny' | 'require_approval' | 'dual_control' | 'chain'
export const GUARDRAIL_POLICY_OUTCOMES: readonly GuardrailPolicyOutcome[] = Object.freeze([
  'allow', 'deny', 'require_approval', 'dual_control', 'chain',
])

export type GuardrailPolicyReasonCode =
  | 'DEFAULT_DENY'
  | 'DEFAULT_ALLOW'
  | 'POLICY_ALLOW'
  | 'POLICY_DENY'
  | 'POLICY_REQUIRE_APPROVAL'
  | 'POLICY_DUAL_CONTROL'
  | 'POLICY_CHAIN'
  | 'BUDGET_EXCEEDED'
  | 'SOD_OWNER_CANNOT_APPROVE'
  | 'OPA_ALLOW'
  | 'OPA_DENY'
  | 'OPA_REQUIRE_APPROVAL'
  | 'OPA_DUAL_CONTROL'
  | 'OPA_CHAIN'
  | 'CEDAR_ALLOW'
  | 'CEDAR_DENY'
  | 'CEDAR_REQUIRE_APPROVAL'
  | 'CEDAR_DUAL_CONTROL'
  | 'CEDAR_CHAIN'

export interface GuardrailPolicyChainLevel {
  level: number
  name?: string
  reviewers?: string[]
  roles?: string[]
  requiredCount: number
}

export interface GuardrailPolicyRuleLevel {
  name?: string
  reviewers?: string | readonly string[]
  users?: string | readonly string[]
  approvers?: string | readonly string[]
  roles?: string | readonly string[]
  role?: string
  requiredCount?: number
}

export interface GuardrailPolicyTimeWindow {
  from?: string | number
  to?: string | number
  start?: string | number
  end?: string | number
  after?: string | number
  before?: string | number
  daysOfWeek?: readonly (string | number)[]
  weekdays?: readonly (string | number)[]
  timeZone?: string
}

export interface GuardrailPolicyBudgetWindow {
  amount?: number
  count?: number
  outcome?: 'deny' | 'require_approval'
  reviewers?: string | readonly string[]
  users?: string | readonly string[]
  roles?: string | readonly string[]
  requiredCount?: number
  levels?: readonly GuardrailPolicyRuleLevel[]
  chain?: readonly GuardrailPolicyRuleLevel[]
  steps?: readonly GuardrailPolicyRuleLevel[]
}

export interface GuardrailPolicyBudgets {
  daily?: GuardrailPolicyBudgetWindow
  monthly?: GuardrailPolicyBudgetWindow
  dailyAmount?: number
  dailyCount?: number
  monthlyAmount?: number
  monthlyCount?: number
  outcome?: 'deny' | 'require_approval'
  reviewers?: string | readonly string[]
  users?: string | readonly string[]
  roles?: string | readonly string[]
  requiredCount?: number
  levels?: readonly GuardrailPolicyRuleLevel[]
  chain?: readonly GuardrailPolicyRuleLevel[]
  steps?: readonly GuardrailPolicyRuleLevel[]
}

export interface GuardrailPolicyConditions {
  tenant?: string | readonly string[]
  tenants?: string | readonly string[]
  roles?: string | readonly string[] | { any?: readonly string[]; all?: readonly string[] }
  role?: string
  tool?: string | readonly string[]
  tools?: string | readonly string[]
  toolPattern?: string | readonly string[]
  toolPatterns?: string | readonly string[]
  args?: Record<string, unknown>
  amount?: number | Record<string, unknown>
  amountCents?: number | Record<string, unknown>
  time?: GuardrailPolicyTimeWindow
  timeWindow?: GuardrailPolicyTimeWindow
  risk?: string | number | readonly (string | number)[] | Record<string, unknown>
  riskLevel?: string | number | readonly (string | number)[] | Record<string, unknown>
}

export interface GuardrailPolicyRule {
  id: string
  description?: string
  priority?: number
  conditions?: GuardrailPolicyConditions
  outcome: GuardrailPolicyOutcome
  reason?: string
  reviewers?: string | readonly string[]
  users?: string | readonly string[]
  approvers?: string | readonly string[]
  roles?: string | readonly string[]
  role?: string
  requiredCount?: number
  levels?: readonly GuardrailPolicyRuleLevel[]
  chain?: readonly GuardrailPolicyRuleLevel[]
  steps?: readonly GuardrailPolicyRuleLevel[]
  budgets?: GuardrailPolicyBudgets
  limits?: GuardrailPolicyBudgets
}

export interface GuardrailPolicyUsageWindow {
  amount?: number
  count?: number
}

export interface GuardrailPolicyUsage {
  daily?: GuardrailPolicyUsageWindow
  monthly?: GuardrailPolicyUsageWindow
  dailyAmount?: number
  dailyCount?: number
  monthlyAmount?: number
  monthlyCount?: number
}

export interface GuardrailPolicyRequest {
  tenant?: string
  tool?: string
  toolName?: string
  user?: string
  owner?: string | { user?: string; agent?: string; tenant?: string; id?: string }
  requester?: string | { user?: string; agent?: string; tenant?: string; id?: string }
  roles?: string | readonly string[]
  args?: Record<string, unknown>
  amount?: number
  amountCents?: number
  count?: number
  time?: string | number | Date
  now?: string | number | Date
  risk?: string | number
  write?: boolean
  readOnly?: boolean
  kind?: string
  resource?: string
  usage?: GuardrailPolicyUsage
}

export interface GuardrailPolicyResult {
  outcome: GuardrailPolicyOutcome
  chain?: GuardrailPolicyChainLevel[]
  reason: string
  policyVersion: string | number
  ruleId?: string
}

export interface GuardrailPolicyBudgetExplanation {
  checked: boolean
  exceeded: boolean
  window?: 'daily' | 'monthly'
  metric?: 'amount' | 'count'
  limit?: number
  used?: number
  requested?: number
}

export interface GuardrailPolicyExplanation extends GuardrailPolicyResult {
  matchedRuleIds: string[]
  evaluatedRules: Array<{ id: string; priority: number; matched: boolean; outcome: GuardrailPolicyOutcome }>
  budget: GuardrailPolicyBudgetExplanation
  explanation: string
}

export interface GuardrailPolicyDefinition {
  name?: string
  version?: string | number
  revision?: number
  description?: string
  rules: readonly GuardrailPolicyRule[]
  budgets?: GuardrailPolicyBudgets
  limits?: GuardrailPolicyBudgets
}

export interface GuardrailPolicy {
  readonly name: string
  readonly version: string | number
  readonly revision: number
  readonly rules: readonly GuardrailPolicyRule[]
  readonly budgets?: GuardrailPolicyBudgets
  evaluate(request: GuardrailPolicyRequest): GuardrailPolicyResult
  simulate(requests: readonly GuardrailPolicyRequest[]): GuardrailPolicyResult[] & {
    readonly results: GuardrailPolicyResult[]
    readonly summary: Record<GuardrailPolicyOutcome, number> & { total: number }
    readonly policyVersion: string | number
  }
  explain(request: GuardrailPolicyRequest): GuardrailPolicyExplanation
}

const compiledPolicies = new WeakSet<object>()
const policyDefinitions = new WeakMap<object, GuardrailPolicyDefinition>()
const MAX_RULES = 500
const MAX_CHAIN_LEVELS = 10
const MAX_REQUIRED_COUNT = 10
const MAX_ROLES = 64
const MAX_REASONS = 160

const OUTCOME_SET = new Set<string>(GUARDRAIL_POLICY_OUTCOMES)
const RULE_KEYS = new Set([
  'id', 'name', 'description', 'priority', 'conditions', 'when', 'match', 'outcome', 'reason',
  'reviewers', 'users', 'approvers', 'roles', 'role', 'requiredCount', 'levels', 'chain', 'steps',
  'budgets', 'limits',
])
const CONDITION_KEYS = new Set([
  'tenant', 'tenants', 'roles', 'role', 'tool', 'tools', 'toolPattern', 'toolPatterns',
  'args', 'arguments', 'amount', 'amountCents', 'time', 'timeWindow', 'risk', 'riskLevel',
])
const LEVEL_KEYS = new Set([
  'name', 'description', 'reviewers', 'users', 'approvers', 'roles', 'role', 'requiredCount',
])
const BUDGET_KEYS = new Set([
  'daily', 'monthly', 'dailyAmount', 'dailyCount', 'monthlyAmount', 'monthlyCount', 'outcome',
  'reviewers', 'users', 'approvers', 'roles', 'role', 'requiredCount', 'levels', 'chain', 'steps',
])
const BUDGET_WINDOW_KEYS = new Set([
  'amount', 'count', 'outcome', 'reviewers', 'users', 'approvers', 'roles', 'role', 'requiredCount',
  'levels', 'chain', 'steps',
])
const AMOUNT_OPERATOR_KEYS = new Set(['min', 'max', 'gt', 'gte', 'lt', 'lte', 'eq', 'equals', 'in'])
const VALUE_OPERATOR_KEYS = new Set([
  'eq', 'equals', 'in', 'notIn', 'gte', 'gt', 'lte', 'lt', 'exists', 'contains', 'startsWith',
  'endsWith', 'matches', 'regex', 'not',
])
const RISK_ORDER: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4, severe: 4 }
const WEEKDAY_NAMES: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
}

interface NormalizedLevel {
  name?: string
  reviewers: string[]
  roles: string[]
  requiredCount: number
}

interface NormalizedConditions {
  tenants?: string[]
  rolesAny?: string[]
  rolesAll?: string[]
  toolPatterns?: string[]
  args?: Record<string, unknown>
  amount?: Record<string, unknown> | number
  time?: NormalizedTimeWindow
  risk?: NormalizedRisk
}

interface NormalizedTimeWindow {
  mode: 'clock' | 'instant' | 'days'
  from?: string | number
  to?: string | number
  after?: string | number
  before?: string | number
  days?: number[]
  timeZone?: string
}

interface NormalizedRisk {
  values?: (string | number)[]
  min?: number | string
  max?: number | string
  gt?: number | string
  gte?: number | string
  lt?: number | string
  lte?: number | string
  eq?: string | number
  in?: (string | number)[]
}

interface NormalizedBudgetWindow {
  amount?: number
  count?: number
  outcome: 'deny' | 'require_approval'
  chain?: GuardrailPolicyChainLevel[]
}

interface NormalizedBudgets {
  daily?: NormalizedBudgetWindow
  monthly?: NormalizedBudgetWindow
}

interface NormalizedRule {
  id: string
  description?: string
  priority: number
  conditions: NormalizedConditions
  outcome: GuardrailPolicyOutcome
  reason: string
  chain?: GuardrailPolicyChainLevel[]
  budgets?: NormalizedBudgets
  raw: GuardrailPolicyRule
}

function invalid(detail?: string): never {
  fail('INVALID_INPUT', detail)
}

function nonEmptyString(value: unknown, detail: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function optionalString(value: unknown, detail: string, max = 256): string | undefined {
  if (value === undefined) return undefined
  return nonEmptyString(value, detail, max)
}

function boolOrUndefined(value: unknown, detail: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') invalid(detail)
  return value
}

function normalizeStringArray(value: unknown, detail: string, maxItems = 64): string[] {
  const raw = typeof value === 'string' ? [value] : value
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > maxItems) invalid(detail)
  const output: string[] = []
  for (const item of raw) {
    const text = nonEmptyString(item, detail, 256)
    if (!output.includes(text)) output.push(text)
  }
  return output
}

function collectUserList(record: Record<string, unknown>, keys: string[], detail: string): string[] {
  const output: string[] = []
  for (const key of keys) {
    if (record[key] === undefined) continue
    for (const item of normalizeStringArray(record[key], detail, MAX_ROLES)) {
      if (!output.includes(item)) output.push(item)
    }
  }
  return output
}

function normalizeRiskValue(value: unknown, detail: string): string | number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && value.length <= 64 && !/[\u0000-\u001f\u007f]/.test(value)) return value
  invalid(detail)
}

function riskNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && Object.hasOwn(RISK_ORDER, value.toLowerCase())) return RISK_ORDER[value.toLowerCase()]
  return undefined
}

function parseClock(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value)
  if (!match) return undefined
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0)
}

function parseInstant(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function weekdayOf(date: Date, timeZone?: string): number | undefined {
  try {
    if (!timeZone) return date.getUTCDay()
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).formatToParts(date)
    const weekday = parts.find((part) => part.type === 'weekday')?.value ?? ''
    return Object.hasOwn(WEEKDAY_NAMES, weekday.toLowerCase()) ? WEEKDAY_NAMES[weekday.toLowerCase()] : undefined
  } catch {
    return undefined
  }
}

function clockSecondsOf(date: Date, timeZone?: string): number | undefined {
  try {
    if (!timeZone) return date.getUTCHours() * 3600 + date.getUTCMinutes() * 60 + date.getUTCSeconds()
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(date)
    const hour = Number(parts.find((part) => part.type === 'hour')?.value)
    const minute = Number(parts.find((part) => part.type === 'minute')?.value)
    const second = Number(parts.find((part) => part.type === 'second')?.value)
    if (![hour, minute, second].every(Number.isFinite)) return undefined
    return (hour % 24) * 3600 + minute * 60 + second
  } catch {
    return undefined
  }
}

function normalizeDays(value: unknown, detail: string): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 14) invalid(detail)
  const days: number[] = []
  for (const item of value) {
    let day: number | undefined
    if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 6) day = item
    else if (typeof item === 'string' && Object.hasOwn(WEEKDAY_NAMES, item.toLowerCase())) day = WEEKDAY_NAMES[item.toLowerCase()]
    if (day === undefined) invalid(detail)
    if (!days.includes(day)) days.push(day)
  }
  return days
}

function normalizeTime(raw: unknown): NormalizedTimeWindow {
  if (!isPlainObject(raw)) invalid('policy.conditions.time')
  for (const key of Object.keys(raw)) {
    if (!['from', 'to', 'start', 'end', 'after', 'before', 'daysOfWeek', 'weekdays', 'timeZone'].includes(key))
      invalid('policy.conditions.time')
  }
  const fromRaw = raw.from ?? raw.start
  const toRaw = raw.to ?? raw.end
  if (raw.from !== undefined && raw.start !== undefined && raw.from !== raw.start) invalid('policy.conditions.time')
  if (raw.to !== undefined && raw.end !== undefined && raw.to !== raw.end) invalid('policy.conditions.time')
  const after = raw.after
  const before = raw.before
  const timeZone = optionalString(raw.timeZone, 'policy.conditions.time', 64)
  if (timeZone !== undefined) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date())
    } catch {
      invalid('policy.conditions.time')
    }
  }
  const clockParts = [fromRaw, toRaw, after, before].filter((value) => value !== undefined)
  const allClock = clockParts.length > 0 && clockParts.every((value) => parseClock(value) !== undefined)
  const allInstant = clockParts.length > 0 && clockParts.every((value) => parseInstant(value) !== undefined)
  const hasDays = raw.daysOfWeek !== undefined || raw.weekdays !== undefined
  if (raw.daysOfWeek !== undefined && raw.weekdays !== undefined) {
    if (JSON.stringify(raw.daysOfWeek) !== JSON.stringify(raw.weekdays)) invalid('policy.conditions.time')
  }
  const days = hasDays ? normalizeDays(raw.daysOfWeek ?? raw.weekdays, 'policy.conditions.time') : undefined
  if (clockParts.length > 0 && !allClock && !allInstant) invalid('policy.conditions.time')
  if (clockParts.length === 0 && !hasDays) invalid('policy.conditions.time')
  const mode: NormalizedTimeWindow['mode'] = allClock ? 'clock' : allInstant ? 'instant' : 'days'
  if (mode === 'instant' && (fromRaw !== undefined || toRaw !== undefined)) {
    const from = parseInstant(fromRaw)
    const to = parseInstant(toRaw)
    if (from !== undefined && to !== undefined && from > to) invalid('policy.conditions.time')
  }
  return {
    mode,
    ...(fromRaw !== undefined && { from: fromRaw as string | number }),
    ...(toRaw !== undefined && { to: toRaw as string | number }),
    ...(after !== undefined && { after: after as string | number }),
    ...(before !== undefined && { before: before as string | number }),
    ...(days !== undefined && { days }),
    ...(timeZone !== undefined && { timeZone }),
  }
}

function normalizeAmount(raw: unknown): Record<string, unknown> | number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) invalid('policy.conditions.amount')
    return raw
  }
  if (!isPlainObject(raw)) invalid('policy.conditions.amount')
  const keys = Object.keys(raw)
  if (!keys.length || keys.some((key) => !AMOUNT_OPERATOR_KEYS.has(key))) invalid('policy.conditions.amount')
  const output: Record<string, unknown> = {}
  for (const key of keys) {
    const value = raw[key]
    if (key === 'in') {
      if (!Array.isArray(value) || !value.length || value.some((item) => typeof item !== 'number' || !Number.isFinite(item) || item < 0))
        invalid('policy.conditions.amount')
      output[key] = [...value]
    } else {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid('policy.conditions.amount')
      output[key === 'equals' ? 'eq' : key] = value
    }
  }
  return output
}

function normalizeRisk(raw: unknown): NormalizedRisk {
  if (Array.isArray(raw) || typeof raw === 'string' || typeof raw === 'number') {
    if (Array.isArray(raw)) {
      if (!raw.length) invalid('policy.conditions.risk')
      return { values: raw.map((item) => normalizeRiskValue(item, 'policy.conditions.risk')) }
    }
    return { values: [normalizeRiskValue(raw, 'policy.conditions.risk')] }
  }
  if (!isPlainObject(raw)) invalid('policy.conditions.risk')
  const keys = Object.keys(raw)
  if (!keys.length || keys.some((key) => !['eq', 'equals', 'in', 'min', 'max', 'gt', 'gte', 'lt', 'lte'].includes(key)))
    invalid('policy.conditions.risk')
  const output: NormalizedRisk = {}
  for (const key of keys) {
    const value = raw[key]
    if (key === 'in') {
      if (!Array.isArray(value) || !value.length) invalid('policy.conditions.risk')
      output.in = value.map((item) => normalizeRiskValue(item, 'policy.conditions.risk'))
    } else if (key === 'eq' || key === 'equals') {
      output.eq = normalizeRiskValue(value, 'policy.conditions.risk')
    } else {
      if (typeof value !== 'number' && typeof value !== 'string') invalid('policy.conditions.risk')
      if (typeof value === 'number' && !Number.isFinite(value)) invalid('policy.conditions.risk')
      if (key === 'min' || key === 'max' || key === 'gt' || key === 'gte' || key === 'lt' || key === 'lte') output[key] = value
    }
  }
  return output
}

function compileToolPattern(value: unknown):
  | { kind: 'exact'; value: string }
  | { kind: 'glob'; value: RegExp }
  | { kind: 'regex'; value: RegExp } {
  const text = nonEmptyString(value, 'policy.conditions.tool', 256)
  if (/\*|\?/.test(text)) {
    const escaped = text.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
    return { kind: 'glob', value: new RegExp('^' + escaped + '$') }
  }
  if (/[\^$[\](){}|\\]|\.\*/.test(text)) {
    try {
      return { kind: 'regex', value: new RegExp(text) }
    } catch {
      invalid('policy.conditions.tool')
    }
  }
  return { kind: 'exact', value: text }
}

interface ToolMatcher {
  kind: 'exact' | 'glob' | 'regex'
  value: string | RegExp
}

function normalizeConditions(raw: unknown): NormalizedConditions {
  if (raw === undefined) return {}
  if (!isPlainObject(raw)) invalid('policy.conditions')
  for (const key of Object.keys(raw)) {
    if (!CONDITION_KEYS.has(key)) invalid('policy.conditions')
  }
  const output: NormalizedConditions = {}
  const tenantsRaw = raw.tenant ?? raw.tenants
  if (raw.tenant !== undefined && raw.tenants !== undefined && JSON.stringify(raw.tenant) !== JSON.stringify(raw.tenants))
    invalid('policy.conditions.tenant')
  if (tenantsRaw !== undefined) output.tenants = normalizeStringArray(tenantsRaw, 'policy.conditions.tenant', 64)
  if (raw.roles !== undefined) {
    if (isPlainObject(raw.roles)) {
      const allowed = new Set(['any', 'all'])
      if (Object.keys(raw.roles).some((key) => !allowed.has(key))) invalid('policy.conditions.roles')
      const any = raw.roles.any === undefined ? undefined : normalizeStringArray(raw.roles.any, 'policy.conditions.roles', MAX_ROLES)
      const all = raw.roles.all === undefined ? undefined : normalizeStringArray(raw.roles.all, 'policy.conditions.roles', MAX_ROLES)
      if (any) output.rolesAny = any
      if (all) output.rolesAll = all
      if (!any && !all) invalid('policy.conditions.roles')
    } else {
      output.rolesAny = normalizeStringArray(raw.roles, 'policy.conditions.roles', MAX_ROLES)
    }
  }
  if (raw.role !== undefined) {
    const role = normalizeStringArray(raw.role, 'policy.conditions.roles', 1)
    output.rolesAny = [...new Set([...(output.rolesAny ?? []), ...role])]
  }
  const toolRaw = raw.tool ?? raw.tools
  const patternRaw = raw.toolPattern ?? raw.toolPatterns
  if (raw.tool !== undefined && raw.tools !== undefined && JSON.stringify(raw.tool) !== JSON.stringify(raw.tools))
    invalid('policy.conditions.tool')
  if (raw.toolPattern !== undefined && raw.toolPatterns !== undefined &&
      JSON.stringify(raw.toolPattern) !== JSON.stringify(raw.toolPatterns)) invalid('policy.conditions.tool')
  const tools: ToolMatcher[] = []
  for (const value of [...(toolRaw === undefined ? [] : (Array.isArray(toolRaw) ? toolRaw : [toolRaw])),
    ...(patternRaw === undefined ? [] : (Array.isArray(patternRaw) ? patternRaw : [patternRaw]))]) {
    if (typeof value !== 'string' || !value.trim()) invalid('policy.conditions.tool')
    // toolPattern accepts regex forms; tool is exact/glob.
    const isPattern = patternRaw !== undefined && (Array.isArray(patternRaw) ? patternRaw : [patternRaw]).includes(value)
    if (isPattern && /[\^$[\](){}|\\]|\.\*/.test(value)) {
      try {
        tools.push({ kind: 'regex', value: new RegExp(value) })
      } catch {
        invalid('policy.conditions.tool')
      }
    } else {
      const matcher = compileToolPattern(value)
      tools.push(matcher)
    }
  }
  if (tools.length) output.toolPatterns = tools as unknown as string[]
  const argsRaw = raw.args ?? raw.arguments
  if (raw.args !== undefined && raw.arguments !== undefined && JSON.stringify(raw.args) !== JSON.stringify(raw.arguments))
    invalid('policy.conditions.args')
  if (argsRaw !== undefined) {
    if (!isPlainObject(argsRaw)) invalid('policy.conditions.args')
    assertArgMatchers(argsRaw, 'policy.conditions.args')
    output.args = cloneJson(argsRaw, 'INVALID_INPUT', 'policy.conditions.args')
  }
  const amountRaw = raw.amount ?? raw.amountCents
  if (raw.amount !== undefined && raw.amountCents !== undefined && JSON.stringify(raw.amount) !== JSON.stringify(raw.amountCents))
    invalid('policy.conditions.amount')
  if (amountRaw !== undefined) output.amount = normalizeAmount(amountRaw)
  const timeRaw = raw.time ?? raw.timeWindow
  if (raw.time !== undefined && raw.timeWindow !== undefined && JSON.stringify(raw.time) !== JSON.stringify(raw.timeWindow))
    invalid('policy.conditions.time')
  if (timeRaw !== undefined) output.time = normalizeTime(timeRaw)
  const riskRaw = raw.risk ?? raw.riskLevel
  if (raw.risk !== undefined && raw.riskLevel !== undefined && JSON.stringify(raw.risk) !== JSON.stringify(raw.riskLevel))
    invalid('policy.conditions.risk')
  if (riskRaw !== undefined) output.risk = normalizeRisk(riskRaw)
  return output
}

function isOperatorObject(value: Record<string, unknown>): boolean {
  return Object.keys(value).some((key) => VALUE_OPERATOR_KEYS.has(key))
}

function assertArgMatchers(value: Record<string, unknown>, detail: string): void {
  for (const item of Object.values(value)) {
    if (isPlainObject(item)) {
      if (isOperatorObject(item)) {
        for (const [key, operand] of Object.entries(item)) {
          if (!VALUE_OPERATOR_KEYS.has(key)) invalid(detail)
          if (key === 'matches' || key === 'regex') {
            if (typeof operand !== 'string') invalid(detail)
            try {
              new RegExp(operand)
            } catch {
              invalid(detail)
            }
          }
          if ((key === 'in' || key === 'notIn') && !Array.isArray(operand)) invalid(detail)
          if (key === 'exists' && typeof operand !== 'boolean') invalid(detail)
          if (key === 'not' && !isPlainObject(operand)) invalid(detail)
        }
        if (isPlainObject(item.not)) assertArgMatchers({ not: item.not }, detail)
      } else {
        assertArgMatchers(item, detail)
      }
    } else if (Array.isArray(item)) {
      for (const entry of item) if (isPlainObject(entry) && isOperatorObject(entry)) assertArgMatchers({ entry }, detail)
    }
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => sameJson(item, b[index]))
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aKeys = Object.keys(a as object)
    const bKeys = Object.keys(b as object)
    if (aKeys.length !== bKeys.length) return false
    return aKeys.every((key) => Object.hasOwn(b, key) && sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  }
  return false
}

function pathValue(record: Record<string, unknown>, key: string): unknown {
  if (Object.hasOwn(record, key)) return record[key]
  if (!key.includes('.')) return undefined
  let current: unknown = record
  for (const part of key.split('.')) {
    if (!isPlainObject(current) || !Object.hasOwn(current, part)) return undefined
    current = current[part]
  }
  return current
}

function matchValue(actual: unknown, expected: unknown): boolean {
  if (isPlainObject(expected) && isOperatorObject(expected)) {
    for (const [key, operand] of Object.entries(expected)) {
      switch (key) {
        case 'eq':
        case 'equals':
          if (!sameJson(actual, operand)) return false
          break
        case 'in':
          if (!Array.isArray(operand) || !operand.some((item) => sameJson(actual, item))) return false
          break
        case 'notIn':
          if (Array.isArray(operand) && operand.some((item) => sameJson(actual, item))) return false
          break
        case 'exists': {
          if (operand !== true && operand !== false) return false
          if (operand !== (actual !== undefined)) return false
          break
        }
        case 'contains':
          if (typeof actual === 'string' && typeof operand === 'string') {
            if (!actual.includes(operand)) return false
          } else if (Array.isArray(actual)) {
            if (!actual.some((item) => sameJson(item, operand))) return false
          } else return false
          break
        case 'startsWith':
          if (typeof actual !== 'string' || typeof operand !== 'string' || !actual.startsWith(operand)) return false
          break
        case 'endsWith':
          if (typeof actual !== 'string' || typeof operand !== 'string' || !actual.endsWith(operand)) return false
          break
        case 'matches':
        case 'regex':
          if (typeof actual !== 'string' || typeof operand !== 'string') return false
          try {
            if (!new RegExp(operand).test(actual)) return false
          } catch {
            return false
          }
          break
        case 'gte':
          if (typeof actual !== 'number' || typeof operand !== 'number' || actual < operand) return false
          break
        case 'gt':
          if (typeof actual !== 'number' || typeof operand !== 'number' || actual <= operand) return false
          break
        case 'lte':
          if (typeof actual !== 'number' || typeof operand !== 'number' || actual > operand) return false
          break
        case 'lt':
          if (typeof actual !== 'number' || typeof operand !== 'number' || actual >= operand) return false
          break
        case 'not':
          if (isPlainObject(operand) && matchValue(actual, operand)) return false
          break
        default:
          return false
      }
    }
    return true
  }
  if (isPlainObject(expected)) {
    if (!isPlainObject(actual)) return false
    return Object.entries(expected).every(([key, value]) => matchValue(actual[key], value))
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false
    return expected.every((item, index) => matchValue(actual[index], item))
  }
  return Object.is(actual, expected)
}

function matchAmount(actual: number | undefined, condition: unknown): boolean {
  if (actual === undefined || typeof actual !== 'number' || !Number.isFinite(actual)) return false
  if (typeof condition === 'number') return actual === condition
  if (!isPlainObject(condition)) return false
  if (condition.min !== undefined && actual < (condition.min as number)) return false
  if (condition.max !== undefined && actual > (condition.max as number)) return false
  if (condition.gt !== undefined && actual <= (condition.gt as number)) return false
  if (condition.gte !== undefined && actual < (condition.gte as number)) return false
  if (condition.lt !== undefined && actual >= (condition.lt as number)) return false
  if (condition.lte !== undefined && actual > (condition.lte as number)) return false
  if (condition.eq !== undefined && actual !== (condition.eq as number)) return false
  if (condition.in !== undefined && !(condition.in as number[]).includes(actual)) return false
  return true
}

function timePoint(value: unknown, mode: 'clock' | 'instant'): number | undefined {
  if (mode === 'clock') return parseClock(value)
  return parseInstant(value)
}

function parseRequestTime(value: unknown): { clock?: number; instant?: number; date?: Date } | undefined {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return undefined
    return { instant: value.getTime(), date: value }
  }
  if (typeof value === 'number' && Number.isFinite(value)) return { instant: value, date: new Date(value) }
  if (typeof value === 'string') {
    const clock = parseClock(value)
    if (clock !== undefined) return { clock }
    const instant = parseInstant(value)
    if (instant !== undefined) return { instant, date: new Date(instant) }
  }
  return undefined
}

function matchTime(actual: unknown, condition: NormalizedTimeWindow): boolean {
  const parsed = parseRequestTime(actual)
  if (!parsed) return false
  if (condition.days) {
    if (!parsed.date) return false
    const weekday = weekdayOf(parsed.date, condition.timeZone)
    if (weekday === undefined || !condition.days.includes(weekday)) return false
  }
  if (condition.mode === 'days') return true
  if (condition.mode === 'clock') {
    const clock = parsed.clock ?? (parsed.date ? clockSecondsOf(parsed.date, condition.timeZone) : undefined)
    if (clock === undefined) return false
    const from = condition.from === undefined ? undefined : timePoint(condition.from, 'clock')
    const to = condition.to === undefined ? undefined : timePoint(condition.to, 'clock')
    const after = condition.after === undefined ? undefined : timePoint(condition.after, 'clock')
    const before = condition.before === undefined ? undefined : timePoint(condition.before, 'clock')
    if (from !== undefined && to !== undefined && from <= to) {
      if (clock < from || clock > to) return false
    } else if (from !== undefined && to !== undefined) {
      if (clock < from && clock > to) return false
    } else {
      if (from !== undefined && clock < from) return false
      if (to !== undefined && clock > to) return false
    }
    if (after !== undefined && clock <= after) return false
    if (before !== undefined && clock >= before) return false
    return true
  }
  if (parsed.instant === undefined) return false
  const from = condition.from === undefined ? undefined : timePoint(condition.from, 'instant')
  const to = condition.to === undefined ? undefined : timePoint(condition.to, 'instant')
  const after = condition.after === undefined ? undefined : timePoint(condition.after, 'instant')
  const before = condition.before === undefined ? undefined : timePoint(condition.before, 'instant')
  if (from !== undefined && parsed.instant < from) return false
  if (to !== undefined && parsed.instant > to) return false
  if (after !== undefined && parsed.instant <= after) return false
  if (before !== undefined && parsed.instant >= before) return false
  return true
}

function matchRisk(actual: unknown, condition: NormalizedRisk): boolean {
  if (actual === undefined || (typeof actual !== 'number' && typeof actual !== 'string')) return false
  if (condition.values) return condition.values.some((value) => Object.is(value, actual))
  if (condition.eq !== undefined && !Object.is(condition.eq, actual)) return false
  if (condition.in && !condition.in.some((value) => Object.is(value, actual))) return false
  const numericActual = riskNumber(actual)
  const check = (key: keyof NormalizedRisk, test: (a: number, b: number) => boolean): boolean => {
    if (condition[key] === undefined) return true
    const numericLimit = riskNumber(condition[key])
    if (numericActual !== undefined && numericLimit !== undefined) return test(numericActual, numericLimit)
    if (typeof actual === 'string' && typeof condition[key] === 'string') return test(riskNumber(actual) ?? 0, riskNumber(condition[key]) ?? 0)
    return false
  }
  return check('min', (a, b) => a >= b) && check('max', (a, b) => a <= b) &&
    check('gt', (a, b) => a > b) && check('gte', (a, b) => a >= b) &&
    check('lt', (a, b) => a < b) && check('lte', (a, b) => a <= b)
}

function matchConditions(conditions: NormalizedConditions, request: NormalizedRequest): boolean {
  if (conditions.tenants && !conditions.tenants.includes(request.tenant ?? '')) return false
  if (conditions.rolesAny && !conditions.rolesAny.some((role) => request.roles.includes(role))) return false
  if (conditions.rolesAll && !conditions.rolesAll.every((role) => request.roles.includes(role))) return false
  if (conditions.toolPatterns) {
    const patterns = conditions.toolPatterns as unknown as ToolMatcher[]
    if (!patterns.some((matcher) => matcher.kind === 'exact'
      ? request.tool === matcher.value
      : (matcher.value as RegExp).test(request.tool))) return false
  }
  if (conditions.args) {
    if (!request.args) return false
    for (const [key, expected] of Object.entries(conditions.args)) {
      if (!matchValue(pathValue(request.args, key), expected)) return false
    }
  }
  if (conditions.amount !== undefined && !matchAmount(request.amount, conditions.amount)) return false
  if (conditions.time !== undefined && !matchTime(request.time, conditions.time)) return false
  if (conditions.risk !== undefined && !matchRisk(request.risk, conditions.risk)) return false
  return true
}

interface NormalizedRequest {
  tenant?: string
  tool: string
  roles: string[]
  args?: Record<string, unknown>
  amount?: number
  count?: number
  time?: string | number | Date
  risk?: string | number
  write: boolean
  owner?: string
  usage?: GuardrailPolicyUsage
}

function ownerIds(value: unknown): { ids: string[]; tenant?: string } {
  if (typeof value === 'string' && value.trim()) return { ids: [value] }
  if (isPlainObject(value)) {
    const ids: string[] = []
    for (const key of ['user', 'agent', 'id']) {
      if (typeof value[key] === 'string' && value[key].trim()) ids.push(value[key] as string)
    }
    const tenant = typeof value.tenant === 'string' && value.tenant.trim() ? value.tenant : undefined
    return { ids, tenant }
  }
  return { ids: [] }
}

function normalizeRoles(value: unknown, detail: string): string[] {
  if (value === undefined) return []
  return normalizeStringArray(value, detail, MAX_ROLES)
}

function normalizeRequest(input: unknown): NormalizedRequest {
  if (!isPlainObject(input)) invalid('policy.request')
  const toolRaw = input.tool ?? input.toolName
  if (toolRaw !== undefined) nonEmptyString(toolRaw, 'policy.request.tool', 256)
  if (input.tenant !== undefined) nonEmptyString(input.tenant, 'policy.request.tenant', 256)
  const argsRaw = input.args
  if (argsRaw !== undefined && !isPlainObject(argsRaw)) invalid('policy.request.args')
  const roles = normalizeRoles(input.roles, 'policy.request.roles')
  let amount: number | undefined
  if (input.amount !== undefined) {
    if (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount < 0) invalid('policy.request.amount')
    amount = input.amount
  } else if (input.amountCents !== undefined) {
    if (typeof input.amountCents !== 'number' || !Number.isFinite(input.amountCents) || input.amountCents < 0) invalid('policy.request.amount')
    amount = input.amountCents
  } else if (argsRaw !== undefined) {
    for (const key of ['maxTotalCents', 'amountCents', 'amount']) {
      if (typeof argsRaw[key] === 'number' && Number.isFinite(argsRaw[key]) && (argsRaw[key] as number) >= 0) {
        amount = argsRaw[key] as number
        break
      }
    }
  }
  const countRaw = input.count
  if (countRaw !== undefined && (!Number.isInteger(countRaw) || (countRaw as number) < 1)) invalid('policy.request.count')
  if (input.write !== undefined && typeof input.write !== 'boolean') invalid('policy.request.write')
  if (input.readOnly !== undefined && typeof input.readOnly !== 'boolean') invalid('policy.request.readOnly')
  if (input.kind !== undefined && typeof input.kind !== 'string') invalid('policy.request.kind')
  if (input.risk !== undefined && typeof input.risk !== 'number' && typeof input.risk !== 'string') invalid('policy.request.risk')
  const ownerRaw = input.owner ?? input.requester ?? input.user
  const owner = ownerIds(ownerRaw)
  if (ownerRaw !== undefined && !owner.ids.length) invalid('policy.request.owner')
  if (owner.tenant !== undefined && typeof input.tenant === 'string' && owner.tenant !== input.tenant) invalid('policy.request.owner')
  if (input.usage !== undefined && !isPlainObject(input.usage)) invalid('policy.request.usage')
  const write = input.write === false || input.readOnly === true || input.kind === 'read' ? false : true
  return {
    ...(typeof input.tenant === 'string' && { tenant: input.tenant }),
    tool: typeof toolRaw === 'string' ? toolRaw : '',
    roles,
    ...(argsRaw !== undefined && { args: argsRaw }),
    ...(amount !== undefined && { amount }),
    ...(countRaw !== undefined && { count: countRaw as number }),
    ...(input.time !== undefined && { time: input.time as string | number | Date }),
    ...(input.now !== undefined && input.time === undefined && { time: input.now as string | number | Date }),
    ...(input.risk !== undefined && { risk: input.risk as string | number }),
    write,
    ...(owner.ids.length && { owner: owner.ids[0] }),
    ...(input.usage !== undefined && { usage: input.usage as GuardrailPolicyUsage }),
  }
}

function normalizeEligibility(record: Record<string, unknown>, detail: string, defaultCount: number): NormalizedLevel {
  const reviewers = collectUserList(record, ['reviewers', 'users', 'approvers'], detail)
  const roles = collectUserList(record, ['roles', 'role'], detail)
  if (record.role !== undefined && Array.isArray(record.role)) invalid(detail)
  let requiredCount = defaultCount
  if (record.requiredCount !== undefined) {
    if (!Number.isInteger(record.requiredCount) || (record.requiredCount as number) < 1 || (record.requiredCount as number) > MAX_REQUIRED_COUNT)
      invalid(detail)
    requiredCount = record.requiredCount as number
  }
  if (!roles.length && reviewers.length < requiredCount) invalid(detail)
  return {
    ...(typeof record.name === 'string' && { name: nonEmptyString(record.name, detail, 128) }),
    reviewers,
    roles,
    requiredCount,
  }
}

function normalizeChain(rawLevels: unknown, outcome: GuardrailPolicyOutcome, detail: string): GuardrailPolicyChainLevel[] {
  if (!Array.isArray(rawLevels) || rawLevels.length === 0 || rawLevels.length > MAX_CHAIN_LEVELS) invalid(detail)
  if (outcome === 'allow' || outcome === 'deny') invalid(detail)
  const levels: GuardrailPolicyChainLevel[] = []
  const seenReviewers = new Set<string>()
  let total = 0
  for (const [index, raw] of rawLevels.entries()) {
    if (!isPlainObject(raw)) invalid(detail)
    for (const key of Object.keys(raw)) {
      if (!LEVEL_KEYS.has(key)) invalid(detail)
    }
    const normalized = normalizeEligibility(raw, detail, 1)
    for (const reviewer of normalized.reviewers) {
      if (seenReviewers.has(reviewer)) invalid(detail)
      seenReviewers.add(reviewer)
    }
    total += normalized.requiredCount
    levels.push({
      level: index + 1,
      ...(normalized.name !== undefined && { name: normalized.name }),
      ...(normalized.reviewers.length > 0 && { reviewers: normalized.reviewers }),
      ...(normalized.roles.length > 0 && { roles: normalized.roles }),
      requiredCount: normalized.requiredCount,
    })
  }
  if (outcome === 'dual_control' && total < 2) invalid(detail)
  return levels
}

function normalizeBudgets(raw: unknown, detail: string): NormalizedBudgets | undefined {
  if (raw === undefined) return undefined
  if (!isPlainObject(raw)) invalid(detail)
  for (const key of Object.keys(raw)) if (!BUDGET_KEYS.has(key)) invalid(detail)
  const topChainRaw = raw.levels ?? raw.chain ?? raw.steps
  if (raw.levels !== undefined && (raw.chain !== undefined || raw.steps !== undefined)) invalid(detail)
  const normalizeWindow = (windowRaw: unknown, outcomeDefault: 'deny' | 'require_approval', windowDetail: string): NormalizedBudgetWindow => {
    if (!isPlainObject(windowRaw)) invalid(windowDetail)
    for (const key of Object.keys(windowRaw)) if (!BUDGET_WINDOW_KEYS.has(key)) invalid(windowDetail)
    return normalizeBudgetWindow({ ...windowRaw, ...(windowRaw.outcome === undefined && outcomeDefault !== 'deny' ? { outcome: outcomeDefault } : {}) }, windowDetail)
  }
  const flatOutcome = raw.outcome === undefined ? 'deny' : raw.outcome
  if (flatOutcome !== 'deny' && flatOutcome !== 'require_approval') invalid(detail)
  let daily: NormalizedBudgetWindow | undefined
  let monthly: NormalizedBudgetWindow | undefined
  if (raw.daily !== undefined) daily = normalizeWindow(raw.daily, flatOutcome, detail)
  if (raw.monthly !== undefined) monthly = normalizeWindow(raw.monthly, flatOutcome, detail)
  const flatDaily: Record<string, unknown> = {
    ...(raw.dailyAmount !== undefined && { amount: raw.dailyAmount }),
    ...(raw.dailyCount !== undefined && { count: raw.dailyCount }),
    ...(raw.outcome !== undefined && { outcome: raw.outcome }),
    ...(raw.reviewers !== undefined && { reviewers: raw.reviewers }),
    ...(raw.users !== undefined && { users: raw.users }),
    ...(raw.roles !== undefined && { roles: raw.roles }),
    ...(raw.requiredCount !== undefined && { requiredCount: raw.requiredCount }),
  }
  const flatMonthly: Record<string, unknown> = {
    ...(raw.monthlyAmount !== undefined && { amount: raw.monthlyAmount }),
    ...(raw.monthlyCount !== undefined && { count: raw.monthlyCount }),
    ...(raw.outcome !== undefined && { outcome: raw.outcome }),
    ...(raw.reviewers !== undefined && { reviewers: raw.reviewers }),
    ...(raw.users !== undefined && { users: raw.users }),
    ...(raw.roles !== undefined && { roles: raw.roles }),
    ...(raw.requiredCount !== undefined && { requiredCount: raw.requiredCount }),
  }
  if (Object.keys(flatDaily).length) {
    if (daily !== undefined) invalid(detail)
    daily = normalizeBudgetWindow(flatDaily, detail)
  }
  if (Object.keys(flatMonthly).length) {
    if (monthly !== undefined) invalid(detail)
    monthly = normalizeBudgetWindow(flatMonthly, detail)
  }
  if (topChainRaw !== undefined && (daily !== undefined || monthly !== undefined || raw.reviewers !== undefined || raw.roles !== undefined || raw.users !== undefined || raw.requiredCount !== undefined))
    invalid(detail)
  if (topChainRaw !== undefined) {
    // Flat chain configuration with no metric is invalid: budgets need amount/count limits.
    invalid(detail)
  }
  if (!daily && !monthly) invalid(detail)
  return { ...(daily && { daily }), ...(monthly && { monthly }) }
}

function normalizeBudgetWindow(raw: Record<string, unknown>, detail: string): NormalizedBudgetWindow {
  if (!isPlainObject(raw)) invalid(detail)
  for (const key of Object.keys(raw)) if (!BUDGET_WINDOW_KEYS.has(key)) invalid(detail)
  let amount: number | undefined
  let count: number | undefined
  if (raw.amount !== undefined) {
    if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount) || raw.amount < 0) invalid(detail)
    amount = raw.amount
  }
  if (raw.count !== undefined) {
    if (!Number.isInteger(raw.count) || (raw.count as number) < 0) invalid(detail)
    count = raw.count as number
  }
  if (amount === undefined && count === undefined) invalid(detail)
  const outcome = raw.outcome === undefined ? 'deny' : raw.outcome
  if (outcome !== 'deny' && outcome !== 'require_approval') invalid(detail)
  const levelsRaw = raw.levels ?? raw.chain ?? raw.steps
  if (raw.levels !== undefined && (raw.chain !== undefined || raw.steps !== undefined)) invalid(detail)
  let chain: GuardrailPolicyChainLevel[] | undefined
  if (levelsRaw !== undefined) {
    chain = normalizeChain(levelsRaw, 'require_approval', detail)
  } else if (outcome === 'require_approval') {
    const eligibility = normalizeEligibility(raw, detail, 1)
    chain = [{
      level: 1,
      ...(eligibility.name !== undefined && { name: eligibility.name }),
      ...(eligibility.reviewers.length > 0 && { reviewers: eligibility.reviewers }),
      ...(eligibility.roles.length > 0 && { roles: eligibility.roles }),
      requiredCount: eligibility.requiredCount,
    }]
  } else if (raw.reviewers !== undefined || raw.users !== undefined || raw.roles !== undefined || raw.role !== undefined || raw.requiredCount !== undefined) {
    invalid(detail)
  }
  return { ...(amount !== undefined && { amount }), ...(count !== undefined && { count }), outcome, ...(chain && { chain }) }
}

function normalizeRule(raw: unknown, index: number, policyDetail: string): NormalizedRule {
  if (!isPlainObject(raw)) invalid(policyDetail)
  for (const key of Object.keys(raw)) if (!RULE_KEYS.has(key)) invalid(policyDetail)
  const id = raw.id === undefined ? 'rule-' + String(index + 1) : nonEmptyString(raw.id, 'policy.rule.id', 128)
  const description = optionalString(raw.description, 'policy.rule.description', 256)
  let priority = 0
  if (raw.priority !== undefined) {
    if (!Number.isInteger(raw.priority) || Math.abs(raw.priority as number) > 1_000_000) invalid('policy.rule.priority')
    priority = raw.priority as number
  }
  if (raw.conditions !== undefined && (raw.when !== undefined || raw.match !== undefined)) invalid('policy.rule.conditions')
  if (raw.when !== undefined && raw.match !== undefined) invalid('policy.rule.conditions')
  const conditions = normalizeConditions(raw.conditions ?? raw.when ?? raw.match)
  if (typeof raw.outcome !== 'string' || !OUTCOME_SET.has(raw.outcome)) invalid('policy.rule.outcome')
  const outcome = raw.outcome as GuardrailPolicyOutcome
  const reasonDefault = outcome === 'allow' ? 'POLICY_ALLOW'
    : outcome === 'deny' ? 'POLICY_DENY'
      : outcome === 'require_approval' ? 'POLICY_REQUIRE_APPROVAL'
        : outcome === 'dual_control' ? 'POLICY_DUAL_CONTROL' : 'POLICY_CHAIN'
  const reason = raw.reason === undefined ? reasonDefault : boundedString(raw.reason, MAX_REASONS, 'policy.rule.reason')
  const levelsRaw = raw.levels ?? raw.chain ?? raw.steps
  if (raw.levels !== undefined && (raw.chain !== undefined || raw.steps !== undefined)) invalid('policy.rule.chain')
  if (raw.levels !== undefined && raw.chain !== undefined) invalid('policy.rule.chain')
  if (raw.chain !== undefined && raw.steps !== undefined) invalid('policy.rule.chain')
  const hasEligibility = ['reviewers', 'users', 'approvers', 'roles', 'role', 'requiredCount'].some((key) => raw[key] !== undefined)
  if ((outcome === 'allow' || outcome === 'deny') && (levelsRaw !== undefined || hasEligibility)) invalid('policy.rule.chain')
  let chain: GuardrailPolicyChainLevel[] | undefined
  if (levelsRaw !== undefined) {
    if (outcome === 'allow' || outcome === 'deny') invalid('policy.rule.chain')
    chain = normalizeChain(levelsRaw, outcome, 'policy.rule.chain')
  } else if (outcome === 'require_approval' || outcome === 'dual_control') {
    const eligibility = normalizeEligibility(raw, 'policy.rule.chain', outcome === 'dual_control' ? 2 : 1)
    chain = [{
      level: 1,
      ...(eligibility.name !== undefined && { name: eligibility.name }),
      ...(eligibility.reviewers.length > 0 && { reviewers: eligibility.reviewers }),
      ...(eligibility.roles.length > 0 && { roles: eligibility.roles }),
      requiredCount: eligibility.requiredCount,
    }]
    if (outcome === 'dual_control' && chain[0].requiredCount < 2) invalid('policy.rule.chain')
  } else if (outcome === 'chain') {
    invalid('policy.rule.chain')
  }
  if (raw.budgets !== undefined && raw.limits !== undefined) invalid('policy.rule.budgets')
  const budgets = normalizeBudgets(raw.budgets ?? raw.limits, 'policy.rule.budgets')
  return {
    id, ...(description !== undefined && { description }), priority, conditions, outcome, reason,
    ...(chain && { chain }), ...(budgets && { budgets }),
    raw: cloneJson(raw, 'INVALID_INPUT', policyDetail) as unknown as GuardrailPolicyRule,
  }
}

function normalizeDefinition(input: unknown): {
  name: string
  version: string | number
  revision: number
  description?: string
  rules: NormalizedRule[]
  budgets?: NormalizedBudgets
  rawRules: GuardrailPolicyRule[]
} {
  if (!isPlainObject(input)) invalid('policy')
  for (const key of Object.keys(input)) {
    if (!['name', 'version', 'revision', 'description', 'rules', 'budgets', 'limits'].includes(key)) invalid('policy')
  }
  const name = input.name === undefined ? 'default' : nonEmptyString(input.name, 'policy.name', 128)
  let version: string | number = '1'
  if (input.version !== undefined) {
    if (typeof input.version === 'number' && Number.isFinite(input.version)) version = input.version
    else if (typeof input.version === 'string' && input.version.trim() && input.version.length <= 64 && !/[\u0000-\u001f\u007f]/.test(input.version)) version = input.version
    else invalid('policy.version')
  }
  let revision = 1
  if (input.revision !== undefined) {
    if (!Number.isInteger(input.revision) || (input.revision as number) < 1) invalid('policy.revision')
    revision = input.revision as number
  }
  const description = optionalString(input.description, 'policy.description', 256)
  if (!Array.isArray(input.rules) || input.rules.length > MAX_RULES) invalid('policy.rules')
  const rules = input.rules.map((raw, index) => normalizeRule(raw, index, 'policy.rules'))
  const ids = new Set<string>()
  for (const rule of rules) {
    if (ids.has(rule.id)) invalid('policy.rules')
    ids.add(rule.id)
  }
  if (input.budgets !== undefined && input.limits !== undefined) invalid('policy.budgets')
  const budgets = normalizeBudgets(input.budgets ?? input.limits, 'policy.budgets')
  return {
    name, version, revision, ...(description !== undefined && { description }), rules,
    ...(budgets && { budgets }),
    rawRules: rules.map((rule) => rule.raw),
  }
}

function publicRule(rule: NormalizedRule): GuardrailPolicyRule {
  const raw = rule.raw
  const rawRecord = raw as unknown as Record<string, unknown>
  return {
    ...raw,
    id: rule.id,
    ...(rule.description !== undefined && { description: rule.description }),
    priority: rule.priority,
    conditions: (rawRecord.conditions ?? rawRecord.when ?? rawRecord.match ?? {}) as GuardrailPolicyConditions,
    outcome: rule.outcome,
    reason: rule.reason,
    ...(rule.chain && { levels: rule.chain.map((level) => ({
      ...(level.name !== undefined && { name: level.name }),
      ...(level.reviewers && { reviewers: [...level.reviewers] }),
      ...(level.roles && { roles: [...level.roles] }),
      requiredCount: level.requiredCount,
    })) }),
  }
}

interface RuleMatch {
  rule: NormalizedRule
  result?: GuardrailPolicyResult
}

function ruleResult(rule: NormalizedRule, owner: string | undefined, version: string | number): GuardrailPolicyResult {
  if (rule.outcome === 'allow' || rule.outcome === 'deny') {
    return { outcome: rule.outcome, reason: rule.reason, policyVersion: version, ruleId: rule.id }
  }
  const chain = filterChain(rule.chain ?? [], owner)
  if (chain === null) {
    return { outcome: 'deny', reason: 'SOD_OWNER_CANNOT_APPROVE', policyVersion: version, ruleId: rule.id }
  }
  return { outcome: rule.outcome, chain, reason: rule.reason, policyVersion: version, ruleId: rule.id }
}

function filterChain(chain: GuardrailPolicyChainLevel[], owner: string | undefined): GuardrailPolicyChainLevel[] | null {
  if (!owner) return chain.map((level) => ({ ...level, ...(level.reviewers && { reviewers: [...level.reviewers] }), ...(level.roles && { roles: [...level.roles] }) }))
  const output: GuardrailPolicyChainLevel[] = []
  for (const level of chain) {
    if (!level.reviewers) {
      output.push({ ...level, ...(level.roles && { roles: [...level.roles] }) })
      continue
    }
    const reviewers = level.reviewers.filter((reviewer) => reviewer !== owner)
    if (!level.roles && reviewers.length < level.requiredCount) return null
    output.push({
      level: level.level,
      ...(level.name !== undefined && { name: level.name }),
      ...(reviewers.length > 0 && { reviewers }),
      ...(level.roles && { roles: [...level.roles] }),
      requiredCount: level.requiredCount,
    })
  }
  return output
}

interface NormalizedUsage {
  daily: { amount: number; count: number }
  monthly: { amount: number; count: number }
}

function normalizeUsage(raw: unknown, required: boolean): NormalizedUsage {
  if (raw === undefined) {
    if (required) invalid('policy.request.usage')
    return { daily: { amount: 0, count: 0 }, monthly: { amount: 0, count: 0 } }
  }
  if (!isPlainObject(raw)) invalid('policy.request.usage')
  const allowed = new Set(['daily', 'monthly', 'dailyAmount', 'dailyCount', 'monthlyAmount', 'monthlyCount'])
  for (const key of Object.keys(raw)) if (!allowed.has(key)) invalid('policy.request.usage')
  const readWindow = (windowRaw: unknown, flatAmount: unknown, flatCount: unknown, detail: string): { amount: number; count: number } => {
    let amount = 0
    let count = 0
    if (windowRaw !== undefined) {
      if (!isPlainObject(windowRaw)) invalid(detail)
      for (const key of Object.keys(windowRaw)) if (key !== 'amount' && key !== 'count') invalid(detail)
      if (windowRaw.amount !== undefined) {
        if (typeof windowRaw.amount !== 'number' || !Number.isFinite(windowRaw.amount) || windowRaw.amount < 0) invalid(detail)
        amount = windowRaw.amount
      }
      if (windowRaw.count !== undefined) {
        if (!Number.isInteger(windowRaw.count) || (windowRaw.count as number) < 0) invalid(detail)
        count = windowRaw.count as number
      }
    }
    if (flatAmount !== undefined) {
      if (windowRaw !== undefined) invalid(detail)
      if (typeof flatAmount !== 'number' || !Number.isFinite(flatAmount) || flatAmount < 0) invalid(detail)
      amount = flatAmount
    }
    if (flatCount !== undefined) {
      if (windowRaw !== undefined) invalid(detail)
      if (!Number.isInteger(flatCount) || (flatCount as number) < 0) invalid(detail)
      count = flatCount as number
    }
    return { amount, count }
  }
  return {
    daily: readWindow(raw.daily, raw.dailyAmount, raw.dailyCount, 'policy.request.usage'),
    monthly: readWindow(raw.monthly, raw.monthlyAmount, raw.monthlyCount, 'policy.request.usage'),
  }
}

function budgetLimitCheck(
  budgets: NormalizedBudgets,
  usage: NormalizedUsage,
  requestAmount: number,
  requestCount: number,
): { window: 'daily' | 'monthly'; metric: 'amount' | 'count'; limit: number; used: number; requested: number; outcome: 'deny' | 'require_approval'; chain?: GuardrailPolicyChainLevel[] } | null {
  let found: { window: 'daily' | 'monthly'; metric: 'amount' | 'count'; limit: number; used: number; requested: number; outcome: 'deny' | 'require_approval'; chain?: GuardrailPolicyChainLevel[] } | null = null
  for (const window of ['daily', 'monthly'] as const) {
    const limit = budgets[window]
    if (!limit) continue
    const used = usage[window]
    if (limit.amount !== undefined && used.amount + requestAmount > limit.amount) {
      const hit = {
        window, metric: 'amount' as const, limit: limit.amount, used: used.amount, requested: requestAmount,
        outcome: limit.outcome, ...(limit.chain && { chain: limit.chain }),
      }
      if (!found || (found.outcome === 'require_approval' && hit.outcome === 'deny')) found = hit
    }
    if (limit.count !== undefined && used.count + requestCount > limit.count) {
      const hit = {
        window, metric: 'count' as const, limit: limit.count, used: used.count, requested: requestCount,
        outcome: limit.outcome, ...(limit.chain && { chain: limit.chain }),
      }
      if (!found || (found.outcome === 'require_approval' && hit.outcome === 'deny')) found = hit
    }
  }
  return found
}

function evaluateCompiled(
  compiled: GuardrailPolicy,
  rawRequest: unknown,
  explainMode: boolean,
): GuardrailPolicyResult | GuardrailPolicyExplanation {
  const request = normalizeRequest(rawRequest)
  const owner = request.owner
  const version = compiled.version
  const rules = compiledRules.get(compiled) ?? []
  const matches: Array<{ rule: NormalizedRule; matched: boolean }> = rules.map((rule) => ({
    rule, matched: matchConditions(rule.conditions, request),
  }))
  const matching = matches.filter((entry) => entry.matched).map((entry) => entry.rule)
  // Higher priority first; stable within equal priority.
  const sorted = [...matching].sort((a, b) => b.priority - a.priority)
  let selected: NormalizedRule | undefined
  if (sorted.length) {
    const topPriority = sorted[0].priority
    const top = sorted.filter((rule) => rule.priority === topPriority)
    selected = top.find((rule) => rule.outcome === 'deny') ?? top[0]
  }
  let result: GuardrailPolicyResult
  let matchedRule: NormalizedRule | undefined = selected
  if (!selected) {
    result = request.write
      ? { outcome: 'deny', reason: 'DEFAULT_DENY', policyVersion: version }
      : { outcome: 'allow', reason: 'DEFAULT_ALLOW', policyVersion: version }
  } else {
    result = ruleResult(selected, owner, version)
  }

  // Budgets are checked only against host-provided usage; malformed usage fails INVALID_INPUT.
  const policyBudgets = compiledBudgets.get(compiled)
  const ruleBudgets = selected?.budgets
  let budgetDetail: GuardrailPolicyBudgetExplanation = { checked: false, exceeded: false }
  let violation: ReturnType<typeof budgetLimitCheck> = null
  let violationRuleId: string | undefined
  if (policyBudgets || ruleBudgets) {
    const usage = normalizeUsage(request.usage, true)
    const requestAmount = request.amount ?? 0
    const requestCount = request.count ?? 1
    const policyHit = policyBudgets ? budgetLimitCheck(policyBudgets, usage, requestAmount, requestCount) : null
    const ruleHit = ruleBudgets ? budgetLimitCheck(ruleBudgets, usage, requestAmount, requestCount) : null
    violation = policyHit ?? ruleHit
    if (ruleHit && (!policyHit || (policyHit.outcome === 'require_approval' && ruleHit.outcome === 'deny'))) violation = ruleHit
    if (ruleHit && ruleHit.outcome === 'deny') violationRuleId = selected?.id
    if (violation) {
      budgetDetail = {
        checked: true, exceeded: true, window: violation.window, metric: violation.metric,
        limit: violation.limit, used: violation.used, requested: violation.requested,
      }
    } else {
      budgetDetail = { checked: true, exceeded: false }
    }
  } else if (request.usage !== undefined) {
    normalizeUsage(request.usage, false)
  }

  if (violation) {
    if (result.outcome === 'deny') {
      // Deny overrides budgets; keep the rule/default denial unless the rule was allow.
      if (selected) {
        // selected deny already reflected in result
      }
    } else if (result.outcome === 'allow') {
      const budgetChain = violation.chain ? filterChain(violation.chain, owner) : undefined
      if (budgetChain === null) {
        result = { outcome: 'deny', reason: 'SOD_OWNER_CANNOT_APPROVE', policyVersion: version, ...(violationRuleId && { ruleId: violationRuleId }) }
      } else if (violation.outcome === 'deny') {
        result = { outcome: 'deny', reason: 'BUDGET_EXCEEDED', policyVersion: version, ...(selected && { ruleId: selected.id }) }
      } else {
        const chain = budgetChain ?? [{ level: 1, requiredCount: 1 }]
        result = {
          outcome: 'require_approval', chain, reason: 'BUDGET_EXCEEDED', policyVersion: version,
          ...(selected && { ruleId: selected.id }),
        }
      }
    } else if (violation.outcome === 'deny') {
      result = { outcome: 'deny', reason: 'BUDGET_EXCEEDED', policyVersion: version, ...(selected && { ruleId: selected.id }) }
    } else {
      // The rule already requires an approval chain; keep the stricter chain and mark the budget reason.
      result = { ...result, reason: 'BUDGET_EXCEEDED' }
      if (selected) matchedRule = selected
    }
  }

  if (!explainMode) return result
  const matchedRuleIds = sorted.map((rule) => rule.id)
  const evaluatedRules = [...rules]
    .sort((a, b) => b.priority - a.priority)
    .map((rule) => ({ id: rule.id, priority: rule.priority, matched: matching.includes(rule), outcome: rule.outcome }))
  const explanation = selected
    ? `Matched rule ${selected.id} (${selected.outcome}); budget ${budgetDetail.checked ? (budgetDetail.exceeded ? 'exceeded' : 'within limit') : 'not checked'}.`
    : `No rule matched; default ${result.outcome}.`
  return {
    ...result,
    matchedRuleIds,
    evaluatedRules,
    budget: budgetDetail,
    explanation,
  }
}

const compiledRules = new WeakMap<GuardrailPolicy, NormalizedRule[]>()
const compiledBudgets = new WeakMap<GuardrailPolicy, NormalizedBudgets | undefined>()

function compilePolicy(input: unknown): GuardrailPolicy {
  if (isPlainObject(input) || typeof input === 'object') {
    if (input && compiledPolicies.has(input)) return input as GuardrailPolicy
  }
  const normalized = normalizeDefinition(input)
  const raw: GuardrailPolicyDefinition = {
    name: normalized.name, version: normalized.version, revision: normalized.revision,
    ...(normalized.description !== undefined && { description: normalized.description }),
    rules: normalized.rawRules,
    ...(normalized.budgets && { budgets: input && isPlainObject(input) ? (input.budgets ?? input.limits) as GuardrailPolicyBudgets : undefined }),
  }
  // Keep a clean serializable definition for policy stores.
  if (raw.budgets === undefined) delete raw.budgets
  const rules = normalized.rules
  const policy = {
    name: normalized.name,
    version: normalized.version,
    revision: normalized.revision,
    rules: rules.map(publicRule),
    ...(normalized.budgets && { budgets: cloneJson(normalized.budgets, 'INVALID_INPUT', 'policy.budgets') as unknown as GuardrailPolicyBudgets }),
    evaluate(request: GuardrailPolicyRequest) {
      return evaluateCompiled(policy, request, false) as GuardrailPolicyResult
    },
    simulate(requests: readonly GuardrailPolicyRequest[]) {
      return simulateCompiled(policy, requests)
    },
    explain(request: GuardrailPolicyRequest) {
      return evaluateCompiled(policy, request, true) as GuardrailPolicyExplanation
    },
  } as GuardrailPolicy
  compiledPolicies.add(policy)
  compiledRules.set(policy, rules)
  compiledBudgets.set(policy, normalized.budgets)
  policyDefinitions.set(policy, raw)
  return Object.freeze(policy)
}

function simulateCompiled(policy: GuardrailPolicy, requests: readonly GuardrailPolicyRequest[]) {
  if (!Array.isArray(requests)) invalid('policy.simulate')
  const results = requests.map((request) => evaluateCompiled(policy, request, false) as GuardrailPolicyResult)
  const summary: Record<GuardrailPolicyOutcome, number> & { total: number } = {
    allow: 0, deny: 0, require_approval: 0, dual_control: 0, chain: 0, total: results.length,
  }
  for (const result of results) summary[result.outcome]++
  Object.defineProperties(results, {
    results: { value: results, enumerable: false },
    summary: { value: Object.freeze(summary), enumerable: false },
    policyVersion: { value: policy.version, enumerable: false },
  })
  return results as GuardrailPolicyResult[] & {
    readonly results: GuardrailPolicyResult[]
    readonly summary: Record<GuardrailPolicyOutcome, number> & { total: number }
    readonly policyVersion: string | number
  }
}

/** Validate/compile a policy definition; compiled policies are returned unchanged. */
export function createGuardrailPolicy(input: GuardrailPolicyDefinition | GuardrailPolicy): GuardrailPolicy {
  return compilePolicy(input)
}

/** Evaluate one request against a compiled policy or raw definition. Synchronous and offline. */
export function evaluate(policy: GuardrailPolicy | GuardrailPolicyDefinition, request: GuardrailPolicyRequest): GuardrailPolicyResult {
  return compilePolicy(policy).evaluate(request)
}

/** Explain a decision: result plus matched/evaluated rule ids and safe budget metadata (never args). */
export function explain(policy: GuardrailPolicy | GuardrailPolicyDefinition, request: GuardrailPolicyRequest): GuardrailPolicyExplanation {
  return compilePolicy(policy).explain(request)
}

/** Evaluate a batch of requests offline; the returned array also exposes non-enumerable summary/results. */
export function simulate(policy: GuardrailPolicy | GuardrailPolicyDefinition, requests: readonly GuardrailPolicyRequest[]) {
  return compilePolicy(policy).simulate(requests)
}

export const evaluatePolicy = evaluate
export const explainPolicy = explain
export const simulatePolicy = simulate

/** Read-only structural access to a compiled policy's definition (used by policy stores). */
function definitionOf(policy: GuardrailPolicy): GuardrailPolicyDefinition {
  return policyDefinitions.get(policy) ?? {
    name: policy.name, version: policy.version, revision: policy.revision, rules: policy.rules,
    ...(policy.budgets && { budgets: policy.budgets }),
  }
}

function policyNameFromArgs(args: unknown[]): string | undefined {
  return typeof args[0] === 'string' && args[0].trim() ? args[0] : undefined
}

function expectedRevisionOf(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 1) invalid('policy.store.revision')
    return value
  }
  if (isPlainObject(value) && Number.isInteger((value as { revision?: unknown }).revision)) {
    const revision = (value as { revision: number }).revision
    if (revision < 1) invalid('policy.store.revision')
    return revision
  }
  invalid('policy.store.revision')
}

function nextPolicy(definition: GuardrailPolicyDefinition, revision: number): GuardrailPolicy {
  return createGuardrailPolicy({ ...definition, revision })
}

export interface GuardrailPolicyStore {
  read(name?: string): Promise<GuardrailPolicy | null>
  get?(name?: string): Promise<GuardrailPolicy | null>
  compareAndSwap(...args: unknown[]): Promise<GuardrailPolicy | false>
  save(next: GuardrailPolicy | GuardrailPolicyDefinition, expectedRevision?: number | null | GuardrailPolicy): Promise<GuardrailPolicy | false>
  put?(next: GuardrailPolicy | GuardrailPolicyDefinition, expectedRevision?: number | null | GuardrailPolicy): Promise<GuardrailPolicy | false>
}

function parseCasArgs(args: unknown[]): { key?: string; expected: number | null; nextArg: GuardrailPolicy | GuardrailPolicyDefinition } {
  if (args.length === 2) return { expected: expectedRevisionOf(args[0]), nextArg: args[1] as GuardrailPolicy | GuardrailPolicyDefinition }
  if (args.length === 3) {
    if (typeof args[0] !== 'string' || !args[0].trim()) invalid('policy.store')
    return { key: args[0], expected: expectedRevisionOf(args[1]), nextArg: args[2] as GuardrailPolicy | GuardrailPolicyDefinition }
  }
  invalid('policy.store')
}

function prepareNext(
  current: GuardrailPolicy | null,
  expected: number | null,
  nextArg: unknown,
  key?: string,
): { next: GuardrailPolicy; revision: number; definition: GuardrailPolicyDefinition } {
  const currentRevision = current?.revision ?? null
  if (currentRevision !== expected) return { next: current as GuardrailPolicy, revision: -1, definition: {} as GuardrailPolicyDefinition }
  const compiledNext = createGuardrailPolicy(nextArg as GuardrailPolicy | GuardrailPolicyDefinition)
  const def = definitionOf(compiledNext)
  const baseName = key ?? def.name ?? compiledNext.name
  const revision = expected === null ? 1 : expected + 1
  const nextDefinition: GuardrailPolicyDefinition = { ...def, name: baseName, revision }
  return { next: nextPolicy(nextDefinition, revision), revision, definition: nextDefinition }
}

export function createMemoryPolicyStore(initial?: GuardrailPolicy | GuardrailPolicyDefinition): GuardrailPolicyStore {
  let current: GuardrailPolicy | null = initial === undefined ? null : createGuardrailPolicy(initial)
  const read = async (name?: string): Promise<GuardrailPolicy | null> => {
    if (name !== undefined && current && current.name !== name) return null
    return current
  }
  const compareAndSwap = async (...args: unknown[]): Promise<GuardrailPolicy | false> => {
    const { key, expected, nextArg } = parseCasArgs(args)
    if (key !== undefined && current && current.name !== key) return false
    const prepared = prepareNext(current, expected, nextArg, key)
    if (prepared.revision < 0) return false
    current = prepared.next
    return current
  }
  const save = (next: GuardrailPolicy | GuardrailPolicyDefinition, expectedRevision?: number | null | GuardrailPolicy) =>
    compareAndSwap(expectedRevision === undefined ? null : expectedRevision, next)
  return {
    read,
    get: read,
    compareAndSwap,
    save,
    put: save,
  }
}

export function createFilePolicyStore(file: string, initial?: GuardrailPolicy | GuardrailPolicyDefinition): GuardrailPolicyStore {
  if (typeof file !== 'string' || !file.trim() || !isAbsolute(file)) invalid('policy.store.path')
  const initialPolicy = initial === undefined ? null : createGuardrailPolicy(initial)
  async function load(): Promise<GuardrailPolicy | null> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return initialPolicy
      throw new GuardrailError('INVALID_OUTPUT', 'Policy store is unreadable')
    }
    try {
      const parsed: unknown = JSON.parse(text)
      if (!isPlainObject(parsed) || parsed.version !== 1 || !isPlainObject(parsed.policy))
        throw new GuardrailError('INVALID_OUTPUT', 'Policy store is invalid')
      return createGuardrailPolicy(JSON.parse(JSON.stringify(parsed.policy)) as GuardrailPolicyDefinition)
    } catch (error) {
      if (error instanceof GuardrailError) throw error
      throw new GuardrailError('INVALID_OUTPUT', 'Policy store is invalid')
    }
  }
  async function persist(policy: GuardrailPolicy): Promise<void> {
    const directory = dirname(file)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temp = join(directory, '.' + basename(file) + '.' + process.pid + '.' + randomUUID() + '.tmp')
    try {
      await writeFile(temp, JSON.stringify({ version: 1, policy: definitionOf(policy) }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } catch {
      await unlink(temp).catch(() => {})
      throw new GuardrailError('INVALID_OUTPUT', 'Policy store write failed')
    }
  }
  const read = async (name?: string): Promise<GuardrailPolicy | null> => {
    const current = await load()
    if (name !== undefined && current && current.name !== name) return null
    return current
  }
  const compareAndSwap = async (...args: unknown[]): Promise<GuardrailPolicy | false> => {
    const { key, expected, nextArg } = parseCasArgs(args)
    const current = await load()
    if (key !== undefined && current && current.name !== key) return false
    const prepared = prepareNext(current, expected, nextArg, key)
    if (prepared.revision < 0) return false
    await persist(prepared.next)
    return prepared.next
  }
  const save = (next: GuardrailPolicy | GuardrailPolicyDefinition, expectedRevision?: number | null | GuardrailPolicy) =>
    compareAndSwap(expectedRevision === undefined ? null : expectedRevision, next)
  return {
    read,
    get: read,
    compareAndSwap,
    save,
    put: save,
  }
}

// ---------------------------------------------------------------------------
// Built-in scenario templates
// ---------------------------------------------------------------------------

function asTemplatePolicy(definition: GuardrailPolicyDefinition): GuardrailPolicy {
  return createGuardrailPolicy(definition)
}

export interface GuardrailPolicyTemplateOptions {
  thresholdCents?: number
  tool?: string | readonly string[]
}

function templateAmountThreshold(value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid('policy.template.thresholdCents')
  return value
}

/** Procurement: <= threshold requires buyer; > threshold requires buyer then finance (dual control). */
export function procurementPolicy(options: GuardrailPolicyTemplateOptions = {}): GuardrailPolicy {
  if (!isPlainObject(options)) invalid('policy.template')
  const threshold = templateAmountThreshold(options.thresholdCents, 50_000)
  const tool = (options.tool as string | readonly string[] | undefined) ?? ['requestPurchase', '*procure*', '*Procure*']
  return asTemplatePolicy({
    name: 'procurement',
    version: '1',
    rules: [
      {
        id: 'procurement-buyer',
        priority: 10,
        conditions: { tool, amount: { lte: threshold } },
        outcome: 'require_approval',
        reason: 'BUYER_APPROVAL',
        levels: [{ name: 'buyer', roles: ['buyer'], requiredCount: 1 }],
      },
      {
        id: 'procurement-dual-control',
        priority: 20,
        conditions: { tool, amount: { gt: threshold } },
        outcome: 'dual_control',
        reason: 'BUYER_FINANCE_DUAL_CONTROL',
        levels: [{ name: 'buyer', roles: ['buyer'], requiredCount: 1 }, { name: 'finance', roles: ['finance'], requiredCount: 1 }],
      },
    ],
  })
}

/** Expense: <= threshold requires finance; > threshold requires manager then finance (dual control). */
export function expensePolicy(options: GuardrailPolicyTemplateOptions = {}): GuardrailPolicy {
  if (!isPlainObject(options)) invalid('policy.template')
  const threshold = templateAmountThreshold(options.thresholdCents, 100_000)
  const tool = (options.tool as string | readonly string[] | undefined) ?? ['*expense*', '*Expense*', '*reimburse*', '*Reimburse*']
  return asTemplatePolicy({
    name: 'expense',
    version: '1',
    rules: [
      {
        id: 'expense-finance',
        priority: 10,
        conditions: { tool, amount: { lte: threshold } },
        outcome: 'require_approval',
        reason: 'FINANCE_APPROVAL',
        levels: [{ name: 'finance', roles: ['finance'], requiredCount: 1 }],
      },
      {
        id: 'expense-dual-control',
        priority: 20,
        conditions: { tool, amount: { gt: threshold } },
        outcome: 'dual_control',
        reason: 'MANAGER_FINANCE_DUAL_CONTROL',
        levels: [{ name: 'manager', roles: ['manager'], requiredCount: 1 }, { name: 'finance', roles: ['finance'], requiredCount: 1 }],
      },
    ],
  })
}

/** Refund: <= threshold auto-allows; > threshold requires manager (owner is always blocked at approval time). */
export function refundPolicy(options: GuardrailPolicyTemplateOptions = {}): GuardrailPolicy {
  if (!isPlainObject(options)) invalid('policy.template')
  const threshold = templateAmountThreshold(options.thresholdCents, 50_000)
  const tool = (options.tool as string | readonly string[] | undefined) ?? ['*refund*', '*Refund*']
  return asTemplatePolicy({
    name: 'refund',
    version: '1',
    rules: [
      {
        id: 'refund-auto',
        priority: 10,
        conditions: { tool, amount: { lte: threshold } },
        outcome: 'allow',
        reason: 'REFUND_AUTO_ALLOW',
      },
      {
        id: 'refund-manager',
        priority: 20,
        conditions: { tool, amount: { gt: threshold } },
        outcome: 'require_approval',
        reason: 'REFUND_MANAGER_APPROVAL',
        levels: [{ name: 'manager', roles: ['manager'], requiredCount: 1 }],
      },
    ],
  })
}

export const createProcurementPolicy = procurementPolicy
export const createExpensePolicy = expensePolicy
export const createRefundPolicy = refundPolicy
export const procurementPolicyTemplate = procurementPolicy
export const expensePolicyTemplate = expensePolicy
export const refundPolicyTemplate = refundPolicy
export const policyTemplates = Object.freeze({
  procurement: procurementPolicy,
  expense: expensePolicy,
  refund: refundPolicy,
})
export const GUARDRAIL_POLICY_TEMPLATES = policyTemplates

// ---------------------------------------------------------------------------
// Structural OPA / Cedar adapters (injected fetch only; fixed errors; no secrets)
// ---------------------------------------------------------------------------

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface GuardrailExternalPolicyOptions {
  url?: string
  baseURL?: string
  path?: string
  fetch?: FetchLike
  fetchFn?: FetchLike
  headers?: Record<string, string>
  timeoutMs?: number
  policyVersion?: string | number
}

interface ExternalAdapter {
  (request: GuardrailPolicyRequest): Promise<GuardrailPolicyResult>
  evaluate(request: GuardrailPolicyRequest): Promise<GuardrailPolicyResult>
  simulate(requests: readonly GuardrailPolicyRequest[]): Promise<GuardrailPolicyResult[]>
  explain(request: GuardrailPolicyRequest): Promise<GuardrailPolicyResult & { explanation: string; matchedRuleIds: string[] }>
}

function adapterOptions(options: unknown, kind: 'OPA' | 'Cedar'): {
  url: string
  fetch: FetchLike
  headers: Record<string, string>
  timeoutMs: number
  policyVersion: string | number
} {
  if (!isPlainObject(options)) invalid(`policy.${kind.toLowerCase()}`)
  const fetchImpl = (options.fetch ?? options.fetchFn) as FetchLike | undefined
  if (typeof fetchImpl !== 'function') invalid(`policy.${kind.toLowerCase()}.fetch`)
  let url: string
  if (typeof options.url === 'string' && options.url.trim()) url = options.url
  else if (typeof options.baseURL === 'string' && options.baseURL.trim()) {
    const base = options.baseURL.replace(/\/+$/, '')
    const path = options.path === undefined ? (kind === 'OPA' ? '/v1/data' : '/authorize') : options.path
    if (typeof path !== 'string' || !path.startsWith('/')) invalid(`policy.${kind.toLowerCase()}.url`)
    url = base + path
  } else invalid(`policy.${kind.toLowerCase()}.url`)
  if (!/^https?:\/\//.test(url) || url.length > 2048) invalid(`policy.${kind.toLowerCase()}.url`)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    invalid(`policy.${kind.toLowerCase()}.url`)
  }
  if (parsed.username || parsed.password) invalid(`policy.${kind.toLowerCase()}.url`)
  const headers: Record<string, string> = {}
  if (options.headers !== undefined) {
    if (!isPlainObject(options.headers)) invalid(`policy.${kind.toLowerCase()}.headers`)
    for (const [key, value] of Object.entries(options.headers)) {
      if (!key.trim() || typeof value !== 'string' || /[\r\n]/.test(value)) invalid(`policy.${kind.toLowerCase()}.headers`)
      headers[key] = value
    }
  }
  headers['content-type'] = 'application/json'
  let timeoutMs = 15_000
  if (options.timeoutMs !== undefined) {
    if (!Number.isInteger(options.timeoutMs) || (options.timeoutMs as number) < 1 || (options.timeoutMs as number) > 60_000)
      invalid(`policy.${kind.toLowerCase()}.timeoutMs`)
    timeoutMs = options.timeoutMs as number
  }
  let policyVersion: string | number = '1'
  if (options.policyVersion !== undefined) {
    if (typeof options.policyVersion === 'number' && Number.isFinite(options.policyVersion)) policyVersion = options.policyVersion
    else if (typeof options.policyVersion === 'string' && options.policyVersion.trim() && options.policyVersion.length <= 64 &&
      !/[\u0000-\u001f\u007f]/.test(options.policyVersion)) policyVersion = options.policyVersion
    else invalid(`policy.${kind.toLowerCase()}.policyVersion`)
  }
  return { url, fetch: fetchImpl, headers, timeoutMs, policyVersion }
}

async function externalFetch(
  kind: 'OPA' | 'Cedar',
  options: ReturnType<typeof adapterOptions>,
  body: unknown,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)
  let response: Response
  try {
    response = await options.fetch(options.url, {
      method: 'POST',
      headers: options.headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (error) {
    clearTimeout(timer)
    if ((error as { name?: string })?.name === 'AbortError') throw new GuardrailError('TIMEOUT', `${kind} policy request timed out`)
    throw new GuardrailError('RUNTIME_FAILED', `${kind} policy request failed`)
  } finally {
    clearTimeout(timer)
  }
  if (!response || typeof response !== 'object') throw new GuardrailError('INVALID_OUTPUT', `${kind} policy response is invalid`)
  if (response.ok !== true) throw new GuardrailError('RUNTIME_FAILED', `${kind} policy request failed`)
  let parsed: unknown
  try {
    parsed = await response.json()
  } catch {
    throw new GuardrailError('INVALID_OUTPUT', `${kind} policy response is invalid`)
  }
  return parsed
}

function outcomeFromRaw(raw: unknown, kind: 'OPA' | 'Cedar'): GuardrailPolicyOutcome {
  if (raw === true || raw === 'ALLOW' || raw === 'allow' || raw === 'PERMIT' || raw === 'permit') return 'allow'
  if (raw === false || raw === 'DENY' || raw === 'deny' || raw === 'FORBID' || raw === 'forbid') return 'deny'
  if (typeof raw === 'string' && OUTCOME_SET.has(raw)) return raw as GuardrailPolicyOutcome
  if (isPlainObject(raw)) {
    if (typeof raw.outcome === 'string' && OUTCOME_SET.has(raw.outcome)) return raw.outcome as GuardrailPolicyOutcome
    if (typeof raw.allow === 'boolean') return raw.allow ? 'allow' : 'deny'
    if (typeof raw.decision === 'string') {
      const decision = raw.decision.toLowerCase()
      if (decision === 'allow' || decision === 'permit') return 'allow'
      if (decision === 'deny' || decision === 'forbid') return 'deny'
      if (OUTCOME_SET.has(decision)) return decision as GuardrailPolicyOutcome
    }
  }
  throw new GuardrailError('INVALID_OUTPUT', `${kind} policy response is invalid`)
}

function externalChain(raw: unknown, outcome: GuardrailPolicyOutcome): GuardrailPolicyChainLevel[] | undefined {
  if (outcome === 'allow' || outcome === 'deny') return undefined
  if (raw === undefined) {
    if (outcome === 'require_approval') return [{ level: 1, requiredCount: 1 }]
    if (outcome === 'dual_control') return [{ level: 1, requiredCount: 2 }]
    throw new GuardrailError('INVALID_OUTPUT', 'External policy chain is missing')
  }
  try {
    return normalizeChain(raw, outcome, 'external.chain')
  } catch {
    throw new GuardrailError('INVALID_OUTPUT', 'External policy chain is invalid')
  }
}

function externalResult(raw: unknown, kind: 'OPA' | 'Cedar', policyVersion: string | number): GuardrailPolicyResult & { matchedRuleIds: string[] } {
  if (!isPlainObject(raw)) throw new GuardrailError('INVALID_OUTPUT', `${kind} policy response is invalid`)
  const outcome = outcomeFromRaw(raw, kind)
  const chain = externalChain(raw.chain ?? raw.levels ?? raw.steps, outcome)
  const prefix = kind
  const reasonDefault = prefix + '_' + outcome.toUpperCase()
  return {
    outcome,
    ...(chain && { chain }),
    reason: reasonDefault,
    policyVersion,
    matchedRuleIds: [],
  }
}

function opaResult(body: unknown, policyVersion: string | number): GuardrailPolicyResult & { matchedRuleIds: string[] } {
  if (!isPlainObject(body) || !Object.hasOwn(body, 'result')) throw new GuardrailError('INVALID_OUTPUT', 'OPA policy response is invalid')
  const raw = body.result
  if (typeof raw === 'boolean') {
    return { outcome: raw ? 'allow' : 'deny', reason: raw ? 'OPA_ALLOW' : 'OPA_DENY', policyVersion, matchedRuleIds: [] }
  }
  if (isPlainObject(raw) && typeof raw.outcome !== 'string' && typeof raw.allow !== 'boolean' && typeof raw.decision !== 'string' &&
      typeof raw.require_approval === 'boolean') {
    if (raw.require_approval) {
      const chain = externalChain(raw.chain ?? raw.levels ?? raw.steps, 'require_approval')
      return { outcome: 'require_approval', ...(chain && { chain }), reason: 'OPA_REQUIRE_APPROVAL', policyVersion, matchedRuleIds: [] }
    }
    return { outcome: 'allow', reason: 'OPA_ALLOW', policyVersion, matchedRuleIds: [] }
  }
  return externalResult(raw, 'OPA', policyVersion)
}

/** Structural OPA adapter: POST {input: request} to an injected fetch; no real network. */
export function createOpaPolicyAdapter(options: GuardrailExternalPolicyOptions): ExternalAdapter {
  const parsed = adapterOptions(options, 'OPA')
  const evaluateOne = async (request: GuardrailPolicyRequest): Promise<GuardrailPolicyResult> => {
    if (!isPlainObject(request)) invalid('policy.request')
    const body = await externalFetch('OPA', parsed, { input: cloneJson(request, 'INVALID_INPUT', 'policy.request') })
    const result = opaResult(body, parsed.policyVersion)
    delete (result as { matchedRuleIds?: string[] }).matchedRuleIds
    return result
  }
  const evaluateCalls = async (request: GuardrailPolicyRequest) => {
    if (!isPlainObject(request)) invalid('policy.request')
    const body = await externalFetch('OPA', parsed, { input: cloneJson(request, 'INVALID_INPUT', 'policy.request') })
    return opaResult(body, parsed.policyVersion)
  }
  const adapter = ((request: GuardrailPolicyRequest) => evaluateOne(request)) as ExternalAdapter
  adapter.evaluate = evaluateOne
  adapter.simulate = async (requests: readonly GuardrailPolicyRequest[]) => {
    if (!Array.isArray(requests)) invalid('policy.simulate')
    return Promise.all(requests.map((request) => evaluateOne(request)))
  }
  adapter.explain = async (request: GuardrailPolicyRequest) => {
    const result = await evaluateCalls(request)
    return { ...result, explanation: `OPA returned ${result.outcome}.` }
  }
  return adapter
}

function cedarResult(body: unknown, policyVersion: string | number): GuardrailPolicyResult {
  if (!isPlainObject(body)) throw new GuardrailError('INVALID_OUTPUT', 'Cedar policy response is invalid')
  if (body.outcome !== undefined || body.allow !== undefined) return externalResult(body, 'Cedar', policyVersion)
  if (typeof body.decision === 'string') {
    const decision = body.decision.toLowerCase()
    if (decision === 'allow' || decision === 'permit') return { outcome: 'allow', reason: 'CEDAR_ALLOW', policyVersion }
    if (decision === 'deny' || decision === 'forbid') return { outcome: 'deny', reason: 'CEDAR_DENY', policyVersion }
    if (OUTCOME_SET.has(decision)) {
      const outcome = decision as GuardrailPolicyOutcome
      const chain = externalChain(body.chain ?? body.levels ?? body.steps, outcome)
      return { outcome, ...(chain && { chain }), reason: 'CEDAR_' + outcome.toUpperCase(), policyVersion }
    }
  }
  throw new GuardrailError('INVALID_OUTPUT', 'Cedar policy response is invalid')
}

/** Structural Cedar adapter: POST a principal/action/resource/context envelope to an injected fetch. */
export function createCedarPolicyAdapter(options: GuardrailExternalPolicyOptions): ExternalAdapter {
  const parsed = adapterOptions(options, 'Cedar')
  const requestBody = (request: GuardrailPolicyRequest) => {
    if (!isPlainObject(request)) invalid('policy.request')
    return {
      principal: { type: 'User', id: String(request.user ?? (isPlainObject(request.owner) ? request.owner.user : request.owner) ?? 'anonymous') },
      action: { type: 'Action', id: String(request.tool ?? request.toolName ?? 'unknown') },
      resource: { type: 'Resource', id: String(request.resource ?? request.tool ?? request.toolName ?? 'unknown') },
      context: {
        ...(request.tenant !== undefined && { tenant: request.tenant }),
        ...(request.roles !== undefined && { roles: request.roles }),
        ...(request.amount !== undefined && { amount: request.amount }),
        ...(request.risk !== undefined && { risk: request.risk }),
        ...(request.args !== undefined && { args: request.args }),
      },
    }
  }
  const evaluateOne = async (request: GuardrailPolicyRequest): Promise<GuardrailPolicyResult> => {
    const body = await externalFetch('Cedar', parsed, requestBody(request))
    return cedarResult(body, parsed.policyVersion)
  }
  const adapter = ((request: GuardrailPolicyRequest) => evaluateOne(request)) as ExternalAdapter
  adapter.evaluate = evaluateOne
  adapter.simulate = async (requests: readonly GuardrailPolicyRequest[]) => {
    if (!Array.isArray(requests)) invalid('policy.simulate')
    return Promise.all(requests.map((request) => evaluateOne(request)))
  }
  adapter.explain = async (request: GuardrailPolicyRequest) => {
    const result = await evaluateOne(request)
    return { ...result, matchedRuleIds: [], explanation: `Cedar returned ${result.outcome}.` }
  }
  return adapter
}

export const createOpaAdapter = createOpaPolicyAdapter
export const createOPAAdapter = createOpaPolicyAdapter
export const createOPAPolicyAdapter = createOpaPolicyAdapter
export const opaPolicyAdapter = createOpaPolicyAdapter
export const createCedarAdapter = createCedarPolicyAdapter
export const cedarPolicyAdapter = createCedarPolicyAdapter
