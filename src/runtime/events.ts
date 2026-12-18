import { AppError } from '../contracts/errors.js'
import type { RuntimeEvent } from '../contracts/client-events.js'

export type { RuntimeEvent } from '../contracts/client-events.js'

export type RuntimeEventSink = (event: RuntimeEvent) => void | Promise<void>

/** Wait for the consumer without leaving a blocked bridge alive after cancellation. */
export function eventWriter(sink: RuntimeEventSink, signal: AbortSignal) {
  return async (event: RuntimeEvent) => {
    signal.throwIfAborted()
    let stop!: () => void
    const cancelled = new Promise<never>((_, reject) => {
      stop = () => reject(new AppError('ABORTED'))
      signal.addEventListener('abort', stop, { once: true })
    })
    try {
      const write = Promise.resolve().then(() => {
        signal.throwIfAborted()
        return sink(event)
      })
      await Promise.race([write, cancelled])
    } catch {
      throw new AppError(signal.aborted ? 'ABORTED' : 'RUNTIME_FAILED')
    } finally {
      signal.removeEventListener('abort', stop)
    }
    signal.throwIfAborted()
  }
}

// DSH records assistant/message after settlement. Observe the provider SSE in
// the existing loopback bridge to deliver deltas while the call is in flight.
// Do not serialize provider frames, reasoning, tool payloads or failure details.
export function publicTextStream(openAI: boolean, deliver: (text: string) => Promise<void>) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const maxFrame = 4 * 1024 * 1024
  const textBlocks = new Set<number>()
  let line = ''
  let data = ''
  let afterCR = false
  let ended = false

  async function dispatch(raw: string) {
    if (ended || !raw) return
    if (raw === '[DONE]') {
      ended = true
      return
    }
    const frame = JSON.parse(raw)
    let text: unknown
    if (openAI) {
      const choices = frame?.choices
      if (!Array.isArray(choices) || !choices.length) return
      const [first] = choices
      if (!first || (first.index !== 0 && !(first.index === undefined && choices.length === 1))) return
      if (first.delta?.role !== undefined && first.delta.role !== 'assistant') return
      text = first.delta?.content
      if (first.finish_reason != null) ended = true
    } else {
      if (frame?.type === 'message_stop') ended = true
      const index = frame?.index
      if (!Number.isSafeInteger(index) || index < 0) return
      if (frame.type === 'content_block_start' && frame.content_block?.type === 'text') {
        textBlocks.add(index)
        text = frame.content_block.text
      } else if (frame.type === 'content_block_stop') {
        textBlocks.delete(index)
      } else if (
        frame.type === 'content_block_delta' && textBlocks.has(index) && frame.delta?.type === 'text_delta'
      ) {
        text = frame.delta.text
      }
    }
    if (typeof text === 'string' && text) await deliver(text)
  }

  // Accept LF, CR and CRLF, including a paired delimiter or UTF-8 character
  // split between transport reads. Only a blank line commits an SSE event.
  async function observe(chunk: Uint8Array) {
    try {
      const input = decoder.decode(chunk, { stream: true })
      let start = 0
      for (let i = 0; i < input.length; i++) {
        const ch = input[i]
        const skip = afterCR && ch === '\n'
        afterCR = ch === '\r'
        if (!afterCR && ch !== '\n') continue
        line += input.slice(start, i)
        start = i + 1
        if (skip) continue
        if (line.length + data.length > maxFrame) throw new AppError('INVALID_OUTPUT')
        if (!line) {
          await dispatch(data.slice(0, -1))
          data = ''
        } else if (line === 'data' || line.startsWith('data:')) {
          data += line.slice(5).replace(/^ /, '') + '\n'
        }
        line = ''
      }
      line += input.slice(start)
      if (line.length + data.length > maxFrame) throw new AppError('INVALID_OUTPUT')
    } catch (error) {
      throw error instanceof AppError ? error : new AppError('INVALID_OUTPUT')
    }
  }

  return async function* forward(source: AsyncIterable<Uint8Array>) {
    for await (const chunk of source) {
      await observe(chunk)
      yield chunk
    }
  }
}
