import { z } from 'zod'
import { AppError, identity, type Knowledge, type Passage, type Principal } from './core.js'

export class DocumentRevisionConflict extends AppError {
  constructor() {
    super('INVALID_INPUT', 'Document revision conflict')
  }
}

export interface MarkdownDocument {
  tenant: string
  id: string
  revision: string
  markdown: string
  /** Omit on create for tenant-wide access. Omit on update to keep the current ACL. */
  readers?: readonly string[]
}

export interface MarkdownKnowledge extends Knowledge {
  /** Create without a precondition. Replacing a document requires its current revision. */
  upsert(document: MarkdownDocument, expectedRevision?: string): void
  /** Remove a specific revision. Returns false if the document is already absent. */
  remove(tenant: string, id: string, expectedRevision: string): boolean
}

const key = z.string().refine((value) => value.trim().length > 0)
export const documentSchema = z.strictObject({
  tenant: key,
  id: key,
  revision: key,
  markdown: key,
  readers: z.array(key).optional(),
})

interface Chunk extends Passage {
  terms: Set<string>
}
interface Entry {
  revision: string
  readers?: Set<string>
  chunks: Chunk[]
}

// Ingestion-only metadata. Neither the public Knowledge API nor a spread of an index
// should give a reader access to the ACLs and revisions of arbitrary documents.
interface SyncRecord {
  revision: string
  readers?: string[]
  model?: string
  dimensions?: number
}
export const syncMetadata = new WeakMap<
  Knowledge,
  {
    model?: string
    dimensions?: number
    read(tenant: string, ids: string[]): Promise<Map<string, SyncRecord>>
  }
>()

// Index overlapping Han pairs to find e.g. "退货期限" without requiring word separators.
// Also index individual characters for explicit one-character search terms.
export function keywords(text: string, indexing = false): Set<string> {
  const terms = new Set<string>()
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Script=Han}+/gu, ' $& ')
  for (const word of normalized.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (!/^\p{Script=Han}/u.test(word)) {
      terms.add(word)
      continue
    }
    const chars = [...word]
    for (let i = 0; i < chars.length; i++) {
      if (indexing || chars.length === 1) terms.add(chars[i])
      if (i > 0) terms.add(chars[i - 1] + chars[i])
    }
  }
  return terms
}

// Preflight uses the same parser without allocating a second keyword index.
export function scanMarkdown(markdown: string, emit?: (text: string) => void) {
  let hasBody = false
  const headings: string[] = []
  let lines: string[] = []
  let fence = ''

  function flush() {
    const paragraph = lines.join('\n').trim()
    lines = []
    if (!paragraph) return
    hasBody = true
    if (!emit) return
    const title = headings.filter(Boolean).join(' / ')
    emit(title ? title + '\n' + paragraph : paragraph)
  }

  for (const line of markdown.split(/\r\n?|\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      lines.push(line)
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) {
        fence = ''
        flush()
      }
      continue
    }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line)
    if (marker) {
      flush()
      fence = marker[1]
      lines.push(line)
    } else if (heading) {
      flush()
      headings.length = heading[1].length - 1
      headings.push(heading[2].replace(/[ \t]+#+[ \t]*$/, '').trim())
    } else if (!line.trim()) flush()
    else lines.push(line)
  }
  flush()
  if (!hasBody) throw new AppError('INVALID_INPUT', 'Document has no body')
}

export function splitDocument({ markdown, id, revision }: MarkdownDocument): Chunk[] {
  const chunks: Chunk[] = []
  scanMarkdown(markdown, (text) => {
    chunks.push({
      id: id + '#p' + (chunks.length + 1),
      revision,
      text,
      terms: keywords(text, true),
    })
  })
  return chunks
}

/** In-memory Markdown search. Keep mutation methods on the trusted ingestion side. */
export function markdownKnowledge(): MarkdownKnowledge {
  const tenants = new Map<string, Map<string, Entry>>()
  const index: MarkdownKnowledge = {
    upsert(input, expectedRevision) {
      const parsed = documentSchema.safeParse(input)
      if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid Markdown document')
      const doc = parsed.data
      const docs = tenants.get(doc.tenant) ?? new Map<string, Entry>()
      const current = docs.get(doc.id)
      if (current?.revision !== expectedRevision || current?.revision === doc.revision) {
        throw new DocumentRevisionConflict()
      }
      // Build the replacement before swapping, so malformed input leaves the old version intact.
      const chunks = splitDocument(doc)
      const readers = doc.readers === undefined ? current?.readers : new Set(doc.readers)
      docs.set(doc.id, { revision: doc.revision, readers, chunks })
      tenants.set(doc.tenant, docs)
    },

    remove(tenant, id, expectedRevision) {
      if (![tenant, id, expectedRevision].every((v) => key.safeParse(v).success)) {
        throw new AppError('INVALID_INPUT', 'Document key and revision required')
      }
      const docs = tenants.get(tenant)
      const current = docs?.get(id)
      if (!docs || !current) return false
      if (current.revision !== expectedRevision)
        throw new DocumentRevisionConflict()
      docs.delete(id)
      if (!docs.size) tenants.delete(tenant)
      return true
    },

    async search(query, who, limit = 5) {
      const { tenant, user } = identity(who)
      const terms = typeof query === 'string' ? keywords(query) : new Set<string>()
      if (!terms.size || !Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new AppError('INVALID_INPUT', 'Expected searchable terms and a limit of 1–50')
      }
      const matches: { chunk: Chunk; score: number }[] = []
      for (const doc of tenants.get(tenant)?.values() ?? []) {
        if (doc.readers && !doc.readers.has(user)) continue
        for (const chunk of doc.chunks) {
          let score = 0
          for (const term of terms) if (chunk.terms.has(term)) score++
          if (score) matches.push({ chunk, score })
        }
      }
      return matches
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(({ chunk: { id, revision, text } }) => ({ id, revision, text }))
    },
  }
  async function reload(ids: readonly string[], who: Principal) {
    const { tenant, user } = identity(who)
    if (!Array.isArray(ids) || ids.length > 50) throw new AppError('INVALID_INPUT')
    const docs = tenants.get(tenant)
    const passages: Passage[] = []
    for (const id of ids) {
      const match = typeof id === 'string' && /^([\s\S]+)#p([1-9]\d*)$/.exec(id)
      if (!match || Number(match[2]) > 2147483647) throw new AppError('INVALID_INPUT')
      const doc = docs?.get(match[1])
      if (!doc || (doc.readers && !doc.readers.has(user))) continue
      const chunk = doc.chunks[Number(match[2]) - 1]
      if (chunk) passages.push({ id: chunk.id, revision: chunk.revision, text: chunk.text })
    }
    return passages
  }
  // A wrapper may add access controls in search. Never copy this fast path
  // through object spread or inherit it after replacing the original search.
  const search = index.search
  Object.defineProperty(index, 'reload', {
    configurable: true,
    get() {
      return this === index && this.search === search ? reload : undefined
    },
  })
  syncMetadata.set(index, {
    async read(tenant, ids) {
      const docs = tenants.get(tenant)
      const result = new Map<string, SyncRecord>()
      for (const id of ids) {
        const doc = docs?.get(id)
        if (doc)
          result.set(id, { revision: doc.revision, readers: doc.readers && [...doc.readers] })
      }
      return result
    },
  })
  return index
}
