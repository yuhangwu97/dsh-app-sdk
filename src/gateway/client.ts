import type { AppMode, AppResult, AskResult, RunResult } from '../contracts/app.js'
import { DSH_ERROR_CODES } from '../contracts/errors.js'
import { finalEvents, projectCard, type AppEvent, type AppOptions, type AppOutcome, type ProgressEvent } from './app-events.js'
import { ClientError, type Client, type ClientEvent, type ComposedClient } from './chat-client.js'
import { conversationMethods, type ConversationClient } from './conversation-client.js'
import { inboxMethods, type InboxClient } from './inbox-client.js'
import { taskMethods } from './task-client.js'

export type { InboxClient } from './inbox-client.js'
export type { InboxDecision, InboxEvent, InboxFilter, InboxItem, InboxPage, InboxView } from '../contracts/inbox.js'
export type { ConversationClient } from './conversation-client.js'
export type {
  ConversationApproval, ConversationReceipt, ConversationMetering,
  ConversationList, ConversationAnswers, ConversationDecision, ConversationQuestion, ConversationTurn, ConversationSnapshot, QuestionField,
} from './conversation-types.js'
export type { TaskClient, TaskSnapshot, TaskSubmission, TaskWatchOptions, TaskViewOptions, TaskView } from './task-client.js'
export { ClientError, type Client, type ClientEvent, type ComposedClient } from './chat-client.js'
export { createReactChat } from './react.js'
export { createVueChat } from './vue.js'
export type { ChatOptions, ChatProps, ChatMessage, ChatState, Chat } from './chat.js'
export type { ChatCard, AppEvent, AppOutcome, CompletedRun, AppOptions } from './app-events.js'
export type { AppMode, AppResult, AskResult, RunResult } from '../contracts/app.js'

type ClientMode = AppMode | 'app'
export interface ClientConfig<M extends ClientMode = AppMode> {
  mode: M
  baseURL: string
  token: () => string | Promise<string>
  /** Opt into authorized business cards on the composed endpoint. */
  cards?: boolean
}

type RequestOptions = AppOptions
type ServiceMode = 'tasks' | 'conversations' | 'inbox'
const paths = { app: '/v1/app', ask: '/v1/ask', chat: '/v1/chat', run: '/v1/run', lookup: '/v1/run' } as const
const bearerPattern = /^[a-zA-Z0-9._~+/-]+=*$/
const requestIdPattern = /^[a-zA-Z0-9._:/-]{1,128}$/
const toolPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
// Every unified server code is accepted; anything else is projected to INVALID_RESPONSE.
const publicCodes = new Set<string>(DSH_ERROR_CODES)
const maxResponseBytes = 4 * 1024 * 1024
// The default gateway sends heartbeats every 15 seconds and times out after 60 seconds.
const idleTimeoutMs = 90_000

type Failure = (code: string) => ClientError

function endpoint(baseURL: string, mode: ClientMode | ServiceMode) {
  const invalid = () => new ClientError('INVALID_INPUT')
  if (
    typeof baseURL !== 'string' ||
    !baseURL ||
    /[\s\\?#\u0000-\u001f\u007f]/.test(baseURL) ||
    baseURL.startsWith('//')
  ) throw invalid()
  if (/^[a-z][a-z\d+.-]*:/i.test(baseURL) && !/^https?:\/\/[^/]/i.test(baseURL))
    throw invalid()

  let url: URL
  try {
    url = new URL(baseURL, globalThis.location?.href)
  } catch {
    throw invalid()
  }
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password)
    throw invalid()
  const path = mode === 'tasks' || mode === 'conversations' || mode === 'inbox' ? '/v1/' + mode : paths[mode]
  url.pathname = url.pathname.replace(/\/+$/, '') + path
  return url.href
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && /\S/.test(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function requestBody(mode: ClientMode, input: string, options?: RequestOptions) {
  const invalid = () => new ClientError('INVALID_INPUT')
  if (!isText(input) || (options !== undefined && !isObject(options))) throw invalid()
  if (mode === 'app') {
    const { thread, query } = options ?? {}
    if (Object.keys(options ?? {}).some(key => !['signal', 'query', 'thread'].includes(key)) ||
        (query !== undefined && !isText(query)) ||
        (thread !== undefined && (!isText(thread) || thread.length > 256))) throw invalid()
    return { input, thread, query }
  }
  const modeKey = mode === 'chat' ? 'thread' : mode === 'ask' ? 'query' : undefined
  if (options && Object.keys(options).some((key) => key !== 'signal' && key !== modeKey))
    throw invalid()

  if (mode === 'ask') {
    const query = options?.query === undefined ? input : options.query
    if (!isText(query)) throw invalid()
    return { query, question: input }
  }
  if (mode === 'chat') {
    const thread = options?.thread
    if (!isText(thread) || thread.length > 256) throw invalid()
    return { thread, input }
  }
  return { input }
}

function checkAbort(signal?: AbortSignal, fail: Failure = (code) => new ClientError(code)) {
  if (signal?.aborted) throw fail('CLIENT_ABORTED')
}

// A token provider can be asynchronous and need not observe the caller's signal.
async function abortable<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending
  let stop: (() => void) | undefined
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(new ClientError('CLIENT_ABORTED'))
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
  })
  try {
    return await Promise.race([pending, cancelled])
  } finally {
    if (stop) signal.removeEventListener('abort', stop)
  }
}

function parseJSON(raw: string, fail: Failure): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    throw fail('INVALID_RESPONSE')
  }
}

function gatewayError(value: unknown, fail: Failure) {
  const code = isObject(value) && isObject(value.error) ? value.error.code : undefined
  return fail(typeof code === 'string' && publicCodes.has(code) ? code : 'INVALID_RESPONSE')
}

function projectResult(mode: ClientMode, value: unknown, fail: Failure, cardsEnabled = false): AskResult | RunResult | AppOutcome {
  const invalid = () => fail('INVALID_RESPONSE')
  if (!isObject(value) || Object.hasOwn(value, 'error') ||
      Object.hasOwn(value, mode === 'ask' ? 'text' : 'answer')) throw invalid()
  if (mode === 'app') {
    const { status, runId, approval, citations } = value
    if (status === 'pending_approval' && isText(runId) &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(runId) && isObject(approval) &&
        isText(approval.tool) && toolPattern.test(approval.tool) && isText(approval.message) && approval.message.length <= 2048) {
      return { status, runId, approval: { tool: approval.tool, message: approval.message } }
    }
    if (status !== 'completed' || !Array.isArray(citations)) throw invalid()
    const run = projectRun(value, fail)
    const cards = []
    if (cardsEnabled && Array.isArray(value.cards) && value.cards.length <= 8) {
      for (const row of value.cards) {
        const card = isObject(row) && projectCard(row.tool, row.data)
        if (card && run.receipts.includes(card.tool)) cards.push(card)
      }
    }
    return { ...run, status, citations: projectCitations(citations, fail), ...(cards.length ? { cards } : {}) }
  }
  if (mode === 'ask') {
    if (!isText(value.answer) || !Array.isArray(value.citations) || !value.citations.length)
      throw invalid()
    return { text: value.answer, citations: projectCitations(value.citations, fail) }
  }
  return projectRun(value, fail)
}

function projectCitations(rows: unknown[], fail: Failure) {
  return rows.map(row => {
    if (!isObject(row) || !isText(row.id) || !isText(row.revision)) throw fail('INVALID_RESPONSE')
    return { id: row.id, revision: row.revision }
  })
}

function projectRun(value: Record<string, unknown>, fail: Failure): RunResult {
  const invalid = () => fail('INVALID_RESPONSE')
  const { text, receipts, modelCalls, usage } = value
  if (!isText(text) || !Array.isArray(receipts) || !isCount(modelCalls) || modelCalls < 1)
    throw invalid()
  const names = receipts.map((name: unknown) => {
    if (typeof name !== 'string' || !toolPattern.test(name)) throw invalid()
    return name
  })
  if (usage === null) return { text, receipts: names, modelCalls, usage }
  if (!isObject(usage)) throw invalid()
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens } = usage
  if (!isCount(inputTokens) || !isCount(outputTokens) || !isCount(totalTokens) ||
      (cacheReadTokens !== null && !isCount(cacheReadTokens))) throw invalid()
  return {
    text, receipts: names, modelCalls,
    usage: { inputTokens, outputTokens, totalTokens, cacheReadTokens },
  }
}

async function* readBody(
  response: Response,
  fail: Failure,
  signal: AbortSignal | undefined,
  transportCode: string,
) {
  if (!response.body) throw fail('INVALID_RESPONSE')
  const reader = response.body.getReader()
  let closed = false
  let released = false
  function release() {
    if (released) return
    released = true
    if (!closed) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  signal?.addEventListener('abort', release, { once: true })
  let size = 0
  try {
    while (true) {
      checkAbort(signal, fail)
      let timer: ReturnType<typeof setTimeout> | undefined
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(fail('TIMEOUT')), idleTimeoutMs)
        })
        chunk = await Promise.race([reader.read(), deadline])
      } catch (error) {
        checkAbort(signal, fail)
        throw error instanceof ClientError ? error : fail(transportCode)
      } finally {
        clearTimeout(timer)
      }
      checkAbort(signal, fail)
      closed = chunk.done
      size += chunk.value?.byteLength ?? 0
      if (size > maxResponseBytes) throw fail('RESPONSE_TOO_LARGE')
      let decoded: string
      try {
        decoded = decoder.decode(chunk.value, { stream: !closed })
      } catch {
        throw fail('INVALID_RESPONSE')
      }
      if (decoded) yield decoded
      if (closed) return
    }
  } finally {
    signal?.removeEventListener('abort', release)
    release()
  }
}

function contentType(response: Response) {
  return response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase()
}

async function readJSON(response: Response, fail: Failure, signal?: AbortSignal) {
  if (contentType(response) !== 'application/json') {
    void response.body?.cancel().catch(() => {})
    throw fail('INVALID_RESPONSE')
  }
  const chunks: string[] = []
  for await (const chunk of readBody(response, fail, signal, 'NETWORK_ERROR')) chunks.push(chunk)
  checkAbort(signal, fail)
  return parseJSON(chunks.join(''), fail)
}

function progress(value: unknown, fail: Failure): ProgressEvent {
  if (isObject(value)) {
    const { type, text, name } = value
    if (type === 'knowledge.search') return { type }
    if (type === 'text.delta' && typeof text === 'string' && text) return { type, text }
    if ((type === 'tool.start' || type === 'tool.result') && isText(name) && toolPattern.test(name))
      return { type, name }
  }
  throw fail('INVALID_RESPONSE')
}

async function* readEvents(
  mode: ClientMode,
  cardsEnabled: boolean,
  response: Response,
  fail: Failure,
  signal?: AbortSignal,
): AsyncGenerator<ClientEvent<AppMode> | AppEvent, void> {
  if (contentType(response) !== 'text/event-stream') {
    void response.body?.cancel().catch(() => {})
    throw fail('INVALID_RESPONSE')
  }
  if (!response.body) throw fail('INCOMPLETE_STREAM')

  let line = ''
  let skipLF = false
  let event: string | undefined
  let data: string[] = []
  let processing = false
  let result: ReturnType<typeof projectResult> | undefined
  let preview = ''

  for await (const chunk of readBody(response, fail, signal, 'INCOMPLETE_STREAM')) {
    let offset = 0
    if (skipLF && chunk.startsWith('\n')) offset = 1
    skipLF = false

    const breaks = /[\r\n]/g
    breaks.lastIndex = offset
    for (let match = breaks.exec(chunk); match; match = breaks.exec(chunk)) {
      checkAbort(signal, fail)
      const end = match.index
      line += chunk.slice(offset, end)
      offset = end + 1
      if (match[0] === '\r') {
        if (chunk[offset] === '\n') offset++
        else if (offset === chunk.length) skipLF = true
        breaks.lastIndex = offset
      }

      const current = line
      line = ''
      if (current.startsWith(':')) continue
      if (current) {
        if (result !== undefined) throw fail('INVALID_RESPONSE')
        const colon = current.indexOf(':')
        const field = colon < 0 ? current : current.slice(0, colon)
        const value = colon < 0 ? '' : current.slice(colon + 1).replace(/^ /, '')
        if (field === 'event' && event === undefined) event = value
        else if (field === 'data') data.push(value)
        else throw fail('INVALID_RESPONSE')
        continue
      }

      if (event === undefined && !data.length) continue
      if (!event || !data.length) throw fail('INVALID_RESPONSE')
      const name = event
      const payload = parseJSON(data.join('\n'), fail)
      event = undefined
      data = []

      if (name === 'status' && !processing && isObject(payload) && payload.status === 'processing') {
        processing = true
        if (mode === 'app') yield { type: 'run.start' }
        else yield { type: 'status', status: 'processing' }
      } else if (!processing) {
        throw fail('INVALID_RESPONSE')
      } else if (name === 'heartbeat' && isObject(payload) && !Object.keys(payload).length) {
        continue
      } else if (name === 'error') {
        throw gatewayError(payload, fail)
      } else if (name === 'progress' && mode === 'app') {
        const part = progress(payload, fail)
        if (part.type === 'text.delta') preview += part.text
        yield part
      } else if (name === 'response') {
        result = projectResult(mode, payload, fail, cardsEnabled)
      } else {
        throw fail('INVALID_RESPONSE')
      }
    }
    line += chunk.slice(offset)
  }

  checkAbort(signal, fail)
  if (result === undefined) throw fail('INCOMPLETE_STREAM')
  // The gateway closes after the terminal frame. Validate the tail before exposing success.
  if (line || event !== undefined || data.length) throw fail('INVALID_RESPONSE')
  if ('status' in result) {
    if (preview && (result.status !== 'completed' || result.text !== preview)) throw fail('INVALID_RESPONSE')
    yield* finalEvents(result, Boolean(preview))
  } else yield { type: 'result', result }
}

function transport(url: string, token: ClientConfig['token'], cardsEnabled = false) {
  return async (body: unknown, accept: string, signal?: AbortSignal) => {
    if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean' ||
        typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function'))
      throw new ClientError('INVALID_INPUT')
    checkAbort(signal)
    let session: string
    try {
      session = await abortable(Promise.resolve().then(() => {
        checkAbort(signal)
        return token()
      }), signal)
    } catch {
      checkAbort(signal)
      throw new ClientError('TOKEN_ERROR')
    }
    checkAbort(signal)
    if (typeof session !== 'string' || !bearerPattern.test(session))
      throw new ClientError('TOKEN_ERROR')

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), idleTimeoutMs)
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Accept: accept,
          ...(cardsEnabled ? { 'X-DSH-App-Cards': '1' } : {}),
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session}`,
        },
        body: JSON.stringify(body),
        credentials: 'omit',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      })
    } catch {
      checkAbort(signal)
      throw new ClientError(controller.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR')
    } finally {
      clearTimeout(timer)
    }

    const id = response.headers.get('X-Request-Id')
    const requestId = id && requestIdPattern.test(id) ? id : undefined
    const fail = (code: string) => new ClientError(code, response.status, requestId)
    if (signal?.aborted) {
      void response.body?.cancel().catch(() => {})
      throw fail('CLIENT_ABORTED')
    }
    if (!response.ok) throw gatewayError(await readJSON(response, fail, signal), fail)
    return { response, fail, signal }
  }
}

function jsonSender(config: Pick<ClientConfig, 'baseURL' | 'token'>, mode: ServiceMode, cards = false) {
  if (typeof config?.token !== 'function') throw new ClientError('INVALID_INPUT')
  const post = transport(endpoint(config.baseURL, mode), config.token, cards)
  return async (body: Record<string, unknown>, signal?: AbortSignal) => {
    const { response, fail } = await post(body, 'application/json', signal)
    const data = await readJSON(response, fail, signal)
    checkAbort(signal, fail)
    return data
  }
}

export function createTaskClient(config: Pick<ClientConfig, 'baseURL' | 'token'>) {
  return taskMethods(jsonSender(config, 'tasks'))
}

/** Create a browser client for one gateway operation. */
export function createClient(config: ClientConfig<'app'>): ComposedClient & {
  inbox: InboxClient
  conversations: ConversationClient
  tasks: ReturnType<typeof createTaskClient>
}
export function createClient<M extends AppMode>(config: ClientConfig<M>): Client<M>
export function createClient(config: ClientConfig<ClientMode>): {
  inbox?: InboxClient
  conversations?: ConversationClient
  tasks?: ReturnType<typeof createTaskClient>
  run(input: string, options?: RequestOptions): Promise<AppResult<AppMode> | AppOutcome>
  stream(input: string, options?: RequestOptions): AsyncIterableIterator<ClientEvent<AppMode> | AppEvent>
} {
  if (!config || typeof config.mode !== 'string' || !Object.hasOwn(paths, config.mode) || typeof config.token !== 'function')
    throw new ClientError('INVALID_INPUT')
  const { mode, token } = config
  const url = endpoint(config.baseURL, mode)
  const cardsEnabled = mode === 'app' && config.cards === true

  const post = transport(url, token, cardsEnabled)
  function send(input: string, options: RequestOptions | undefined, accept: string) {
    return post(requestBody(mode, input, options), accept, options?.signal)
  }

  return {
    ...(mode === 'app' && {
      tasks: createTaskClient(config),
      inbox: inboxMethods(jsonSender(config, 'inbox')),
      conversations: conversationMethods(jsonSender(config, 'conversations', cardsEnabled), cardsEnabled),
    }),
    async run(input: string, options?: RequestOptions) {
      const { response, fail, signal } = await send(input, options, 'application/json')
      const value = await readJSON(response, fail, signal)
      checkAbort(signal, fail)
      return projectResult(mode, value, fail, cardsEnabled)
    },
    async *stream(input: string, options?: RequestOptions) {
      try {
        const { response, fail, signal } = await send(input, options, 'text/event-stream')
        yield* readEvents(mode, cardsEnabled, response, fail, signal)
      } catch (error) {
        if (mode !== 'app' || !(error instanceof ClientError)) throw error
        yield { type: 'run.error' as const, code: error.code, status: error.status, requestId: error.requestId }
      }
    },
  }
}

export type { InboxProps } from './approval-view.js'
export {
  ApprovalCard,
  Artifact,
  Citations,
  ToolCallCard,
  createReactApproval,
  createReactArtifacts,
  createReactCitations,
  createReactToolCall,
  createReactUi,
  createVueUi,
  renderApprovalCard,
  renderArtifact,
  renderArtifacts,
  renderCitations,
  renderToolCall,
  summarizeToolInput,
  type ApprovalCardProps,
  type ApprovalCardState,
  type ArtifactModel,
  type ArtifactType,
  type CitationInput,
  type ToolCallCardProps,
  type ToolCallStatus,
} from './ui-kit.js'
export {
  createReactStreamingChat,
  createStreamingChat,
  createVueStreamingChat,
  parseUiNdjson,
  parseUiSse,
  type StreamEvent,
  type StreamMessage,
  type StreamToolEvent,
  type StreamingChat,
  type StreamingChatActions,
  type StreamingChatOptions,
  type StreamingChatState,
} from './ui-stream.js'
export {
  createNextProxyHandler,
  createReactServerUi,
  type NextProxyOptions,
} from './next.js'
