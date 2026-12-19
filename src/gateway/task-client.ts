import { ClientError } from './chat-client.js'

export interface TaskSnapshot {
  taskId: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'pending_approval'
  attempt?: number
  recovery?: 'review'
  runId?: string
  approvalStatus?: 'running' | 'completed' | 'failed' | 'rejected'
}
export interface TaskWatchOptions {
  /** Keep polling the original task across an approval handoff. Defaults to false. */
  followApproval?: boolean
  signal?: AbortSignal
  /** Interval for successful status reads. Transient failures use bounded backoff. */
  intervalMs?: number
}
export interface TaskSubmission {
  taskId: string
  input: string
  thread?: string
  query?: string
}
type Send = (body: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>
type ReadOptions = Pick<TaskWatchOptions, 'signal'>

function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 256 && /\S/.test(id)
}

function snapshot(id: string, data: unknown): TaskSnapshot {
  const row = data as TaskSnapshot
  if (!row || typeof row !== 'object' || Array.isArray(row) || 'error' in row || row.taskId !== id ||
      !['queued','running','completed','failed','cancelled','pending_approval'].includes(row.status) ||
      (row.attempt !== undefined && (!Number.isSafeInteger(row.attempt) || row.attempt < 0)) ||
      (row.recovery !== undefined && (row.status !== 'running' || row.recovery !== 'review')) ||
      (row.approvalStatus !== undefined && !(
        (row.status === 'pending_approval' && row.approvalStatus === 'running') ||
        (row.status === 'completed' && row.approvalStatus === 'completed') ||
        (row.status === 'failed' && (row.approvalStatus === 'rejected' || row.approvalStatus === 'failed'))
      )) ||
      (row.status === 'pending_approval' ? !validId(row.runId) : row.runId !== undefined))
    throw new ClientError('INVALID_RESPONSE')
  return { taskId: id, status: row.status,
    ...(row.attempt !== undefined && { attempt: row.attempt }),
    ...(row.recovery && { recovery: row.recovery }),
    ...(row.approvalStatus && { approvalStatus: row.approvalStatus }),
    ...(row.runId && { runId: row.runId }) }
}

function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new ClientError('CLIENT_ABORTED')) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })
}

/** @internal Transport is shared with the application client. Only reads can reconnect. */
export function taskMethods(send: Send) {
  function check(taskId: string) {
    if (!validId(taskId)) throw new ClientError('INVALID_INPUT')
  }
  async function read(taskId: string, action: 'status' | 'cancel' | 'result', signal?: AbortSignal) {
    check(taskId)
    const data = await send({ taskId, action }, signal)
    return { state: snapshot(taskId, data), data }
  }
  async function status(taskId: string, options?: ReadOptions) {
    return (await read(taskId, 'status', options?.signal)).state
  }
  async function cancel(taskId: string, options?: ReadOptions) {
    return (await read(taskId, 'cancel', options?.signal)).state
  }
  async function result(taskId: string, options?: ReadOptions) {
    const { data, state } = await read(taskId, 'result', options?.signal)
    const text = (data as { result?: { text?: unknown } }).result?.text
    if (state.status !== 'completed' || typeof text !== 'string' || !text.trim() || text.length > 65_536) throw new ClientError('INVALID_RESPONSE')
    return { text }
  }
  async function* watch(taskId: string, { signal, intervalMs = 1000, followApproval = false }: TaskWatchOptions = {}) {
    if (typeof followApproval !== 'boolean' || !Number.isSafeInteger(intervalMs) || intervalMs < 250 || intervalMs > 60_000)
      throw new ClientError('INVALID_INPUT')
    let last = ''
    let retries = 0
    for (;;) {
      let state: TaskSnapshot
      try {
        state = await status(taskId, { signal })
        retries = 0
      } catch (error) {
        if (!(error instanceof ClientError) || retries >= 4 ||
            !['NETWORK_ERROR', 'TIMEOUT', 'TENANT_BUSY'].includes(error.code)) throw error
        await pause(Math.min(60_000, intervalMs * 2 ** retries++), signal)
        continue
      }
      const key = JSON.stringify(state)
      if (key !== last) yield state
      if (state.status !== 'queued' && state.status !== 'running' &&
          !(followApproval && state.status === 'pending_approval')) return
      last = key
      await pause(intervalMs, signal)
    }
  }
  function open(taskId: string) {
    check(taskId)
    return {
      taskId,
      status: (options?: ReadOptions) => status(taskId, options),
      cancel: (options?: ReadOptions) => cancel(taskId, options),
      result: (options?: ReadOptions) => result(taskId, options),
      watch: (options?: TaskWatchOptions) => watch(taskId, options),
    }
  }
  async function start(request: TaskSubmission, options?: ReadOptions) {
    if (!request || typeof request !== 'object' || typeof request.input !== 'string' || !request.input.trim())
      throw new ClientError('INVALID_INPUT')
    const { taskId, input, thread, query } = request
    check(taskId)
    const data = await send({ action: 'start', taskId, request: { input, thread, query } }, options?.signal)
    return { ...open(taskId), initial: snapshot(taskId, data) }
  }
  return { start, open, status, watch, cancel, result }
}

export type TaskClient = ReturnType<typeof taskMethods>

export interface TaskViewOptions {
  tasks: TaskClient
  taskId: string
  intervalMs?: number
  followApproval?: boolean
  /** Read the host-authorized projection after completion. */
  readResult?: boolean
}

export interface TaskView {
  state?: TaskSnapshot
  text?: string
  error?: string
  cancel(): Promise<TaskSnapshot>
  reconnect(): void
}

/** Shared external store. Unmounting aborts local reads, never the worker. */
export function taskController({ tasks, taskId, intervalMs, readResult, followApproval }: TaskViewOptions) {
  const handle = tasks.open(taskId)
  const listeners = new Set<() => void>()
  let active: AbortController | undefined
  let value: TaskView = { cancel: () => handle.cancel(), reconnect }
  function update(next: Pick<TaskView, 'state' | 'text' | 'error'>) {
    value = { ...value, state: next.state, text: next.text, error: next.error }
    for (const listener of listeners) listener()
  }
  async function consume(signal: AbortSignal) {
    try {
      for await (const state of handle.watch({ signal, intervalMs, followApproval })) {
        if (signal.aborted) return
        update({ state })
        if (readResult && state.status === 'completed') {
          const { text } = await handle.result({ signal })
          if (!signal.aborted) update({ state, text })
        }
      }
    } catch (error) {
      if (!signal.aborted) update({ state: value.state, error: error instanceof ClientError ? error.code : 'INVALID_RESPONSE' })
    }
  }
  function reconnect() {
    active?.abort()
    if (!listeners.size) return
    active = new AbortController()
    update({})
    void consume(active.signal)
  }
  return {
    snapshot: () => value,
    subscribe(notify: () => void) {
      listeners.add(notify)
      if (listeners.size === 1) reconnect()
      return () => {
        listeners.delete(notify)
        if (!listeners.size) active?.abort()
      }
    },
  }
}
