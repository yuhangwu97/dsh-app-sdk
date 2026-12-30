import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import type { Knowledge, Passage } from '../../contracts/knowledge.js'
import { identity, type Principal } from '../../contracts/principal.js'
import { readResponse } from '../../runtime/response-json.js'

/** Trusted server configuration for a single dataset. Never build it from client input. */
export interface RagKnowledgeOptions {
  /** Service root including any reverse proxy prefix, without /v1 or /api/v1. */
  baseURL: string
  apiKey: string
  datasetId: string
  tenant: string
  /** Checked before retrieval and again before returning any documents. */
  authorize: (who: Principal) => boolean | Promise<boolean>
  /** Omit only if authorized users may read every document in the retrieval scope. */
  allowDocument?: (who: Principal, documentId: string) => boolean | Promise<boolean>
  /** Read the latest visible text for these exact sources using the host's current access policy. */
  reloadPassages?: (
    sources: readonly RagPassageRef[],
    who: Principal,
    signal: AbortSignal,
  ) => readonly ReloadedPassage[] | Promise<readonly ReloadedPassage[]>
  /** Non-loopback HTTP exposes the key and data in transit. Prefer HTTPS. */
  allowInsecureHttp?: boolean
  timeoutMs?: number
  maxResponseBytes?: number
}

export interface CustomRagKnowledgeOptions extends RagKnowledgeOptions {
  /** Full server-side retrieval URL, including the path. */
  baseURL: string
}

export interface RagFlowKnowledgeOptions extends RagKnowledgeOptions {
  /** Resolve 1–100 permitted raw document IDs before retrieval and again before returning. */
  documentIds?: (who: Principal) => readonly string[] | Promise<readonly string[]>
}

type Provider = 'dify' | 'ragflow' | 'custom'
type RagPassageRef = Readonly<{
  id: string
  provider: Provider
  datasetId: string
  documentId: string
  chunkId: string
}>
type ReloadedPassage = Readonly<Pick<Passage, 'id' | 'text'>>

const difyQueryMaxCharacters = 250
const maxDocumentIds = 100
const maxPassages = 50
const maxSourceIdLength = 13_000
const dataset = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._~-]{0,255}$/)
const identifier = z
  .string()
  .min(1)
  .max(512)
  .refine((s) => s === s.trim() && !/[\p{Cc}\p{Cf}\p{Surrogate}]/u.test(s))
const text = z
  .string()
  .regex(/\S/)
  .refine((s) => !/[\0\p{Surrogate}]/u.test(s))
const settings = z.strictObject({
  baseURL: z
    .string()
    .max(4096)
    .regex(/^https?:\/\/[^\\\s?#]+$/i),
  apiKey: z
    .string()
    .max(8192)
    .regex(/^[\x21-\x7e]+$/),
  datasetId: dataset,
  tenant: identifier,
  authorize: z.custom<RagKnowledgeOptions['authorize']>((fn) => typeof fn === 'function'),
  allowDocument: z
    .custom<NonNullable<RagKnowledgeOptions['allowDocument']>>((fn) => typeof fn === 'function')
    .optional(),
  reloadPassages: z
    .custom<NonNullable<RagKnowledgeOptions['reloadPassages']>>((fn) => typeof fn === 'function')
    .optional(),
  allowInsecureHttp: z.boolean().default(false),
  timeoutMs: z.int().positive().max(2_147_483_647).default(10_000),
  maxResponseBytes: z
    .int()
    .positive()
    .max(16 * 1024 * 1024)
    .default(2 * 1024 * 1024),
})
const ragflowSettings = settings.extend({
  documentIds: z
    .custom<NonNullable<RagFlowKnowledgeOptions['documentIds']>>((fn) => typeof fn === 'function')
    .optional(),
})

function configure(provider: Provider, options: RagFlowKnowledgeOptions) {
  try {
    if (provider !== 'ragflow' && 'documentIds' in options) throw Error()
    const config =
      provider !== 'ragflow'
        ? { ...settings.parse(options), documentIds: undefined }
        : ragflowSettings.parse(options)
    const url = new URL(config.baseURL)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (
      url.username ||
      url.password ||
      (url.protocol === 'http:' && !local && !config.allowInsecureHttp)
    )
      throw Error()
    return { ...config, baseURL: provider === 'custom' ? url.href : url.href.replace(/\/+$/, '') }
  } catch {
    throw new AppError('INVALID_INPUT')
  }
}

function validateQuery(provider: Provider, query: string) {
  if (
    typeof query !== 'string' ||
    query.length > 16_384 ||
    !text.safeParse(query).success ||
    (provider === 'dify' && Array.from(query).length > difyQueryMaxCharacters)
  )
    throw new AppError('INVALID_INPUT')
}

function sourceId(provider: Provider, datasetId: string, documentId: string, chunkId: string) {
  return (
    provider +
    ':' +
    datasetId +
    ':' +
    encodeURIComponent(documentId) +
    '#' +
    encodeURIComponent(chunkId)
  )
}

function parseSourceId(passageId: string): RagPassageRef {
  const match =
    typeof passageId === 'string' &&
    passageId.length <= maxSourceIdLength &&
    /^(dify|ragflow|custom):([^:#]+):([^:#]+)#([^:#]+)$/.exec(passageId)
  if (match) {
    try {
      const [, kind, datasetId, doc, chunk] = match
      const provider = kind as Provider
      const documentId = identifier.parse(decodeURIComponent(doc))
      const chunkId = identifier.parse(decodeURIComponent(chunk))
      if (
        dataset.safeParse(datasetId).success &&
        sourceId(provider, datasetId, documentId, chunkId) === passageId
      )
        return { id: passageId, provider, datasetId, documentId, chunkId }
    } catch {
      // Neither decoder exceptions nor input values are public errors.
    }
  }
  throw new AppError('INVALID_INPUT')
}

/** Decode an adapter citation, without granting access to the underlying document. */
export function ragDocumentId(passageId: string): string {
  return parseSourceId(passageId).documentId
}

function toPassage(id: string, content: string): Passage {
  return {
    id,
    revision: 'sha256:' + createHash('sha256').update(content).digest('hex'),
    text: content,
  }
}

const chunk = z.object({
  id: identifier,
  document_id: identifier,
  dataset_id: identifier,
  content: text,
})
// Dify's internal knowledge base scopes the URL to one dataset. Its response
// may omit dataset_id. Reject conflicting document references when present.
const segment = chunk
  .extend({
    dataset_id: identifier.optional(),
    document: z.object({ id: identifier }).optional(),
    answer: z
      .string()
      .refine((s) => !/[\0\p{Surrogate}]/u.test(s))
      .nullable()
      .optional(),
    enabled: z.literal(true).optional(),
    status: z.literal('completed').optional(),
    disabled_at: z.null().optional(),
  })
  .refine((s) => !s.document || s.document_id === s.document.id)

// Reject oversized lists before building an issue for every invalid row.
const bounded = z.custom<unknown[]>((rows) => Array.isArray(rows) && rows.length <= 1000)
const difyResponse = z.object({
  records: bounded.pipe(z.array(z.object({ segment }))),
  code: z.literal(0).optional(),
  error: z.null().optional(),
})
const ragflowResponse = z.object({
  code: z.literal(0),
  error: z.null().optional(),
  data: z.object({ chunks: bounded.pipe(z.array(chunk)) }),
})

const customResponse = z.object({
  dataset_id: dataset,
  hits: bounded.pipe(z.array(chunk)),
  code: z.literal(0).optional(),
  error: z.null().optional(),
})

function passages(provider: Provider, datasetId: string, raw: unknown) {
  try {
    const custom = provider === 'custom' ? customResponse.parse(raw) : undefined
    if (custom && custom.dataset_id !== datasetId) throw Error()
    const rows = custom?.hits ?? (
      provider === 'dify'
        ? difyResponse.parse(raw).records.map(({ segment: s }) => ({
            ...s,
            content: s.answer?.trim() ? s.content + '\n' + s.answer : s.content,
          }))
        : ragflowResponse.parse(raw).data.chunks
    )
    const seen = new Set<string>()
    return rows.map((row) => {
      if (row.dataset_id !== undefined && row.dataset_id !== datasetId) throw Error()
      const id = sourceId(provider, datasetId, row.document_id, row.id)
      if (seen.has(id)) throw Error()
      seen.add(id)
      return { id, documentId: row.document_id, content: row.content }
    })
  } catch {
    throw new AppError('INVALID_OUTPUT')
  }
}

const reloadedPassage = z.strictObject({
  id: z.string().max(maxSourceIdLength),
  text: z.string(),
})

function matchReloadedPassages(raw: unknown, requested: ReadonlySet<string>, maxBytes: number) {
  const contents = new Map<string, string>()
  try {
    if (!Array.isArray(raw)) throw Error()
    const count = raw.length
    if (!Number.isInteger(count) || count < 0 || count > requested.size) throw Error()
    let bytes = 2 // The enclosing JSON array.
    for (let index = 0; index < count; index++) {
      const row = reloadedPassage.parse(raw[index])
      if (!requested.has(row.id) || contents.has(row.id) || row.text.length > maxBytes - bytes)
        throw Error()
      bytes += Buffer.byteLength(JSON.stringify(row)) + Number(index > 0)
      if (bytes > maxBytes || !text.safeParse(row.text).success) throw Error()
      contents.set(row.id, row.text)
    }
  } catch {
    throw new AppError('INVALID_OUTPUT')
  }
  if (contents.size !== requested.size) throw new AppError('INSUFFICIENT_EVIDENCE')
  return contents
}

async function permit(check: () => boolean | Promise<boolean>) {
  try {
    const permitted = await check()
    if (typeof permitted === 'boolean') return permitted
  } catch {
    // Access services may include credentials or private details in errors.
  }
  throw new AppError('DENIED')
}

async function resolveDocumentScope(
  resolve: NonNullable<RagFlowKnowledgeOptions['documentIds']>,
  principal: Principal,
) {
  try {
    const ids = await resolve(principal)
    const count = Array.isArray(ids) ? ids.length : 0
    if (!Number.isInteger(count) || count < 1 || count > maxDocumentIds) throw Error()
    const scope = new Set<string>()
    for (let index = 0; index < count; index++) scope.add(identifier.parse(ids[index]))
    return scope
  } catch {
    throw new AppError('DENIED')
  }
}

// Internal transport shared by the ACL probe and the authorized Knowledge adapter.
// Callers validate host configuration and any document scope. The caller owns an error body.
export async function retrieveRagRows(
  provider: Provider,
  config: Pick<z.output<typeof settings>, 'baseURL' | 'datasetId' | 'apiKey' | 'maxResponseBytes'>,
  query: string,
  limit: number,
  signal: AbortSignal,
  scope?: ReadonlySet<string>,
  principal?: Principal,
) {
  validateQuery(provider, query)
  if (scope !== undefined) {
    if (provider !== 'ragflow') throw new AppError('INVALID_INPUT')
    if (scope.size < 1 || scope.size > maxDocumentIds) throw new AppError('DENIED')
  }
  const { baseURL, datasetId, apiKey, maxResponseBytes } = config
  if (provider === 'custom' && !principal) throw new AppError('INVALID_INPUT')
  const path = provider === 'dify' ? '/v1/datasets/' + datasetId + '/retrieve'
    : provider === 'custom' ? '' : '/api/v1/retrieval'
  const endpoint = baseURL + path
  // Preserve Dify's configured retrieval policy. RAGFlow's page_size
  // limits returned chunks, whereas top_k affects candidate generation.
  const body =
    provider === 'dify'
      ? { query }
      : provider === 'custom' ? { query, dataset_id: datasetId, limit, tenant: principal!.tenant, user: principal!.user }
      : {
          question: query,
          dataset_ids: [datasetId],
          ...(scope ? { document_ids: [...scope] } : {}),
          page: 1,
          page_size: limit,
          include_knowledge_compilation: false,
        }
  signal.throwIfAborted()
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  })
  if (response.status !== 200) return { ok: false as const, response }
  const rows = passages(provider, datasetId, await readResponse(response, maxResponseBytes))
  if (scope && rows.some(({ documentId }) => !scope.has(documentId)))
    throw new AppError('INVALID_OUTPUT')
  return { ok: true as const, rows }
}

function remoteKnowledge(provider: Provider, options: RagFlowKnowledgeOptions): Knowledge {
  const config = configure(provider, options)
  const { tenant, authorize, allowDocument, documentIds, reloadPassages, timeoutMs } = config

  async function withAccess<T>(
    who: Principal,
    read: (access: {
      principal: Principal
      signal: AbortSignal
      checkPrincipal: () => void
      check: () => Promise<void>
    }) => Promise<T>,
    callerSignal?: AbortSignal,
  ) {
    if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal))
      throw new AppError('INVALID_INPUT')
    const principal = identity(who)
    if (principal.tenant !== tenant) throw new AppError('DENIED')
    if (callerSignal?.aborted) throw new AppError('ABORTED')
    const controller = new AbortController()
    const signal = callerSignal ? AbortSignal.any([controller.signal, callerSignal]) : controller.signal
    function checkPrincipal() {
      if (who.tenant !== principal.tenant || who.user !== principal.user)
        throw new AppError('DENIED')
      signal.throwIfAborted()
    }
    async function check() {
      if (!(await permit(() => authorize(principal)))) throw new AppError('DENIED')
      checkPrincipal()
    }

    // Bound the whole operation, including host checks and stalled reads.
    let timer: NodeJS.Timeout | undefined
    let onCallerAbort: (() => void) | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new AppError('ABORTED'))
      }, timeoutMs)
      if (callerSignal) {
        onCallerAbort = () => reject(new AppError('ABORTED'))
        callerSignal.addEventListener('abort', onCallerAbort, { once: true })
      }
    })
    try {
      return await Promise.race([read({ principal, signal, checkPrincipal, check }), deadline])
    } catch (error) {
      if (signal.aborted) throw new AppError('ABORTED')
      if (error instanceof AppError) throw new AppError(error.code)
      throw new AppError('RUNTIME_FAILED')
    } finally {
      clearTimeout(timer)
      if (callerSignal && onCallerAbort) callerSignal.removeEventListener('abort', onCallerAbort)
      controller.abort()
    }
  }

  function search(query: string, who: Principal, limit = 5, callerSignal?: AbortSignal) {
    return withAccess(who, async ({ principal, signal, checkPrincipal, check }) => {
      validateQuery(provider, query)
      if (!Number.isInteger(limit) || limit < 1 || limit > maxPassages)
        throw new AppError('INVALID_INPUT')

      await check()
      const scope = documentIds && (await resolveDocumentScope(documentIds, principal))
      if (scope) checkPrincipal()
      const result = await retrieveRagRows(provider, config, query, limit, signal, scope, principal)
      if (!result.ok) {
        await result.response.body?.cancel().catch(() => {})
        throw new AppError('RUNTIME_FAILED')
      }
      const allowed = new Map<string, boolean>()
      const selected: typeof result.rows = []
      for (const row of result.rows) {
        signal.throwIfAborted()
        const { documentId } = row
        if (allowDocument) {
          if (!allowed.has(documentId))
            allowed.set(documentId, await permit(() => allowDocument(principal, documentId)))
          if (!allowed.get(documentId)) continue
        }
        selected.push(row)
        if (selected.length === limit) break
      }
      signal.throwIfAborted()
      if (documentIds) {
        const current = await resolveDocumentScope(documentIds, principal)
        checkPrincipal()
        if (selected.some(({ documentId }) => !current.has(documentId)))
          throw new AppError('DENIED')
      }
      await check()
      return selected.map(({ id, content }) => toPassage(id, content))
    }, callerSignal)
  }

  const knowledge: Knowledge = { search }
  if (reloadPassages) {
    const reload: NonNullable<Knowledge['reload']> = (ids, who) =>
      withAccess(who, async ({ principal, signal, checkPrincipal, check }) => {
        if (!Array.isArray(ids)) throw new AppError('INVALID_INPUT')
        const count = ids.length
        if (!Number.isInteger(count) || count < 0 || count > maxPassages)
          throw new AppError('INVALID_INPUT')
        const requested = new Set<string>()
        const sources: RagPassageRef[] = []
        for (let index = 0; index < count; index++) {
          const source = parseSourceId(ids[index])
          if (
            source.provider !== provider ||
            source.datasetId !== config.datasetId ||
            requested.has(source.id)
          )
            throw new AppError('INVALID_INPUT')
          requested.add(source.id)
          sources.push(Object.freeze(source))
        }
        const documents = new Set(sources.map(({ documentId }) => documentId))
        async function checkDocuments() {
          const scope = documentIds && (await resolveDocumentScope(documentIds, principal))
          checkPrincipal()
          for (const documentId of documents) {
            if (scope && !scope.has(documentId)) throw new AppError('DENIED')
            if (allowDocument && !(await permit(() => allowDocument(principal, documentId))))
              throw new AppError('DENIED')
            checkPrincipal()
          }
        }

        await check()
        if (!count) return []
        await checkDocuments()
        checkPrincipal()
        let rows: unknown
        try {
          rows = await reloadPassages(Object.freeze(sources), principal, signal)
        } catch {
          throw new AppError('RUNTIME_FAILED')
        }
        checkPrincipal()
        const contents = matchReloadedPassages(rows, requested, config.maxResponseBytes)
        await checkDocuments()
        await check()
        checkPrincipal()
        return sources.map(({ id }) => toPassage(id, contents.get(id)!))
      })

    // A wrapper that changes search permissions must provide its own guarded reload.
    Object.defineProperty(knowledge, 'reload', {
      configurable: true,
      get() {
        return this === knowledge && this.search === search ? reload : undefined
      },
    })
  }
  return knowledge
}

/** Read internal Dify knowledge-base segments using a server-held knowledge API key. */
export function difyKnowledge(options: RagKnowledgeOptions & { documentIds?: never }): Knowledge {
  return remoteKnowledge('dify', options)
}

/** Read ordinary RAGFlow chunks from one dataset. */
export function ragflowKnowledge(options: RagFlowKnowledgeOptions): Knowledge {
  return remoteKnowledge('ragflow', options)
}


/** Read a host-managed HTTP RAG service implementing the custom retrieval contract. */
export function customRagKnowledge(options: CustomRagKnowledgeOptions): Knowledge {
  return remoteKnowledge('custom', options)
}
