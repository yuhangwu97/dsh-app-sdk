import { AppError } from '../contracts/errors.js'

/** One event in the recoverable SSE log. `id` is monotonic per (tenant, stream). */
export interface ResumableSseEvent {
  id: string
  event?: string
  data: string
  retry?: number
  at: number
}

export interface ResumableSseOptions {
  /** Maximum events retained per (tenant, stream); oldest events are dropped first. Default 500. */
  maxEvents?: number
  /** Event TTL in milliseconds; older events are pruned before replay. Default 5 minutes. */
  ttlMs?: number
  /** Retry interval hint emitted in `retry:` fields and returned to the caller. Default 3000 ms. */
  retryMs?: number
  now?: () => number
}

export interface ResumableSseResume {
  /** Replayed events not seen by the client, in publish order. */
  events: ResumableSseEvent[]
  /** True when Last-Event-ID was unknown/expired and replay restarted from the oldest retained event. */
  reset: boolean
  /** Stop receiving live events. */
  unsubscribe: () => void
}

export interface ResumableSseHub {
  /** Append one event and return it with its monotonic id. Listener errors never affect publish. */
  publish(tenant: string, stream: string, event: { event?: string; data: string; retry?: number }): ResumableSseEvent
  /** Replay retained events after Last-Event-ID; no live subscription. */
  replay(tenant: string, stream: string, lastEventId?: string): { events: ResumableSseEvent[]; reset: boolean }
  /** Replay missed events, then attach the listener for live events. No gap/duplicate for retained ids. */
  resume(
    tenant: string,
    stream: string,
    lastEventId: string | undefined,
    listener: (event: ResumableSseEvent) => void | Promise<void>,
  ): ResumableSseResume
  /** Retained event count for one tenant/stream. */
  size(tenant: string, stream: string): number
  /** Drop all retained events and listeners. */
  close(): void
}

const STREAM = /^[^\u0000-\u001f\u007f]{1,256}$/
const EVENT_NAME = /^[a-zA-Z0-9_.-]{1,64}$/

function text(value: unknown, detail: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || !STREAM.test(value))
    throw new AppError('INVALID_INPUT', detail)
  return value
}

function retry(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 600_000)
    throw new AppError('INVALID_INPUT', 'Invalid SSE retry interval')
  return value as number
}

/**
 * In-memory recoverable SSE log with monotonic event ids, Last-Event-ID replay,
 * bounded buffers and TTL. Streams are keyed by `(tenant, streamId)`; the host must
 * authenticate the request and pass the authenticated tenant, so one tenant can
 * never read or subscribe to another tenant's stream.
 *
 * Replay semantics: a retained Last-Event-ID resumes strictly after that id; a
 * missing id replays the retained buffer; an unknown/expired id replays from the
 * oldest retained event with `reset: true` (no missing events, possible duplicates
 * are signalled by reset). If the buffer is empty, no events are replayed.
 * `resume()` replays synchronously and then attaches the listener, so no event is
 * missed or duplicated while switching from replay to live. The log is process-local
 * and not persisted; for multi-node resumability use a shared store/replica routing.
 */
export function createResumableSse(options: ResumableSseOptions = {}): ResumableSseHub {
  const raw: unknown = options
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('INVALID_INPUT', 'Invalid SSE options')
  for (const key of Object.keys(raw)) {
    if (!['maxEvents', 'ttlMs', 'retryMs', 'now'].includes(key))
      throw new AppError('INVALID_INPUT', 'Invalid SSE options')
  }
  const maxEvents = options.maxEvents ?? 500
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > 10_000)
    throw new AppError('INVALID_INPUT', 'Invalid SSE buffer size')
  const ttlMs = options.ttlMs ?? 5 * 60 * 1000
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 24 * 60 * 60 * 1000)
    throw new AppError('INVALID_INPUT', 'Invalid SSE TTL')
  const retryMs = retry(options.retryMs ?? 3000)
  const now = options.now ?? Date.now
  if (typeof now !== 'function') throw new AppError('INVALID_INPUT', 'Invalid SSE clock')
  const streams = new Map<string, { events: ResumableSseEvent[]; lastId: number; listeners: Set<(event: ResumableSseEvent) => void | Promise<void>> }>()

  function keyOf(tenantInput: unknown, streamInput: unknown): { key: string; tenant: string; stream: string } {
    const tenant = text(tenantInput, 'Invalid SSE tenant')
    const stream = text(streamInput, 'Invalid SSE stream')
    return { key: JSON.stringify([tenant, stream]), tenant, stream }
  }
  function stateOf(key: string) {
    let state = streams.get(key)
    if (!state) {
      state = { events: [], lastId: 0, listeners: new Set() }
      streams.set(key, state)
    }
    return state
  }
  function prune(state: { events: ResumableSseEvent[] }, at: number): void {
    while (state.events.length > 0 && at - state.events[0]!.at > ttlMs) state.events.shift()
  }
  function replayState(state: { events: ResumableSseEvent[] }, lastEventId?: string) {
    const events = state.events
    if (lastEventId === undefined) return { events: [...events], reset: false }
    const id = lastEventId.trim()
    if (!/^[0-9]{1,16}$/.test(id))
      throw new AppError('INVALID_INPUT', 'Invalid Last-Event-ID')
    const index = events.findIndex((event) => event.id === id)
    if (index === -1) return { events: [...events], reset: true }
    return { events: events.slice(index + 1), reset: false }
  }
  function wire(event: ResumableSseEvent): ResumableSseEvent {
    return { ...event }
  }

  return {
    publish(tenantInput, streamInput, input) {
      const { key } = keyOf(tenantInput, streamInput)
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new AppError('INVALID_INPUT', 'Invalid SSE event')
      for (const field of Object.keys(input)) {
        if (!['event', 'data', 'retry'].includes(field)) throw new AppError('INVALID_INPUT', 'Invalid SSE event')
      }
      if (typeof input.data !== 'string') throw new AppError('INVALID_INPUT', 'Invalid SSE event')
      if (input.event !== undefined && (typeof input.event !== 'string' || !EVENT_NAME.test(input.event)))
        throw new AppError('INVALID_INPUT', 'Invalid SSE event')
      const retryValue = input.retry === undefined ? retryMs : retry(input.retry)
      const at = now()
      if (!Number.isFinite(at)) throw new AppError('RUNTIME_FAILED')
      const state = stateOf(key)
      prune(state, at)
      const event: ResumableSseEvent = {
        id: String(++state.lastId),
        ...(input.event !== undefined && { event: input.event }),
        data: input.data,
        retry: retryValue,
        at,
      }
      state.events.push(event)
      while (state.events.length > maxEvents) state.events.shift()
      const copy = wire(event)
      for (const listener of [...state.listeners]) {
        try {
          void Promise.resolve(listener(wire(event))).catch(() => {})
        } catch {
          /* Live listeners are best-effort; a slow/failed listener must not affect publish. */
        }
      }
      return copy
    },
    replay(tenantInput, streamInput, lastEventId) {
      const { key } = keyOf(tenantInput, streamInput)
      const state = streams.get(key)
      if (!state) {
        if (lastEventId !== undefined) {
          if (!/^[0-9]{1,16}$/.test(lastEventId.trim()))
            throw new AppError('INVALID_INPUT', 'Invalid Last-Event-ID')
        }
        return { events: [], reset: false }
      }
      const at = now()
      prune(state, at)
      return replayState(state, lastEventId)
    },
    resume(tenantInput, streamInput, lastEventId, listener) {
      const { key } = keyOf(tenantInput, streamInput)
      if (typeof listener !== 'function') throw new AppError('INVALID_INPUT', 'Invalid SSE listener')
      const state = stateOf(key)
      const at = now()
      prune(state, at)
      const replay = replayState(state, lastEventId)
      state.listeners.add(listener)
      return {
        events: replay.events.map(wire),
        reset: replay.reset,
        unsubscribe() {
          state.listeners.delete(listener)
        },
      }
    },
    size(tenantInput, streamInput) {
      const { key } = keyOf(tenantInput, streamInput)
      const state = streams.get(key)
      if (!state) return 0
      prune(state, now())
      return state.events.length
    },
    close() {
      for (const state of streams.values()) {
        state.events.length = 0
        state.listeners.clear()
      }
      streams.clear()
    },
  }
}

/** Read `Last-Event-ID` from a Node request-like object; missing/invalid returns undefined. */
export function lastEventIdOf(request: { headers?: Record<string, string | string[] | undefined> }): string | undefined {
  const raw = request.headers?.['last-event-id'] ?? request.headers?.['Last-Event-ID']
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return /^[0-9]{1,16}$/.test(trimmed) ? trimmed : undefined
}

/** Format one event as SSE text (`id`, optional `event`, `data`, `retry`). */
export function formatResumableSseEvent(event: ResumableSseEvent): string {
  const lines = [`id: ${event.id}`]
  if (event.event !== undefined) lines.push(`event: ${event.event}`)
  for (const line of event.data.split('\n')) lines.push(`data: ${line}`)
  if (event.retry !== undefined) lines.push(`retry: ${event.retry}`)
  return lines.join('\n') + '\n\n'
}
