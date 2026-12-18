import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import {
  DocumentRevisionConflict,
  documentSchema,
  registerSyncMetadata,
  type Knowledge,
  type MarkdownDocument,
  type MarkdownKnowledge,
  type Passage,
  type SyncRecord,
} from '../../contracts/knowledge.js'
import { identity, type Principal } from '../../contracts/principal.js'
import { keywords, splitDocument, type Chunk } from '../chunking.js'

export type { MarkdownDocument, MarkdownKnowledge }

const key = z.string().refine((value) => value.trim().length > 0)

interface Entry {
  revision: string
  readers?: Set<string>
  chunks: Chunk[]
}

export function textKnowledge(
  docs: readonly (Passage & { tenant: string; readers?: readonly string[] })[],
): Knowledge {
  return {
    async search(query, who, limit = 5) {
      const { tenant, user } = identity(who)
      const terms = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))]
      if (!terms.length || !Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new AppError('INVALID_INPUT')
      return docs
        .filter((d) => d.tenant === tenant && (!d.readers || d.readers.includes(user)))
        .map((d) => ({ d, score: terms.filter((t) => d.text.toLowerCase().includes(t)).length }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(({ d: { id, revision, text } }) => ({ id, revision, text }))
    },
  }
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
      scan: for (const doc of tenants.get(tenant)?.values() ?? []) {
        if (doc.readers && !doc.readers.has(user)) continue
        for (const chunk of doc.chunks) {
          let score = 0
          for (const term of terms) if (chunk.terms.has(term)) score++
          // Keep at most limit candidates. Insert after ties to preserve document order.
          if (!score || (matches.length === limit && score <= matches[limit - 1].score)) continue
          let lo = 0
          let hi = matches.length
          while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (matches[mid].score >= score) lo = mid + 1
            else hi = mid
          }
          if (matches.length === limit) matches.pop()
          matches.splice(lo, 0, { chunk, score })
          // No later chunk can outrank a full set of exact term matches.
          if (matches.length === limit && matches[limit - 1].score === terms.size) break scan
        }
      }
      return matches.map(({ chunk: { id, revision, text } }) => ({ id, revision, text }))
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
  registerSyncMetadata(index, {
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
