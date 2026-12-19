import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Context, Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { readResponse } from '../runtime/response-json.js'
import { tool } from '../runtime/tool.js'

type MaybePromise<T> = T | Promise<T>

export interface ConnectorPolicy {
  name: string
  description: string
  tenant: string
  /** Check the current user's grant for this specific resource on every call. */
  authorize: (who: Principal, id: string) => MaybePromise<boolean>
  timeoutMs?: number
}

export interface ReadConnectorOptions extends ConnectorPolicy {
  output: z.ZodObject
  read: (id: string, context: Pick<Context, 'principal' | 'signal' | 'checkAccess'>) => MaybePromise<unknown>
}

export interface HttpConnectorPolicy extends ConnectorPolicy {
  /** Host-supplied, per-call credential. Never a model parameter. */
  token: (who: Principal, signal: AbortSignal) => MaybePromise<string>
}

export const segment = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/
export const idInput = z.string().regex(segment)

export function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Connector configuration')
}

export function fields(output: z.ZodObject) {
  if (!output?.shape || typeof output.safeParse !== 'function') invalid()
  const names = Object.keys(output.shape)
  if (!names.length || names.some((key) => ['__proto__', 'constructor', 'prototype'].includes(key)))
    invalid()
  return names
}

/** A single tenant-bound, read-only lookup. Only the ID is exposed to the agent. */
export function readConnector(options: ReadConnectorOptions): BusinessTool {
  const { name, description, tenant, authorize, read, output, timeoutMs = 5000 } = options
  if (
    typeof name !== 'string' ||
    typeof description !== 'string' ||
    !description.trim() ||
    typeof tenant !== 'string' ||
    !tenant.trim() ||
    typeof authorize !== 'function' ||
    typeof read !== 'function' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 60000
  )
    invalid()
  const names = fields(output)
  const granted = async (who: Principal, id: string) => {
    try {
      return who.tenant === tenant && (await authorize(who, id)) === true
    } catch {
      return false
    }
  }
  const business = tool({
    name,
    description,
    input: z.object({ id: idInput }),
    output,
    authorize: (who, { id }) => granted(who, id),
    async execute({ id }, { principal, signal, checkAccess }) {
      const raw = await read(id, { principal, signal, checkAccess })
      signal.throwIfAborted()
      if (!(await granted(principal, id))) throw new AppError('DENIED')
      await checkAccess?.()
      signal.throwIfAborted()
      if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new AppError('INVALID_OUTPUT')
      // Select named fields even when the caller passes a loose schema.
      return Object.fromEntries(
        names
          .filter((k) => Object.hasOwn(raw, k))
          .map((k) => [k, (raw as Record<string, unknown>)[k]]),
      )
    },
  })
  return {
    ...business,
    async invoke(args, context) {
      if (context.signal.aborted) throw new AppError('ABORTED')
      const deadline = new AbortController()
      const signal = AbortSignal.any([context.signal, deadline.signal])
      const timer = setTimeout(() => deadline.abort(), timeoutMs)
      let abort: (() => void) | undefined
      const stopped = new Promise<never>((_, reject) => {
        abort = () => reject(new AppError('ABORTED'))
        signal.addEventListener('abort', abort, { once: true })
      })
      try {
        return await Promise.race([business.invoke(args, { ...context, signal }), stopped])
      } catch (e) {
        // Omit credentials, provider errors and database details from the model and trace.
        if (signal.aborted) throw new AppError('ABORTED')
        throw new AppError(e instanceof AppError ? e.code : 'TOOL_FAILED')
      } finally {
        clearTimeout(timer)
        if (abort) signal.removeEventListener('abort', abort)
      }
    },
  }
}

export function endpoint(value: string) {
  try {
    if (typeof value !== 'string' || !/^https?:\/\/[^\\\s@?#]+$/.test(value)) invalid()
    const url = new URL(value)
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      invalid()
    return url.href.replace(/\/$/, '')
  } catch {
    invalid()
  }
}

export function getJson(token: HttpConnectorPolicy['token'], scheme: 'Bearer' | 'token') {
  if (typeof token !== 'function') invalid()
  return async (url: string, { principal, signal }: Pick<Context, 'principal' | 'signal'>) => {
    const credential = await token(principal, signal)
    if (
      typeof credential !== 'string' ||
      credential.length > 8192 ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(credential)
    )
      throw new AppError('DENIED')
    signal.throwIfAborted()
    const response = await fetch(url, {
      signal,
      redirect: 'error',
      headers: {
        authorization: scheme + ' ' + credential,
        accept: 'application/json',
        'content-type': 'application/json; charset=utf-8',
      },
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      throw new AppError([401, 403, 404].includes(response.status) ? 'DENIED' : 'TOOL_FAILED')
    }
    return readResponse(response, 256 * 1024)
  }
}
