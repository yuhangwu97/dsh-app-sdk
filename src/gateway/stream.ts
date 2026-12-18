import { AppError } from '../contracts/errors.js'
import { finalEvents, type AppEvent, type AppOutcome, type ProgressEvent } from './app-events.js'

type Produce = (signal: AbortSignal, emit: (event: ProgressEvent) => Promise<void>) => Promise<AppOutcome>

/** A zero-buffer handoff keeps a slow consumer from accumulating model output. */
export async function* streamRun(produce: Produce, parent?: AbortSignal): AsyncGenerator<AppEvent> {
  const stop = new AbortController()
  const signal = parent ? AbortSignal.any([parent, stop.signal]) : stop.signal
  const pipe = new TransformStream<ProgressEvent, ProgressEvent>()
  const reader = pipe.readable.getReader()
  const writer = pipe.writable.getWriter()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  let streamed = false
  try {
    yield { type: 'run.start' }
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    const outcome = produce(signal, event => writer.write(event)).then(
      result => ({ result }),
      error => ({ error }),
    ).finally(() => writer.close().catch(() => {}))
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (value.type === 'text.delta') streamed = true
      yield value
    }
    const settled = await outcome
    signal.throwIfAborted()
    if ('error' in settled) throw settled.error
    yield* finalEvents(settled.result, streamed)
  } catch (error) {
    const code = signal.aborted ? 'ABORTED' : error instanceof AppError ? error.code : 'RUNTIME_FAILED'
    yield { type: 'run.error', code }
  } finally {
    signal.removeEventListener('abort', cancel)
    stop.abort()
    cancel()
  }
}
