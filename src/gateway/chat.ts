import type { AppMode, AskResult, RunResult } from '../contracts/app.js'
import type { AppOutcome, ChatCard } from './app-events.js'
import { ClientError, type Client, type ComposedClient } from './chat-client.js'

export interface ChatOptions {
  client: ComposedClient | Client<AppMode>
  thread?: string
  query?: string
}

export interface ChatProps extends ChatOptions {
  title?: string
  welcome?: string
  placeholder?: string
  suggestions?: readonly string[]
  nonce?: string
  /** Local functional components keyed by an exact business tool name. */
  components?: Readonly<Record<string, (card: ChatCard) => unknown>>
}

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
  readonly messages: readonly ChatMessage[]
  readonly isLoading: boolean
  readonly input: string
}

export interface Chat extends ChatState {
  setInput(value: string): void
  /** Returns immediately. False means no turn was started. */
  send(input?: string): boolean
  stop(): void
  /** Clear local state only. Server-side memory belongs to the host. */
  clear(): void
}

export function chatController({ client, thread, query }: ChatOptions) {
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
