import type { IncomingMessage, RequestListener } from 'node:http'
import { z } from 'zod'
import { AppError, type Code } from '../contracts/errors.js'
import { syncInput } from '../knowledge/ingestion.js'
import { SyncConflictError, type SyncReport } from '../knowledge/sync.js'
import type { createTenantGateway } from './tenant.js'

type TenantGateway = ReturnType<typeof createTenantGateway<string>>
// A custom gateway may return only the public fields, with no SDK telemetry.
type PublicRun = Omit<Awaited<ReturnType<TenantGateway['run']>>, 'trace'>
type Gateway = Pick<TenantGateway, 'search' | 'ask'> & {
  sync?: TenantGateway['sync']
  run(...args: Parameters<TenantGateway['run']>): Promise<PublicRun>
  chat?(...args: Parameters<TenantGateway['chat']>): Promise<PublicRun>
  team?(...args: Parameters<TenantGateway['team']>): Promise<PublicRun>
}

const duration = z.int().positive().max(2_147_483_647)
const settings = z.strictObject({
  maxBodyBytes: z.int().positive().default(65_536),
  timeoutMs: duration.default(60_000),
  heartbeatMs: duration.default(15_000),
})
export type HttpOptions = z.input<typeof settings>

const text = z.string().regex(/\S/)
const request = z.discriminatedUnion('path', [
  z.object({ path: z.literal('/v1/sync'), body: syncInput }),
  z.object({ path: z.literal('/v1/run'), body: z.strictObject({ input: text }) }),
  z.object({
    path: z.literal('/v1/chat'),
    body: z.strictObject({ thread: text.max(256), input: text }),
  }),
  z.object({ path: z.literal('/v1/team'), body: z.strictObject({ input: text }) }),
  z.object({
    path: z.literal('/v1/search'),
    body: z.strictObject({ query: text, limit: z.int().min(1).max(50).default(5) }),
  }),
  z.object({ path: z.literal('/v1/ask'), body: z.strictObject({ query: text, question: text }) }),
])
const paths = new Set<string>(request.options.map((route) => route.shape.path.value))

// Project only public fields, including nested citations and usage.
const citation = z.object({ id: text, revision: text })
const passage = citation.extend({ text })
const answer = z.object({ answer: text, citations: z.array(citation).min(1) })
const count = z.int().nonnegative()
const syncResult = z.object({
  id: text,
  status: z.enum(['created', 'updated', 'unchanged', 'removed']),
  revision: text.optional(),
})
const syncReport = z.object({
  dryRun: z.boolean(),
  created: count,
  updated: count,
  unchanged: count,
  removed: count,
  results: z.array(syncResult).min(1).max(100),
})
const tools = z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/))
const runResult = z.object({
  text,
  receipts: tools,
  executedTools: tools,
  modelCalls: z.int().positive(),
  usage: z
    .object({
      inputTokens: count,
      outputTokens: count,
      totalTokens: count,
      cacheReadTokens: count.nullable(),
    })
    .nullable(),
})

function output(schema: z.ZodType, value: unknown) {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new AppError('INVALID_OUTPUT')
  return parsed.data
}

function completed(result: { runtimeStatus: string }) {
  if (result?.runtimeStatus !== 'completed') throw new AppError('INVALID_OUTPUT')
  return output(runResult, result)
}

async function dispatch(
  gateway: Gateway,
  session: string,
  input: z.output<typeof request>,
  signal: AbortSignal,
) {
  switch (input.path) {
    case '/v1/sync':
      if (!gateway.sync) throw new AppError('NOT_CONFIGURED')
      try {
        return output(syncReport, await gateway.sync(session, input.body, signal))
      } catch (error) {
        if (!input.body.reportPartial || !(error instanceof SyncConflictError)) throw error
        if (error.completed === undefined) throw new HttpError(409, 'REVISION_CONFLICT')
        const { changes } = input.body
        const prefix = z
          .array(syncResult)
          .max(changes.length - 1)
          .safeParse(error.completed)
        if (!prefix.success || prefix.data.some((row, i) => row.id !== changes[i].id))
          throw new AppError('INVALID_OUTPUT')
        throw new HttpError(409, 'REVISION_CONFLICT', prefix.data)
      }
    case '/v1/run':
      return completed(await gateway.run(session, input.body.input, signal))
    case '/v1/chat':
      if (!gateway.chat) throw new AppError('NOT_CONFIGURED')
      return completed(await gateway.chat(session, input.body.thread, input.body.input, signal))
    case '/v1/team':
      if (!gateway.team) throw new AppError('NOT_CONFIGURED')
      return completed(await gateway.team(session, input.body.input, signal))
    case '/v1/search': {
      const { query, limit } = input.body
      return output(
        z.array(passage).max(limit),
        await gateway.search(session, query, limit, signal),
      )
    }
    case '/v1/ask':
      return output(
        answer,
        await gateway.ask(session, input.body.query, input.body.question, signal),
      )
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly completed?: SyncReport['results'],
  ) {
    super(code)
  }
}

const statusByCode = new Map<Code, number>([
  ['INVALID_INPUT', 400],
  ['DENIED', 403],
  ['MEMORY_CONFLICT', 409],
  ['INSUFFICIENT_EVIDENCE', 422],
  ['TENANT_BUSY', 429],
  ['QUOTA_EXCEEDED', 429],
  ['INVALID_OUTPUT', 502],
  ['MODEL_UNAVAILABLE', 502],
  ['MISSING_RECEIPT', 502],
  ['MODEL_LIMIT', 502],
  ['DELEGATION_LIMIT', 502],
  ['TOOL_FAILED', 502],
  ['NOT_CONFIGURED', 503],
  ['ABORTED', 504],
])

function publicError(error: unknown) {
  if (error instanceof HttpError) return error
  if (error instanceof AppError) {
    const status = statusByCode.get(error.code)
    if (status) return new HttpError(status, error.code)
  }
  return new HttpError(500, 'RUNTIME_FAILED')
}

async function readRequest(req: IncomingMessage, max: number, signal: AbortSignal) {
  if (!paths.has(req.url ?? '')) throw new HttpError(404, 'NOT_FOUND')
  if (req.method !== 'POST') throw new HttpError(405, 'METHOD_NOT_ALLOWED')
  const headers = req.headersDistinct
  const auth = headers.authorization
  const token = auth?.length === 1 && /^Bearer +([a-zA-Z0-9._~+\/-]+=*)$/i.exec(auth[0])?.[1]
  if (!token) throw new HttpError(401, 'UNAUTHORIZED')
  const type = headers['content-type']
  if (
    type?.length !== 1 ||
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type[0]) ||
    (req.headers['content-encoding'] ?? 'identity').toLowerCase() !== 'identity'
  )
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE')
  if (Number(req.headers['content-length']) > max) throw new HttpError(413, 'BODY_TOO_LARGE')

  const chunks: Buffer[] = []
  let size = 0
  // Preserve the socket for the 413 response even with a chunked upload.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    signal.throwIfAborted()
    size += chunk.length
    if (size > max) throw new HttpError(413, 'BODY_TOO_LARGE')
    chunks.push(chunk)
  }
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new AppError('INVALID_INPUT')
  }
  const result = request.safeParse({ path: req.url, body })
  if (!result.success) throw new AppError('INVALID_INPUT')
  return { token, input: result.data }
}

function wantsEvents(accept = '') {
  return accept
    .toLowerCase()
    .split(',')
    .some((item) => {
      const [type, ...params] = item.split(';')
      return (
        type.trim() === 'text/event-stream' &&
        !params.some((p) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(p))
      )
    })
}

function event(name: string, data: unknown) {
  return 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n'
}

/** Node HTTP listener. The gateway owns authentication and all resource permissions. */
export function createHttpHandler(gateway: Gateway, options: HttpOptions = {}): RequestListener {
  const parsed = settings.safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'HTTP limits')
  const { maxBodyBytes, timeoutMs, heartbeatMs } = parsed.data

  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-transform')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Vary', 'Accept, Authorization')
    const controller = new AbortController()
    const { signal } = controller
    const disconnect = () => controller.abort()
    req.once('error', disconnect)
    res.once('error', disconnect)
    res.once('close', disconnect)
    const timeout = setTimeout(() => controller.abort(new HttpError(504, 'TIMEOUT')), timeoutMs)
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    let heartbeat: NodeJS.Timeout | undefined

    async function execute() {
      const { token, input } = await readRequest(req, maxBodyBytes, signal)
      signal.throwIfAborted()
      if (wantsEvents(req.headers.accept)) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'X-Accel-Buffering': 'no',
        })
        res.write(event('status', { status: 'processing' }))
        heartbeat = setInterval(() => {
          if (!res.writableNeedDrain) res.write(event('heartbeat', {}))
        }, heartbeatMs)
      }
      return dispatch(gateway, token, input, signal)
    }

    try {
      // Return on deadline even if a host callback ignores cancellation.
      const result = await Promise.race([execute(), cancelled])
      if (heartbeat) res.end(event('response', result))
      else
        res
          .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          .end(JSON.stringify(result))
    } catch (error) {
      if (res.destroyed || res.writableEnded) return
      const { status, code, completed } = publicError(error)
      const payload = { error: { code, completed } }
      if (heartbeat) res.end(event('error', payload))
      else {
        if (!req.complete) res.setHeader('Connection', 'close')
        if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer')
        if (status === 405) res.setHeader('Allow', 'POST')
        res
          .writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
          .end(JSON.stringify(payload))
      }
    } finally {
      clearTimeout(timeout)
      clearInterval(heartbeat)
      res.removeListener('close', disconnect)
    }
  }
}
