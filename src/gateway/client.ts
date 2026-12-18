import type { AppMode, AppArgs, AppResult, AskResult, RunResult } from '../contracts/app.js'

export type { AppMode, AppResult, AskResult, RunResult } from '../contracts/app.js'

export interface ClientConfig<M extends AppMode = AppMode> {
  mode: M
  baseURL: string
  token: () => string | Promise<string>
}

export class ClientError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly requestId?: string,
  ) {
    super(code)
    this.name = 'ClientError'
  }
}

export type ClientEvent<M extends AppMode> =
  | { type: 'status'; status: 'processing' }
  | { type: 'result'; result: AppResult<M> }

type RequestOptions = { signal?: AbortSignal; thread?: string; query?: string }
export type Client<M extends AppMode> = {
  run(input: string, ...args: AppArgs<M>): Promise<AppResult<M>>
  stream(input: string, ...args: AppArgs<M>): AsyncIterableIterator<ClientEvent<M>>
}

const paths = { ask: '/v1/ask', chat: '/v1/chat', run: '/v1/run', lookup: '/v1/run' } as const
const bearerPattern = /^[a-zA-Z0-9._~+/-]+=*$/
const requestIdPattern = /^[a-zA-Z0-9._:/-]{1,128}$/
const toolPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const publicCodes = new Set([
  'INVALID_INPUT', 'UNAUTHORIZED', 'DENIED', 'NOT_FOUND', 'METHOD_NOT_ALLOWED',
  'BODY_TOO_LARGE', 'UNSUPPORTED_MEDIA_TYPE', 'MEMORY_CONFLICT', 'REVISION_CONFLICT',
  'INSUFFICIENT_EVIDENCE', 'TENANT_BUSY', 'QUOTA_EXCEEDED', 'RUNTIME_FAILED',
  'INVALID_OUTPUT', 'MODEL_UNAVAILABLE', 'MISSING_RECEIPT', 'MODEL_LIMIT',
  'DELEGATION_LIMIT', 'TOOL_FAILED', 'NOT_CONFIGURED', 'ABORTED', 'TIMEOUT',
])
const maxResponseBytes = 4 * 1024 * 1024
// The default gateway sends heartbeats every 15 seconds and times out after 60 seconds.
const idleTimeoutMs = 90_000

type Failure = (code: string) => ClientError

function endpoint(baseURL: string, mode: AppMode) {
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
  url.pathname = url.pathname.replace(/\/+$/, '') + paths[mode]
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

function requestBody(mode: AppMode, input: string, options?: RequestOptions) {
  const invalid = () => new ClientError('INVALID_INPUT')
  if (!isText(input) || (options !== undefined && !isObject(options))) throw invalid()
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

function projectResult<M extends AppMode>(mode: M, value: unknown, fail: Failure): AppResult<M>
function projectResult(mode: AppMode, value: unknown, fail: Failure): AskResult | RunResult {
  const invalid = () => fail('INVALID_RESPONSE')
  if (!isObject(value) || Object.hasOwn(value, 'error') ||
      Object.hasOwn(value, mode === 'ask' ? 'text' : 'answer')) throw invalid()
  if (mode === 'ask') {
    if (!isText(value.answer) || !Array.isArray(value.citations) || !value.citations.length)
      throw invalid()
    const citations = value.citations.map((citation: unknown) => {
      if (!isObject(citation) || !isText(citation.id) || !isText(citation.revision)) throw invalid()
      return { id: citation.id, revision: citation.revision }
    })
    return { text: value.answer, citations }
  }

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

async function* readEvents<M extends AppMode>(
  mode: M,
  response: Response,
  fail: Failure,
  signal?: AbortSignal,
): AsyncGenerator<ClientEvent<M>, void> {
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
  let result: AppResult<M> | undefined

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
        yield { type: 'status', status: 'processing' }
      } else if (!processing) {
        throw fail('INVALID_RESPONSE')
      } else if (name === 'heartbeat' && isObject(payload) && !Object.keys(payload).length) {
        continue
      } else if (name === 'error') {
        throw gatewayError(payload, fail)
      } else if (name === 'response') {
        result = projectResult(mode, payload, fail)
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
  yield { type: 'result', result }
}

/** Create a browser client for one gateway operation. */
export function createClient<M extends AppMode>(config: ClientConfig<M>): Client<M> {
  if (!config || typeof config.mode !== 'string' || !Object.hasOwn(paths, config.mode) || typeof config.token !== 'function')
    throw new ClientError('INVALID_INPUT')
  const { mode, token } = config
  const url = endpoint(config.baseURL, mode)

  async function send(input: string, options: RequestOptions | undefined, accept: string) {
    const body = requestBody(mode, input, options)
    const signal = options?.signal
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

  return {
    async run(input, ...[options]) {
      const { response, fail, signal } = await send(input, options, 'application/json')
      const value = await readJSON(response, fail, signal)
      checkAbort(signal, fail)
      return projectResult(mode, value, fail)
    },
    async *stream(input, ...[options]) {
      const { response, fail, signal } = await send(input, options, 'text/event-stream')
      yield* readEvents(mode, response, fail, signal)
    },
  }
}
