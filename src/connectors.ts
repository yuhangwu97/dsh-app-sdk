import { z } from 'zod'
import { AppError, tool, type BusinessTool, type Context, type Principal } from './core.js'
import type { PostgresPool } from './postgres.js'
import { readResponse } from './response-json.js'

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
  read: (id: string, context: Pick<Context, 'principal' | 'signal'>) => MaybePromise<unknown>
}

export interface HttpConnectorPolicy extends ConnectorPolicy {
  /** Host-supplied, per-call credential. Never a model parameter. */
  token: (who: Principal, signal: AbortSignal) => MaybePromise<string>
}

const segment = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/
const idInput = z.string().regex(segment)

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Connector configuration')
}

function fields(output: z.ZodObject) {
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
      const raw = await read(id, { principal, signal })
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

function endpoint(value: string) {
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

function getJson(token: HttpConnectorPolicy['token'], scheme: 'Bearer' | 'token') {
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

const title = z.string().max(1024)
const feishuReply = z.object({
  code: z.literal(0),
  data: z.object({
    document: z.object({
      document_id: idInput,
      title,
      revision_id: z.int().nonnegative(),
    }),
  }),
})

/** Feishu Docx metadata only. The token callback must supply a valid access token. */
export function feishuDocumentTool(options: HttpConnectorPolicy): BusinessTool {
  const get = getJson(options.token, 'Bearer')
  return readConnector({
    ...options,
    output: z.object({ id: idInput, title, revision: z.int().nonnegative() }),
    async read(id, ctx) {
      if (!/^[A-Za-z0-9]{27}$/.test(id)) throw new AppError('INVALID_INPUT')
      const raw = await get('https://open.feishu.cn/open-apis/docx/v1/documents/' + id, ctx)
      const reply = feishuReply.safeParse(raw)
      if (!reply.success || reply.data.data.document.document_id !== id)
        throw new AppError('INVALID_OUTPUT')
      const document = reply.data.data.document
      return { id, title: document.title, revision: document.revision_id }
    },
  })
}

const issueReply = z.object({
  number: z.int().positive(),
  title,
  state: z.enum(['open', 'closed']),
  pull_request: z.null().optional(),
  repository: z.object({ full_name: z.string() }).optional(),
})

export interface GiteaIssueOptions extends HttpConnectorPolicy {
  baseURL: string
  owner: string
  repo: string
}

/** One fixed Gitea repository. Excludes pull requests and the free-form issue body. */
export function giteaIssueTool(options: GiteaIssueOptions): BusinessTool {
  const { owner, repo } = options
  if (!idInput.safeParse(owner).success || !idInput.safeParse(repo).success) invalid()
  const base = endpoint(options.baseURL) + '/api/v1/repos/' + owner + '/' + repo + '/issues/'
  const get = getJson(options.token, 'token')
  return readConnector({
    ...options,
    output: issueReply.pick({ number: true, title: true, state: true }),
    async read(id, ctx) {
      if (!/^[1-9][0-9]{0,14}$/.test(id)) throw new AppError('INVALID_INPUT')
      const reply = issueReply.safeParse(await get(base + id, ctx))
      if (
        !reply.success ||
        String(reply.data.number) !== id ||
        (reply.data.repository && reply.data.repository.full_name !== owner + '/' + repo)
      )
        throw new AppError('INVALID_OUTPUT')
      return reply.data
    },
  })
}

export interface OpenApiGetOptions extends HttpConnectorPolicy {
  baseURL: string
  /** Local OpenAPI 3.x object. Select one path explicitly, ignoring servers and external refs. */
  document: unknown
  path: string
  operationId: string
  output: z.ZodObject
}

const getPath = z.object({
  $ref: z.undefined().optional(),
  parameters: z.undefined().optional(),
  get: z.object({
    operationId: z.string().min(1),
    requestBody: z.undefined().optional(),
    parameters: z.tuple([
      z.object({
        name: z.literal('id'),
        in: z.literal('path'),
        required: z.literal(true),
        schema: z.object({ type: z.literal('string') }),
      }),
    ]),
  }),
})

/** A deliberately narrow OpenAPI profile: GET a single record with a string ID. */
export function openApiGetTool(options: OpenApiGetOptions): BusinessTool {
  const { document, path, operationId } = options
  const spec = z
    .object({
      openapi: z.string().regex(/^3\.\d+\.\d+$/),
      paths: z.record(z.string(), z.unknown()),
    })
    .safeParse(document)
  if (
    !spec.success ||
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    !Object.hasOwn(spec.data.paths, path)
  )
    invalid()
  const parts = path.slice(1).split('/')
  if (
    parts.filter((p) => p === '{id}').length !== 1 ||
    parts.some((p) => p !== '{id}' && !segment.test(p))
  )
    invalid()
  const route = getPath.safeParse(spec.data.paths[path])
  if (!route.success || route.data.get.operationId !== operationId) invalid()
  const base = endpoint(options.baseURL)
  const get = getJson(options.token, 'Bearer')
  return readConnector({
    ...options,
    async read(id, ctx) {
      const raw = await get(base + path.replace('{id}', id), ctx)
      if (!raw || typeof raw !== 'object' || !('id' in raw) || raw.id !== id)
        throw new AppError('INVALID_OUTPUT')
      return raw
    },
  })
}

export interface PostgresLookupOptions extends ConnectorPolicy {
  reader: PostgresPool
  schema: string
  view: string
  output: z.ZodObject
}

/** Read a host-approved PostgreSQL view with text tenant_id, reader_id and id columns. */
export function postgresLookupTool(options: PostgresLookupOptions): BusinessTool {
  const { schema, view, reader } = options
  const columns = fields(options.output)
  if (
    typeof reader?.connect !== 'function' ||
    columns.includes('tenant_id') ||
    columns.includes('reader_id')
  )
    invalid()
  const quote = (s: string) => {
    if (typeof s !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(s)) invalid()
    return '"' + s + '"'
  }
  const projection = [...new Set(['tenant_id', 'reader_id', 'id', ...columns])].map(quote)
  const sql =
    'SELECT ' +
    projection.join(', ') +
    ' FROM ' +
    quote(schema) +
    '.' +
    quote(view) +
    ' WHERE tenant_id = $1 AND reader_id = $2 AND id = $3 LIMIT 2'
  return readConnector({
    ...options,
    async read(id, { principal: { tenant, user }, signal }) {
      const connection = await reader.connect()
      let destroy = false
      try {
        signal.throwIfAborted()
        destroy = true
        await connection.query('BEGIN READ ONLY')
        try {
          signal.throwIfAborted()
          const { rows } = await connection.query(sql, [tenant, user, id])
          const row = rows[0]
          if (
            rows.length !== 1 ||
            row.tenant_id !== tenant ||
            row.reader_id !== user ||
            row.id !== id
          )
            throw new AppError('DENIED')
          return row
        } finally {
          await connection.query('ROLLBACK')
          destroy = false
        }
      } finally {
        // Never reuse a connection in an uncertain transaction state.
        connection.release(destroy)
      }
    },
  })
}
