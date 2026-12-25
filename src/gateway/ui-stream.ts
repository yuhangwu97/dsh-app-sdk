export interface StreamToolEvent {
  name: string
  phase: 'start' | 'result'
  input?: unknown
  result?: unknown
  error?: string
}

export type StreamEvent =
  | { type: 'text.delta'; text: string; id?: string }
  | { type: 'tool.start'; name: string; id?: string; input?: unknown }
  | { type: 'tool.result'; name: string; id?: string; result?: unknown; error?: string }
  | { type: 'run.finish'; result: { text?: string; citations?: readonly unknown[]; cards?: readonly unknown[] }; id?: string }
  | { type: 'run.error'; code: string; requestId?: string; id?: string }
  | { type: 'approval.required'; result: unknown; id?: string }
  | { type: 'knowledge.search'; id?: string }

export type StreamMessage =
  | { id: number; role: 'user'; text: string }
  | {
      id: number
      role: 'assistant'
      text: string
      status: 'streaming' | 'completed' | 'error' | 'stopped'
      tools: readonly StreamToolEvent[]
      citations?: readonly unknown[]
      approval?: unknown
      error?: string
      code?: string
    }

export interface StreamingChatState {
  readonly messages: readonly StreamMessage[]
  readonly isLoading: boolean
  readonly input: string
  readonly reconnects: number
}

export interface StreamingChatActions {
  /** Start one streaming turn. Returns false while another turn is active or input is empty. */
  send(input?: string): boolean
  stop(): void
  clear(): void
  setInput(value: string): void
}

export interface StreamingChat extends StreamingChatState, StreamingChatActions {}

export interface StreamingChatOptions {
  /**
   * Host transport: yield already-decoded events. The existing `client.stream(input)`
   * yields AppEvent-compatible events (SSE); parse NDJSON/SSE text with the helpers
   * below when using another transport. `lastEventId` is passed on reconnect.
   */
  connect: (input: string, options: { signal: AbortSignal; lastEventId?: string }) => AsyncIterable<StreamEvent>
  /** Opt-in reconnect after a stream ends without a terminal event or throws. Default false. */
  reconnect?: boolean
  maxReconnects?: number
  retryMs?: number
  maxTextChars?: number
  maxToolEvents?: number
}

const MAX_TEXT = 100_000
const MAX_TOOLS = 50

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max)
}

function validateOptions(options: StreamingChatOptions) {
  if (!options || typeof options !== 'object' || typeof options.connect !== 'function')
    throw new TypeError('Invalid streaming chat options')
  const reconnect = options.reconnect === true
  const maxReconnects = options.maxReconnects ?? 2
  if (!Number.isSafeInteger(maxReconnects) || maxReconnects < 0 || maxReconnects > 10)
    throw new TypeError('Invalid streaming chat options')
  const retryMs = options.retryMs ?? 250
  if (!Number.isSafeInteger(retryMs) || retryMs < 0 || retryMs > 60_000)
    throw new TypeError('Invalid streaming chat options')
  const maxTextChars = options.maxTextChars ?? MAX_TEXT
  if (!Number.isSafeInteger(maxTextChars) || maxTextChars < 1 || maxTextChars > 1_000_000)
    throw new TypeError('Invalid streaming chat options')
  const maxToolEvents = options.maxToolEvents ?? MAX_TOOLS
  if (!Number.isSafeInteger(maxToolEvents) || maxToolEvents < 1 || maxToolEvents > 500)
    throw new TypeError('Invalid streaming chat options')
  return { reconnect, maxReconnects, retryMs, maxTextChars, maxToolEvents }
}

function eventId(event: unknown): string | undefined {
  if (!event || typeof event !== 'object') return undefined
  const id = (event as { id?: unknown }).id
  return typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(id) ? id : typeof id === 'number' && Number.isFinite(id) ? String(id) : undefined
}

/** Parse a complete SSE body into typed stream events (supports `id:` and JSON `data:` lines). */
export function parseUiSse(text: string): StreamEvent[] {
  const events: StreamEvent[] = []
  for (const block of String(text).split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue
    let id: string | undefined
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('id:')) {
        const value = line.slice(3).trim()
        if (/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) id = value
      } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (data.length === 0) continue
    const payload = data.join('\n')
    if (payload.trim() === '[DONE]') continue
    try {
      const parsed: unknown = JSON.parse(payload)
      if (parsed && typeof parsed === 'object' && typeof (parsed as { type?: unknown }).type === 'string')
        events.push({ ...(parsed as StreamEvent), ...(id !== undefined ? { id } : {}) })
    } catch {
      /* Ignore malformed event payloads; never render raw stream bytes. */
    }
  }
  return events
}

/** Parse NDJSON lines into typed stream events (each line is a JSON event object). */
export function parseUiNdjson(text: string): StreamEvent[] {
  const events: StreamEvent[] = []
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed && typeof parsed === 'object' && typeof (parsed as { type?: unknown }).type === 'string')
        events.push(parsed as StreamEvent)
    } catch {
      /* Ignore malformed lines. */
    }
  }
  return events
}

/**
 * Framework-agnostic streaming chat controller over an event source. Text deltas are
 * accumulated, tool start/result events are bounded, `run.finish`/`approval.required`/
 * `run.error` are terminal, and `stop()` aborts the active transport. Reconnect is
 * opt-in (`reconnect: true`): after a non-terminal end or transport error the
 * controller calls `connect` again with the last event id (for hosts whose stream can
 * resume without re-submitting a write). Without reconnect, an incomplete stream ends
 * as `INCOMPLETE_STREAM`/`NETWORK_ERROR` and is never silently retried.
 */
export function createStreamingChat(options: StreamingChatOptions) {
  const config = validateOptions(options)
  let state: StreamingChatState = { messages: [], isLoading: false, input: '', reconnects: 0 }
  let active: AbortController | undefined
  let nextId = 0
  const listeners = new Set<() => void>()
  function update(patch: Partial<StreamingChatState>) {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }
  function assistant(): Extract<StreamMessage, { role: 'assistant' }> {
    const last = state.messages.at(-1)
    if (last?.role !== 'assistant') throw new TypeError('No streaming assistant message')
    return last
  }
  function patchAssistant(patch: Partial<Extract<StreamMessage, { role: 'assistant' }>>, loading = state.isLoading) {
    const last = assistant()
    update({ messages: [...state.messages.slice(0, -1), { ...last, ...patch }], isLoading: loading })
  }
  async function run(input: string, request: AbortController) {
    let lastEventId: string | undefined
    let reconnects = 0
    let text = ''
    let tools: StreamToolEvent[] = []
    try {
      for (;;) {
        let terminal = false
        try {
          for await (const event of options.connect(input, { signal: request.signal, ...(lastEventId !== undefined ? { lastEventId } : {}) })) {
            if (active !== request) return
            if (request.signal.aborted) break
            const id = eventId(event)
            if (id !== undefined) lastEventId = id
            if (!event || typeof event !== 'object') continue
            switch (event.type) {
              case 'text.delta':
                if (typeof event.text === 'string') {
                  text = clip(text + event.text, config.maxTextChars)
                  patchAssistant({ text, status: 'streaming' }, true)
                }
                break
              case 'tool.start':
                if (typeof event.name === 'string' && tools.length < config.maxToolEvents) {
                  tools = [...tools, { name: clip(event.name, 128), phase: 'start', ...(event.input !== undefined ? { input: event.input } : {}) }]
                  patchAssistant({ tools }, true)
                }
                break
              case 'tool.result':
                if (typeof event.name === 'string' && tools.length < config.maxToolEvents) {
                  tools = [...tools, {
                    name: clip(event.name, 128), phase: 'result',
                    ...(event.result !== undefined ? { result: event.result } : {}),
                    ...(typeof event.error === 'string' ? { error: clip(event.error, 256) } : {}),
                  }]
                  patchAssistant({ tools }, true)
                }
                break
              case 'run.finish': {
                terminal = true
                const finalText = typeof event.result?.text === 'string' ? clip(event.result.text, config.maxTextChars) : text
                patchAssistant({
                  text: finalText, status: 'completed', tools,
                  ...(Array.isArray(event.result?.citations) ? { citations: event.result.citations.slice(0, 50) } : {}),
                }, false)
                active = undefined
                return
              }
              case 'run.error':
                terminal = true
                patchAssistant({ text, status: 'error', tools, code: typeof event.code === 'string' ? clip(event.code, 64) : 'RUNTIME_FAILED' }, false)
                active = undefined
                return
              case 'approval.required':
                terminal = true
                patchAssistant({ text, status: 'completed', tools, approval: event.result }, false)
                active = undefined
                return
              case 'knowledge.search':
                break
            }
          }
        } catch (error) {
          if (active !== request) return
          if (request.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
            patchAssistant({ text, status: 'stopped', tools }, false)
            active = undefined
            return
          }
          if (!config.reconnect || reconnects >= config.maxReconnects) {
            patchAssistant({ text, status: 'error', tools, code: 'NETWORK_ERROR' }, false)
            active = undefined
            return
          }
        }
        if (active !== request) return
        if (request.signal.aborted) {
          patchAssistant({ text, status: 'stopped', tools }, false)
          active = undefined
          return
        }
        if (terminal) return
        if (!config.reconnect || reconnects >= config.maxReconnects) {
          patchAssistant({ text, status: 'error', tools, code: 'INCOMPLETE_STREAM' }, false)
          active = undefined
          return
        }
        reconnects += 1
        update({ reconnects })
        if (config.retryMs > 0 && !request.signal.aborted)
          await new Promise<void>((resolve) => setTimeout(resolve, config.retryMs))
      }
    } catch {
      if (active !== request) return
      patchAssistant({ text, status: 'error', tools, code: 'NETWORK_ERROR' }, false)
      active = undefined
    }
  }
  function send(value = state.input) {
    const input = value.trim()
    if (active || !input) return false
    const request = active = new AbortController()
    update({
      input: '', isLoading: true, reconnects: 0,
      messages: [
        ...state.messages,
        { role: 'user', id: ++nextId, text: input },
        { role: 'assistant', id: ++nextId, text: '', status: 'streaming', tools: [] },
      ],
    })
    void run(input, request)
    return true
  }
  function stop() {
    if (!active) return
    active.abort()
    active = undefined
    patchAssistant({ status: 'stopped' }, false)
  }
  function clear() {
    active?.abort()
    active = undefined
    update({ messages: [], input: '', isLoading: false, reconnects: 0 })
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
    snapshot: () => state,
    actions: { send, stop, clear, setInput: (input: string) => update({ input }) } satisfies StreamingChatActions,
  }
}

interface ReactStreamRuntime {
  useMemo<T>(create: () => T, deps: readonly unknown[]): T
  useSyncExternalStore<T>(subscribe: (notify: () => void) => () => void, read: () => T, server: () => T): T
}

/** React hook over createStreamingChat (call the factory outside render). */
export function createReactStreamingChat<Node>(React: ReactStreamRuntime) {
  return function useDshStreamingChat(options: StreamingChatOptions): StreamingChat {
    const store = React.useMemo(() => createStreamingChat(options), [
      options.connect, options.reconnect, options.maxReconnects, options.retryMs, options.maxTextChars, options.maxToolEvents,
    ])
    const state = React.useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
    return { ...state, ...store.actions }
  }
}

interface VueStreamRuntime {
  shallowReactive<T extends object>(obj: T): T
  watch(source: () => unknown, callback: () => void, options: { flush: 'sync' | 'post' }): () => void
  onScopeDispose(dispose: () => void): void
}

/** Vue composable over createStreamingChat (call the factory outside setup). */
export function createVueStreamingChat<Node>(Vue: VueStreamRuntime) {
  return function useDshStreamingChat(options: StreamingChatOptions): StreamingChat {
    let store = createStreamingChat(options)
    const chat = Vue.shallowReactive({ ...store.snapshot(), ...store.actions })
    const sync = () => Object.assign(chat, store.snapshot())
    let unsubscribe = store.subscribe(sync)
    Vue.watch(() => [options.connect, options.reconnect, options.maxReconnects, options.retryMs, options.maxTextChars, options.maxToolEvents], () => {
      unsubscribe()
      store = createStreamingChat(options)
      unsubscribe = store.subscribe(sync)
      Object.assign(chat, store.snapshot())
    }, { flush: 'sync' })
    Vue.onScopeDispose(() => unsubscribe())
    return chat
  }
}
