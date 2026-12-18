import { createClient, type AskResult, type ClientConfig } from './client.js'

// Structural subset of AI SDK ChatTransport. No React or AI SDK runtime in the browser bundle.
interface Submission {
  trigger: 'submit-message' | 'regenerate-message'
  chatId: string
  messages: readonly {
    role: string
    parts: readonly { type: string; text?: unknown }[]
  }[]
  abortSignal?: AbortSignal
}

export type DshUIChunk =
  | { type: 'start' | 'finish' }
  | { type: 'data-status'; data: 'processing'; transient: true }
  | { type: 'data-citations'; data: AskResult['citations'] }
  | { type: 'text-start' | 'text-end'; id: string }
  | { type: 'text-delta'; id: string; delta: string }

export type DshTransportOptions = ClientConfig<'chat' | 'ask'>

/** Adapt a v1 gateway to useChat. Only a verified final answer becomes visible text. */
export function createDshTransport({ mode, baseURL, token }: DshTransportOptions) {
  if (mode !== 'chat' && mode !== 'ask') throw new TypeError('Expected chat or ask mode')
  const chat = mode === 'chat' ? createClient({ mode, baseURL, token }) : undefined
  const ask = mode === 'ask' ? createClient({ mode, baseURL, token }) : undefined
  return {
    // There is no server-side stream replay in v1. Never resubmit a lost turn.
    async reconnectToStream() {
      return null
    },
    async sendMessages({ trigger, messages, chatId, abortSignal }: Submission) {
      const last = messages.at(-1)
      if (trigger !== 'submit-message' || last?.role !== 'user' || !last.parts.length)
        throw new TypeError('Only a new user turn is supported')
      const input = last.parts.map((part) => {
        if (part.type !== 'text' || typeof part.text !== 'string')
          throw new TypeError('Only text is supported')
        return part.text
      }).join('')
      if (!input.trim()) throw new TypeError('Empty user turn')
      const stop = new AbortController()
      const signal = abortSignal ? AbortSignal.any([stop.signal, abortSignal]) : stop.signal
      const events = chat
        ? chat.stream(input, { thread: chatId, signal })
        : ask!.stream(input, { signal })
      return new ReadableStream<DshUIChunk>({
        async start(controller) {
          controller.enqueue({ type: 'start' })
          for await (const event of events) {
            signal.throwIfAborted()
            if (event.type === 'status') {
              controller.enqueue({ type: 'data-status', data: 'processing', transient: true })
              continue
            }
            const { result } = event
            const id = 'answer'
            controller.enqueue({ type: 'text-start', id })
            controller.enqueue({ type: 'text-delta', id, delta: result.text })
            controller.enqueue({ type: 'text-end', id })
            if ('citations' in result)
              controller.enqueue({ type: 'data-citations', data: result.citations })
            controller.enqueue({ type: 'finish' })
            controller.close()
            return
          }
          throw new Error('Missing DSH response')
        },
        cancel() {
          stop.abort()
        },
      })
    },
  }
}
