import { Worker } from 'node:worker_threads'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Knowledge, Passage } from '@yuhangwu97/dsh-app-sdk/internal/contracts/knowledge.js'
import { identity, type Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { createLibraryVectors, retrievalMode, type RankedPassage } from './vectors.js'
import { scanMarkdown, splitDocument } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/chunking.js'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const version = z.int().positive()
const title = z.string().trim().min(1).max(100).regex(/^[^\p{C}]+$/u)
const markdown = z.string().min(1).max(32768)
  .refine(s => Buffer.byteLength(s) <= 32768 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cs}]/u.test(s))
// An explicit null makes a document tenant-wide. Missing ACLs are invalid on both create and replace.
const readers = z.array(id).min(1).max(1000).refine(ids => new Set(ids).size === ids.length).nullable()
const fields = { id, title, markdown, readers }
const document = z.strictObject({
  ...fields, revision: version, chunks: z.int().min(1).max(128), updatedAt: z.iso.datetime(),
})
export const libraryData = z.strictObject({
  revision: z.int().nonnegative(),
  documents: z.array(document).max(32).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
})
export const saveDocument = z.strictObject({
  ...fields, type: z.literal('saveDocument'), expectedRevision: version.nullable(), version,
})
export const removeDocument = z.strictObject({
  id, type: z.literal('removeDocument'), expectedRevision: version, version,
})
const maxFile = 2 * 1024 * 1024
const compare = z.strictObject({ id, expectedRevision: version }).optional()
const inspection = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('preview'), version, markdown, compare }),
  z.strictObject({
    type: z.literal('extract'), version, compare,
    filename: z.string().max(255).regex(/^[^/\\\p{C}]+\.(pdf|docx|xlsx)$/iu),
    base64: z.string().min(4).max(4 * Math.ceil(maxFile / 3)),
  }),
  z.strictObject({ type: z.literal('search'), version, mode: retrievalMode.optional(),
    query: z.string().trim().min(1).max(600), rerank: z.boolean().optional() }),
])
export type LibraryInspection = z.input<typeof inspection>
export interface LibraryInspectionResult {
  version: number
  passages: Passage[]
  markdown?: string
  delta?: { unchanged: number; added: number; removed: number }
  mode?: z.infer<typeof retrievalMode>
  scores?: Omit<RankedPassage, 'text' | 'revision'>[]
}
type Library = z.infer<typeof libraryData>
type Command = z.infer<typeof saveDocument> | z.infer<typeof removeDocument>

// Validate the expanded size before indexing. A long Markdown heading is repeated on each chunk.
function segments(markdown: string) {
  const passages: Passage[] = []
  let bytes = 0
  scanMarkdown(markdown, text => {
    if (text.length > 4000) throw new AppError('INVALID_INPUT')
    bytes += Buffer.byteLength(text)
    if (passages.length >= 128 || bytes > 65536) throw new AppError('QUOTA_EXCEEDED')
    passages.push({ id: 'preview#p' + (passages.length + 1), revision: 'preview', text })
  })
  return passages
}

// Share a bounded number of parser slots across tenants in this process.
const parsing = new Set<string>()
type DocumentJob = { filename: string; base64: string; connector?: boolean } | { html: string }
function workerInput(job: DocumentJob) {
  if ('html' in job) return job
  const data = Buffer.from(job.base64, 'base64')
  const limit = job.connector ? 10 * 1024 * 1024 : maxFile
  if (!data.length || data.length > limit || data.toString('base64') !== job.base64)
    throw new AppError('INVALID_INPUT')
  return { filename: job.filename, data, connector: job.connector }
}

export async function parseDocumentInWorker(tenant: string, job: DocumentJob, caller?: AbortSignal) {
  if (parsing.has(tenant) || parsing.size >= 2) throw new AppError('TENANT_BUSY')
  if (caller?.aborted) throw new AppError('ABORTED')
  const deadline = AbortSignal.timeout(30000)
  const signal = caller ? AbortSignal.any([caller, deadline]) : deadline
  const worker = new Worker(new URL('./imports.js', import.meta.url), {
    workerData: workerInput(job), execArgv: [], env: {},
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  })
  parsing.add(tenant)
  try {
    const value = await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new AppError('INVALID_INPUT'))
      worker.once('message', message => {
        if (message?.code === 'NOT_CONFIGURED') reject(new AppError('NOT_CONFIGURED'))
        else if (message?.code === 'QUOTA_EXCEEDED') reject(new AppError('QUOTA_EXCEEDED'))
        else if (typeof message?.markdown === 'string') resolve(message.markdown)
        else fail()
      })
      worker.once('error', fail)
      worker.once('exit', fail)
      signal.addEventListener('abort', () => reject(new AppError('ABORTED')), { once: true })
    })
    if ('html' in job || job.connector) return value
    if (Buffer.byteLength(value) > 32768) throw new AppError('QUOTA_EXCEEDED')
    if (!markdown.safeParse(value).success) throw new AppError('INVALID_INPUT')
    return value
  } finally {
    try { await worker.terminate() } finally { parsing.delete(tenant) }
  }
}

// Count exact expanded passages, including headings. Reordering preserves a
// match. Duplicates consume previous occurrences at most once.
function changes(doc: Library['documents'][number], next: Passage[]) {
  const counts = new Map<string, number>()
  scanMarkdown(doc.markdown, text => counts.set(text, (counts.get(text) ?? 0) + 1))
  let unchanged = 0
  for (const { text } of next) {
    const matches = counts.get(text) ?? 0
    if (matches) {
      counts.set(text, matches - 1)
      unchanged++
    }
  }
  return { unchanged, added: next.length - unchanged, removed: doc.chunks - unchanged }
}

const normalized = (text: string) => text.normalize('NFKC').trim().toLowerCase()
const scope = (readers: string[] | null) => readers === null ? null : [...readers].sort().join(',')

// Called inside the console's administrator-only compare-and-swap transaction.
export function changeLibrary(
  library: Library, cmd: Command, members: readonly { id: string; active: boolean }[],
) {
  const previous = library.documents.find(row => row.id === cmd.id)
  if ((previous?.revision ?? null) !== cmd.expectedRevision) throw new AppError('REVISION_CONFLICT')
  const rest = library.documents.filter(row => row.id !== cmd.id)
  const revision = library.revision + 1
  if (cmd.type === 'saveDocument') {
    const { id, title, markdown, readers } = cmd
    const active = new Set(members.filter(m => m.active).map(m => m.id))
    if (readers?.some(reader => !active.has(reader))) throw new AppError('INVALID_INPUT')
    if ((!previous || normalized(previous.title) !== normalized(title)) &&
        rest.some(doc => normalized(doc.title) === normalized(title))) throw new AppError('REVISION_CONFLICT')
    if (previous && previous.markdown === markdown && previous.title === title &&
        scope(previous.readers) === scope(readers)) return
    const bytes = rest.reduce((n, doc) => n + Buffer.byteLength(doc.markdown), Buffer.byteLength(markdown))
    if (rest.length >= 32 || bytes > 256 * 1024) throw new AppError('QUOTA_EXCEEDED')
    const chunks = segments(markdown).length
    rest.unshift({ id, title, markdown, readers, revision, chunks, updatedAt: new Date().toISOString() })
  }
  library.revision = revision
  library.documents = rest
}

// Resolve the current ACL before scoring or sending any text to an embedding provider.
function readable(tenant: string, library: Library, who: Principal) {
  const reader = identity(who)
  if (reader.tenant !== tenant) throw new AppError('DENIED')
  return library.documents.flatMap(doc => doc.readers && !doc.readers.includes(reader.user) ? [] :
    splitDocument({ tenant, id: doc.id, revision: String(doc.revision), markdown: doc.markdown }))
}

/** Preview has no provider. Published steps receive the tenant's configured vector adapter. */
export function libraryIndex(tenant: string, library: Library, vectors = createLibraryVectors(),
  check: () => Promise<unknown> = async () => {}, signal?: AbortSignal): Knowledge {
  return {
    async search(query, who, limit = 5) {
      const ranked = await vectors.rank(tenant, readable(tenant, library, who), query, limit, vectors.info.mode, check, signal)
      return ranked.map(({ id, revision, text }) => ({ id, revision, text }))
    },
  }
}

/** Preview and unspecified search modes never call an external service. */
export async function inspectLibrary(
  data: { tenant: string; version: number; library: Library }, who: Principal, input: LibraryInspection,
  vectors: ReturnType<typeof createLibraryVectors>, check: () => Promise<{ version: number }>, signal?: AbortSignal,
): Promise<LibraryInspectionResult> {
  if (data.tenant !== who.tenant) throw new AppError('DENIED')
  const result = inspection.safeParse(input)
  if (!result.success) throw new AppError('INVALID_INPUT')
  const cmd = result.data
  if (cmd.version !== data.version) throw new AppError('REVISION_CONFLICT')
  if (cmd.type !== 'search') {
    const doc = cmd.compare && data.library.documents.find(d => d.id === cmd.compare?.id)
    if (cmd.compare && doc?.revision !== cmd.compare.expectedRevision) throw new AppError('REVISION_CONFLICT')
    const text = cmd.type === 'preview' ? cmd.markdown :
      await parseDocumentInWorker(data.tenant, cmd, signal)
    const passages = segments(text)
    return { version: data.version, passages, ...(doc && { delta: changes(doc, passages) }),
      ...(cmd.type === 'extract' && { markdown: text }) }
  }
  const mode = cmd.mode ?? 'keyword'
  const guard = async () => {
    if ((await check()).version !== cmd.version) throw new AppError('REVISION_CONFLICT')
  }
  const ranked = await vectors.rank(data.tenant, readable(data.tenant, data.library, who),
    cmd.query, 3, mode, guard, signal, cmd.rerank ?? false)
  const passages = ranked.map(({ id, revision, text }) => ({ id, revision, text }))
  const scores = ranked.map(({ text, revision, ...score }) => score)
  return { version: data.version, passages, ...((cmd.mode || cmd.rerank) && { mode, scores }) }
}
