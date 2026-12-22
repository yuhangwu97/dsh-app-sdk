/**
 * Cassette host model: record concrete host-model steps once and replay them
 * offline. Only model outputs are stored (text, tool name and arguments, and
 * usage) — never prompts, tool results, API keys or environment values.
 *
 * The cassette is a strict, bounded JSON document:
 *   { "version": 1, "steps": [{ "text": "..." } | { "tool": "...", "args": {} }] }
 * Each step may carry `usage`. Unknown keys, empty steps, more than 10,000
 * steps and files over 1 MiB are rejected. Recording validates its own writes
 * and persists after each step with a temporary file and an atomic rename
 * (mode 0600). Replay validates the whole file when the model is created.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { HostModel, HostStep, HostStepRequest, HostStepResult, ModelUsage } from '../contracts/model.js'
import { parseHostModel } from './model.js'

/** `replay` never calls an upstream; `record` writes; `auto` replays when the file exists. */
export type CassetteMode = 'replay' | 'record' | 'auto'

export interface CassetteModelOptions {
  /** Defaults to `'replay'`. `auto` replays an existing cassette, otherwise records. */
  mode?: CassetteMode
  /** Host model or step function used while recording. Never called during replay. */
  upstream?: HostModel | HostStep
}

type StoredStep =
  | { text: string; usage?: ModelUsage }
  | { tool: string; args: Record<string, unknown>; usage?: ModelUsage }

const VERSION = 1
const MAX_BYTES = 1024 * 1024
const MAX_STEPS = 10_000
const CASSETTE_NAME = 'cassette'
const usageKeys = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens']

const invalidInput = (detail: string): never => {
  throw new AppError('INVALID_INPUT', detail)
}
const invalidOutput = (detail: string): never => {
  throw new AppError('INVALID_OUTPUT', detail)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function cassettePath(file: string | URL): string {
  try {
    let target: string | URL = file
    if (typeof file === 'string') {
      if (/^file:/i.test(file)) target = new URL(file)
      else {
        if (!file.trim() || file.includes('\0')) throw Error()
        // Reject other URL schemes; a Windows drive letter is still a local path.
        if (/^[\w+.-]+:/.test(file) && !/^[A-Za-z]:[\\/]/.test(file)) throw Error()
        return resolve(file)
      }
    }
    if (!(target instanceof URL) || target.protocol !== 'file:' || target.host || target.search || target.hash)
      throw Error()
    return fileURLToPath(target)
  } catch {
    return invalidInput('Expected a local cassette file path or file URL')
  }
}

function parseOptions(input: unknown): { mode: CassetteMode; upstream?: HostStep } {
  if (input === undefined) return { mode: 'replay' }
  if (!isPlainObject(input)) return invalidInput('Cassette options accept only mode and upstream')
  if (Reflect.ownKeys(input).some(key => key !== 'mode' && key !== 'upstream'))
    return invalidInput('Cassette options accept only mode and upstream')
  const mode = input.mode === undefined ? 'replay' : input.mode
  if (mode !== 'replay' && mode !== 'record' && mode !== 'auto')
    return invalidInput('Cassette mode must be replay, record or auto')
  let upstream: HostStep | undefined
  if (input.upstream !== undefined) {
    if (typeof input.upstream === 'function') upstream = input.upstream as HostStep
    else {
      const host = parseHostModel(input.upstream)
      if (!host) return invalidInput('Cassette upstream must be a host model or step function')
      upstream = host.step
    }
  }
  return upstream ? { mode, upstream } : { mode }
}

/** Copy bounded JSON data; reject anything JSON cannot round-trip exactly. */
function jsonSafe(value: unknown, depth = 0): boolean {
  if (depth > 64) return false
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) return false
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i) || !jsonSafe(value[i], depth + 1)) return false
    }
    return true
  }
  if (!isPlainObject(value)) return false
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return false
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return false
    if (!jsonSafe(descriptor.value, depth + 1)) return false
  }
  return true
}

function normalizeUsage(value: unknown, fail: (detail: string) => never): ModelUsage | undefined {
  if (value === undefined || value === null) return undefined
  if (!isPlainObject(value)) fail('usage must be { inputTokens, outputTokens, totalTokens, cacheReadTokens }')
  const keys = Reflect.ownKeys(value)
  if (keys.length !== usageKeys.length || keys.some(key => typeof key !== 'string' || !usageKeys.includes(key)))
    fail('usage must have exactly inputTokens, outputTokens, totalTokens and cacheReadTokens')
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens } = value
  if (!isCount(inputTokens) || !isCount(outputTokens) || !isCount(totalTokens) ||
      totalTokens !== inputTokens + outputTokens ||
      (cacheReadTokens !== null && (!isCount(cacheReadTokens) || cacheReadTokens > inputTokens)))
    fail('usage counts are inconsistent')
  if (inputTokens === 0 || outputTokens === 0) return undefined
  return { inputTokens, outputTokens, totalTokens, cacheReadTokens: cacheReadTokens as number | null }
}

/** Keep only replayable fields: text or tool+args, with optional usage. */
function readStep(value: unknown, fail: (detail: string) => never): StoredStep {
  if (!isPlainObject(value)) fail('each step must be a JSON object')
  const keys = Reflect.ownKeys(value)
  if (keys.some(key => typeof key !== 'string' || !['text', 'tool', 'args', 'usage'].includes(key)))
    fail('each step has only text or tool+args, with optional usage')
  const hasText = Object.hasOwn(value, 'text')
  const hasTool = Object.hasOwn(value, 'tool')
  const hasArgs = Object.hasOwn(value, 'args')
  if (hasText === hasTool) fail('each step must have either text or tool (not both)')
  if (hasTool !== hasArgs) fail('a tool step needs tool and args')
  const usage = normalizeUsage(value.usage, fail)
  if (hasText) {
    const text = value.text
    if (typeof text !== 'string' || !text.trim()) fail('step text must be a nonblank string')
    return usage ? { text, usage } : { text }
  }
  const { tool, args } = value
  if (typeof tool !== 'string' || !tool.trim()) fail('step tool must be a nonblank string')
  if (!isPlainObject(args) || !jsonSafe(args)) fail('step args must be a plain JSON object')
  const copied = JSON.parse(JSON.stringify(args)) as Record<string, unknown>
  return usage ? { tool, args: copied, usage } : { tool, args: copied }
}

function resultFrom(step: StoredStep): HostStepResult {
  if ('text' in step) return step.usage ? { text: step.text, usage: { ...step.usage } } : { text: step.text }
  const args = JSON.parse(JSON.stringify(step.args)) as Record<string, unknown>
  return step.usage ? { tool: step.tool, args, usage: { ...step.usage } } : { tool: step.tool, args }
}

type Presence = 'file' | 'missing'

function inspect(path: string): Presence {
  try {
    const stat = statSync(path)
    if (!stat.isFile()) invalidOutput('Cassette ' + path + ' is not a regular file; re-record it')
    if (stat.size === 0) invalidOutput('Cassette ' + path + ' is empty; re-record it with mode: "record" and upstream')
    if (stat.size > MAX_BYTES) invalidOutput('Cassette ' + path + ' exceeds 1 MiB; keep cassettes small and re-record')
    return 'file'
  } catch (error) {
    if (error instanceof AppError) throw error
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
    return invalidInput('Cassette ' + path + ' cannot be read')
  }
}

const schema = z.strictObject({
  version: z.literal(VERSION),
  steps: z.array(z.unknown()).min(1).max(MAX_STEPS),
})

function load(path: string): StoredStep[] {
  if (inspect(path) === 'missing') {
    throw new AppError(
      'NOT_CONFIGURED',
      'No cassette at ' + path + '; record one with cassetteModel(file, { mode: "record", upstream })',
    )
  }
  let raw: Buffer
  try {
    raw = readFileSync(path)
  } catch {
    return invalidInput('Cassette ' + path + ' cannot be read')
  }
  if (raw.byteLength > MAX_BYTES) invalidOutput('Cassette ' + path + ' exceeds 1 MiB; keep cassettes small and re-record')
  let data: unknown
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    return invalidOutput('Cassette ' + path + ' is not valid UTF-8 JSON; re-record it with mode: "record" and upstream')
  }
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    return invalidOutput(
      'Cassette ' + path + ' must be { version: 1, steps: [...] } with 1–' + MAX_STEPS + ' steps; ' +
      're-record it with mode: "record" and upstream',
    )
  }
  const bad = (detail: string): never =>
    invalidOutput('Cassette ' + path + ' is invalid (' + detail + '); re-record it with mode: "record" and upstream')
  return parsed.data.steps.map(step => readStep(step, bad))
}

async function persist(path: string, steps: StoredStep[]) {
  const text = JSON.stringify({ version: VERSION, steps }, null, 2) + '\n'
  if (Buffer.byteLength(text) > MAX_BYTES)
    throw new AppError('INVALID_OUTPUT', 'Cassette exceeds 1 MiB; split the scenario or trim tool arguments')
  const directory = dirname(path)
  const temp = join(directory, '.' + basename(path) + '.' + randomBytes(6).toString('hex') + '.tmp')
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(temp, text, { flag: 'wx', mode: 0o600 })
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    if (error instanceof AppError) throw error
    throw new AppError('RUNTIME_FAILED', 'Could not persist the cassette; check the target directory permissions')
  }
}

/**
 * Return a `HostModel` usable as `model` in `createAgent` or `createApp`.
 *
 * - `mode: 'replay'` (default) loads and validates the cassette now and never
 *   calls an upstream. Missing or invalid cassettes throw before any run.
 * - `mode: 'record'` requires `upstream` and replaces the cassette after each
 *   recorded step (atomic temp file + rename, mode 0600).
 * - `mode: 'auto'` replays when the file exists; otherwise it records, which
 *   requires `upstream`. An existing but invalid cassette always fails closed.
 *
 * Steps are replayed in recorded order and only model outputs are stored, so
 * a cassette copied to CI contains no prompts, tool results, API keys or
 * environment values. Replay does not match requests: changing prompts, tools
 * or authorization rules still replays the recorded steps, so assert on the
 * host receipts (see `expectToolCall`).
 */
export function cassetteModel(file: string | URL, input?: CassetteModelOptions): HostModel {
  const path = cassettePath(file)
  const { mode, upstream } = parseOptions(input)
  let steps: StoredStep[] = []
  let recording = false
  let cursor = 0

  if (mode === 'record') {
    if (!upstream) return invalidInput('Cassette mode "record" requires an upstream host model or step function')
    recording = true
  } else if (mode === 'replay') {
    steps = load(path)
  } else if (inspect(path) === 'file') {
    steps = load(path)
  } else if (upstream) {
    recording = true
  } else {
    throw new AppError(
      'NOT_CONFIGURED',
      'No cassette at ' + path + ' and no upstream to record from; pass { mode: "record", upstream } first',
    )
  }

  const step: HostStep = async (request: HostStepRequest) => {
    if (!recording) {
      const next = steps[cursor]
      if (!next) {
        throw new AppError(
          'INVALID_OUTPUT',
          'Cassette ' + path + ' has only ' + steps.length + ' recorded step(s); ' +
          're-record it with mode: "record" and upstream',
        )
      }
      cursor++
      return resultFrom(next)
    }
    if (!upstream) return invalidInput('Cassette recording requires an upstream step')
    const value = await upstream(request)
    const bad = (detail: string): never =>
      invalidOutput('Cassette upstream returned an invalid step (' + detail + '); return text or tool+args with optional usage')
    const stored = readStep(value, bad)
    steps.push(stored)
    try {
      await persist(path, steps)
    } catch (error) {
      steps.pop()
      throw error
    }
    return resultFrom(stored)
  }
  return { protocol: 'host', name: CASSETTE_NAME, step }
}

/** Replay a cassette without an upstream. Rejects a missing cassette immediately. */
export function replayModel(file: string | URL): HostModel {
  return cassetteModel(file, { mode: 'replay' })
}

/** Record a cassette from a host model or step function, replacing any existing file. */
export function recordModel(file: string | URL, upstream: HostModel | HostStep): HostModel {
  return cassetteModel(file, { mode: 'record', upstream })
}

/**
 * Assert that a completed run executed `name`, using the host receipts as proof.
 * Returns `(result) => void`; missing receipts throw AppError `MISSING_RECEIPT`.
 */
export function expectToolCall(name: string): (result: { receipts: readonly string[] }) => void {
  if (typeof name !== 'string' || !name.trim()) return invalidInput('expectToolCall requires a nonblank tool name')
  return function expect(result) {
    if (!result || typeof result !== 'object' || !Array.isArray(result.receipts) ||
        !result.receipts.every(receipt => typeof receipt === 'string')) {
      return invalidInput('expectToolCall expects a result with a receipts array')
    }
    if (!result.receipts.includes(name)) {
      throw new AppError(
        'MISSING_RECEIPT',
        'Expected tool call ' + name + '; receipts: ' + (result.receipts.length ? result.receipts.join(', ') : '(none)'),
      )
    }
  }
}
