import type { AppMode, AskResult, RunResult } from '../contracts/app.js'
import type { ConversationClient } from './conversation-client.js'
import type { ConversationTurn, ConversationSnapshot, ConversationAnswers } from './conversation-types.js'
import type { AppOutcome, ChatCard } from './app-events.js'
import { ClientError, type Client, type ComposedClient } from './chat-client.js'

export interface ChatOptions {
  client: (ComposedClient & { readonly conversations?: ConversationClient }) | Client<AppMode>
  thread?: string
  query?: string
  /** Read the authenticated server thread on mount. Requires an app client and thread. */
  persist?: boolean
  intervalMs?: number
}

export interface ChatProps extends ChatOptions {
  title?: string
  welcome?: string
  placeholder?: string
  suggestions?: readonly string[]
  nonce?: string
  /** Upload to an authorized host service and return an opaque reference. */
  uploadFile?: (file: File, context: {
    thread: string; turnId: string; questionId: string; field: string; signal: AbortSignal
  }) => Promise<string>
  /** Local functional components keyed by an exact business tool name. */
  components?: Readonly<Record<string, (card: ChatCard) => unknown>>
}

type Attachments = { files: ReadonlyMap<string, File>; uploadFile: NonNullable<ChatProps['uploadFile']> }

type Progress = 'processing' | 'knowledge.search' | 'tool.start' | 'tool.result' | 'text.delta'
type Reply =
  | { status: 'streaming'; text: string; progress: Progress; tool?: string }
  | { status: 'completed'; text: string; cards?: readonly ChatCard[]; citations: AskResult['citations']; result: AskResult | RunResult | Extract<AppOutcome, { status: 'completed' }> }
  | { status: 'pending_approval'; text: string; result: Extract<AppOutcome, { status: 'pending_approval' }> }
  | { status: 'error'; text: ''; code: string; requestId?: string }
  | { status: 'stopped'; text: '' }

export type ChatMessage =
  | { id: number; role: 'user'; text: string }
  | ({ id: number; role: 'assistant' } & Reply)

export interface ChatState {
  /** Persistent conversations expose authorized server turns separately from transient stream messages. */
  readonly turns?: readonly ConversationTurn[]
  readonly conversationError?: string
  readonly uploadError?: boolean
  readonly messages: readonly ChatMessage[]
  readonly isLoading: boolean
  readonly input: string
}

export interface Chat extends ChatState {
  refresh?(): boolean
  answer?(turnId: string, answers: ConversationAnswers, questionId?: string, attachments?: Attachments): boolean
  cancelTurn?(turnId: string): boolean
  setInput(value: string): void
  /** Returns immediately. False means no turn was started. */
  send(input?: string): boolean
  stop(): void
  /** Clear local state only. Server-side memory belongs to the host. */
  clear(): void
}

export function chatController({ client, thread, query, persist, intervalMs = 1000 }: ChatOptions) {
  if (persist) {
    if (!('conversations' in client) || !client.conversations || !thread?.trim() || thread.length > 128 ||
        query !== undefined || !Number.isSafeInteger(intervalMs) || intervalMs < 250 || intervalMs > 60_000)
      throw new ClientError('INVALID_INPUT')
    return persistentChat(client.conversations, thread, intervalMs)
  }
  let state: ChatState = { messages: [], isLoading: false, input: '' }
  let active: AbortController | undefined
  let nextId = 0
  const listeners = new Set<() => void>()

  function update(patch: Partial<ChatState>) {
    state = { ...state, ...patch }
    for (const notify of listeners) notify()
  }

  function reply(value: Reply) {
    const last = state.messages.at(-1)!
    if (value.status !== 'streaming') active = undefined
    update({
      messages: [...state.messages.slice(0, -1), { id: last.id, role: 'assistant', ...value }],
      isLoading: Boolean(active),
    })
  }

  async function consume(input: string, request: AbortController) {
    const options = {
      signal: request.signal,
      ...(thread === undefined ? {} : { thread }),
      ...(query === undefined ? {} : { query }),
    }
    let text = ''
    try {
      for await (const event of client.stream(input, options)) {
        // A cancelled stream can settle after the next turn or after a thread change.
        if (active !== request) return
        switch (event.type) {
          case 'knowledge.search':
            reply({ status: 'streaming', text, progress: event.type })
            break
          case 'tool.start':
          case 'tool.result':
            reply({ status: 'streaming', text, progress: event.type, tool: event.name })
            break
          case 'text.delta':
            text += event.text
            reply({ status: 'streaming', text, progress: event.type })
            break
          case 'result':
          case 'run.finish': {
            const { result } = event
            return reply({
              status: 'completed', text: result.text, result,
              citations: 'citations' in result ? result.citations : [],
              ...('cards' in result && result.cards?.length ? { cards: result.cards } : {}),
            })
          }
          case 'approval.required':
            return reply({ status: 'pending_approval', text: event.result.approval.message, result: event.result })
          case 'run.error':
            return reply({ status: 'error', text: '', code: event.code, requestId: event.requestId })
        }
      }
      if (active === request) reply({ status: 'error', text: '', code: 'INCOMPLETE_STREAM' })
    } catch (error) {
      if (active !== request) return
      const { code, requestId } = error instanceof ClientError ? error : new ClientError('NETWORK_ERROR')
      reply({ status: 'error', text: '', code, requestId })
    }
  }

  function send(value = state.input) {
    const input = value.trim()
    if (active || !input || !listeners.size) return false
    const request = active = new AbortController()
    update({
      input: '', isLoading: true,
      messages: [
        ...state.messages,
        { role: 'user', id: ++nextId, text: input },
        { role: 'assistant', id: ++nextId, status: 'streaming', text: '', progress: 'processing' },
      ],
    })
    if (active === request) void consume(input, request)
    return true
  }

  function stop() {
    if (!active) return
    active.abort()
    reply({ status: 'stopped', text: '' })
  }

  function clear() {
    active?.abort()
    active = undefined
    update({ messages: [], input: '', isLoading: false })
  }

  function subscribe(notify: () => void) {
    listeners.add(notify)
    return () => {
      listeners.delete(notify)
      if (!listeners.size) stop()
    }
  }

  return {
    subscribe,
    snapshot: () => state,
    actions: { send, stop, clear, setInput: (input: string) => update({ input }) },
  }
}

const ongoing = (turn: ConversationTurn) =>
  turn.status === 'running' || turn.status === 'waiting_input' || turn.status === 'pending_approval'

// Reads and writes are serialized within this view. Reconnecting never replays an action.
function persistentChat(api: ConversationClient, thread: string, intervalMs: number) {
  let state: ChatState = { messages: [], turns: [], conversationError: undefined, input: '', isLoading: true }
  const listeners = new Set<() => void>()
  let active: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0

  function update(patch: Partial<ChatState>) {
    state = { ...state, ...patch }
    for (const notify of listeners) notify()
  }

  function disconnect() {
    clearTimeout(timer)
    active?.abort()
    active = undefined
  }

  function schedule(delay: number) {
    if (listeners.size) timer = setTimeout(refresh, delay)
  }

  type Action = (signal: AbortSignal) => Promise<ConversationSnapshot>
  async function sync(write?: Action, clearInput = false) {
    disconnect()
    const request = active = new AbortController()
    if (write) update({ isLoading: true, uploadError: false, ...(clearInput && { input: '' }) })
    try {
      const snapshot = await (write ? write(request.signal) : api.read(thread, { signal: request.signal }))
      if (request !== active) return
      active = undefined
      failures = 0
      const { turns } = snapshot
      if (turns.some(ongoing)) schedule(intervalMs)
      // Preserve partially filled forms and the user's scroll position during unchanged reads.
      if (state.isLoading || state.conversationError || JSON.stringify(turns) !== JSON.stringify(state.turns))
        update({ turns, isLoading: false, conversationError: undefined, uploadError: false })
    } catch (error) {
      if (request !== active) return
      active = undefined
      const code = error instanceof ClientError ? error.code : 'NETWORK_ERROR'
      if (code === 'UPLOAD_FAILED') {
        schedule(intervalMs)
        update({ isLoading: false, uploadError: true })
        return
      }
      const temporary = ['NETWORK_ERROR', 'TIMEOUT', 'TENANT_BUSY'].includes(code)
      if (temporary && failures < 4) schedule(Math.min(60_000, intervalMs * 2 ** failures++))
      else if (write && code === 'REVISION_CONFLICT') schedule(intervalMs)
      // Clear protected projections on failed identity or access checks.
      update({ isLoading: false, conversationError: code, ...(!temporary && { turns: [] }) })
    }
  }

  function refresh() {
    if (!listeners.size || active) return false
    void sync()
    return true
  }
  function write(action: Action, clearInput = false) {
    if (!listeners.size || state.isLoading || state.conversationError) return false
    void sync(action, clearInput)
    return true
  }
  function send(value = state.input) {
    const input = value.trim()
    if (!input || state.turns?.some(ongoing)) return false
    return write(signal => api.send(thread, input, { signal }), true)
  }
  function answer(turnId: string, answers: ConversationAnswers, questionId?: string, attachments?: Attachments) {
    const question = state.turns?.find(t => t.id === turnId)?.question
    if (!question || (questionId !== undefined && questionId !== question.id)) return false
    return write(async signal => {
      const values = { ...answers }
      if (attachments) {
        try {
          for (const field of question.fields) {
            if (field.type !== 'file') continue
            const file = attachments.files.get(field.name)
            if (!file) continue
            signal.throwIfAborted()
            const ref = await attachments.uploadFile(file, { thread, turnId, questionId: question.id, field: field.name, signal })
            if (typeof ref !== 'string' || !ref.trim() || ref.length > 256 || /^data:/i.test(ref.trimStart()))
              throw new ClientError('UPLOAD_FAILED')
            values[field.name] = ref
          }
        } catch {
          // Never surface provider details. No answer has been submitted yet.
          throw new ClientError('UPLOAD_FAILED')
        }
      }
      signal.throwIfAborted()
      return api.answer(thread, turnId, values, { questionId: question.id, signal })
    })
  }
  function cancelTurn(turnId: string) {
    if (!state.turns?.some(t => t.id === turnId && (t.status === 'running' || t.status === 'waiting_input'))) return false
    return write(signal => api.cancel(thread, turnId, { signal }))
  }
  function stop() {
    disconnect()
    update({ isLoading: false, conversationError: 'CLIENT_ABORTED' })
  }
  function clear() {
    disconnect()
    update({ turns: [], input: '', isLoading: false, conversationError: 'CLIENT_ABORTED' })
  }

  return {
    snapshot: () => state,
    actions: { send, stop, clear, refresh, answer, cancelTurn, setInput: (input: string) => update({ input }) },
    subscribe(notify: () => void) {
      listeners.add(notify)
      if (listeners.size === 1) refresh()
      return () => {
        listeners.delete(notify)
        if (!listeners.size) disconnect()
      }
    },
  }
}
