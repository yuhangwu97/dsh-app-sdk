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
import type { HostModel, HostStep, HostStepRequest, HostStepResult, Model, ModelUsage } from '../contracts/model.js'
import { modelTarget, parseHostModel, parseModelShorthand } from './model.js'

/** `replay` never calls an upstream; `record` writes; `auto` replays when the file exists. */
export type CassetteMode = 'replay' | 'record' | 'auto'

/**
 * Recording source: a host model/step, `'deepseek'` / `'deepseek-<name>'`
 * shorthand (reads `DEEPSEEK_API_KEY`), or a non-host provider {@link Model}.
 * Scripted models are rejected.
 */
export type CassetteUpstream =
  | HostModel
  | HostStep
  | 'deepseek'
  | `deepseek-${string}`
  | Model

export interface CassetteModelOptions {
  /** Defaults to `'replay'`. `auto` replays an existing cassette, otherwise records. */
  mode?: CassetteMode
  /** Host model/step or provider model used while recording. Never called during replay. */
  upstream?: CassetteUpstream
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

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const DEFAULT_PROVIDER_MAX_TOKENS = 4096
const providerModelDetail = 'Cassette upstream must be a host model, step function, DeepSeek shorthand or provider model'
const providerUnavailable = (): never => {
  throw new AppError('MODEL_UNAVAILABLE', 'Upstream model request failed')
}
const providerInvalid = (): never => {
  throw new AppError('INVALID_OUTPUT')
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** Convert one compiled parameter-description node into provider JSON Schema. */
function compiledSchemaNode(node: unknown): Record<string, unknown> {
  if (!isPlainObject(node)) return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === 'required' && value === true) continue
    if (key === 'properties' && isPlainObject(value)) {
      const properties: Record<string, unknown> = {}
      const required: string[] = []
      for (const [name, child] of Object.entries(value)) {
        properties[name] = compiledSchemaNode(child)
        if (isPlainObject(child) && child.required === true) required.push(name)
      }
      out.properties = properties
      if (required.length) out.required = required
      continue
    }
    if (key === 'items' && isPlainObject(value)) {
      out.items = compiledSchemaNode(value)
      continue
    }
    out[key] = value
  }
  return out
}

/**
 * HostStepRequest carries the host runner's compiled parameter-description map
 * (`{ property: { type, required? } }`), not a top-level JSON Schema. Providers
 * expect an object schema, so wrap it once and lift `required` flags.
 */
function providerToolSchema(parameters: Record<string, unknown>): Record<string, unknown> {
  if (typeof parameters.type === 'string' && isPlainObject(parameters.properties)) return parameters
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [name, node] of Object.entries(parameters)) {
    properties[name] = compiledSchemaNode(node)
    if (isPlainObject(node) && node.required === true) required.push(name)
  }
  return {
    type: 'object',
    properties,
    ...(required.length && { required }),
    additionalProperties: false,
  }
}

function withUsage(
  base: { text: string } | { tool: string; args: Record<string, unknown> },
  usage: ModelUsage | undefined,
): HostStepResult {
  return usage ? { ...base, usage } : base
}

/** Zero or unknown counts are not reported; stored steps then omit `usage`. */
function countUsage(inputTokens: number, outputTokens: number, cacheReadTokens: number | null): ModelUsage | undefined {
  if (inputTokens === 0 || outputTokens === 0) return undefined
  const totalTokens = inputTokens + outputTokens
  if (!Number.isSafeInteger(totalTokens)) return undefined
  return { inputTokens, outputTokens, totalTokens, cacheReadTokens }
}

interface ProviderConfig {
  kind: 'anthropic' | 'openai'
  url: string
  name: string
  apiKey?: string
  maxTokens: number
}

const deepseekModelKeys = new Set(['apiKey', 'name', 'protocol'])
const openaiModelKeys = new Set(['protocol', 'baseURL', 'name', 'apiKey', 'contextWindow', 'maxTokens'])

/** Resolve one provider model config; never include keys, URLs or env values in errors. */
function providerFromModel(value: unknown): ProviderConfig {
  if (!isPlainObject(value)) return invalidInput(providerModelDetail)
  if (Object.hasOwn(value, 'script')) return invalidInput('Cassette upstream cannot be a scripted model')
  const keys = Reflect.ownKeys(value)
  if (keys.some(key => typeof key !== 'string')) return invalidInput('Invalid provider model configuration')
  const protocol = value.protocol
  if (protocol === 'openai') {
    if (keys.some(key => !openaiModelKeys.has(key as string)))
      return invalidInput('Invalid provider model configuration')
    if (
      typeof value.baseURL !== 'string' ||
      typeof value.name !== 'string' ||
      (value.apiKey !== undefined && typeof value.apiKey !== 'string') ||
      (value.contextWindow !== undefined && typeof value.contextWindow !== 'number') ||
      (value.maxTokens !== undefined && typeof value.maxTokens !== 'number')
    )
      return invalidInput('Invalid provider model configuration')
    const target = modelTarget(value as unknown as Extract<Model, { protocol: 'openai' }>)
    if (!target || !target.openAI) return invalidInput('Invalid provider model configuration')
    const apiKey = value.apiKey !== undefined && value.apiKey.trim() ? value.apiKey : undefined
    return {
      kind: 'openai',
      url: target.url,
      name: target.name,
      ...(apiKey !== undefined && { apiKey }),
      maxTokens: target.maxTokens,
    }
  }
  if (protocol !== undefined && protocol !== 'deepseek')
    return invalidInput('Invalid provider model configuration')
  if (keys.some(key => !deepseekModelKeys.has(key as string)))
    return invalidInput('Invalid provider model configuration')
  if (
    typeof value.apiKey !== 'string' ||
    (value.name !== undefined && (typeof value.name !== 'string' || !value.name.trim()))
  )
    return invalidInput('Invalid provider model configuration')
  const target = modelTarget(value as unknown as { apiKey: string; name?: string; protocol?: 'deepseek' })
  if (!target || target.openAI) return invalidInput('Invalid provider model configuration')
  return {
    kind: 'anthropic',
    url: target.url,
    name: target.name,
    apiKey: value.apiKey,
    maxTokens: DEFAULT_PROVIDER_MAX_TOKENS,
  }
}

function providerFor(value: unknown): ProviderConfig {
  if (typeof value === 'string') return providerFromModel(parseModelShorthand(value))
  return providerFromModel(value)
}

function requireProviderKey(provider: ProviderConfig) {
  if (provider.kind === 'anthropic' && !provider.apiKey?.trim()) throw new AppError('NOT_CONFIGURED')
}

function anthropicUsage(raw: unknown): ModelUsage | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) return providerInvalid()
  const input = tokenCount(raw.input_tokens)
  const output = tokenCount(raw.output_tokens)
  if (input === undefined || output === undefined) return providerInvalid()
  const readRaw = raw.cache_read_input_tokens
  const writeRaw = raw.cache_creation_input_tokens
  if (readRaw !== undefined && tokenCount(readRaw) === undefined) return providerInvalid()
  if (writeRaw !== undefined && tokenCount(writeRaw) === undefined) return providerInvalid()
  // Anthropic reports uncached input separately; inputTokens always includes cache reads and writes.
  const cacheReadTokens = readRaw === undefined ? null : (readRaw as number)
  const inputTokens = input + (cacheReadTokens ?? 0) + (writeRaw === undefined ? 0 : (writeRaw as number))
  if (!Number.isSafeInteger(inputTokens)) return providerInvalid()
  return countUsage(inputTokens, output, cacheReadTokens)
}

function anthropicResult(data: unknown): HostStepResult {
  if (!isPlainObject(data)) return providerInvalid()
  const usage = anthropicUsage(data.usage)
  if (!Array.isArray(data.content)) return providerInvalid()
  const texts: string[] = []
  for (const block of data.content) {
    if (!isPlainObject(block)) return providerInvalid()
    if (block.type === 'text') {
      if (typeof block.text !== 'string') return providerInvalid()
      texts.push(block.text)
      continue
    }
    if (block.type !== 'tool_use') continue
    const { name } = block
    if (typeof name !== 'string' || !name.trim()) return providerInvalid()
    const input = block.input === undefined ? {} : block.input
    if (!isPlainObject(input) || !jsonSafe(input)) return providerInvalid()
    return withUsage({ tool: name, args: JSON.parse(JSON.stringify(input)) as Record<string, unknown> }, usage)
  }
  const text = texts.join('')
  if (!text.trim()) return providerInvalid()
  return withUsage({ text }, usage)
}

function openAiUsage(raw: unknown): ModelUsage | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) return providerInvalid()
  const input = tokenCount(raw.prompt_tokens)
  const output = tokenCount(raw.completion_tokens)
  if (input === undefined || output === undefined) return providerInvalid()
  if (raw.total_tokens !== undefined) {
    const total = tokenCount(raw.total_tokens)
    if (total === undefined || total !== input + output) return providerInvalid()
  }
  let cacheReadTokens: number | null = null
  const details = raw.prompt_tokens_details
  if (details !== undefined && details !== null) {
    if (!isPlainObject(details)) return providerInvalid()
    if (details.cached_tokens !== undefined) {
      const cached = tokenCount(details.cached_tokens)
      if (cached === undefined || cached > input) return providerInvalid()
      cacheReadTokens = cached
    }
  }
  return countUsage(input, output, cacheReadTokens)
}

function openAiResult(data: unknown): HostStepResult {
  if (!isPlainObject(data)) return providerInvalid()
  const usage = openAiUsage(data.usage)
  const choices = data.choices
  if (!Array.isArray(choices) || choices.length === 0) return providerInvalid()
  const choice = choices[0]
  if (!isPlainObject(choice) || !isPlainObject(choice.message)) return providerInvalid()
  const { message } = choice
  if (message.tool_calls !== undefined && message.tool_calls !== null) {
    if (!Array.isArray(message.tool_calls)) return providerInvalid()
    if (message.tool_calls.length) {
      const call = message.tool_calls[0]
      if (!isPlainObject(call) || !isPlainObject(call.function)) return providerInvalid()
      const { name, arguments: rawArgs } = call.function
      if (typeof name !== 'string' || !name.trim()) return providerInvalid()
      let args: unknown
      if (typeof rawArgs === 'string') {
        try {
          args = JSON.parse(rawArgs)
        } catch {
          return providerInvalid()
        }
      } else args = rawArgs
      if (!isPlainObject(args) || !jsonSafe(args)) return providerInvalid()
      return withUsage({ tool: name, args: JSON.parse(JSON.stringify(args)) as Record<string, unknown> }, usage)
    }
  }
  if (typeof message.content === 'string' && message.content.trim())
    return withUsage({ text: message.content }, usage)
  return providerInvalid()
}

async function readBoundedBody(response: Response, signal: AbortSignal): Promise<string> {
  const body = response.body
  if (!body) return providerInvalid()
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (signal.aborted) throw new AppError('ABORTED')
      if (done) break
      if (!value) continue
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {})
        return providerInvalid()
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    if (signal.aborted) throw new AppError('ABORTED')
    return providerUnavailable()
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  } catch {
    return providerInvalid()
  }
}

/**
 * Turn one host-model step into one provider request. Only outputs (text or
 * tool name/args plus usage) are returned; requests and credentials never enter
 * the cassette or error messages.
 */
function providerStep(provider: ProviderConfig): HostStep {
  return async (request: HostStepRequest): Promise<HostStepResult> => {
    const signal = request.signal ?? new AbortController().signal
    if (signal.aborted) throw new AppError('ABORTED')
    if (provider.kind === 'anthropic' && !provider.apiKey?.trim()) throw new AppError('NOT_CONFIGURED')
    const maxTokens = request.maxTokens ?? provider.maxTokens
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    }
    let body: Record<string, unknown>
    if (provider.kind === 'anthropic') {
      headers['x-api-key'] = provider.apiKey!
      headers['anthropic-version'] = '2023-06-01'
      const messages: Record<string, unknown>[] = [{ role: 'user', content: request.input }]
      for (const [index, result] of request.results.entries()) {
        const id = 'toolu_' + index
        messages.push({
          role: 'assistant',
          content: [{ type: 'tool_use', id, name: result.tool, input: result.args }],
        })
        messages.push({
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: id, content: result.result }],
        })
      }
      body = {
        model: provider.name,
        max_tokens: maxTokens,
        messages,
        ...(request.tools.length && {
          tools: request.tools.map(tool => ({
            name: tool.name,
            description: tool.description,
            input_schema: providerToolSchema(tool.parameters),
          })),
        }),
      }
    } else {
      if (provider.apiKey) headers.authorization = 'Bearer ' + provider.apiKey
      const messages: Record<string, unknown>[] = [{ role: 'user', content: request.input }]
      for (const [index, result] of request.results.entries()) {
        const id = 'call_' + index
        messages.push({
          role: 'assistant',
          content: null,
          tool_calls: [{
            id,
            type: 'function',
            function: { name: result.tool, arguments: JSON.stringify(result.args) },
          }],
        })
        messages.push({ role: 'tool', tool_call_id: id, content: result.result })
      }
      body = {
        model: provider.name,
        messages,
        ...(request.tools.length && {
          tools: request.tools.map(tool => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: providerToolSchema(tool.parameters),
            },
          })),
        }),
        max_tokens: maxTokens,
      }
    }
    let response: Response
    try {
      response = await fetch(provider.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
        redirect: 'error',
      })
    } catch {
      if (signal?.aborted) throw new AppError('ABORTED')
      return providerUnavailable()
    }
    if (signal?.aborted) {
      await response.body?.cancel().catch(() => {})
      throw new AppError('ABORTED')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return providerUnavailable()
    }
    const text = await readBoundedBody(response, signal)
    if (signal.aborted) throw new AppError('ABORTED')
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      return providerInvalid()
    }
    return provider.kind === 'anthropic' ? anthropicResult(data) : openAiResult(data)
  }
}

function parseOptions(input: unknown): {
  mode: CassetteMode
  upstream?: HostStep
  requireKey?: () => void
} {
  if (input === undefined) return { mode: 'replay' }
  if (!isPlainObject(input)) return invalidInput('Cassette options accept only mode and upstream')
  if (Reflect.ownKeys(input).some(key => key !== 'mode' && key !== 'upstream'))
    return invalidInput('Cassette options accept only mode and upstream')
  const mode = input.mode === undefined ? 'replay' : input.mode
  if (mode !== 'replay' && mode !== 'record' && mode !== 'auto')
    return invalidInput('Cassette mode must be replay, record or auto')
  let upstream: HostStep | undefined
  let requireKey: (() => void) | undefined
  if (input.upstream !== undefined) {
    const value = input.upstream
    if (typeof value === 'function') upstream = value as HostStep
    else if (typeof value === 'string') {
      const provider = providerFor(value)
      upstream = providerStep(provider)
      requireKey = () => requireProviderKey(provider)
    } else {
      const host = parseHostModel(value)
      if (host) upstream = host.step
      else {
        const provider = providerFor(value)
        upstream = providerStep(provider)
        requireKey = () => requireProviderKey(provider)
      }
    }
  }
  return upstream ? { mode, upstream, ...(requireKey && { requireKey }) } : { mode }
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
 *
 * A real provider may be recorded through `upstream`: `'deepseek'` /
 * `'deepseek-<name>'` (reads `DEEPSEEK_API_KEY`; the key is never stored) or a
 * non-host provider `Model` (DeepSeek config or an OpenAI-compatible endpoint).
 * Provider calls go through the host runner, so DSH plugins are unavailable
 * while recording; replay stays offline and keyless.
 */
export function cassetteModel(file: string | URL, input?: CassetteModelOptions): HostModel {
  const path = cassettePath(file)
  const { mode, upstream, requireKey } = parseOptions(input)
  let steps: StoredStep[] = []
  let recording = false
  let cursor = 0

  if (mode === 'record') {
    if (!upstream) return invalidInput('Cassette mode "record" requires an upstream host model or step function')
    requireKey?.()
    recording = true
  } else if (mode === 'replay') {
    steps = load(path)
  } else if (inspect(path) === 'file') {
    steps = load(path)
  } else if (upstream) {
    requireKey?.()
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

/** Record a cassette from a host model/step or provider model, replacing any existing file. */
export function recordModel(file: string | URL, upstream: CassetteUpstream): HostModel {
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
