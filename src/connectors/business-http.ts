import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Context } from '../contracts/principal.js'
import { readResponse } from '../runtime/response-json.js'
import { endpoint, invalid, segment, type HttpConnectorPolicy } from './base.js'

export interface BusinessHttpOptions {
  baseURL: string
  /** Obtain a scoped bearer credential for the original applicant on each call. */
  token: HttpConnectorPolicy['token']
  timeoutMs?: number
}

type Fields = Readonly<Record<string, string | number>>
type ReadContext = Pick<Context, 'principal' | 'signal' | 'checkAccess'>
type WriteContext = Required<ReadContext> & { runId: string; idempotencyKey: string }

function writeKey(context: WriteContext) {
  if (typeof context.idempotencyKey !== 'string' || !segment.test(context.idempotencyKey) ||
      typeof context.checkAccess !== 'function') throw new AppError('DENIED')
  return context.idempotencyKey
}

const receipt = z.union([
  z.strictObject({ status: z.literal('completed'), output: z.unknown() }),
  z.strictObject({ status: z.literal('failed') }),
  z.null(),
])

// A host-defined route consists of whole path segments. Never interpret a field as a URL.
function route(path: string, kind: 'read' | 'write' | 'receipt') {
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 2048) invalid()
  const parameters = new Set<string>()
  const parts = path.slice(1).split('/').map(part => {
    if (segment.test(part)) return part
    const key = /^\{([A-Za-z][A-Za-z0-9_]{0,63})\}$/.exec(part)?.[1]
    if (!key || parameters.has(key) || kind === 'write' ||
        (kind === 'receipt' && key !== 'idempotencyKey')) invalid()
    parameters.add(key)
    return { key }
  })
  if (kind === 'receipt' && !parameters.size) invalid()
  return (fields: Fields) => {
    const segments = parts.map(part => {
      if (typeof part === 'string') return part
      if (!Object.hasOwn(fields, part.key)) invalid()
      const value = fields[part.key]
      if ((typeof value !== 'string' && !Number.isFinite(value)) || !segment.test(String(value))) invalid()
      return String(value)
    })
    const query = new URLSearchParams()
    for (const [name, value] of Object.entries(fields))
      if (!parameters.has(name)) query.set(name, String(value))
    return '/' + segments.join('/') + (query.size ? '?' + query : '')
  }
}

/** Adapters for businessTools. Endpoint paths and credentials stay in server code. */
export function businessHttp(options: BusinessHttpOptions) {
  const { baseURL, token, timeoutMs = 5000 } = options ?? invalid()
  const base = endpoint(baseURL)
  if (typeof token !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000)
    invalid()

  async function request(
    path: string, context: ReadContext,
    operation: 'read' | 'receipt' | { key: string; body: string },
  ) {
    const { principal, checkAccess } = context
    if (context.signal.aborted) throw new AppError('ABORTED')
    const deadline = new AbortController()
    const signal = AbortSignal.any([context.signal, deadline.signal])
    const timer = setTimeout(() => deadline.abort(), timeoutMs)
    async function send() {
      await checkAccess?.()
      signal.throwIfAborted()
      const credential = await token(principal, signal)
      if (typeof credential !== 'string' || credential.length > 8192 ||
          !/^[A-Za-z0-9._~+/-]+=*$/.test(credential)) throw new AppError('DENIED')
      const headers = new Headers({ authorization: 'Bearer ' + credential, accept: 'application/json' })
      const write = typeof operation === 'object'
      if (write) {
        headers.set('idempotency-key', operation.key)
        headers.set('content-type', 'application/json')
      }
      await checkAccess?.()
      signal.throwIfAborted()
      const response = await fetch(base + path, {
        method: write ? 'POST' : 'GET', headers, body: write ? operation.body : undefined, signal,
        redirect: 'error', credentials: 'omit', cache: 'no-store',
      })
      // Accepted (202) does not establish a committed write. Never repeat a POST here.
      if (response.status !== 200 && !(write && response.status === 201)) {
        await response.body?.cancel()
        if (operation === 'receipt' && response.status === 404) return null
        throw new AppError([401, 403, 404].includes(response.status) ? 'DENIED' : 'TOOL_FAILED')
      }
      const result = await readResponse(response, 256 * 1024)
      await checkAccess?.()
      signal.throwIfAborted()
      return result
    }
    // Bound host callbacks too, including token providers that ignore cancellation.
    let stop: () => void
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(new AppError('ABORTED'))
      signal.addEventListener('abort', stop, { once: true })
    })
    try {
      return await Promise.race([send(), stopped])
    } catch (error) {
      if (signal.aborted) throw new AppError('ABORTED')
      throw new AppError(error instanceof AppError ? error.code : 'TOOL_FAILED')
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop!)
    }
  }

  return {
    read(path: string) {
      const resolve = route(path, 'read')
      return async (input: Fields, context: ReadContext) => request(resolve(input), context, 'read')
    },
    write(path: string, receiptPath: string) {
      const target = route(path, 'write')({})
      const lookup = route(receiptPath, 'receipt')
      return {
        async execute(input: Fields, context: WriteContext) {
          return request(target, context, { key: writeKey(context), body: JSON.stringify(input) })
        },
        async readReceipt(context: WriteContext) {
          const path = lookup({ idempotencyKey: writeKey(context) })
          const parsed = receipt.safeParse(await request(path, context, 'receipt'))
          if (!parsed.success) throw new AppError('INVALID_OUTPUT')
          return parsed.data
        },
      }
    },
  }
}
