import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'

/** Single-flight polling shared by Studio workers. Construction starts no timer. */
export function studioWorker<T extends unknown[]>(tick: (signal: AbortSignal, ...args: T) => Promise<unknown>) {
  let started = false
  return function start(intervalMs: number, onError?: (error: AppError) => void | Promise<void>, ...args: T) {
    if (started) throw new AppError('REVISION_CONFLICT')
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 500 || intervalMs > 60000) throw new AppError('INVALID_INPUT')
    started = true
    let pending: Promise<unknown> | undefined
    const controller = new AbortController()
    function poll() {
      if (pending || controller.signal.aborted) return
      pending = tick(controller.signal, ...args).catch(async () => {
        if (!controller.signal.aborted) try { await onError?.(new AppError('RUNTIME_FAILED')) } catch {}
      }).finally(() => { pending = undefined })
    }
    const timer = setInterval(poll, intervalMs)
    timer.unref()
    poll()
    let stopped: Promise<void> | undefined
    return () => {
      if (stopped) return stopped
      clearInterval(timer)
      controller.abort()
      stopped = (pending ?? Promise.resolve()).then(() => { started = false })
      return stopped
    }
  }
}
