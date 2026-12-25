/**
 * Plugin/Skill SDK for the runtime subpath: defineSkill/definePlugin, versioned
 * skill and plugin registries (CAS revisions, rollback, tenant fallback, optional
 * atomic 0600 file), offline skill evaluation and plugin validation/self-test
 * harnesses, plus compatibility/dependency checks.
 *
 * Everything here is structural and offline: definitions contain no credentials,
 * no module is imported and no network/model call is made. Hot reload and module
 * loading remain host/CLI concerns (publish a new version to a registry and
 * rollback to switch; no filesystem watcher or dynamic import is implemented).
 */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { markSkill, type Skill } from './skills.js'

type MaybePromise<T> = T | Promise<T>
type JsonRecord = Record<string, unknown>

export const SKILL_NAME_MAX = 64
export const SKILL_DESCRIPTION_MAX = 1024
export const SKILL_INSTRUCTIONS_MAX = 16_000
export const PLUGIN_ID_MAX = 64
export const PLUGIN_CONFIG_MAX_BYTES = 16 * 1024
export const REGISTRY_MAX_FILE_BYTES = 1024 * 1024

const VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/
const SKILL_NAME = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/
const PLUGIN_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const PLUGIN_TOOL = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const PACKAGE_NAME = /^(@[a-z0-9._~-]+\/)?[a-z0-9_-][a-z0-9._~-]*$/
const SPECIFIER = /^(?:\.\/)?(?!.*(?:^|\/)\.\.(?:\/|$))(?:@[a-z0-9._~-]+\/)?[A-Za-z0-9_~][A-Za-z0-9._~/-]*$/
const RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/
const TENANT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/
const CONTROL = /[\u0000-\u001f\u007f]/
const SECRET_KEY = /(?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|session[-_]?id)/i
const SECRET_VALUE = /^(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|Bearer\s+\S{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)|^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i
const RESERVED_PLUGIN_IDS = new Set(['business-tools', 'app-llm-pi-ai'])
const SKILL_FIELDS = new Set(['name', 'description', 'instructions', 'version', 'license', 'compatibility', 'metadata', 'allowedTools', 'allowed-tools', 'resources', 'scripts', 'permissions', 'tags'])
const PLUGIN_FIELDS = new Set(['id', 'entry', 'bundle', 'tools', 'contextIncludes', 'config', 'version', 'permissions', 'dependencies', 'compat', 'skills'])

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainObject(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function assertPlain(value: unknown, detail: string): asserts value is JsonRecord {
  if (!isPlainObject(value)) invalid(detail)
}

function checkKeys(value: object, allowed: readonly string[], detail: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(detail)
}

function bounded(value: unknown, max: number, detail: string, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()) || CONTROL.test(value))
    invalid(detail)
  return value
}

function boundedText(value: unknown, max: number, detail: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function versionOf(value: unknown, detail: string, fallback = '1.0.0'): string {
  const version = value === undefined ? fallback : bounded(value, 64, detail)
  if (!VERSION.test(version)) invalid(detail)
  return version
}

function tenantOf(value: unknown): string | undefined {
  if (value === undefined) return undefined
  const tenant = bounded(value, 256, 'Invalid tenant')
  if (!TENANT.test(tenant)) invalid('Invalid tenant')
  return tenant
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item)
    Object.freeze(value)
  }
  return value
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function looksSecret(value: string): boolean {
  return SECRET_VALUE.test(value)
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

export interface SkillInput {
  name: string
  description: string
  instructions: string
  version?: string
  license?: string
  compatibility?: string
  metadata?: Readonly<Record<string, string>>
  /** Tool names the skill is expected to use; descriptive only. Also accepts `allowed-tools`. */
  allowedTools?: readonly string[] | string
  'allowed-tools'?: string
  /** Descriptive metadata only: never executed or used to grant access. */
  resources?: readonly string[]
  scripts?: readonly string[]
  permissions?: readonly string[]
  tags?: readonly string[]
}

export interface SkillDefinition extends Skill {
  version: string
  allowedTools: readonly string[]
  permissions?: readonly string[]
  tags?: readonly string[]
  resources?: readonly string[]
  scripts?: readonly string[]
}

function stringList(value: unknown, maxItems: number, maxLength: number, pattern: RegExp, detail: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > maxItems) invalid(detail)
  const result: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length > maxLength || !pattern.test(entry)) invalid(detail)
    if (!result.includes(entry)) result.push(entry)
  }
  return result
}

function parseAllowedTools(value: unknown, detail: string): string[] {
  if (value === undefined) return []
  let entries: unknown[]
  if (typeof value === 'string') entries = value.split(/[\s,]+/).filter(Boolean)
  else if (Array.isArray(value)) entries = value
  else invalid(detail)
  if (entries.length > 64) invalid(detail)
  const result: string[] = []
  for (const entry of entries) {
    if (typeof entry !== 'string' || entry.length > 128 || !TOOL_NAME.test(entry)) invalid(detail)
    if (!result.includes(entry)) result.push(entry)
  }
  return result
}

function validateMetadata(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined
  if (!isPlainObject(value) || Object.keys(value).length > 16) invalid('Invalid skill metadata')
  const result: Record<string, string> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key.length > 64 || !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key) || SECRET_KEY.test(key)) invalid('Invalid skill metadata')
    const text = bounded(raw, 1024, 'Invalid skill metadata', true)
    if (looksSecret(text)) invalid('Invalid skill metadata')
    result[key] = text
  }
  return result
}

function validateSkillObject(input: unknown): SkillDefinition {
  if (!isPlainObject(input)) invalid('Invalid skill')
  checkKeys(input, [...SKILL_FIELDS], 'Invalid skill')
  const rawName = bounded(input.name, SKILL_NAME_MAX, 'Invalid skill name')
  if (rawName !== rawName.normalize('NFKC') || rawName !== rawName.toLowerCase() || !SKILL_NAME.test(rawName))
    invalid('Invalid skill name')
  const description = boundedText(input.description, SKILL_DESCRIPTION_MAX, 'Invalid skill description')
  const instructions = boundedText(input.instructions, SKILL_INSTRUCTIONS_MAX, 'Invalid skill instructions')
  const version = versionOf(input.version, 'Invalid skill version')
  const license = input.license === undefined ? undefined : bounded(input.license, 256, 'Invalid skill license')
  const compatibility = input.compatibility === undefined ? undefined : bounded(input.compatibility, 500, 'Invalid skill compatibility')
  const metadata = validateMetadata(input.metadata)
  let allowedTools: string[]
  if (input.allowedTools !== undefined && input['allowed-tools'] !== undefined) {
    const a = parseAllowedTools(input.allowedTools, 'Invalid skill allowed-tools')
    const b = parseAllowedTools(input['allowed-tools'], 'Invalid skill allowed-tools')
    if (a.length !== b.length || a.some((entry, index) => entry !== b[index])) invalid('Invalid skill allowed-tools')
    allowedTools = a
  } else {
    allowedTools = parseAllowedTools(input.allowedTools ?? input['allowed-tools'], 'Invalid skill allowed-tools')
  }
  const resources = stringList(input.resources, 32, 256, RELATIVE_PATH, 'Invalid skill resources')
  const scripts = stringList(input.scripts, 32, 128, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, 'Invalid skill scripts')
  const permissions = stringList(input.permissions, 32, 128, TOKEN, 'Invalid skill permissions')
  const tags = stringList(input.tags, 16, 64, /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/, 'Invalid skill tags')
  const skill: SkillDefinition = {
    name: rawName,
    description,
    instructions,
    version,
    ...(license !== undefined && { license }),
    ...(compatibility !== undefined && { compatibility }),
    ...(metadata !== undefined && { metadata }),
    ...(allowedTools.length > 0 && { 'allowed-tools': allowedTools.join(' ') }),
    allowedTools,
    ...(resources.length > 0 && { resources }),
    ...(scripts.length > 0 && { scripts }),
    ...(permissions.length > 0 && { permissions }),
    ...(tags.length > 0 && { tags }),
  }
  deepFreeze(skill)
  markSkill(skill)
  return skill
}

/** Validate and freeze a host-defined skill; registers it so createAgent() can activate it. */
export function defineSkill(input: SkillInput): SkillDefinition {
  return validateSkillObject(input)
}

/**
 * Parse a reviewed SKILL.md source (frontmatter + markdown instructions) into a
 * defined skill. Only the existing SKILL.md fields are accepted; YAML errors and
 * source lines are never echoed in errors.
 */
export function skillFromMarkdown(source: string): SkillDefinition {
  try {
    if (typeof source !== 'string' || source.length > 32 * 1024) invalid('Invalid SKILL.md')
    const match = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n([\s\S]*)$/.exec(source)
    if (!match) invalid('Invalid SKILL.md')
    const data = parseYaml(match[1], { schema: 'core', uniqueKeys: true }) as unknown
    if (!isPlainObject(data)) invalid('Invalid SKILL.md')
    const allowed = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'])
    for (const key of Object.keys(data)) if (!allowed.has(key)) invalid('Invalid SKILL.md')
    const { 'allowed-tools': allowedTools, ...rest } = data
    return validateSkillObject({
      ...rest,
      ...(allowedTools !== undefined && { allowedTools: parseAllowedTools(allowedTools, 'Invalid SKILL.md') }),
      instructions: match[2],
    } as unknown as SkillInput)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('INVALID_INPUT', 'Invalid SKILL.md')
  }
}

/** Bounded, literal skill instructions; no variable interpolation or templating is performed. */
export function renderSkill(skill: Skill): string {
  if (!isPlainObject(skill) || typeof skill.name !== 'string' || typeof skill.instructions !== 'string')
    invalid('Invalid skill')
  if (!skill.instructions.trim() || skill.instructions.length > SKILL_INSTRUCTIONS_MAX || skill.instructions.includes('\0'))
    invalid('Invalid skill instructions')
  return skill.instructions
}

export const skillInstructions = renderSkill

// ---------------------------------------------------------------------------
// Skill evaluation (offline)
// ---------------------------------------------------------------------------

export interface SkillEvalOptions {
  /** Actual tool calls observed in a run; each may be a name or `{ name }`. */
  toolCalls?: readonly (string | { name: string })[]
  /** Tools expected to be declared/allowed by the skill. */
  expectedTools?: readonly string[]
  /** Fail when no allowed tools are declared; default false. */
  requireAllowedTools?: boolean
  /** Minimum non-whitespace instruction/description lengths; defaults 1. */
  minInstructionsChars?: number
  minDescriptionChars?: number
  maxInstructionsChars?: number
  maxDescriptionChars?: number
}

export interface SkillEvalCheck {
  name: string
  ok: boolean
  detail?: string
}

export interface SkillEvalReport {
  ok: boolean
  skill: string
  version: string
  checks: SkillEvalCheck[]
  allowedTools: readonly string[]
  usedTools: readonly string[]
  violations: readonly string[]
}

const SKILL_EVAL_OPTION_KEYS = ['toolCalls', 'expectedTools', 'requireAllowedTools', 'minInstructionsChars', 'minDescriptionChars', 'maxInstructionsChars', 'maxDescriptionChars']

function toolNames(value: unknown, detail: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 256) invalid(detail)
  const result: string[] = []
  for (const entry of value) {
    const name = typeof entry === 'string' ? entry : isPlainObject(entry) && typeof entry.name === 'string' ? entry.name : undefined
    if (name === undefined || !TOOL_NAME.test(name)) invalid(detail)
    if (!result.includes(name)) result.push(name)
  }
  return result
}

function evalOptions(options: unknown): {
  used: string[]
  expected: string[]
  callsProvided: boolean
  requireAllowedTools: boolean
  minInstructions: number
  minDescription: number
  maxInstructions: number
  maxDescription: number
} {
  if (options === undefined) options = {}
  assertPlain(options, 'Invalid skill eval options')
  checkKeys(options, SKILL_EVAL_OPTION_KEYS, 'Invalid skill eval options')
  const used = toolNames(options.toolCalls, 'Invalid skill eval options')
  const expected = toolNames(options.expectedTools, 'Invalid skill eval options')
  if (options.requireAllowedTools !== undefined && typeof options.requireAllowedTools !== 'boolean') invalid('Invalid skill eval options')
  const intOption = (value: unknown, fallback: number, min: number, max: number): number => {
    if (value === undefined) return fallback
    if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) invalid('Invalid skill eval options')
    return value as number
  }
  const minInstructions = intOption(options.minInstructionsChars, 1, 0, SKILL_INSTRUCTIONS_MAX)
  const minDescription = intOption(options.minDescriptionChars, 1, 0, SKILL_DESCRIPTION_MAX)
  const maxInstructions = intOption(options.maxInstructionsChars, SKILL_INSTRUCTIONS_MAX, 1, SKILL_INSTRUCTIONS_MAX)
  const maxDescription = intOption(options.maxDescriptionChars, SKILL_DESCRIPTION_MAX, 1, SKILL_DESCRIPTION_MAX)
  if (minInstructions > maxInstructions || minDescription > maxDescription) invalid('Invalid skill eval options')
  return { used, expected, callsProvided: options.toolCalls !== undefined, requireAllowedTools: options.requireAllowedTools === true, minInstructions, minDescription, maxInstructions, maxDescription }
}

/**
 * Deterministic offline skill evaluation: declared allowed tools vs actual tool
 * calls, expected tools, instruction/description presence and bounds. Never calls
 * a model, network or tool. Invalid options throw INVALID_INPUT; an invalid skill
 * is reported as a failed check.
 */
export function evaluateSkill(skill: unknown, options?: SkillEvalOptions): SkillEvalReport {
  const resolved = evalOptions(options)
  let normalized: SkillDefinition | undefined
  let shapeError = false
  try {
    normalized = validateSkillObject(skill)
  } catch {
    shapeError = true
  }
  const checks: SkillEvalCheck[] = []
  checks.push({ name: 'skill-valid', ok: !shapeError, ...(shapeError && { detail: 'skill failed structural validation' }) })
  const raw = isPlainObject(skill) ? skill : {}
  const name = typeof raw.name === 'string' ? raw.name.slice(0, SKILL_NAME_MAX) : ''
  const version = typeof raw.version === 'string' && VERSION.test(raw.version) ? raw.version : ''
  const instructions = typeof raw.instructions === 'string' ? raw.instructions : ''
  const description = typeof raw.description === 'string' ? raw.description : ''
  const allowedTools = normalized?.allowedTools ?? parseAllowedToolsSafe(raw.allowedTools ?? raw['allowed-tools'])
  const instructionLength = instructions.trim().length
  const descriptionLength = description.trim().length
  checks.push({
    name: 'instructions',
    ok: instructions.trim().length > 0 && instructionLength >= resolved.minInstructions && instructionLength <= resolved.maxInstructions && instructions.length <= SKILL_INSTRUCTIONS_MAX && !instructions.includes('\0'),
    ...((instructionLength < resolved.minInstructions || instructionLength > resolved.maxInstructions) && { detail: 'instructions outside expected bounds' }),
  })
  checks.push({
    name: 'description',
    ok: description.trim().length > 0 && descriptionLength >= resolved.minDescription && descriptionLength <= resolved.maxDescription && description.length <= SKILL_DESCRIPTION_MAX && !CONTROL.test(description),
    ...((descriptionLength < resolved.minDescription || descriptionLength > resolved.maxDescription) && { detail: 'description outside expected bounds' }),
  })
  checks.push({
    name: 'allowed-tools',
    ok: !resolved.requireAllowedTools || allowedTools.length > 0,
    ...(resolved.requireAllowedTools && allowedTools.length === 0 && { detail: 'no allowed tools declared' }),
  })
  const violations = resolved.used.filter((tool) => !allowedTools.includes(tool))
  checks.push({
    name: 'tool-calls-allowed',
    ok: violations.length === 0,
    ...(violations.length > 0 && { detail: 'undeclared tool calls: ' + violations.join(',') }),
  })
  const missingExpectedDeclared = resolved.expected.filter((tool) => !allowedTools.includes(tool))
  const missingExpectedCalled = resolved.callsProvided ? resolved.expected.filter((tool) => !resolved.used.includes(tool)) : []
  checks.push({
    name: 'expected-tools',
    ok: missingExpectedDeclared.length === 0 && missingExpectedCalled.length === 0,
    ...(missingExpectedDeclared.length > 0 && { detail: 'expected tools not declared: ' + missingExpectedDeclared.join(',') }),
    ...(missingExpectedDeclared.length === 0 && missingExpectedCalled.length > 0 && { detail: 'expected tools not called: ' + missingExpectedCalled.join(',') }),
  })
  checks.push({ name: 'no-secrets', ok: !shapeError, ...(shapeError && { detail: 'skill metadata/config must not contain secrets' }) })
  return {
    ok: checks.every((check) => check.ok),
    skill: name,
    version,
    checks,
    allowedTools: [...allowedTools],
    usedTools: [...resolved.used],
    violations: [...violations],
  }
}

function parseAllowedToolsSafe(value: unknown): string[] {
  try {
    return parseAllowedTools(value, 'Invalid skill allowed-tools')
  } catch {
    return []
  }
}

export const runSkillEval = evaluateSkill

// ---------------------------------------------------------------------------
// Versioned registry core (skills and plugins)
// ---------------------------------------------------------------------------

export interface VersionPublishOptions {
  version?: string
  expectedRevision?: number
  stable?: boolean
  tenant?: string
}

export interface VersionEntrySummary {
  name: string
  tenant?: string
  versions: string[]
  stable: string
}

export interface VersionedRegistryState<T> {
  version: 1
  entries: {
    name: string
    tenant?: string
    versions: { version: string; revision: number; createdAt: string; item: T }[]
    stable: string
  }[]
}

export interface VersionedRegistry<T> {
  publish(item: T | unknown, options?: VersionPublishOptions): Promise<VersionEntrySummary>
  register(item: T | unknown, options?: VersionPublishOptions): Promise<VersionEntrySummary>
  get(name: string, version?: string, options?: { tenant?: string }): Promise<T>
  resolve(name: string, options?: { tenant?: string; version?: string }): Promise<{ name: string; tenant?: string; version: string; item: T }>
  list(options?: { tenant?: string }): Promise<VersionEntrySummary[]>
  rollback(name: string, version: string, options?: { tenant?: string }): Promise<VersionEntrySummary>
  remove(name: string, options?: { tenant?: string }): Promise<boolean>
  state(): VersionedRegistryState<T>
}

interface RegistryCoreOptions<T> {
  file?: string
  state?: unknown
  now?: () => Date
  maxFileBytes: number
  validateItem: (input: unknown) => T
  nameOf: (item: T) => string
  versionOf: (item: T) => string
}

function registryEntryKey(name: string, tenant?: string): string {
  return name + '\0' + (tenant ?? '')
}

function validateRegistryState<T>(raw: unknown, opts: Pick<RegistryCoreOptions<T>, 'validateItem' | 'nameOf' | 'versionOf'>): VersionedRegistryState<T> {
  if (!isPlainObject(raw) || raw.version !== 1 || !Array.isArray(raw.entries)) throw new AppError('INVALID_INPUT', 'Invalid registry file')
  if (raw.entries.length > 1000) throw new AppError('INVALID_INPUT', 'Invalid registry file')
  const entries: VersionedRegistryState<T>['entries'] = []
  const keys = new Set<string>()
  for (const rawEntry of raw.entries) {
    if (!isPlainObject(rawEntry) || typeof rawEntry.name !== 'string' || !Array.isArray(rawEntry.versions) || rawEntry.versions.length < 1 || rawEntry.versions.length > 64 || typeof rawEntry.stable !== 'string') throw new AppError('INVALID_INPUT', 'Invalid registry file')
    const tenant = rawEntry.tenant === undefined ? undefined : tenantOf(rawEntry.tenant)
    const key = registryEntryKey(rawEntry.name, tenant)
    if (keys.has(key)) throw new AppError('INVALID_INPUT', 'Invalid registry file')
    keys.add(key)
    const versions: VersionedRegistryState<T>['entries'][number]['versions'] = []
    const seenVersions = new Set<string>()
    for (const rawVersion of rawEntry.versions) {
      if (!isPlainObject(rawVersion) || typeof rawVersion.version !== 'string' || !VERSION.test(rawVersion.version) || !Number.isInteger(rawVersion.revision) || (rawVersion.revision as number) < 1 || typeof rawVersion.createdAt !== 'string' || !rawVersion.createdAt || rawVersion.createdAt.length > 64 || seenVersions.has(rawVersion.version)) throw new AppError('INVALID_INPUT', 'Invalid registry file')
      seenVersions.add(rawVersion.version)
      let item: T
      try {
        item = opts.validateItem(rawVersion.item)
      } catch {
        throw new AppError('INVALID_INPUT', 'Invalid registry file')
      }
      if (opts.nameOf(item) !== rawEntry.name || opts.versionOf(item) !== rawVersion.version) throw new AppError('INVALID_INPUT', 'Invalid registry file')
      versions.push({ version: rawVersion.version, revision: rawVersion.revision as number, createdAt: rawVersion.createdAt, item })
    }
    if (!seenVersions.has(rawEntry.stable)) throw new AppError('INVALID_INPUT', 'Invalid registry file')
    entries.push({ name: rawEntry.name, ...(tenant !== undefined && { tenant }), versions, stable: rawEntry.stable })
  }
  return { version: 1, entries }
}

function summaryOf(entry: VersionedRegistryState<unknown>['entries'][number]): VersionEntrySummary {
  return { name: entry.name, ...(entry.tenant !== undefined && { tenant: entry.tenant }), versions: entry.versions.map((item) => item.version), stable: entry.stable }
}

async function readRegistryFile<T>(file: string, opts: RegistryCoreOptions<T>): Promise<VersionedRegistryState<T>> {
  let raw: string
  try {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > opts.maxFileBytes) throw new Error('bad registry file')
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { version: 1, entries: [] }
    throw new AppError('INVALID_INPUT', 'Invalid registry file')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new AppError('INVALID_INPUT', 'Invalid registry file')
  }
  return validateRegistryState(parsed, opts)
}

async function writeRegistryFile<T>(file: string, state: VersionedRegistryState<T>, maxFileBytes: number): Promise<void> {
  let text: string
  try {
    text = JSON.stringify(state)
  } catch {
    throw new AppError('TOOL_FAILED', 'Registry persistence')
  }
  if (Buffer.byteLength(text, 'utf8') > maxFileBytes) throw new AppError('INVALID_OUTPUT', 'Registry too large')
  const directory = dirname(file)
  const temp = file + '.tmp-' + randomUUID()
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(temp, text, { mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  } catch {
    await rm(temp, { force: true }).catch(() => {})
    throw new AppError('TOOL_FAILED', 'Registry persistence')
  }
}

function createVersionRegistry<T>(options: unknown, opts: RegistryCoreOptions<T>): VersionedRegistry<T> {
  if (options === undefined) options = {}
  assertPlain(options, 'Invalid registry options')
  checkKeys(options, ['file', 'state', 'now'], 'Invalid registry options')
  if (options.file !== undefined && typeof options.file !== 'string') invalid('Invalid registry options')
  if (options.file !== undefined && options.state !== undefined) invalid('Invalid registry options')
  if (options.now !== undefined && typeof options.now !== 'function') invalid('Invalid registry options')
  const file = options.file as string | undefined
  const initialState = options.state as unknown
  const now = (options.now as (() => Date) | undefined) ?? (() => new Date())
  let state: VersionedRegistryState<T> = { version: 1, entries: [] }
  let loaded = false

  async function ensure(): Promise<void> {
    if (loaded) return
    if (file !== undefined) state = await readRegistryFile(file, opts)
    else if (initialState !== undefined) state = validateRegistryState(initialState, opts)
    loaded = true
  }

  function findEntry(name: string, tenant?: string): VersionedRegistryState<T>['entries'][number] | undefined {
    if (tenant !== undefined) {
      const specific = state.entries.find((entry) => entry.name === name && entry.tenant === tenant)
      if (specific) return specific
    }
    return state.entries.find((entry) => entry.name === name && entry.tenant === undefined)
  }

  function findByKey(name: string, tenant?: string): VersionedRegistryState<T>['entries'][number] | undefined {
    return state.entries.find((entry) => registryEntryKey(entry.name, entry.tenant) === registryEntryKey(name, tenant))
  }

  async function persist(): Promise<void> {
    if (file !== undefined) await writeRegistryFile(file, state, opts.maxFileBytes)
  }

  function validName(name: unknown): string {
    if (typeof name !== 'string' || !name.trim() || name.length > 128 || CONTROL.test(name)) invalid('Invalid registry name')
    return name
  }

  const registry: VersionedRegistry<T> = {
    async publish(itemInput, publishOptions = {}) {
      await ensure()
      assertPlain(publishOptions, 'Invalid registry publish options')
      checkKeys(publishOptions, ['version', 'expectedRevision', 'stable', 'tenant'], 'Invalid registry publish options')
      if (publishOptions.stable !== undefined && typeof publishOptions.stable !== 'boolean') invalid('Invalid registry publish options')
      if (publishOptions.expectedRevision !== undefined && (!Number.isInteger(publishOptions.expectedRevision) || (publishOptions.expectedRevision as number) < 0)) invalid('Invalid registry publish options')
      const tenant = tenantOf(publishOptions.tenant)
      let item: T
      try {
        item = opts.validateItem(itemInput)
      } catch (error) {
        throw error instanceof AppError ? error : new AppError('INVALID_INPUT', 'Invalid registry item')
      }
      if (publishOptions.version !== undefined) {
        const forced = versionOf(publishOptions.version, 'Invalid registry version')
        if (forced !== opts.versionOf(item)) {
          // Re-validate with the overridden version so stored items always carry their registry version.
          const raw = isPlainObject(itemInput) ? itemInput : (item as unknown as JsonRecord)
          try {
            item = opts.validateItem({ ...raw, version: forced })
          } catch {
            throw new AppError('INVALID_INPUT', 'Invalid registry version')
          }
        }
      }
      const name = opts.nameOf(item)
      const version = opts.versionOf(item)
      const next = clone(state)
      let nextEntry = next.entries.find((entry) => entryKey(entry.name, entry.tenant) === entryKey(name, tenant))
      if (!nextEntry) {
        if (publishOptions.expectedRevision !== undefined && publishOptions.expectedRevision !== 0) throw new AppError('REVISION_CONFLICT')
        nextEntry = { name, ...(tenant !== undefined && { tenant }), versions: [], stable: version }
        next.entries.push(nextEntry)
      }
      const existing = nextEntry.versions.find((entry) => entry.version === version)
      let revision = 1
      if (existing) {
        if (publishOptions.expectedRevision !== existing.revision) throw new AppError('REVISION_CONFLICT')
        revision = existing.revision + 1
        existing.revision = revision
        existing.item = item
      } else {
        if (publishOptions.expectedRevision !== undefined && publishOptions.expectedRevision !== 0) throw new AppError('REVISION_CONFLICT')
        nextEntry.versions.push({ version, revision, createdAt: now().toISOString(), item })
      }
      if (publishOptions.stable === true || nextEntry.stable === version || nextEntry.versions.length === 1)
        nextEntry.stable = version
      const previous = state
      state = next
      try {
        await persist()
      } catch (error) {
        state = previous
        throw error
      }
      return summaryOf(nextEntry as VersionedRegistryState<unknown>['entries'][number])
    },
    async register(item, registerOptions = {}) {
      return registry.publish(item, registerOptions)
    },
    async get(name, version, getOptions = {}) {
      await ensure()
      const key = validName(name)
      assertPlain(getOptions, 'Invalid registry lookup options')
      checkKeys(getOptions, ['tenant'], 'Invalid registry lookup options')
      const tenant = tenantOf(getOptions.tenant)
      const entry = findEntry(key, tenant)
      if (!entry) throw new AppError('NOT_FOUND')
      const selected = version === undefined ? entry.stable : versionOf(version, 'Invalid registry version')
      const found = entry.versions.find((item) => item.version === selected)
      if (!found) throw new AppError('NOT_FOUND')
      return clone(found.item)
    },
    async resolve(name, resolveOptions = {}) {
      await ensure()
      const key = validName(name)
      assertPlain(resolveOptions, 'Invalid registry lookup options')
      checkKeys(resolveOptions, ['tenant', 'version'], 'Invalid registry lookup options')
      const tenant = tenantOf(resolveOptions.tenant)
      const entry = findEntry(key, tenant)
      if (!entry) throw new AppError('NOT_FOUND')
      const selected = resolveOptions.version === undefined ? entry.stable : versionOf(resolveOptions.version, 'Invalid registry version')
      const found = entry.versions.find((item) => item.version === selected)
      if (!found) throw new AppError('NOT_FOUND')
      return { name: entry.name, ...(entry.tenant !== undefined && { tenant: entry.tenant }), version: found.version, item: clone(found.item) }
    },
    async list(listOptions = {}) {
      await ensure()
      assertPlain(listOptions, 'Invalid registry list options')
      checkKeys(listOptions, ['tenant'], 'Invalid registry list options')
      const tenant = tenantOf(listOptions.tenant)
      return state.entries
        .filter((entry) => tenant === undefined || entry.tenant === undefined || entry.tenant === tenant)
        .map((entry) => summaryOf(entry as VersionedRegistryState<unknown>['entries'][number]))
    },
    async rollback(name, version, rollbackOptions = {}) {
      await ensure()
      const key = validName(name)
      assertPlain(rollbackOptions, 'Invalid registry rollback options')
      checkKeys(rollbackOptions, ['tenant'], 'Invalid registry rollback options')
      const tenant = tenantOf(rollbackOptions.tenant)
      const entry = findByKey(key, tenant) ?? findEntry(key, tenant)
      if (!entry) throw new AppError('NOT_FOUND')
      const target = versionOf(version, 'Invalid registry version')
      if (!entry.versions.some((item) => item.version === target)) throw new AppError('NOT_FOUND')
      const next = clone(state)
      const selected = next.entries.find((item) => registryEntryKey(item.name, item.tenant) === registryEntryKey(entry.name, entry.tenant))!
      selected.stable = target
      const previous = state
      state = next
      try {
        await persist()
      } catch (error) {
        state = previous
        throw error
      }
      return summaryOf(selected as VersionedRegistryState<unknown>['entries'][number])
    },
    async remove(name, removeOptions = {}) {
      await ensure()
      const key = validName(name)
      assertPlain(removeOptions, 'Invalid registry remove options')
      checkKeys(removeOptions, ['tenant'], 'Invalid registry remove options')
      const tenant = tenantOf(removeOptions.tenant)
      const index = state.entries.findIndex((entry) => registryEntryKey(entry.name, entry.tenant) === registryEntryKey(key, tenant))
      if (index === -1) return false
      const next = clone(state)
      next.entries.splice(index, 1)
      const previous = state
      state = next
      try {
        await persist()
      } catch (error) {
        state = previous
        throw error
      }
      return true
    },
    state() {
      return clone(state)
    },
  }
  return registry
}

// function declaration helper so publish uses a single key formula.
function entryKey(name: string, tenant?: string): string {
  return registryEntryKey(name, tenant)
}

// ---------------------------------------------------------------------------
// Skill registry
// ---------------------------------------------------------------------------

export interface SkillRegistryOptions {
  file?: string
  state?: VersionedRegistryState<SkillDefinition>
  now?: () => Date
}

export type SkillRegistryState = VersionedRegistryState<SkillDefinition>
export type SkillRegistryEntrySummary = VersionEntrySummary
export type SkillResolveResult = { name: string; tenant?: string; version: string; item: SkillDefinition }

export interface SkillRegistry {
  publish(skill: SkillInput | SkillDefinition, options?: VersionPublishOptions): Promise<SkillRegistryEntrySummary>
  register(skill: SkillInput | SkillDefinition, options?: VersionPublishOptions): Promise<SkillRegistryEntrySummary>
  get(name: string, version?: string, options?: { tenant?: string }): Promise<SkillDefinition>
  resolve(name: string, options?: { tenant?: string; version?: string }): Promise<SkillResolveResult>
  list(options?: { tenant?: string }): Promise<SkillRegistryEntrySummary[]>
  rollback(name: string, version: string, options?: { tenant?: string }): Promise<SkillRegistryEntrySummary>
  remove(name: string, options?: { tenant?: string }): Promise<boolean>
  state(): SkillRegistryState
}

/** Bounded skill registry: versions, CAS revisions, stable/rollback, tenant fallback, optional atomic 0600 file. */
export function createSkillRegistry(options: SkillRegistryOptions = {}): SkillRegistry {
  const core = createVersionRegistry<SkillDefinition>(options, {
    file: options.file,
    state: options.state,
    now: options.now,
    maxFileBytes: REGISTRY_MAX_FILE_BYTES,
    validateItem: (input) => validateSkillObject(input),
    nameOf: (skill) => skill.name,
    versionOf: (skill) => skill.version,
  })
  return core as unknown as SkillRegistry
}

// ---------------------------------------------------------------------------
// Plugins
// ---------------------------------------------------------------------------

export interface PluginBundle {
  package: string
  version: string
}

export interface PluginCompat {
  sdk?: string
  node?: string
  runtime?: string
}

export interface PluginPermissionSet {
  tools?: readonly string[]
  network?: readonly string[]
  secrets?: readonly string[]
}

export type PluginPermissionsInput = readonly string[] | PluginPermissionSet

export interface PluginInput {
  id: string
  /** Module specifier for the host to resolve/import; never imported by this SDK helper. */
  entry?: string
  bundle?: PluginBundle
  tools: readonly string[]
  contextIncludes?: string
  config?: Readonly<Record<string, unknown>>
  version?: string
  /** Descriptive only: the host retains all authorization; no sandbox is enforced here. */
  permissions?: PluginPermissionsInput
  dependencies?: Readonly<Record<string, string>>
  compat?: PluginCompat
  skills?: readonly (SkillDefinition | string)[]
}

export interface PluginDefinition {
  id: string
  version: string
  tools: readonly string[]
  entry?: string
  bundle?: PluginBundle
  contextIncludes?: string
  config?: Readonly<Record<string, unknown>>
  permissions: readonly string[]
  dependencies: Readonly<Record<string, string>>
  compat: Readonly<PluginCompat>
  skills: readonly (SkillDefinition | string)[]
}

const PLUGIN_DEPENDENCY_NAME = /^(?:@[a-z0-9._~-]+\/)?[A-Za-z0-9_~][A-Za-z0-9._~/-]{0,127}$/

function validateJsonValue(value: unknown, depth: number, seen: Set<object>): unknown {
  if (value === null || typeof value === 'string') {
    if (typeof value === 'string' && looksSecret(value)) invalid('Invalid plugin config')
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid('Invalid plugin config')
    return value
  }
  if (typeof value === 'boolean') return value
  if (typeof value !== 'object' || depth > 8 || seen.has(value)) invalid('Invalid plugin config')
  seen.add(value)
  if (Array.isArray(value)) {
    if (value.length > 64) invalid('Invalid plugin config')
    const result = value.map((item) => validateJsonValue(item, depth + 1, seen))
    seen.delete(value)
    return result
  }
  if (!isPlainObject(value)) invalid('Invalid plugin config')
  const keys = Object.keys(value)
  if (keys.length > 64) invalid('Invalid plugin config')
  const result: Record<string, unknown> = {}
  for (const key of keys) {
    if (key.length > 64 || CONTROL.test(key) || SECRET_KEY.test(key)) invalid('Invalid plugin config')
    result[key] = validateJsonValue(value[key], depth + 1, seen)
  }
  seen.delete(value)
  return result
}

function validatePluginConfig(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  if (!isPlainObject(value)) invalid('Invalid plugin config')
  const seen = new Set<object>()
  const result = validateJsonValue(value, 0, seen) as Record<string, unknown>
  let text: string
  try {
    text = JSON.stringify(result)
  } catch {
    invalid('Invalid plugin config')
  }
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > PLUGIN_CONFIG_MAX_BYTES) invalid('Invalid plugin config')
  return result
}

function validateRangeSyntax(range: unknown, detail: string): string {
  if (typeof range !== 'string' || !range.trim() || range.length > 64 || CONTROL.test(range)) invalid(detail)
  const text = range.trim()
  // Supported subset: *, x, exact, ^, ~, >=, >, <=, <, =, and 1.x / 1.2.x wildcards.
  const match = /^(?:\*|x|(?:\^|~|>=|<=|>|<|=)?\s*(?:\d+|\d+\.x|\d+\.\d+\.x|\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?))$/.exec(text)
  if (!match) invalid(detail)
  return text
}

function versionParts(version: unknown): [number, number, number] {
  if (typeof version !== 'string') invalid('Invalid version')
  const text = version.trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(text)
  if (!match) invalid('Invalid version')
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])] as [number, number, number]
  if (parts.some((part) => !Number.isSafeInteger(part))) invalid('Invalid version')
  return parts
}

function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1
  return 0
}

/** Check a concrete version against the supported semver-range subset. Invalid inputs throw INVALID_INPUT. */
export function satisfiesVersionRange(version: string, range: string): boolean {
  const actual = versionParts(version)
  const text = validateRangeSyntax(range, 'Invalid semver range')
  if (text === '*' || text === 'x') return true
  let op = ''
  let body = text
  for (const candidate of ['>=', '<=', '>', '<', '=', '^', '~']) {
    if (text.startsWith(candidate)) {
      op = candidate
      body = text.slice(candidate.length).trim()
      break
    }
  }
  const wildcard = /^(\d+)(?:\.(\d+))?(?:\.x)?(?:\.x)?$/.exec(body)
  if (!op && /(?:^|\.)x$/.test(body)) {
    if (!wildcard) invalid('Invalid semver range')
    const major = Number(wildcard[1])
    const minor = wildcard[2] === undefined ? undefined : Number(wildcard[2])
    if (minor === undefined) return actual[0] === major
    return actual[0] === major && actual[1] === minor
  }
  const target = versionParts(body)
  if (op === '') return compareVersions(actual, target) === 0
  if (op === '=') return compareVersions(actual, target) === 0
  if (op === '>=') return compareVersions(actual, target) >= 0
  if (op === '>') return compareVersions(actual, target) > 0
  if (op === '<=') return compareVersions(actual, target) <= 0
  if (op === '<') return compareVersions(actual, target) < 0
  if (op === '^') {
    if (compareVersions(actual, target) < 0) return false
    if (target[0] > 0) return actual[0] === target[0]
    if (target[1] > 0) return actual[0] === 0 && actual[1] === target[1]
    return actual[0] === 0 && actual[1] === 0 && actual[2] === target[2]
  }
  if (op === '~') {
    if (compareVersions(actual, target) < 0) return false
    return actual[0] === target[0] && actual[1] === target[1]
  }
  invalid('Invalid semver range')
}

function validateDependencies(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  if (!isPlainObject(value) || Object.keys(value).length > 32) invalid('Invalid plugin dependencies')
  const result: Record<string, string> = {}
  for (const [name, range] of Object.entries(value)) {
    if (name.length > 128 || !PLUGIN_DEPENDENCY_NAME.test(name)) invalid('Invalid plugin dependencies')
    result[name] = validateRangeSyntax(range, 'Invalid plugin dependencies')
  }
  return result
}

function validateCompat(value: unknown): PluginCompat {
  if (value === undefined) return {}
  if (!isPlainObject(value)) invalid('Invalid plugin compat')
  checkKeys(value, ['sdk', 'node', 'runtime'], 'Invalid plugin compat')
  const compat: PluginCompat = {}
  for (const key of ['sdk', 'node', 'runtime'] as const) {
    if (value[key] !== undefined) compat[key] = validateRangeSyntax(value[key], 'Invalid plugin compat')
  }
  return compat
}

function validatePermissions(value: unknown): string[] {
  if (value === undefined) return []
  const tokens: string[] = []
  const push = (token: unknown, detail: string): void => {
    if (typeof token !== 'string' || token.length > 128 || !TOKEN.test(token)) invalid(detail)
    if (looksSecret(token)) invalid(detail)
    if (!tokens.includes(token)) tokens.push(token)
  }
  if (Array.isArray(value)) {
    if (value.length > 64) invalid('Invalid plugin permissions')
    for (const token of value) push(token, 'Invalid plugin permissions')
  } else if (isPlainObject(value)) {
    checkKeys(value, ['tools', 'network', 'secrets'], 'Invalid plugin permissions')
    for (const key of ['tools', 'network', 'secrets'] as const) {
      const list = value[key]
      if (list === undefined) continue
      if (!Array.isArray(list) || list.length > 32) invalid('Invalid plugin permissions')
      for (const entry of list) {
        if (typeof entry !== 'string' || !entry.trim() || entry.length > 128 || CONTROL.test(entry)) invalid('Invalid plugin permissions')
        push(key + ':' + entry, 'Invalid plugin permissions')
      }
    }
  } else invalid('Invalid plugin permissions')
  if (tokens.length > 64) invalid('Invalid plugin permissions')
  return tokens
}

function validateSkills(value: unknown): (SkillDefinition | string)[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 32) invalid('Invalid plugin skills')
  const result: (SkillDefinition | string)[] = []
  const names = new Set<string>()
  for (const entry of value) {
    let skill: SkillDefinition | string
    if (typeof entry === 'string') {
      const raw = bounded(entry, SKILL_NAME_MAX, 'Invalid plugin skills')
      if (raw !== raw.normalize('NFKC') || raw !== raw.toLowerCase() || !SKILL_NAME.test(raw)) invalid('Invalid plugin skills')
      skill = raw
    } else {
      skill = validateSkillObject(entry)
    }
    const name = typeof skill === 'string' ? skill : skill.name
    if (names.has(name)) invalid('Duplicate plugin skill')
    names.add(name)
    result.push(skill)
  }
  return result
}

function validatePluginObject(input: unknown): PluginDefinition {
  if (!isPlainObject(input)) invalid('Invalid plugin')
  checkKeys(input, [...PLUGIN_FIELDS], 'Invalid plugin')
  const rawId = bounded(input.id, PLUGIN_ID_MAX, 'Invalid plugin id')
  if (!PLUGIN_ID.test(rawId) || RESERVED_PLUGIN_IDS.has(rawId)) invalid('Invalid plugin id')
  const version = versionOf(input.version, 'Invalid plugin version')
  if (!Array.isArray(input.tools) || input.tools.length > 64) invalid('Invalid plugin tools')
  const tools: string[] = []
  for (const tool of input.tools) {
    if (typeof tool !== 'string' || !PLUGIN_TOOL.test(tool) || tools.includes(tool)) invalid('Invalid plugin tools')
    tools.push(tool)
  }
  const contextIncludes = input.contextIncludes === undefined ? undefined : bounded(input.contextIncludes, 1024, 'Invalid plugin contextIncludes')
  if (tools.length === 0 && contextIncludes === undefined) invalid('Invalid plugin tools')
  const entry = input.entry === undefined ? undefined : bounded(input.entry, 256, 'Invalid plugin entry')
  if (entry !== undefined && !SPECIFIER.test(entry)) invalid('Invalid plugin entry')
  let bundle: PluginBundle | undefined
  if (input.bundle !== undefined) {
    if (!isPlainObject(input.bundle)) invalid('Invalid plugin bundle')
    checkKeys(input.bundle, ['package', 'version'], 'Invalid plugin bundle')
    const pkg = bounded(input.bundle.package, 214, 'Invalid plugin bundle')
    if (!PACKAGE_NAME.test(pkg)) invalid('Invalid plugin bundle')
    bundle = { package: pkg, version: versionOf(input.bundle.version, 'Invalid plugin bundle') }
  }
  const config = validatePluginConfig(input.config)
  const permissions = validatePermissions(input.permissions)
  const dependencies = validateDependencies(input.dependencies)
  const compat = validateCompat(input.compat)
  const skills = validateSkills(input.skills)
  const plugin: PluginDefinition = {
    id: rawId,
    version,
    tools,
    ...(entry !== undefined && { entry }),
    ...(bundle !== undefined && { bundle }),
    ...(contextIncludes !== undefined && { contextIncludes }),
    ...(config !== undefined && { config }),
    permissions,
    dependencies,
    compat,
    skills,
  }
  deepFreeze(plugin)
  return plugin
}

/** Validate and freeze a structural plugin definition. No module is imported and no secret is accepted. */
export function definePlugin(input: PluginInput): PluginDefinition {
  return validatePluginObject(input)
}

/** Secret-free summary for logs/registries; config contents are intentionally omitted. */
export function pluginDescriptor(plugin: PluginDefinition): Readonly<{
  id: string
  version: string
  tools: readonly string[]
  contextIncludes?: string
  entry?: string
  bundle?: PluginBundle
  permissions: readonly string[]
  dependencies: Readonly<Record<string, string>>
  compat: Readonly<PluginCompat>
  skills: readonly string[]
}> {
  const defined = validatePluginObject(plugin)
  const summary = {
    id: defined.id,
    version: defined.version,
    tools: [...defined.tools],
    ...(defined.contextIncludes !== undefined && { contextIncludes: defined.contextIncludes }),
    ...(defined.entry !== undefined && { entry: defined.entry }),
    ...(defined.bundle !== undefined && { bundle: { ...defined.bundle } }),
    permissions: [...defined.permissions],
    dependencies: { ...defined.dependencies },
    compat: { ...defined.compat },
    skills: defined.skills.map((skill) => (typeof skill === 'string' ? skill : skill.name)),
  }
  return deepFreeze(summary)
}

// ---------------------------------------------------------------------------
// Compatibility / dependency checks
// ---------------------------------------------------------------------------

export interface PluginEnvironment {
  sdkVersion?: string
  nodeVersion?: string
  runtime?: string
  /** Available versions for plugin/package dependencies. */
  dependencies?: Readonly<Record<string, string>>
}

export interface PluginCompatibilityIssue {
  kind: 'compat' | 'dependency'
  target: string
  required: string
  actual?: string
  reason: 'missing' | 'mismatch' | 'invalid'
}

export interface PluginCompatibilityReport {
  ok: boolean
  issues: PluginCompatibilityIssue[]
}

/** Compare a plugin's compat/dependency metadata with the host environment (offline, deterministic). */
export function checkPluginCompatibility(plugin: PluginDefinition, environment: PluginEnvironment): PluginCompatibilityReport {
  const defined = validatePluginObject(plugin)
  if (!isPlainObject(environment)) invalid('Invalid plugin environment')
  checkKeys(environment, ['sdkVersion', 'nodeVersion', 'runtime', 'dependencies'], 'Invalid plugin environment')
  for (const key of ['sdkVersion', 'nodeVersion', 'runtime'] as const) {
    if (environment[key] !== undefined && (typeof environment[key] !== 'string' || !environment[key]!.trim() || environment[key]!.length > 128 || CONTROL.test(environment[key]!))) invalid('Invalid plugin environment')
  }
  if (environment.dependencies !== undefined) {
    if (!isPlainObject(environment.dependencies) || Object.keys(environment.dependencies).length > 64) invalid('Invalid plugin environment')
    for (const [name, value] of Object.entries(environment.dependencies)) {
      if (name.length > 128 || !PLUGIN_DEPENDENCY_NAME.test(name) || typeof value !== 'string' || !value.trim() || value.length > 128 || CONTROL.test(value)) invalid('Invalid plugin environment')
    }
  }
  const env = environment as unknown as PluginEnvironment
  const issues: PluginCompatibilityIssue[] = []
  const checkRange = (kind: 'compat' | 'dependency', target: string, required: string, actual: string | undefined): void => {
    if (actual === undefined) {
      issues.push({ kind, target, required, reason: 'missing' })
      return
    }
    let ok = false
    try {
      ok = satisfiesVersionRange(actual, required)
    } catch {
      issues.push({ kind, target, required, actual, reason: 'invalid' })
      return
    }
    if (!ok) issues.push({ kind, target, required, actual, reason: 'mismatch' })
  }
  if (defined.compat.sdk !== undefined) checkRange('compat', 'sdk', defined.compat.sdk, env.sdkVersion)
  if (defined.compat.node !== undefined) checkRange('compat', 'node', defined.compat.node, env.nodeVersion)
  if (defined.compat.runtime !== undefined) checkRange('compat', 'runtime', defined.compat.runtime, env.runtime)
  for (const [name, range] of Object.entries(defined.dependencies)) {
    checkRange('dependency', name, range, env.dependencies?.[name])
  }
  return { ok: issues.length === 0, issues }
}

/** Throw NOT_CONFIGURED when the plugin's declared compatibility/dependencies do not match the host. */
export function assertPluginCompatibility(plugin: PluginDefinition, environment: PluginEnvironment): PluginCompatibilityReport {
  const report = checkPluginCompatibility(plugin, environment)
  if (!report.ok) throw new AppError('NOT_CONFIGURED', 'plugin compatibility')
  return report
}

// ---------------------------------------------------------------------------
// Plugin validation / self-test harness
// ---------------------------------------------------------------------------

export interface PluginValidationOptions {
  availableTools?: readonly string[]
  availableSkills?: readonly string[]
  environment?: PluginEnvironment
}

export interface PluginValidationCheck {
  name: string
  ok: boolean
  detail?: string
}

export interface PluginValidationReport {
  ok: boolean
  checks: PluginValidationCheck[]
  plugin?: Readonly<{ id: string; version: string; tools: readonly string[]; skills: readonly string[] }>
}

export type PluginProbe = (plugin: PluginDefinition) => MaybePromise<boolean | { ok: boolean; detail?: string }>

export interface PluginSelfTestOptions extends PluginValidationOptions {
  /** Host-supplied local probe (for example invoke a fake tool); this helper adds no network/model call. */
  probe?: PluginProbe
}

function validationOptions(options: unknown, allowProbe: boolean): {
  availableTools?: string[]
  availableSkills?: string[]
  environment?: PluginEnvironment
  probe?: PluginProbe
} {
  if (options === undefined) return {}
  assertPlain(options, 'Invalid plugin validation options')
  const keys = ['availableTools', 'availableSkills', 'environment', ...(allowProbe ? ['probe'] : [])]
  checkKeys(options, keys, 'Invalid plugin validation options')
  const list = (value: unknown, detail: string): string[] | undefined => {
    if (value === undefined) return undefined
    if (!Array.isArray(value) || value.length > 256) invalid(detail)
    const result: string[] = []
    for (const entry of value) {
      if (typeof entry !== 'string' || !entry.trim() || entry.length > 128 || CONTROL.test(entry)) invalid(detail)
      if (!result.includes(entry)) result.push(entry)
    }
    return result
  }
  const environment = options.environment
  if (environment !== undefined) {
    if (!isPlainObject(environment)) invalid('Invalid plugin validation options')
    // Reuse compatibility validation for the environment shape.
    checkKeys(environment, ['sdkVersion', 'nodeVersion', 'runtime', 'dependencies'], 'Invalid plugin validation options')
    for (const key of ['sdkVersion', 'nodeVersion', 'runtime'] as const) {
      if (environment[key] !== undefined && (typeof environment[key] !== 'string' || !environment[key]!.trim() || environment[key]!.length > 128 || CONTROL.test(environment[key]!))) invalid('Invalid plugin validation options')
    }
    if (environment.dependencies !== undefined) {
      if (!isPlainObject(environment.dependencies) || Object.keys(environment.dependencies).length > 64) invalid('Invalid plugin validation options')
      for (const [name, value] of Object.entries(environment.dependencies)) {
        if (name.length > 128 || !PLUGIN_DEPENDENCY_NAME.test(name) || typeof value !== 'string' || !value.trim() || value.length > 128 || CONTROL.test(value)) invalid('Invalid plugin validation options')
      }
    }
  }
  if (allowProbe && options.probe !== undefined && typeof options.probe !== 'function') invalid('Invalid plugin validation options')
  return {
    ...(list(options.availableTools, 'Invalid plugin validation options') !== undefined && { availableTools: list(options.availableTools, 'Invalid plugin validation options') }),
    ...(list(options.availableSkills, 'Invalid plugin validation options') !== undefined && { availableSkills: list(options.availableSkills, 'Invalid plugin validation options') }),
    ...(environment !== undefined && { environment: environment as PluginEnvironment }),
    ...(allowProbe && options.probe !== undefined && { probe: options.probe as PluginProbe }),
  }
}

function runValidation(pluginInput: unknown, opts: ReturnType<typeof validationOptions>): { report: PluginValidationReport; defined?: PluginDefinition } {
  const checks: PluginValidationCheck[] = []
  let defined: PluginDefinition | undefined
  let shapeError = false
  try {
    defined = validatePluginObject(pluginInput)
  } catch {
    shapeError = true
  }
  checks.push({ name: 'plugin-definition', ok: !shapeError, ...(shapeError && { detail: 'plugin failed structural validation' }) })
  if (!defined) {
    return { report: { ok: false, checks }, defined: undefined }
  }
  const skillNames = defined.skills.map((skill) => (typeof skill === 'string' ? skill : skill.name))
  if (opts.availableTools !== undefined) {
    const missing = defined.tools.filter((tool) => !opts.availableTools!.includes(tool))
    checks.push({ name: 'tools-available', ok: missing.length === 0, ...(missing.length > 0 && { detail: 'missing tools: ' + missing.join(',') }) })
  } else checks.push({ name: 'tools-available', ok: true, detail: 'host tool list not provided' })
  if (opts.availableSkills !== undefined) {
    const missing = skillNames.filter((name) => !opts.availableSkills!.includes(name))
    checks.push({ name: 'skills-available', ok: missing.length === 0, ...(missing.length > 0 && { detail: 'missing skills: ' + missing.join(',') }) })
  } else checks.push({ name: 'skills-available', ok: true, detail: 'host skill list not provided' })
  if (opts.environment !== undefined) {
    const compat = checkPluginCompatibility(defined, opts.environment)
    const compatIssues = compat.issues.filter((issue) => issue.kind === 'compat')
    const dependencyIssues = compat.issues.filter((issue) => issue.kind === 'dependency')
    checks.push({ name: 'compat', ok: compatIssues.length === 0, ...(compatIssues.length > 0 && { detail: compatIssues.map((issue) => issue.target + ':' + issue.reason).join(',') }) })
    checks.push({ name: 'dependencies', ok: dependencyIssues.length === 0, ...(dependencyIssues.length > 0 && { detail: dependencyIssues.map((issue) => issue.target + ':' + issue.reason).join(',') }) })
  } else {
    checks.push({ name: 'compat', ok: true, detail: 'host environment not provided' })
    checks.push({ name: 'dependencies', ok: true, detail: 'host environment not provided' })
  }
  checks.push({ name: 'secrets', ok: true })
  return {
    report: {
      ok: checks.every((check) => check.ok),
      checks,
      plugin: { id: defined.id, version: defined.version, tools: [...defined.tools], skills: [...skillNames] },
    },
    defined,
  }
}

/** Structural plugin validation report; never imports the plugin, runs probes or throws for a bad plugin shape. */
export function validatePlugin(plugin: unknown, options: PluginValidationOptions = {}): PluginValidationReport {
  return runValidation(plugin, validationOptions(options, false)).report
}

/**
 * Local self-test: structural validation + optional host-supplied probe. No
 * model, network or module import is performed by this helper; the probe is the
 * host's local fake/probe (for example invoking a fake tool against the plugin).
 */
export async function runPluginSelfTest(plugin: unknown, options: PluginSelfTestOptions = {}): Promise<PluginValidationReport> {
  const opts = validationOptions(options, true)
  const { report, defined } = runValidation(plugin, opts)
  if (!opts.probe) return report
  const checks = [...report.checks]
  if (!defined) {
    checks.push({ name: 'probe', ok: false, detail: 'plugin invalid; probe skipped' })
    return { ...report, ok: false, checks }
  }
  try {
    const result = await opts.probe(defined)
    const ok = typeof result === 'boolean' ? result : result !== null && typeof result === 'object' && result.ok === true
    const rawDetail = typeof result === 'object' && result !== null && typeof result.detail === 'string' ? result.detail.slice(0, 256) : undefined
    const detail = rawDetail !== undefined && !CONTROL.test(rawDetail) ? rawDetail : undefined
    checks.push({ name: 'probe', ok, ...(detail !== undefined && { detail }) })
  } catch (error) {
    checks.push({ name: 'probe', ok: false, detail: error instanceof AppError ? error.code : 'probe failed' })
  }
  return { ...report, ok: checks.every((check) => check.ok), checks }
}

export interface PluginTestHarnessOptions extends PluginSelfTestOptions {
  plugin: unknown
  /** Host tools available locally; names are validated against plugin.tools. */
  tools?: readonly BusinessTool[]
  principal?: Principal
}

export interface PluginTestHarness {
  validate(): PluginValidationReport
  selfTest(): Promise<PluginValidationReport>
  invoke(toolName: string, args: unknown, options?: { principal?: Principal; signal?: AbortSignal }): Promise<{ ok: true; output: string } | { ok: false; code: string }>
}

/** Local plugin test harness: structural validation, optional probe and invocation of host-supplied fake tools. */
export function createPluginTestHarness(options: PluginTestHarnessOptions): PluginTestHarness {
  assertPlain(options, 'Invalid plugin test harness options')
  checkKeys(options, ['plugin', 'tools', 'principal', 'probe', 'availableTools', 'availableSkills', 'environment'], 'Invalid plugin test harness options')
  if (options.tools !== undefined) {
    if (!Array.isArray(options.tools) || options.tools.length > 64) invalid('Invalid plugin test harness options')
    for (const tool of options.tools) {
      if (!isPlainObject(tool) || typeof tool.name !== 'string' || !PLUGIN_TOOL.test(tool.name) || typeof tool.invoke !== 'function') invalid('Invalid plugin test harness options')
    }
  }
  if (options.principal !== undefined) {
    if (!isPlainObject(options.principal) || typeof options.principal.tenant !== 'string' || typeof options.principal.user !== 'string') invalid('Invalid plugin test harness options')
  }
  const baseOptions: PluginSelfTestOptions = {
    ...(options.availableTools !== undefined && { availableTools: options.availableTools }),
    ...(options.availableSkills !== undefined && { availableSkills: options.availableSkills }),
    ...(options.environment !== undefined && { environment: options.environment }),
    ...(options.probe !== undefined && { probe: options.probe }),
  }
  const toolList = options.tools ?? []
  const availableTools = baseOptions.availableTools ?? (toolList.length ? toolList.map((tool) => tool.name) : undefined)
  const validationBase: PluginValidationOptions = {
    ...(availableTools !== undefined && { availableTools }),
    ...(baseOptions.availableSkills !== undefined && { availableSkills: baseOptions.availableSkills }),
    ...(baseOptions.environment !== undefined && { environment: baseOptions.environment }),
  }
  let defined: PluginDefinition | undefined
  try {
    defined = validatePluginObject(options.plugin)
  } catch {
    defined = undefined
  }
  return {
    validate() {
      return validatePlugin(options.plugin, validationBase)
    },
    async selfTest() {
      return runPluginSelfTest(options.plugin, { ...baseOptions, ...(availableTools !== undefined && { availableTools }) })
    },
    async invoke(toolName, args, invokeOptions = {}) {
      if (!defined) return { ok: false, code: 'INVALID_INPUT' }
      if (typeof toolName !== 'string' || !defined.tools.includes(toolName)) return { ok: false, code: 'DENIED' }
      const tool = toolList.find((entry) => entry.name === toolName)
      if (!tool) return { ok: false, code: 'NOT_FOUND' }
      const principal = invokeOptions.principal ?? options.principal ?? { tenant: 'local', user: 'local' }
      try {
        const signal = invokeOptions.signal ?? new AbortController().signal
        const output = await tool.invoke(args, { principal, signal })
        return { ok: true, output }
      } catch (error) {
        return { ok: false, code: error instanceof AppError ? error.code : 'TOOL_FAILED' }
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Plugin registry
// ---------------------------------------------------------------------------

export interface PluginRegistryOptions {
  file?: string
  state?: VersionedRegistryState<PluginDefinition>
  now?: () => Date
}

export type PluginRegistryState = VersionedRegistryState<PluginDefinition>
export type PluginRegistryEntrySummary = VersionEntrySummary
export type PluginResolveResult = { name: string; tenant?: string; version: string; item: PluginDefinition }

export interface PluginRegistry {
  publish(plugin: PluginInput | PluginDefinition, options?: VersionPublishOptions): Promise<PluginRegistryEntrySummary>
  register(plugin: PluginInput | PluginDefinition, options?: VersionPublishOptions): Promise<PluginRegistryEntrySummary>
  get(id: string, version?: string, options?: { tenant?: string }): Promise<PluginDefinition>
  resolve(id: string, options?: { tenant?: string; version?: string }): Promise<PluginResolveResult>
  list(options?: { tenant?: string }): Promise<PluginRegistryEntrySummary[]>
  rollback(id: string, version: string, options?: { tenant?: string }): Promise<PluginRegistryEntrySummary>
  remove(id: string, options?: { tenant?: string }): Promise<boolean>
  state(): PluginRegistryState
}

/** Bounded plugin registry: versions, CAS revisions, stable/rollback, tenant fallback, optional atomic 0600 file. */
export function createPluginRegistry(options: PluginRegistryOptions = {}): PluginRegistry {
  const core = createVersionRegistry<PluginDefinition>(options, {
    file: options.file,
    state: options.state,
    now: options.now,
    maxFileBytes: REGISTRY_MAX_FILE_BYTES,
    validateItem: (input) => validatePluginObject(input),
    nameOf: (plugin) => plugin.id,
    versionOf: (plugin) => plugin.version,
  })
  return core as unknown as PluginRegistry
}

