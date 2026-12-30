/**
 * Versioned, expiring Markdown knowledge. Every document keeps its revision
 * history; search uses the latest revision by default, can target an explicit
 * revision, and skips documents whose `expiresAt` has passed (injectable clock).
 * Passages keep safe metadata (updatedAt/expiresAt/version) for citations.
 */
import { AppError } from '../contracts/errors.js'
import {
  DocumentRevisionConflict,
  type Knowledge,
  type Passage,
} from '../contracts/knowledge.js'
import { identity, type Principal } from '../contracts/principal.js'
import { keywords, splitDocument, type Chunk } from './chunking.js'

export interface VersionedDocumentInput {
  tenant: string
  id: string
  revision: string
  markdown: string
  readers?: readonly string[]
  updatedAt?: string | number | Date
  expiresAt?: string | number | Date | null
  version?: string
  [key: string]: unknown
}

export interface VersionMetadata {
  id: string
  revision: string
  updatedAt: string
  expiresAt?: string
  version?: string
}

export interface VersionedSearchOptions {
  revision?: string
  version?: string
  at?: string | number | Date
  now?: string | number | Date
  includeExpired?: boolean
}

export interface VersionedKnowledge extends Knowledge {
  upsert(document: VersionedDocumentInput, expectedRevision?: string): void
  remove(tenant: string, id: string, expectedRevision: string): boolean
  search(query: string, who: Principal, limit?: number, options?: VersionedSearchOptions | string | AbortSignal): Promise<Passage[]>
  reload(ids: readonly string[], who: Principal, options?: VersionedSearchOptions): Promise<Passage[]>
  versions(id: string, tenant?: string): VersionMetadata[]
  getVersion(id: string, revision?: string, tenant?: string): (VersionMetadata & { markdown: string; readers?: string[] }) | undefined
  now(): number
}

export interface VersionedKnowledgeOptions {
  now?: () => number | string | Date
  docs?: readonly VersionedDocumentInput[]
  documents?: readonly VersionedDocumentInput[]
}

interface VersionEntry {
  revision: string
  chunks: Chunk[]
  readers?: Set<string>
  updatedAt: number
  expiresAt?: number
  version?: string
  markdown: string
  extra: Record<string, unknown>
}

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function text(value: unknown, detail: string, max = 200_000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function parseTime(value: unknown, detail: string): number | undefined {
  if (value === undefined) return undefined
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) invalid(detail)
    return value.getTime()
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  invalid(detail)
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function resolveNow(raw: unknown): number | string | Date {
  if (typeof raw === 'function') return (raw as () => number | string | Date)()
  return raw as number | string | Date
}

const META_KEYS = new Set(['tenant', 'id', 'revision', 'markdown', 'readers', 'updatedAt', 'expiresAt', 'version'])

function normalizeDoc(input: unknown): {
  tenant: string
  id: string
  revision: string
  markdown: string
  readers?: string[]
  updatedAt?: number
  expiresAt?: number
  version?: string
  extra: Record<string, unknown>
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Invalid versioned document')
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (META_KEYS.has(key)) continue
    const value = record[key]
    if (typeof value === 'string' ? value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)
      : typeof value !== 'number' && typeof value !== 'boolean' && value !== null && typeof value !== 'object') invalid('Invalid document metadata')
  }
  const tenant = text(record.tenant, 'Invalid document tenant', 256)
  const id = text(record.id, 'Invalid document id', 256)
  const revision = text(record.revision, 'Invalid document revision', 256)
  const markdown = text(record.markdown, 'Invalid document markdown', 2_000_000)
  let readers: string[] | undefined
  if (record.readers !== undefined) {
    if (!Array.isArray(record.readers) || record.readers.length > 10_000) invalid('Invalid document readers')
    readers = []
    for (const reader of record.readers) {
      if (typeof reader !== 'string' || !reader.trim() || reader.length > 256 || /[\u0000-\u001f\u007f]/.test(reader)) invalid('Invalid document readers')
      if (!readers.includes(reader)) readers.push(reader)
    }
  }
  const updatedAt = record.updatedAt === undefined ? undefined : parseTime(record.updatedAt, 'Invalid document updatedAt')
  const expiresAt = record.expiresAt === undefined || record.expiresAt === null ? undefined : parseTime(record.expiresAt, 'Invalid document expiresAt')
  if (updatedAt !== undefined && expiresAt !== undefined && expiresAt < updatedAt) invalid('Document expires before it was updated')
  const version = record.version === undefined ? undefined : text(record.version, 'Invalid document version', 256)
  const extra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) if (!META_KEYS.has(key)) extra[key] = value
  return {
    tenant, id, revision, markdown,
    ...(readers !== undefined && { readers }),
    ...(updatedAt !== undefined && { updatedAt }),
    ...(expiresAt !== undefined && { expiresAt }),
    ...(version !== undefined && { version }),
    extra,
  }
}

function metadata(entry: { id: string; revision: string; updatedAt: number; expiresAt?: number; version?: string; extra: Record<string, unknown> }): VersionMetadata & Record<string, unknown> {
  return {
    ...entry.extra,
    id: entry.id,
    revision: entry.revision,
    updatedAt: iso(entry.updatedAt),
    ...(entry.expiresAt !== undefined && { expiresAt: iso(entry.expiresAt) }),
    version: entry.version ?? entry.revision,
  }
}

function passageOf(chunk: Chunk, entry: VersionEntry): Passage {
  return {
    ...entry.extra,
    id: chunk.id,
    revision: chunk.revision,
    text: chunk.text,
    updatedAt: iso(entry.updatedAt),
    ...(entry.expiresAt !== undefined && { expiresAt: iso(entry.expiresAt) }),
    version: entry.version ?? entry.revision,
  } as Passage
}

function resolveSearchOptions(raw: unknown): Required<Pick<VersionedSearchOptions, 'includeExpired'>> & VersionedSearchOptions {
  if (raw === undefined) return { includeExpired: false }
  if (raw instanceof AbortSignal) {
    if (raw.aborted) throw new AppError('ABORTED')
    return { includeExpired: false }
  }
  if (typeof raw === 'string') return { revision: raw, includeExpired: false }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('Invalid versioned search options')
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!['revision', 'version', 'at', 'now', 'includeExpired'].includes(key)) invalid('Invalid versioned search options')
  }
  if (record.revision !== undefined && (typeof record.revision !== 'string' || !record.revision.trim())) invalid('Invalid revision')
  if (record.version !== undefined && (typeof record.version !== 'string' || !record.version.trim())) invalid('Invalid version')
  if (record.includeExpired !== undefined && typeof record.includeExpired !== 'boolean') invalid('Invalid includeExpired')
  return {
    ...(record.revision !== undefined && { revision: record.revision as string }),
    ...(record.version !== undefined && { version: record.version as string }),
    ...(record.at !== undefined && { at: record.at as string | number | Date }),
    ...(record.now !== undefined && { now: record.now as string | number | Date }),
    includeExpired: record.includeExpired === true,
  }
}

function searchLimit(limit: unknown): number {
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 50) invalid('Invalid search limit')
  return limit as number
}

/** Create a versioned, expiring Knowledge store with fake-clock support. */
export function createVersionedKnowledge(options: VersionedKnowledgeOptions | readonly VersionedDocumentInput[] = {}): VersionedKnowledge {
  const initial = Array.isArray(options) ? options : (options as VersionedKnowledgeOptions)
  if (!Array.isArray(options)) {
    if (!options || typeof options !== 'object') invalid('Invalid versioned knowledge options')
    for (const key of Object.keys(options as Record<string, unknown>)) {
      if (!['now', 'docs', 'documents'].includes(key)) invalid('Invalid versioned knowledge options')
    }
    if ((options as VersionedKnowledgeOptions).now !== undefined && typeof (options as VersionedKnowledgeOptions).now !== 'function')
      invalid('Invalid versioned knowledge clock')
  }
  const clock = Array.isArray(options) ? Date.now : ((options as VersionedKnowledgeOptions).now ?? Date.now)
  const currentNow = (): number => {
    const value = clock()
    const ms = parseTime(value, 'Invalid versioned knowledge clock')
    if (ms === undefined) invalid('Invalid versioned knowledge clock')
    return ms
  }
  const tenants = new Map<string, Map<string, VersionEntry[]>>()
  const index: VersionedKnowledge = {
    now: currentNow,
    upsert(input, expectedRevision) {
      const doc = normalizeDoc(input)
      if (expectedRevision !== undefined && (typeof expectedRevision !== 'string' || !expectedRevision.trim()))
        invalid('Invalid expected revision')
      const docs = tenants.get(doc.tenant) ?? new Map<string, VersionEntry[]>()
      const history = docs.get(doc.id) ?? []
      const current = history[history.length - 1]
      if (current) {
        if (expectedRevision !== current.revision || doc.revision === current.revision) throw new DocumentRevisionConflict()
        if (history.some((entry) => entry.revision === doc.revision)) throw new DocumentRevisionConflict()
      } else if (expectedRevision !== undefined) {
        throw new DocumentRevisionConflict()
      }
      const readers = doc.readers === undefined ? current?.readers : new Set(doc.readers)
      const now = currentNow()
      const updatedAt = doc.updatedAt ?? now
      if (doc.expiresAt !== undefined && doc.expiresAt < updatedAt) invalid('Document expires before it was updated')
      // Build before attaching so malformed Markdown leaves the history intact.
      const chunks = splitDocument({ tenant: doc.tenant, id: doc.id, revision: doc.revision, markdown: doc.markdown })
      history.push({
        revision: doc.revision,
        chunks,
        ...(readers !== undefined && { readers }),
        updatedAt,
        ...(doc.expiresAt !== undefined && { expiresAt: doc.expiresAt }),
        ...(doc.version !== undefined && { version: doc.version }),
        markdown: doc.markdown,
        extra: doc.extra,
      })
      docs.set(doc.id, history)
      tenants.set(doc.tenant, docs)
    },
    remove(tenant, id, expectedRevision) {
      if (typeof tenant !== 'string' || !tenant.trim() || typeof id !== 'string' || !id.trim() ||
          typeof expectedRevision !== 'string' || !expectedRevision.trim()) invalid('Document key and revision required')
      const docs = tenants.get(tenant)
      const history = docs?.get(id)
      if (!docs || !history?.length) return false
      if (history[history.length - 1].revision !== expectedRevision) throw new DocumentRevisionConflict()
      docs.delete(id)
      if (!docs.size) tenants.delete(tenant)
      return true
    },
    async search(query, who, limit = 5, searchOptions) {
      const { tenant, user } = identity(who)
      const terms = typeof query === 'string' ? keywords(query) : new Set<string>()
      const max = searchLimit(limit)
      if (!terms.size) invalid('Expected searchable terms')
      const resolved = resolveSearchOptions(searchOptions)
      const at = resolved.at !== undefined ? parseTime(resolved.at, 'Invalid versioned search time') : undefined
      const now = at ?? (resolved.now !== undefined ? parseTime(resolved.now, 'Invalid versioned search time') : currentNow())
      if (now === undefined) invalid('Invalid versioned search time')
      const wantedRevision = resolved.revision ?? resolved.version
      const matches: { passage: Passage; score: number }[] = []
      scan: for (const history of tenants.get(tenant)?.values() ?? []) {
        if (!history.length) continue
        const entry = wantedRevision !== undefined
          ? history.find((candidate) => candidate.revision === wantedRevision || candidate.version === wantedRevision)
          : history[history.length - 1]
        if (!entry) continue
        if (!resolved.includeExpired && entry.expiresAt !== undefined && now >= entry.expiresAt) continue
        if (entry.readers && !entry.readers.has(user)) continue
        for (const chunk of entry.chunks) {
          let score = 0
          for (const term of terms) if (chunk.terms.has(term)) score++
          if (!score || (matches.length === max && score <= matches[max - 1].score)) continue
          let lo = 0
          let hi = matches.length
          while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (matches[mid].score >= score) lo = mid + 1
            else hi = mid
          }
          if (matches.length === max) matches.pop()
          matches.splice(lo, 0, { passage: passageOf(chunk, entry), score })
          if (matches.length === max && matches[max - 1].score === terms.size) break scan
        }
      }
      return matches.map(({ passage }) => passage)
    },
    async reload(ids, who, searchOptions) {
      const { tenant, user } = identity(who)
      if (!Array.isArray(ids) || ids.length > 50) invalid('Invalid reload ids')
      const docs = tenants.get(tenant)
      const resolved = resolveSearchOptions(searchOptions)
      const at = resolved.at !== undefined ? parseTime(resolved.at, 'Invalid versioned search time') : undefined
      const now = at ?? (resolved.now !== undefined ? parseTime(resolved.now, 'Invalid versioned search time') : currentNow())
      if (now === undefined) invalid('Invalid versioned search time')
      const wantedRevision = resolved.revision ?? resolved.version
      const passages: Passage[] = []
      for (const id of ids) {
        const match = typeof id === 'string' && /^([\s\S]+)#p([1-9]\d*)$/.exec(id)
        if (!match || Number(match[2]) > 2147483647) invalid('Invalid reload id')
        const history = docs?.get(match[1])
        if (!history?.length) continue
        const entry = wantedRevision !== undefined
          ? history.find((candidate) => candidate.revision === wantedRevision || candidate.version === wantedRevision)
          : history[history.length - 1]
        if (!entry) continue
        if (entry.readers && !entry.readers.has(user)) continue
        if (!resolved.includeExpired && entry.expiresAt !== undefined && now >= entry.expiresAt) continue
        const chunk = entry.chunks[Number(match[2]) - 1]
        if (chunk) passages.push(passageOf(chunk, entry))
      }
      return passages
    },
    versions(id, tenant) {
      if (typeof id !== 'string' || !id.trim()) invalid('Invalid document id')
      let tenantKey = tenant
      let idKey = id
      // Accept (id, tenant) or (tenant, id) when unambiguous.
      if (tenantKey !== undefined && tenants.has(id) && !tenants.get(tenantKey)?.has(id)) {
        tenantKey = id
        idKey = tenant as string
      }
      if (tenantKey === undefined) {
        for (const [key, docs] of tenants) if (docs.has(idKey)) { tenantKey = key; break }
      }
      const history = tenantKey === undefined ? undefined : tenants.get(tenantKey)?.get(idKey)
      if (!history) return []
      return history.map((entry) => metadata({ id: idKey, ...entry }))
    },
    getVersion(id, revision, tenant) {
      if (typeof id !== 'string' || !id.trim()) invalid('Invalid document id')
      let tenantKey = tenant
      let idKey = id
      let rev = revision
      if (tenantKey !== undefined && tenants.has(id) && revision !== undefined && tenants.get(id)?.has(revision) && !tenants.get(tenantKey)?.has(id)) {
        // (tenant, id, revision) form.
        const nextTenant = id
        const nextId = revision as string
        const nextRev = tenant
        tenantKey = nextTenant
        idKey = nextId
        rev = nextRev
      }
      if (tenantKey === undefined) {
        for (const [key, docs] of tenants) if (docs.has(idKey)) { tenantKey = key; break }
      }
      const history = tenantKey === undefined ? undefined : tenants.get(tenantKey)?.get(idKey)
      if (!history?.length) return undefined
      const entry = rev === undefined ? history[history.length - 1] : history.find((candidate) => candidate.revision === rev)
      if (!entry) return undefined
      return {
        ...metadata({ id: idKey, ...entry }),
        markdown: entry.markdown,
        ...(entry.readers && { readers: [...entry.readers] }),
      }
    },
  }
  for (const doc of Array.isArray(initial) ? initial : ((initial as VersionedKnowledgeOptions).docs ?? (initial as VersionedKnowledgeOptions).documents ?? [])) {
    index.upsert(doc)
  }
  return index
}

export const versionedKnowledge = createVersionedKnowledge

export interface KnowledgeMetaOptions {
  now?: () => number | string | Date | number | string | Date
  versions?: Record<string, { updatedAt?: string | number | Date; expiresAt?: string | number | Date | null; version?: string }>
  docs?: Record<string, { updatedAt?: string | number | Date; expiresAt?: string | number | Date | null; version?: string }>
  metadata?: (passage: Passage) => { updatedAt?: string | number | Date; expiresAt?: string | number | Date | null; version?: string } | undefined
  updatedAt?: string | number | Date
  expiresAt?: string | number | Date | null
  version?: string
}

/** Wrap any Knowledge with per-document version/expiry metadata; expired passages are skipped. */
export function withKnowledgeMeta(knowledge: Knowledge, options: KnowledgeMetaOptions = {}): Knowledge {
  if (!knowledge || typeof knowledge !== 'object' || typeof knowledge.search !== 'function') invalid('Invalid knowledge')
  if (!options || typeof options !== 'object' || Array.isArray(options)) invalid('Invalid knowledge metadata options')
  for (const key of Object.keys(options)) {
    if (!['now', 'versions', 'docs', 'metadata', 'updatedAt', 'expiresAt', 'version'].includes(key)) invalid('Invalid knowledge metadata options')
  }
  const now = (): number => {
    const value = typeof options.now === 'function' ? options.now() : options.now ?? Date.now
    const ms = parseTime(value, 'Invalid metadata clock')
    if (ms === undefined) invalid('Invalid metadata clock')
    return ms
  }
  const global = {
    ...(options.updatedAt !== undefined && { updatedAt: options.updatedAt }),
    ...(options.expiresAt !== undefined && { expiresAt: options.expiresAt }),
    ...(options.version !== undefined && { version: options.version }),
  }
  const table = options.versions ?? options.docs
  if (table !== undefined && (!table || typeof table !== 'object' || Array.isArray(table))) invalid('Invalid knowledge metadata table')
  const metadataFor = (passage: Passage): Record<string, unknown> => {
    const docId = passage.id.replace(/#p[1-9]\d*$/, '')
    const fromFn = typeof options.metadata === 'function' ? options.metadata(passage) : undefined
    const fromTable = table?.[passage.id] ?? table?.[docId] ?? table?.[docId + ':' + passage.revision]
    const combined = { ...global, ...(fromTable ?? {}), ...(fromFn ?? {}) }
    const output: Record<string, unknown> = {}
    if (combined.updatedAt !== undefined) {
      const ms = parseTime(combined.updatedAt, 'Invalid metadata updatedAt')
      if (ms !== undefined) output.updatedAt = iso(ms)
    }
    if (combined.expiresAt !== undefined && combined.expiresAt !== null) {
      const ms = parseTime(combined.expiresAt, 'Invalid metadata expiresAt')
      if (ms !== undefined) output.expiresAt = iso(ms)
    }
    if (combined.version !== undefined) output.version = text(combined.version, 'Invalid metadata version', 256)
    return output
  }
  const active = (passage: Passage, at: number): boolean => {
    const meta = metadataFor(passage)
    if (typeof meta.expiresAt === 'string' && at >= Date.parse(meta.expiresAt)) return false
    return true
  }
  const reload = typeof knowledge.reload === 'function' ? knowledge.reload.bind(knowledge) : undefined
  return {
    ...(knowledge.revalidateHistory ? { revalidateHistory: true as const } : {}),
    ...(knowledge.bindingId !== undefined ? { bindingId: knowledge.bindingId } : {}),
    ...(reload ? { reload: async (ids, who) => {
      const rows = await reload(ids, who)
      return rows.filter((p) => active(p, now())).map((p) => ({ ...p, ...metadataFor(p) }))
    } } : {}),
    async search(query, who, limit = 5) {
      const rows = await knowledge.search(query, who, limit)
      const at = now()
      return rows.filter((p) => active(p, at)).map((p) => ({ ...p, ...metadataFor(p) }))
    },
  } as Knowledge
}

export const withVersionedKnowledge = withKnowledgeMeta
