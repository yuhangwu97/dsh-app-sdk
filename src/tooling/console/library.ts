import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import type { Knowledge, Passage } from '../../contracts/knowledge.js'
import type { Principal } from '../../contracts/principal.js'
import { markdownKnowledge } from '../../knowledge/adapters/memory.js'
import { scanMarkdown } from '../../knowledge/chunking.js'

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
const inspection = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('preview'), version, markdown }),
  z.strictObject({ type: z.literal('search'), version, query: z.string().trim().min(1).max(600) }),
])
export type LibraryInspection = z.input<typeof inspection>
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
    const bytes = rest.reduce((n, doc) => n + Buffer.byteLength(doc.markdown), Buffer.byteLength(markdown))
    if (rest.length >= 32 || bytes > 256 * 1024) throw new AppError('QUOTA_EXCEEDED')
    const chunks = segments(markdown).length
    rest.unshift({ id, title, markdown, readers, revision, chunks, updatedAt: new Date().toISOString() })
  }
  library.revision = revision
  library.documents = rest
}

/** Per-invocation read-only adapter, scoped to an already authorized tenant snapshot. */
export function libraryIndex(tenant: string, library: Library): Knowledge {
  let index: Knowledge | undefined
  return {
    async search(query, who, limit) {
      if (who.tenant !== tenant) throw new AppError('DENIED')
      if (!index) {
        const source = markdownKnowledge()
        for (const doc of library.documents) {
          source.upsert({
            tenant, id: doc.id, revision: String(doc.revision),
            markdown: doc.markdown, readers: doc.readers ?? undefined,
          })
        }
        index = source
      }
      return index.search(query, who, limit)
    },
  }
}

/** No impersonation, external search, model calls or writes. */
export async function inspectLibrary(
  data: { tenant: string; version: number; library: Library }, who: Principal, input: LibraryInspection,
) {
  if (data.tenant !== who.tenant) throw new AppError('DENIED')
  const result = inspection.safeParse(input)
  if (!result.success) throw new AppError('INVALID_INPUT')
  const cmd = result.data
  if (cmd.version !== data.version) throw new AppError('REVISION_CONFLICT')
  const passages = cmd.type === 'preview'
    ? segments(cmd.markdown)
    : await libraryIndex(data.tenant, data.library).search(cmd.query, who, 3)
  return { version: data.version, passages }
}
