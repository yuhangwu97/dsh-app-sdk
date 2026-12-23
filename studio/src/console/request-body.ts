import type { IncomingMessage } from 'node:http'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'

/**
 * Read a request body under a byte limit and the caller's request signal.
 *
 * A slow or trickled body is cancelled at the deadline instead of holding the
 * connection open: the listeners are detached and the stream is paused, so the
 * handler can send one fixed error response and close. A clean end or an oversized
 * body never resolves after the first terminal event.
 */
export function readRequestBody(
  req: IncomingMessage, limit: number, signal?: AbortSignal,
): Promise<Buffer> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new AppError('INVALID_INPUT')
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      req.pause()
      reject(new AppError('ABORTED'))
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAborted)
      signal?.removeEventListener('abort', onAbort)
    }
    const done = (error?: unknown, body?: Buffer) => {
      if (settled) return
      settled = true
      cleanup()
      if (error !== undefined) reject(error)
      else resolve(body ?? Buffer.alloc(0))
    }
    const stop = (error: unknown) => {
      req.pause()
      done(error)
    }
    function onData(chunk: Buffer) {
      size += chunk.length
      if (size > limit) {
        stop(new AppError('INVALID_INPUT'))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => done(undefined, Buffer.concat(chunks))
    const onError = () => done(new AppError('INVALID_INPUT'))
    const onAborted = () => done(new AppError('ABORTED'))
    const onAbort = () => stop(new AppError('ABORTED'))
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
