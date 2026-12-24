import { randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { AppError } from '../contracts/errors.js'
import type { HostModel, HostStepResult, ModelUsage } from '../contracts/model.js'
import type { Principal } from '../contracts/principal.js'

/** OpenAI-style message accepted by the minimal Chat Completions subset. */
export interface OpenAICompatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  name?: string
  tool_call_id?: string
  tool_calls?: { id?: string; type: 'function'; function: { name: string; arguments: string } }[]
}

export interface OpenAICompatToolDefinition {
  name: string
  description?: string
  parameters?: Record<string, unknown>
}

export interface OpenAICompatToolCall {
  id: string
  name: string
  arguments: string
}

export interface OpenAICompatToolContext {
  principal: Principal
  signal: AbortSignal
  model: string
  requestId: string
}

export type OpenAICompatToolHandler = (
  args: Record<string, unknown>,
  context: OpenAICompatToolContext,
) => unknown | Promise<unknown>

export interface OpenAICompatRunInput {
  model: string
  messages: readonly OpenAICompatMessage[]
  tools: readonly OpenAICompatToolDefinition[]
  principal: Principal
  signal: AbortSignal
  requestId: string
  maxTokens?: number
}

export interface OpenAICompatRunOutput {
  text?: string
  toolCalls?: readonly { name: string; args: Record<string, unknown> }[]
  usage?: ModelUsage | null
}

export interface OpenAICompatAgent {
  run(input: string, options?: { who?: Principal; signal?: AbortSignal }): Promise<{ text: string; usage?: ModelUsage | null }>
}

export type OpenAICompatAuth = Principal

export interface OpenAICompatibleOptions {
  /** Host model used by the built-in tool loop (for example `scripted(...)`). */
  model?: HostModel
  /** Custom run callback; takes precedence over `model`/`agent`. */
  run?: (input: OpenAICompatRunInput) => OpenAICompatRunOutput | Promise<OpenAICompatRunOutput>
  /** Agent text path (no tool loop; tools are rejected). */
  agent?: OpenAICompatAgent
  /** Server-side tool handlers; a model tool call with a handler executes and loops, otherwise tool_calls are returned to the client. */
  tools?: Record<string, OpenAICompatToolHandler>
  /** Default model name; default `dsh-app`. */
  name?: string
  /** Allowed model names; defaults to `[name]`. */
  models?: readonly string[]
  /** Default tenant for apiKey auth (default `default`); when set, authenticated tenants must match. */
  tenant?: string
  /** Static Bearer token; requires `Authorization: Bearer <apiKey>`. */
  apiKey?: string
  /** Host authentication hook; return a principal, or null/undefined/false to reject. Required if apiKey is omitted. */
  authenticate?: (request: IncomingMessage) => OpenAICompatAuth | null | undefined | false | Promise<OpenAICompatAuth | null | undefined | false>
  maxBodyBytes?: number
  maxMessages?: number
  maxToolRounds?: number
  keepaliveMs?: number
  now?: () => number
}

export interface OpenAICompatibleHandler {
  (request: IncomingMessage, response: ServerResponse): void
  /** Abort active runs (for example when the host HTTP server closes). Does not close the host server. */
  close(): void
}

const MAX_TOOL_RESULT = 64 * 1024
const MODEL_NAME = /^[^\u0000-\u001f\u007f]{1,128}$/
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/
const ROUTES = new Set(['/v1/chat/completions', '/v1/responses'])

class HttpFailure extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    readonly code: string,
    message: string,
    readonly param?: string,
  ) {
    super(message)
  }
}

function invalid(message: string, param?: string): never {
  throw new HttpFailure(400, 'invalid_request_error', 'invalid_request', message, param)
}

function bounded(value: unknown, max: number, detail: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function onlyFields(value: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid('Unknown field: ' + key.slice(0, 64))
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  if (response.writableEnded || response.destroyed) return
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  })
  response.end(text)
}

function sendFailure(response: ServerResponse, failure: HttpFailure): void {
  sendJson(response, failure.status, {
    error: {
      message: failure.message,
      type: failure.type,
      code: failure.code,
      ...(failure.param !== undefined && { param: failure.param }),
    },
  })
}

function failureFrom(error: unknown): HttpFailure {
  if (error instanceof HttpFailure) return error
  if (error instanceof AppError && error.code === 'ABORTED')
    return new HttpFailure(499, 'server_error', 'request_aborted', 'Request was aborted')
  return new HttpFailure(500, 'server_error', 'internal_error', 'Internal server error')
}

async function readBody(request: IncomingMessage, maxBodyBytes: number): Promise<unknown> {
  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBodyBytes)
    throw new HttpFailure(413, 'invalid_request_error', 'body_too_large', 'Request body exceeds the size limit')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buffer.length
    if (size > maxBodyBytes)
      throw new HttpFailure(413, 'invalid_request_error', 'body_too_large', 'Request body exceeds the size limit')
    chunks.push(buffer)
  }
  if (size === 0) throw new HttpFailure(400, 'invalid_request_error', 'invalid_json', 'Request body must be JSON')
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpFailure(400, 'invalid_request_error', 'invalid_json', 'Request body must be valid JSON')
  }
  if (!isObject(parsed)) invalid('Request body must be a JSON object')
  return parsed
}

function parseContent(value: unknown, role: string): string | null {
  if (value === null && role === 'assistant') return null
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    if (value.length === 0 || value.length > 64) invalid('Invalid message content')
    const parts: string[] = []
    for (const part of value) {
      if (!isObject(part) || part.type !== 'text' || typeof part.text !== 'string')
        throw new HttpFailure(400, 'invalid_request_error', 'unsupported_content', 'Only text message content is supported')
      parts.push(part.text)
    }
    return parts.join('\n')
  }
  invalid('Invalid message content')
}

function parseMessages(raw: unknown, maxMessages: number, allowType: boolean): OpenAICompatMessage[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > maxMessages)
    invalid('messages must be a non-empty bounded array')
  const messages: OpenAICompatMessage[] = []
  for (const item of raw) {
    if (!isObject(item)) invalid('Invalid message')
    if (allowType && item.type === 'function_call_output') {
      onlyFields(item, ['type', 'call_id', 'output'])
      const callId = bounded(item.call_id, 128, 'Invalid function_call_output')
      if (typeof item.output !== 'string') invalid('Invalid function_call_output')
      messages.push({ role: 'tool', content: item.output, tool_call_id: callId })
      continue
    }
    onlyFields(item, allowType ? ['role', 'content', 'name', 'tool_calls', 'tool_call_id', 'type'] : ['role', 'content', 'name', 'tool_calls', 'tool_call_id'])
    if (allowType && item.type !== undefined && item.type !== 'message') invalid('Only message input items are supported')
    const role = item.role
    if (role !== 'system' && role !== 'developer' && role !== 'user' && role !== 'assistant' && role !== 'tool' && role !== 'function')
      invalid('Unsupported message role')
    const normalizedRole = role === 'developer' ? 'system' : role === 'function' ? 'tool' : role
    let content = parseContent(item.content, normalizedRole)
    if (normalizedRole !== 'tool' && content === null && !(normalizedRole === 'assistant' && item.tool_calls !== undefined))
      invalid('Message content is required')
    if (normalizedRole === 'tool' && content === null) content = ''
    const message: OpenAICompatMessage = { role: normalizedRole, content }
    if (item.name !== undefined) message.name = bounded(item.name, 128, 'Invalid message name')
    if (item.tool_call_id !== undefined) message.tool_call_id = bounded(item.tool_call_id, 128, 'Invalid tool_call_id')
    if (item.tool_calls !== undefined) {
      if (normalizedRole !== 'assistant' || !Array.isArray(item.tool_calls) || item.tool_calls.length > 16)
        invalid('Invalid tool_calls')
      message.tool_calls = item.tool_calls.map((call) => {
        if (!isObject(call) || call.type !== 'function' || !isObject(call.function)) invalid('Invalid tool_calls')
        onlyFields(call, ['id', 'type', 'function'])
        onlyFields(call.function, ['name', 'arguments'])
        const name = bounded(call.function.name, 64, 'Invalid tool_calls')
        if (!TOOL_NAME.test(name)) invalid('Invalid tool_calls')
        const args = call.function.arguments
        if (typeof args !== 'string' || args.length > 64 * 1024) invalid('Invalid tool_calls')
        const id = call.id === undefined ? undefined : bounded(call.id, 128, 'Invalid tool_calls')
        return { ...(id !== undefined && { id }), type: 'function' as const, function: { name, arguments: args } }
      })
    }
    messages.push(message)
  }
  return messages
}

function parseTools(raw: unknown, flat: boolean): OpenAICompatToolDefinition[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 32) invalid('tools must be a bounded array')
  const tools: OpenAICompatToolDefinition[] = []
  const seen = new Set<string>()
  for (const tool of raw) {
    if (!isObject(tool) || tool.type !== 'function') {
      throw new HttpFailure(400, 'invalid_request_error', 'unsupported_tool', 'Only function tools are supported')
    }
    onlyFields(tool, flat ? ['type', 'name', 'description', 'parameters', 'strict'] : ['type', 'function'])
    const fn = flat ? tool : tool.function
    if (!isObject(fn)) invalid('Invalid function tool')
    if (!flat) onlyFields(fn, ['name', 'description', 'parameters', 'strict'])
    const name = bounded(fn.name, 64, 'Invalid function tool name')
    if (!TOOL_NAME.test(name) || seen.has(name)) invalid('Invalid or duplicate function tool name')
    seen.add(name)
    if (fn.description !== undefined && (typeof fn.description !== 'string' || fn.description.length > 1024))
      invalid('Invalid function tool description')
    if (fn.parameters !== undefined && !isObject(fn.parameters)) invalid('Invalid function tool parameters')
    if (fn.strict !== undefined && typeof fn.strict !== 'boolean') invalid('Invalid function tool strict')
    tools.push({
      name,
      ...(fn.description !== undefined && { description: fn.description }),
      ...(fn.parameters !== undefined && { parameters: fn.parameters as Record<string, unknown> }),
    })
  }
  return tools
}

function parseToolChoice(raw: unknown, tools: readonly OpenAICompatToolDefinition[], flat: boolean): string | undefined {
  if (raw === undefined) return undefined
  if (raw === 'auto' || raw === 'none' || raw === 'required') return raw
  if (!isObject(raw) || raw.type !== 'function') invalid('Invalid tool_choice')
  const fn = flat ? raw : raw.function
  if (!isObject(fn)) invalid('Invalid tool_choice')
  const name = bounded(fn.name, 64, 'Invalid tool_choice')
  if (!tools.some((tool) => tool.name === name)) invalid('tool_choice names an unknown tool')
  return name
}

function parseMaxTokens(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > 131_072)
    invalid('Invalid ' + field, field)
  return value as number
}

function parseResponseFormat(raw: unknown): void {
  if (raw === undefined) return
  if (!isObject(raw)) invalid('Invalid response_format')
  if (raw.type === 'json_object') return
  if (raw.type === 'json_schema' && isObject(raw.json_schema)) return
  throw new HttpFailure(400, 'invalid_request_error', 'unsupported_response_format', 'Unsupported response_format')
}

interface ParsedRequest {
  model: string
  messages: OpenAICompatMessage[]
  stream: boolean
  tools: OpenAICompatToolDefinition[]
  toolChoice: string | undefined
  maxTokens: number | undefined
}

function parseChat(body: Record<string, unknown>, models: readonly string[], maxMessages: number): ParsedRequest {
  onlyFields(body, ['model', 'messages', 'stream', 'tools', 'tool_choice', 'temperature', 'max_tokens', 'max_completion_tokens', 'response_format', 'stream_options'])
  const model = bounded(body.model, 128, 'Invalid model')
  if (!models.includes(model)) throw new HttpFailure(404, 'invalid_request_error', 'model_not_found', 'Unknown model')
  const messages = parseMessages(body.messages, maxMessages, false)
  if (body.stream !== undefined && typeof body.stream !== 'boolean') invalid('Invalid stream')
  const tools = parseTools(body.tools, false)
  const toolChoice = parseToolChoice(body.tool_choice, tools, false)
  if (body.temperature !== undefined && (typeof body.temperature !== 'number' || !Number.isFinite(body.temperature) || body.temperature < 0 || body.temperature > 2))
    invalid('Invalid temperature')
  const maxTokens = parseMaxTokens(body.max_completion_tokens, 'max_completion_tokens') ?? parseMaxTokens(body.max_tokens, 'max_tokens')
  parseResponseFormat(body.response_format)
  if (body.stream_options !== undefined) {
    if (!isObject(body.stream_options)) invalid('Invalid stream_options')
    onlyFields(body.stream_options, ['include_usage'])
    if (body.stream_options.include_usage !== undefined && typeof body.stream_options.include_usage !== 'boolean')
      invalid('Invalid stream_options')
  }
  return { model, messages, stream: body.stream === true, tools, toolChoice, maxTokens }
}

function parseResponses(body: Record<string, unknown>, models: readonly string[], maxMessages: number): ParsedRequest {
  onlyFields(body, ['model', 'input', 'messages', 'stream', 'tools', 'tool_choice', 'temperature', 'max_output_tokens', 'instructions', 'response_format'])
  const model = bounded(body.model, 128, 'Invalid model')
  if (!models.includes(model)) throw new HttpFailure(404, 'invalid_request_error', 'model_not_found', 'Unknown model')
  if (body.input !== undefined && body.messages !== undefined) invalid('Provide either input or messages, not both')
  let raw: unknown = body.input ?? body.messages
  if (typeof raw === 'string') {
    if (!raw.trim()) invalid('input must not be empty')
    raw = [{ role: 'user', content: raw }]
  }
  const messages = parseMessages(raw, maxMessages, true)
  if (body.instructions !== undefined) {
    if (typeof body.instructions !== 'string' || body.instructions.length > 32_000) invalid('Invalid instructions')
    messages.unshift({ role: 'system', content: body.instructions })
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') invalid('Invalid stream')
  const tools = parseTools(body.tools, true)
  const toolChoice = parseToolChoice(body.tool_choice, tools, true)
  if (body.temperature !== undefined && (typeof body.temperature !== 'number' || !Number.isFinite(body.temperature) || body.temperature < 0 || body.temperature > 2))
    invalid('Invalid temperature')
  const maxTokens = parseMaxTokens(body.max_output_tokens, 'max_output_tokens')
  parseResponseFormat(body.response_format)
  return { model, messages, stream: body.stream === true, tools, toolChoice, maxTokens }
}

function toolResultText(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, MAX_TOOL_RESULT)
  let text: string | undefined
  try {
    text = JSON.stringify(value)
  } catch {
    text = undefined
  }
  if (typeof text !== 'string') return ''
  return text.slice(0, MAX_TOOL_RESULT)
}

function addUsage(total: { inputTokens: number; outputTokens: number; totalTokens: number }, usage: ModelUsage | null | undefined): void {
  if (!usage || typeof usage !== 'object') return
  for (const field of ['inputTokens', 'outputTokens', 'totalTokens'] as const) {
    const value = usage[field]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) total[field] += value
  }
}

interface RunResultInternal {
  text: string
  toolCalls: { id: string; name: string; arguments: string }[]
  usage: { inputTokens: number; outputTokens: number; totalTokens: number }
}

function normalizeToolCalls(calls: readonly { name: string; args: Record<string, unknown> }[] | undefined): RunResultInternal['toolCalls'] {
  if (!calls || calls.length === 0) return []
  if (calls.length > 16) invalid('Too many tool calls')
  return calls.map((call) => ({
    id: 'call_' + randomUUID(),
    name: call.name,
    arguments: JSON.stringify(call.args ?? {}),
  }))
}

function chatCompletion(id: string, model: string, created: number, text: string, toolCalls: RunResultInternal['toolCalls'], usage: RunResultInternal['usage']) {
  return {
    id,
    object: 'chat.completion',
    created,
    model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: toolCalls.length > 0 ? null : text,
        ...(toolCalls.length > 0 && {
          tool_calls: toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
        }),
      },
      finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
    }],
    usage: { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens, total_tokens: usage.totalTokens },
  }
}

function responseObject(id: string, model: string, created: number, text: string, toolCalls: RunResultInternal['toolCalls'], usage: RunResultInternal['usage'], status: 'in_progress' | 'completed') {
  const output = status === 'in_progress' ? [] : toolCalls.length > 0
    ? toolCalls.map((call) => ({
        id: 'fc_' + call.id, type: 'function_call', status: 'completed', call_id: call.id,
        name: call.name, arguments: call.arguments,
      }))
    : [{
        id: 'msg_' + randomUUID(), type: 'message', status: 'completed', role: 'assistant',
        content: [{ type: 'output_text', text, annotations: [] }],
      }]
  return {
    id, object: 'response', created_at: created, status, model,
    output,
    output_text: status === 'in_progress' ? '' : toolCalls.length > 0 ? '' : text,
    usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, total_tokens: usage.totalTokens },
  }
}

/**
 * Minimal OpenAI-compatible HTTP handler:
 *   POST /v1/chat/completions  (non-stream + SSE stream, function tools/tool messages)
 *   POST /v1/responses         (minimal non-stream + SSE events)
 *
 * Authentication is required: configure `apiKey` (static Bearer) and/or `authenticate`
 * (host hook returning a `{tenant, user}` principal). Missing/invalid credentials get
 * OpenAI-shaped 401 errors; a tenant outside the configured `tenant` gets 403. Request
 * bodies are bounded, JSON-only and strict about unknown fields. The built-in loop calls
 * a `HostModel` (`model`), an `agent` (text only) or a custom `run`; when a tool handler
 * is registered the model can call it server-side and continue, otherwise function
 * `tool_calls` are returned for the client to execute and send back as `role:'tool'`
 * messages. Model/tool state is per request; there is no server-side session store.
 *
 * Limited subset: only text messages, function tools, `temperature`/max-token fields
 * (temperature is validated but not passed to HostModel), `response_format` validation
 * (not enforced), and basic `tool_choice` filtering. No files, vision, image/audio
 * content, hosted tools, assistants, batch, fine-tuning, embeddings, or exact OpenAI
 * error/SDK parity; not tested against the OpenAI SDK or real providers.
 */
export function createOpenAICompatibleHandler(options: OpenAICompatibleOptions): OpenAICompatibleHandler {
  const rawOptions: unknown = options
  if (!isObject(rawOptions)) throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible options')
  for (const key of Object.keys(rawOptions)) {
    if (!['model', 'run', 'agent', 'tools', 'name', 'models', 'tenant', 'apiKey', 'authenticate', 'maxBodyBytes', 'maxMessages', 'maxToolRounds', 'keepaliveMs', 'now'].includes(key))
      throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible options')
  }
  const { model, run, agent, authenticate } = options
  if (model === undefined && run === undefined && agent === undefined)
    throw new AppError('NOT_CONFIGURED', 'OpenAI-compatible handler requires model, run or agent')
  if (model !== undefined && (typeof model !== 'object' || model.protocol !== 'host' || typeof model.step !== 'function'))
    throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible model')
  if (run !== undefined && typeof run !== 'function') throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible run')
  if (agent !== undefined && (typeof agent !== 'object' || typeof agent.run !== 'function'))
    throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible agent')
  const toolHandlers = options.tools ?? {}
  if (!isObject(toolHandlers)) throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible tools')
  for (const [name, handler] of Object.entries(toolHandlers)) {
    if (!TOOL_NAME.test(name) || typeof handler !== 'function') throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible tools')
  }
  const name = options.name ?? 'dsh-app'
  if (typeof name !== 'string' || !MODEL_NAME.test(name)) throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible model name')
  const models = options.models === undefined ? [name] : options.models
  if (!Array.isArray(models) || models.length === 0 || models.length > 64 || models.some((item) => typeof item !== 'string' || !MODEL_NAME.test(item)))
    throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible models')
  const tenant = options.tenant === undefined ? undefined : bounded(options.tenant, 256, 'Invalid OpenAI-compatible tenant')
  const apiKey = options.apiKey === undefined ? undefined : bounded(options.apiKey, 512, 'Invalid OpenAI-compatible apiKey')
  if (apiKey === undefined && authenticate === undefined)
    throw new AppError('NOT_CONFIGURED', 'OpenAI-compatible handler requires apiKey or authenticate')
  if (authenticate !== undefined && typeof authenticate !== 'function')
    throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible authenticate')
  const maxBodyBytes = options.maxBodyBytes ?? 1_000_000
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 256 || maxBodyBytes > 10_000_000)
    throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible body limit')
  const maxMessages = options.maxMessages ?? 100
  if (!Number.isSafeInteger(maxMessages) || maxMessages < 1 || maxMessages > 500)
    throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible message limit')
  const maxToolRounds = options.maxToolRounds ?? 8
  if (!Number.isSafeInteger(maxToolRounds) || maxToolRounds < 1 || maxToolRounds > 32)
    throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible tool round limit')
  const keepaliveMs = options.keepaliveMs ?? 15_000
  if (!Number.isSafeInteger(keepaliveMs) || keepaliveMs < 0 || keepaliveMs > 60_000)
    throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible keepalive')
  const now = options.now ?? Date.now
  if (typeof now !== 'function') throw new AppError('INVALID_INPUT', 'Invalid OpenAI-compatible clock')

  const active = new Set<AbortController>()

  function bearerOf(request: IncomingMessage): string | undefined {
    const header = request.headers.authorization
    if (typeof header !== 'string') return undefined
    const match = /^Bearer\s+(.+)$/i.exec(header.trim())
    return match ? match[1] : undefined
  }
  async function authenticateRequest(request: IncomingMessage): Promise<Principal> {
    if (apiKey !== undefined) {
      const bearer = bearerOf(request)
      const expected = Buffer.from(apiKey)
      const actual = bearer === undefined ? Buffer.alloc(0) : Buffer.from(bearer)
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        throw new HttpFailure(401, 'authentication_error', 'invalid_api_key', 'Missing or invalid Bearer token')
      }
    }
    let principal: Principal
    if (authenticate !== undefined) {
      let result: OpenAICompatAuth | null | undefined | false
      try {
        result = await authenticate(request)
      } catch (error) {
        if (error instanceof AppError && error.code === 'DENIED')
          throw new HttpFailure(403, 'permission_error', 'forbidden', 'Forbidden')
        throw new HttpFailure(401, 'authentication_error', 'unauthorized', 'Unauthorized')
      }
      if (!result || typeof result !== 'object' || typeof result.tenant !== 'string' || typeof result.user !== 'string')
        throw new HttpFailure(401, 'authentication_error', 'unauthorized', 'Unauthorized')
      principal = { tenant: bounded(result.tenant, 256, 'Invalid authenticated tenant'), user: bounded(result.user, 256, 'Invalid authenticated user') }
    } else {
      principal = { tenant: tenant ?? 'default', user: 'api-key' }
    }
    if (tenant !== undefined && principal.tenant !== tenant)
      throw new HttpFailure(403, 'permission_error', 'tenant_mismatch', 'Forbidden')
    return principal
  }

  async function streamRun(
    parsed: ParsedRequest,
    principal: Principal,
    requestId: string,
    signal: AbortSignal,
  ): Promise<RunResultInternal> {
    const input = parsed.messages.filter((message) => message.role !== 'tool')
      .map((message) => `${message.role}: ${message.content ?? ''}`).join('\n')
    const callInfo = new Map<string, { name: string; args: Record<string, unknown> }>()
    for (const message of parsed.messages) {
      for (const call of message.tool_calls ?? []) {
        let args: Record<string, unknown> = {}
        try {
          const parsedArgs: unknown = JSON.parse(call.function.arguments)
          if (isObject(parsedArgs)) args = parsedArgs
        } catch {
          /* Tool arguments are opaque here; invalid JSON becomes an empty object for history only. */
        }
        callInfo.set(call.id ?? call.function.name, { name: call.function.name, args })
      }
    }
    const results: { tool: string; args: Record<string, unknown>; result: string }[] = []
    for (const message of parsed.messages) {
      if (message.role !== 'tool') continue
      const key = message.tool_call_id ?? message.name ?? ''
      const info = callInfo.get(key)
      results.push({ tool: message.name ?? info?.name ?? 'tool', args: info?.args ?? {}, result: message.content ?? '' })
    }
    const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    let toolsForModel = parsed.tools.map((tool) => ({ name: tool.name, description: tool.description ?? '', parameters: tool.parameters ?? { type: 'object' } }))
    if (parsed.toolChoice === 'none') toolsForModel = []
    else if (typeof parsed.toolChoice === 'string' && parsed.toolChoice !== 'auto' && parsed.toolChoice !== 'required')
      toolsForModel = toolsForModel.filter((tool) => tool.name === parsed.toolChoice)

    if (run !== undefined) {
      const output = await run({ model: parsed.model, messages: parsed.messages, tools: parsed.tools, principal, signal, requestId, ...(parsed.maxTokens !== undefined && { maxTokens: parsed.maxTokens }) })
      addUsage(usage, output.usage)
      return { text: typeof output.text === 'string' ? output.text : '', toolCalls: normalizeToolCalls(output.toolCalls), usage }
    }
    if (agent !== undefined) {
      if (parsed.tools.length > 0) throw new HttpFailure(400, 'invalid_request_error', 'unsupported_tool', 'Tools require model or run')
      const output = await agent.run(input, { who: principal, signal })
      addUsage(usage, output.usage)
      return { text: typeof output.text === 'string' ? output.text : '', toolCalls: [], usage }
    }
    for (let round = 0; round <= maxToolRounds; round++) {
      if (signal.aborted) throw new HttpFailure(499, 'server_error', 'request_aborted', 'Request was aborted')
      if (round === maxToolRounds) throw new HttpFailure(500, 'server_error', 'tool_loop_exceeded', 'Tool loop exceeded the maximum number of rounds')
      const step = await model!.step({
        input,
        tools: toolsForModel,
        results,
        signal,
        ...(parsed.maxTokens !== undefined && { maxTokens: parsed.maxTokens }),
      })
      if (!isObject(step)) throw new HttpFailure(500, 'server_error', 'model_error', 'Model returned an invalid result')
      const stepResult = step as unknown as HostStepResult
      addUsage(usage, stepResult.usage)
      if (typeof (stepResult as { text?: unknown }).text === 'string') {
        return { text: (stepResult as { text: string }).text, toolCalls: [], usage }
      }
      if (typeof (stepResult as { tool?: unknown }).tool !== 'string' || !isObject((stepResult as { args?: unknown }).args))
        throw new HttpFailure(500, 'server_error', 'model_error', 'Model returned an invalid result')
      const toolName = (stepResult as { tool: string }).tool
      const args = (stepResult as { args: Record<string, unknown> }).args
      const handler = toolHandlers[toolName]
      if (handler === undefined) {
        return {
          text: '',
          toolCalls: [{ id: 'call_' + randomUUID(), name: toolName, arguments: JSON.stringify(args) }],
          usage,
        }
      }
      let resultText: string
      try {
        resultText = toolResultText(await handler(args, { principal, signal, model: parsed.model, requestId }))
      } catch {
        resultText = 'Tool execution failed'
      }
      results.push({ tool: toolName, args, result: resultText })
    }
    throw new HttpFailure(500, 'server_error', 'tool_loop_exceeded', 'Tool loop exceeded the maximum number of rounds')
  }

  async function writeChunk(response: ServerResponse, text: string, signal: AbortSignal): Promise<void> {
    if (response.writableEnded || response.destroyed || signal.aborted) return
    if (response.write(text)) return
    await new Promise<void>((resolve) => {
      const done = () => {
        response.off('drain', done)
        response.off('close', done)
        resolve()
      }
      response.once('drain', done)
      response.once('close', done)
    })
  }

  function sseHeaders(response: ServerResponse): void {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
  }

  async function handleChat(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>, principal: Principal, controller: AbortController): Promise<void> {
    const parsed = parseChat(body, models, maxMessages)
    const id = 'chatcmpl-' + randomUUID()
    const created = Math.floor(now() / 1000)
    if (!parsed.stream) {
      const result = await streamRun(parsed, principal, id, controller.signal)
      sendJson(response, 200, chatCompletion(id, parsed.model, created, result.text, result.toolCalls, result.usage))
      return
    }
    sseHeaders(response)
    let timer: ReturnType<typeof setInterval> | undefined
    if (keepaliveMs > 0) {
      timer = setInterval(() => {
        if (!response.writableEnded && !response.destroyed) response.write(': keepalive\n\n')
      }, keepaliveMs)
      timer.unref?.()
    }
    const send = async (payload: unknown) => {
      await writeChunk(response, 'data: ' + JSON.stringify(payload) + '\n\n', controller.signal)
    }
    try {
      const result = await streamRun(parsed, principal, id, controller.signal)
      await send({ id, object: 'chat.completion.chunk', created, model: parsed.model, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })
      if (result.toolCalls.length > 0) {
        await send({
          id, object: 'chat.completion.chunk', created, model: parsed.model,
          choices: [{
            index: 0,
            delta: {
              tool_calls: result.toolCalls.map((call, index) => ({
                index, id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments },
              })),
            },
            finish_reason: null,
          }],
        })
      } else {
        await send({ id, object: 'chat.completion.chunk', created, model: parsed.model, choices: [{ index: 0, delta: { content: result.text }, finish_reason: null }] })
      }
      await send({
        id, object: 'chat.completion.chunk', created, model: parsed.model,
        choices: [{ index: 0, delta: {}, finish_reason: result.toolCalls.length > 0 ? 'tool_calls' : 'stop' }],
      })
      await send({
        id, object: 'chat.completion.chunk', created, model: parsed.model, choices: [],
        usage: { prompt_tokens: result.usage.inputTokens, completion_tokens: result.usage.outputTokens, total_tokens: result.usage.totalTokens },
      })
      await writeChunk(response, 'data: [DONE]\n\n', controller.signal)
    } catch (error) {
      const failure = failureFrom(error)
      if (!response.writableEnded && !response.destroyed) {
        await writeChunk(response, 'data: ' + JSON.stringify({ error: { message: failure.message, type: failure.type, code: failure.code } }) + '\n\n', controller.signal)
        await writeChunk(response, 'data: [DONE]\n\n', controller.signal)
      }
    } finally {
      if (timer) clearInterval(timer)
      if (!response.writableEnded) response.end()
    }
  }

  async function handleResponses(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>, principal: Principal, controller: AbortController): Promise<void> {
    const parsed = parseResponses(body, models, maxMessages)
    const id = 'resp_' + randomUUID()
    const created = Math.floor(now() / 1000)
    if (!parsed.stream) {
      const result = await streamRun(parsed, principal, id, controller.signal)
      sendJson(response, 200, responseObject(id, parsed.model, created, result.text, result.toolCalls, result.usage, 'completed'))
      return
    }
    sseHeaders(response)
    let timer: ReturnType<typeof setInterval> | undefined
    if (keepaliveMs > 0) {
      timer = setInterval(() => {
        if (!response.writableEnded && !response.destroyed) response.write(': keepalive\n\n')
      }, keepaliveMs)
      timer.unref?.()
    }
    const send = async (event: string, payload: unknown) => {
      await writeChunk(response, 'event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n', controller.signal)
    }
    try {
      const result = await streamRun(parsed, principal, id, controller.signal)
      await send('response.created', { type: 'response.created', response: responseObject(id, parsed.model, created, '', [], result.usage, 'in_progress') })
      if (result.toolCalls.length > 0) {
        for (const [index, call] of result.toolCalls.entries()) {
          const item = { id: 'fc_' + call.id, type: 'function_call', status: 'completed', call_id: call.id, name: call.name, arguments: call.arguments }
          await send('response.output_item.added', { type: 'response.output_item.added', output_index: index, item })
          await send('response.function_call_arguments.done', { type: 'response.function_call_arguments.done', item_id: item.id, output_index: index, arguments: call.arguments })
        }
      } else {
        const itemId = 'msg_' + randomUUID()
        await send('response.output_text.delta', { type: 'response.output_text.delta', item_id: itemId, output_index: 0, content_index: 0, delta: result.text })
        await send('response.output_text.done', { type: 'response.output_text.done', item_id: itemId, output_index: 0, content_index: 0, text: result.text })
      }
      await send('response.completed', { type: 'response.completed', response: responseObject(id, parsed.model, created, result.text, result.toolCalls, result.usage, 'completed') })
    } catch (error) {
      const failure = failureFrom(error)
      if (!response.writableEnded && !response.destroyed) {
        await send('error', { type: 'error', error: { message: failure.message, type: failure.type, code: failure.code } })
      }
    } finally {
      if (timer) clearInterval(timer)
      if (!response.writableEnded) response.end()
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const controller = new AbortController()
    active.add(controller)
    let closed = false
    const abort = () => {
      if (closed || response.writableEnded) return
      controller.abort()
    }
    response.once('close', abort)
    request.once('aborted', abort)
    try {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname
      if (!ROUTES.has(path)) throw new HttpFailure(404, 'invalid_request_error', 'not_found', 'Not found')
      if (request.method !== 'POST') throw new HttpFailure(405, 'invalid_request_error', 'method_not_allowed', 'Method not allowed')
      const principal = await authenticateRequest(request)
      const body = await readBody(request, maxBodyBytes)
      if (path === '/v1/chat/completions') await handleChat(request, response, body as Record<string, unknown>, principal, controller)
      else await handleResponses(request, response, body as Record<string, unknown>, principal, controller)
    } catch (error) {
      const failure = failureFrom(error)
      if (!response.headersSent) sendFailure(response, failure)
      else if (!response.writableEnded) response.end()
    } finally {
      closed = true
      active.delete(controller)
      response.off('close', abort)
    }
  }

  const handler = ((request: IncomingMessage, response: ServerResponse) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) sendFailure(response, new HttpFailure(500, 'server_error', 'internal_error', 'Internal server error'))
      else if (!response.writableEnded) response.end()
    })
  }) as OpenAICompatibleHandler
  handler.close = () => {
    for (const controller of [...active]) controller.abort()
    active.clear()
  }
  return handler
}
