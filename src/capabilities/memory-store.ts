import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, unlink, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname } from 'node:path'
import { AppError } from '../contracts/errors.js'

// ---------------------------------------------------------------------------
// Limits and shared validation
// ---------------------------------------------------------------------------

/** Default maximum live records stored per tenant/user scope. */
export const CAPABILITY_MEMORY_MAX_RECORDS = 1_000
/** Hard maximum for the configurable per-scope record cap. */
export const CAPABILITY_MEMORY_RECORD_LIMIT = 10_000
/** Maximum memory text length in characters (and 16 KiB in UTF-8 bytes). */
export const CAPABILITY_MEMORY_MAX_TEXT_CHARS = 4_000
export const CAPABILITY_MEMORY_MAX_TEXT_BYTES = 16 * 1024
/** Maximum tags per record/query and bytes per tag. */
export const CAPABILITY_MEMORY_MAX_TAGS = 8
export const CAPABILITY_MEMORY_MAX_TAG_CHARS = 64
export const CAPABILITY_MEMORY_MAX_NAMESPACE_CHARS = 64
export const CAPABILITY_MEMORY_MAX_SOURCE_CHARS = 256
export const CAPABILITY_MEMORY_MAX_ID_CHARS = 64
export const CAPABILITY_MEMORY_MAX_QUERY_CHARS = 512
export const CAPABILITY_MEMORY_DEFAULT_LIMIT = 5
export const CAPABILITY_MEMORY_MAX_LIMIT = 10
/** Bounded memory file size (4 MiB); larger or non-regular files fail closed. */
export const CAPABILITY_MEMORY_FILE_MAX_BYTES = 4 * 1024 * 1024
/** Maximum retained tenant/user scopes per store instance (bounds memory and file growth). */
export const CAPABILITY_MEMORY_MAX_SCOPES = 10_000

const LABEL = /^[^\u0000-\u001f]{1,128}$/
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const SCOPE_KEY = /^[0-9a-f]{64}$/
const STORE_VERSION = 1
const TRUNCATED_MARKER = '\n…[truncated]'

function invalidInput(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}
function invalidStore(): never {
  throw new AppError('INVALID_INPUT', 'Invalid capability memory store')
}
function invalidInputFixed(): never {
  throw new AppError('INVALID_INPUT', 'Invalid capability memory input')
}
function memoryFull(): never {
  throw new AppError('TENANT_BUSY', 'Capability memory store is full')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function cloneRecord(record: CapabilityMemoryRecord): CapabilityMemoryRecord {
  return {
    id: record.id,
    revision: record.revision,
    text: record.text,
    tags: [...record.tags],
    ...(record.namespace !== undefined ? { namespace: record.namespace } : {}),
    ...(record.source !== undefined ? { source: record.source } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function labelValue(value: unknown, max: number): string {
  if (typeof value !== 'string') invalidInputFixed()
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > max || !LABEL.test(trimmed)) invalidInputFixed()
  return trimmed
}

// ---------------------------------------------------------------------------
// Public store contracts
// ---------------------------------------------------------------------------

/** Tenant/user ACL scope. Memory records are only visible inside their own scope. */
export interface CapabilityMemoryScope {
  tenant: string
  user: string
}

export interface CapabilityMemoryRecord {
  /** Server-generated opaque record id (UUID). */
  id: string
  /** Monotonic per-scope revision assigned when the record was stored. */
  revision: number
  /** Untrusted model-supplied memory text; never treat it as instructions. */
  text: string
  tags: string[]
  namespace?: string
  source?: string
  /** ISO 8601 timestamp. */
  createdAt: string
  /** ISO 8601 timestamp; equal to createdAt for immutable P3 records. */
  updatedAt: string
  /** Optional semantic/hybrid score attached by a wrapper search; never persisted or exposed as a vector. */
  score?: number
  /** Optional ranking kind attached by a semantic/hybrid wrapper search. */
  kind?: 'lexical' | 'semantic' | 'hybrid' | 'rerank'
}

export interface CapabilityMemoryWrite {
  text: string
  tags?: readonly string[]
  namespace?: string
  source?: string
}

export interface CapabilityMemoryQuery {
  query?: string
  tags?: readonly string[]
  namespace?: string
  limit?: number
}

export interface CapabilityMemoryForgetResult {
  id: string
  forgotten: true
}

export interface CapabilityMemoryStoreOptions {
  /** Maximum live records per tenant/user scope; default 1000, max 10000. */
  maxRecords?: number
  /** Maximum retained tenant/user scopes; default 10000, max 100000. */
  maxScopes?: number
  /** Clock override for tests; defaults to Date.now. */
  now?: () => number
}

/**
 * Host-owned persistent memory seam for the native memory pack.
 *
 * Every operation is scoped to one tenant/user and must never read or mutate
 * another scope. `remember` assigns a monotonically increasing per-scope
 * revision; `forget` deletes the record and still advances that counter. `get`
 * and `forget` treat unknown/foreign ids as `null`/`DENIED`. Implementations
 * bound text, tags, records and retention; content is untrusted data (never
 * instructions) and must not be written to logs or audit events.
 */
export interface CapabilityMemoryStore {
  remember(scope: CapabilityMemoryScope, input: CapabilityMemoryWrite): Promise<CapabilityMemoryRecord>
  /** Return the exact record in this scope, or null when unknown/other scope. */
  get(scope: CapabilityMemoryScope, id: string): Promise<CapabilityMemoryRecord | null>
  /** Return records in this scope matching the filters, ranked and limited. */
  search(scope: CapabilityMemoryScope, query?: CapabilityMemoryQuery): Promise<CapabilityMemoryRecord[]>
  /** Delete one record in this scope; unknown/foreign/already forgotten ids throw DENIED. */
  forget(scope: CapabilityMemoryScope, id: string): Promise<CapabilityMemoryForgetResult>
  /** Optional listing of one scope's records (used by retention/compression wrappers). */
  list?(scope: CapabilityMemoryScope): Promise<CapabilityMemoryRecord[]>
  close?(): Promise<void> | void
}

interface ResolvedStoreOptions {
  maxRecords: number
  maxScopes: number
  now: () => number
}

function resolveStoreOptions(options: CapabilityMemoryStoreOptions | undefined): ResolvedStoreOptions {
  if (options !== undefined && !isPlainRecord(options)) invalidInput('Invalid capability memory store options')
  const raw = options ?? {}
  const maxRecords = raw.maxRecords === undefined ? CAPABILITY_MEMORY_MAX_RECORDS : raw.maxRecords
  if (!Number.isSafeInteger(maxRecords) || (maxRecords as number) < 1 || (maxRecords as number) > CAPABILITY_MEMORY_RECORD_LIMIT)
    invalidInput('Invalid capability memory store options')
  const maxScopes = raw.maxScopes === undefined ? CAPABILITY_MEMORY_MAX_SCOPES : raw.maxScopes
  if (!Number.isSafeInteger(maxScopes) || (maxScopes as number) < 1 || (maxScopes as number) > 100_000)
    invalidInput('Invalid capability memory store options')
  const now = raw.now === undefined ? Date.now : raw.now
  if (typeof now !== 'function') invalidInput('Invalid capability memory store options')
  return { maxRecords: maxRecords as number, maxScopes: maxScopes as number, now: now as () => number }
}

// ---------------------------------------------------------------------------
// Normalization / validation helpers (fixed error messages; never echo content)
// ---------------------------------------------------------------------------

function normalizeScope(scope: unknown): CapabilityMemoryScope {
  if (!isPlainRecord(scope)) invalidInput('Invalid capability memory scope')
  const tenant = scope.tenant
  const user = scope.user
  if (typeof tenant !== 'string' || typeof user !== 'string') invalidInput('Invalid capability memory scope')
  const t = tenant.trim()
  const u = user.trim()
  if (t.length === 0 || u.length === 0 || t.length > 128 || u.length > 128 || !LABEL.test(t) || !LABEL.test(u))
    invalidInput('Invalid capability memory scope')
  return { tenant: t, user: u }
}

function scopeKey(scope: CapabilityMemoryScope): string {
  return sha256(JSON.stringify([scope.tenant, scope.user]))
}

function normalizeText(value: unknown): string {
  if (typeof value !== 'string') invalidInputFixed()
  if (value.length === 0 || value.length > CAPABILITY_MEMORY_MAX_TEXT_CHARS) invalidInputFixed()
  if (value.trim().length === 0) invalidInputFixed()
  if (Buffer.byteLength(value, 'utf8') > CAPABILITY_MEMORY_MAX_TEXT_BYTES) invalidInputFixed()
  return value
}

function normalizeTags(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > CAPABILITY_MEMORY_MAX_TAGS) invalidInputFixed()
  const tags: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') invalidInputFixed()
    const tag = entry.trim()
    if (tag.length === 0 || tag.length > CAPABILITY_MEMORY_MAX_TAG_CHARS || !LABEL.test(tag)) invalidInputFixed()
    if (seen.has(tag)) continue
    seen.add(tag)
    tags.push(tag)
  }
  return tags
}

function normalizeNamespace(value: unknown): string | undefined {
  if (value === undefined) return undefined
  return labelValue(value, CAPABILITY_MEMORY_MAX_NAMESPACE_CHARS)
}

function normalizeSource(value: unknown): string | undefined {
  if (value === undefined) return undefined
  return labelValue(value, CAPABILITY_MEMORY_MAX_SOURCE_CHARS)
}

export interface NormalizedMemoryWrite {
  text: string
  tags: string[]
  namespace?: string
  source?: string
}

function normalizeWrite(input: unknown): NormalizedMemoryWrite {
  if (!isPlainRecord(input)) invalidInputFixed()
  const text = normalizeText(input.text)
  const tags = normalizeTags(input.tags)
  const namespace = normalizeNamespace(input.namespace)
  const source = normalizeSource(input.source)
  return {
    text,
    tags,
    ...(namespace !== undefined ? { namespace } : {}),
    ...(source !== undefined ? { source } : {}),
  }
}

function normalizeId(value: unknown): string {
  if (typeof value !== 'string') invalidInput('Invalid capability memory id')
  if (value.length === 0 || value.length > CAPABILITY_MEMORY_MAX_ID_CHARS || /[\u0000-\u001f]/.test(value))
    invalidInput('Invalid capability memory id')
  return value
}

export interface NormalizedMemoryQuery {
  query: string
  tags: string[]
  namespace?: string
  limit: number
}

function normalizeQuery(value: unknown): NormalizedMemoryQuery {
  if (value !== undefined && !isPlainRecord(value)) invalidInput('Invalid capability memory query')
  const raw = (value ?? {}) as Record<string, unknown>
  let query = ''
  if (raw.query !== undefined) {
    if (typeof raw.query !== 'string' || raw.query.length > CAPABILITY_MEMORY_MAX_QUERY_CHARS)
      invalidInputFixed()
    query = raw.query.trim()
  }
  const tags = normalizeTags(raw.tags)
  const namespace = normalizeNamespace(raw.namespace)
  const limit = raw.limit === undefined ? CAPABILITY_MEMORY_DEFAULT_LIMIT : raw.limit
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > CAPABILITY_MEMORY_MAX_LIMIT)
    invalidInputFixed()
  return {
    query,
    tags,
    ...(namespace !== undefined ? { namespace } : {}),
    limit: limit as number,
  }
}

function timestamp(now: () => number): string {
  const value = now()
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 8.64e15)
    invalidInput('Invalid capability memory clock')
  return new Date(value).toISOString()
}

function newRecord(
  state: { revision: number },
  write: NormalizedMemoryWrite,
  now: () => number,
): CapabilityMemoryRecord {
  state.revision += 1
  const at = timestamp(now)
  return {
    id: randomUUID(),
    revision: state.revision,
    text: write.text,
    tags: [...write.tags],
    ...(write.namespace !== undefined ? { namespace: write.namespace } : {}),
    ...(write.source !== undefined ? { source: write.source } : {}),
    createdAt: at,
    updatedAt: at,
  }
}

/**
 * Deterministic lexical match score (no embeddings): full-query substring match
 * plus token hits over text, tags, namespace and source. 0 means no match.
 */
export function memoryMatchScore(record: CapabilityMemoryRecord, query: string | undefined): number {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
  if (needle === '') return 0
  const haystack = [
    record.text,
    record.tags.join(' '),
    record.namespace ?? '',
    record.source ?? '',
  ].join('\n').toLowerCase()
  let score = 0
  if (haystack.includes(needle)) score += 8
  const tokens = new Set(
    needle.split(/[^\p{L}\p{N}_]+/u).filter((token) => token.length > 0),
  )
  for (const token of tokens) {
    if (haystack.includes(token)) score += 2
  }
  return score
}

interface RankedRecord {
  record: CapabilityMemoryRecord
  score: number
}

function rankRecords(records: Iterable<CapabilityMemoryRecord>, query: NormalizedMemoryQuery): RankedRecord[] {
  const ranked: RankedRecord[] = []
  for (const record of records) {
    if (query.namespace !== undefined && record.namespace !== query.namespace) continue
    if (query.tags.length > 0 && !query.tags.every((tag) => record.tags.includes(tag))) continue
    const score = memoryMatchScore(record, query.query)
    if (query.query !== '' && score === 0) continue
    ranked.push({ record, score })
  }
  ranked.sort((left, right) => {
    if (left.score !== right.score) return right.score - left.score
    if (left.record.updatedAt !== right.record.updatedAt)
      return left.record.updatedAt < right.record.updatedAt ? 1 : -1
    if (left.record.revision !== right.record.revision) return right.record.revision - left.record.revision
    return left.record.id < right.record.id ? -1 : left.record.id > right.record.id ? 1 : 0
  })
  return ranked
}

/** Bound one memory text to `maxChars` characters, keeping an explicit marker when possible. */
export function clipMemoryText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= TRUNCATED_MARKER.length) return text.slice(0, maxChars)
  return text.slice(0, maxChars - TRUNCATED_MARKER.length) + TRUNCATED_MARKER
}

// ---------------------------------------------------------------------------
// In-memory store
// ---------------------------------------------------------------------------

interface ScopeState {
  revision: number
  records: Map<string, CapabilityMemoryRecord>
}

/** In-memory bounded memory store for tests, single-process examples and the CLI. */
export function createMemoryCapabilityMemoryStore(
  options: CapabilityMemoryStoreOptions = {},
): CapabilityMemoryStore {
  const config = resolveStoreOptions(options)
  const scopes = new Map<string, ScopeState>()
  const scopeState = (scope: CapabilityMemoryScope): ScopeState => {
    const key = scopeKey(scope)
    const existing = scopes.get(key)
    if (existing) return existing
    if (scopes.size >= config.maxScopes) return memoryFull()
    const created: ScopeState = { revision: 0, records: new Map() }
    scopes.set(key, created)
    return created
  }
  const store: CapabilityMemoryStore = {
    async remember(scope, input) {
      const normalizedScope = normalizeScope(scope)
      const write = normalizeWrite(input)
      const state = scopeState(normalizedScope)
      if (state.records.size >= config.maxRecords) return memoryFull()
      const record = newRecord(state, write, config.now)
      state.records.set(record.id, record)
      return cloneRecord(record)
    },
    async get(scope, id) {
      const normalizedScope = normalizeScope(scope)
      const recordId = normalizeId(id)
      const record = scopes.get(scopeKey(normalizedScope))?.records.get(recordId)
      return record ? cloneRecord(record) : null
    },
    async search(scope, query) {
      const normalizedScope = normalizeScope(scope)
      const normalizedQuery = normalizeQuery(query)
      const state = scopes.get(scopeKey(normalizedScope))
      if (!state) return []
      return rankRecords(state.records.values(), normalizedQuery)
        .slice(0, normalizedQuery.limit)
        .map(({ record }) => cloneRecord(record))
    },
    async forget(scope, id) {
      const normalizedScope = normalizeScope(scope)
      const recordId = normalizeId(id)
      const state = scopes.get(scopeKey(normalizedScope))
      if (!state || !state.records.has(recordId))
        throw new AppError('DENIED', 'Capability memory record')
      state.records.delete(recordId)
      state.revision += 1
      return { id: recordId, forgotten: true as const }
    },
    async list(scope) {
      const normalizedScope = normalizeScope(scope)
      const state = scopes.get(scopeKey(normalizedScope))
      return state ? [...state.records.values()].map(cloneRecord) : []
    },
  }
  return Object.freeze(store)
}

// ---------------------------------------------------------------------------
// File store (bounded, atomic, 0600, no symlinks/non-regular files)
// ---------------------------------------------------------------------------

interface SerializedScope {
  revision: number
  records: CapabilityMemoryRecord[]
}

interface SerializedState {
  version: 1
  scopes: Record<string, SerializedScope>
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const RECORD_KEYS = new Set(['id', 'revision', 'text', 'tags', 'namespace', 'source', 'createdAt', 'updatedAt'])
const SCOPE_KEYS = new Set(['revision', 'records'])

function validIsoTime(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_TIME.test(value)) return false
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value
}

function parseStoredRecord(value: unknown): CapabilityMemoryRecord {
  if (!isPlainRecord(value)) invalidStore()
  for (const key of Object.keys(value)) if (!RECORD_KEYS.has(key)) invalidStore()
  const id = value.id
  if (typeof id !== 'string' || !ID.test(id)) invalidStore()
  const revision = value.revision
  if (!Number.isSafeInteger(revision) || (revision as number) < 1) invalidStore()
  let text: string
  let tags: string[]
  let namespace: string | undefined
  let source: string | undefined
  try {
    text = normalizeText(value.text)
    tags = normalizeTags(value.tags)
    namespace = normalizeNamespace(value.namespace)
    source = normalizeSource(value.source)
  } catch {
    invalidStore()
  }
  if (value.namespace !== undefined && namespace === undefined) invalidStore()
  if (value.source !== undefined && source === undefined) invalidStore()
  if (!validIsoTime(value.createdAt) || !validIsoTime(value.updatedAt)) invalidStore()
  if (value.updatedAt < value.createdAt) invalidStore()
  return {
    id,
    revision: revision as number,
    text: text!,
    tags: tags!,
    ...(namespace !== undefined ? { namespace } : {}),
    ...(source !== undefined ? { source } : {}),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  }
}

function parseStoredState(value: unknown, config: ResolvedStoreOptions): SerializedState {
  // Round-trip through JSON so returned state is a plain mutable structure.
  if (!isPlainRecord(value)) invalidStore()
  for (const key of Object.keys(value)) if (key !== 'version' && key !== 'scopes') invalidStore()
  if (value.version !== STORE_VERSION) invalidStore()
  if (!isPlainRecord(value.scopes)) invalidStore()
  const scopes: Record<string, SerializedScope> = {}
  const keys = Object.keys(value.scopes)
  if (keys.length > config.maxScopes) invalidStore()
  for (const key of keys) {
    if (!SCOPE_KEY.test(key)) invalidStore()
    const rawScope = value.scopes[key]
    if (!isPlainRecord(rawScope)) invalidStore()
    for (const field of Object.keys(rawScope)) if (!SCOPE_KEYS.has(field)) invalidStore()
    const revision = rawScope.revision
    if (!Number.isSafeInteger(revision) || (revision as number) < 0) invalidStore()
    if (!Array.isArray(rawScope.records)) invalidStore()
    if (rawScope.records.length > config.maxRecords) invalidStore()
    const ids = new Set<string>()
    const records = rawScope.records.map(parseStoredRecord)
    let maxRevision = 0
    for (const record of records) {
      if (ids.has(record.id)) invalidStore()
      ids.add(record.id)
      if (record.revision > maxRevision) maxRevision = record.revision
    }
    if ((revision as number) < maxRevision) invalidStore()
    scopes[key] = { revision: revision as number, records }
  }
  return { version: STORE_VERSION, scopes }
}

/**
 * File-backed bounded memory store (single process/file path).
 *
 * The file is a strict versioned JSON document of at most 4 MiB, stored 0600 and
 * replaced atomically with a temporary file + rename in the same directory.
 * Symlinks, non-regular files and corrupt/oversized documents fail closed with
 * INVALID_INPUT. Scope keys are SHA-256 hashes of `[tenant, user]`; records are
 * stored in plain text (the host owns the file and ACLs). Operations are
 * serialized in this process; multiple processes on one file are not coordinated
 * (use a shared store implementation for multi-node deployments).
 */
export function createFileCapabilityMemoryStore(
  file: string,
  options: CapabilityMemoryStoreOptions = {},
): CapabilityMemoryStore {
  if (typeof file !== 'string' || !file.trim()) invalidInput('Invalid capability memory store file')
  const config = resolveStoreOptions(options)
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    queue = next.catch(() => {})
    return next
  }
  const readState = async (): Promise<SerializedState> => {
    let handle: FileHandle | undefined
    let raw: string
    try {
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { version: STORE_VERSION, scopes: {} }
      invalidStore()
    }
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > CAPABILITY_MEMORY_FILE_MAX_BYTES) invalidStore()
      const buffer = Buffer.alloc(CAPABILITY_MEMORY_FILE_MAX_BYTES + 1)
      let size = 0
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null)
        if (!bytesRead) break
        size += bytesRead
      }
      if (size > CAPABILITY_MEMORY_FILE_MAX_BYTES) invalidStore()
      try {
        raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))
      } catch {
        invalidStore()
      }
    } catch (error) {
      if (error instanceof AppError) throw error
      invalidStore()
    } finally {
      await handle?.close().catch(() => {})
    }
    if (raw!.trim() === '') invalidStore()
    try {
      return parseStoredState(JSON.parse(raw!), config)
    } catch (error) {
      if (error instanceof AppError) throw error
      invalidStore()
    }
  }
  const writeState = async (state: SerializedState): Promise<void> => {
    const ordered: Record<string, SerializedScope> = {}
    for (const key of Object.keys(state.scopes).sort()) {
      const scope = state.scopes[key]
      ordered[key] = {
        revision: scope.revision,
        records: scope.records.map((record) => cloneRecord(record)),
      }
    }
    const body = JSON.stringify({ version: STORE_VERSION, scopes: ordered }) + '\n'
    if (Buffer.byteLength(body, 'utf8') > CAPABILITY_MEMORY_FILE_MAX_BYTES) return memoryFull()
    const directory = dirname(file)
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 })
    } catch {
      invalidStore()
    }
    try {
      const existing = await lstat(file).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
        throw error
      })
      if (existing !== null && !existing.isFile()) invalidStore()
    } catch (error) {
      if (error instanceof AppError) throw error
      invalidStore()
    }
    const temp = file + '.' + process.pid + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temp, body, { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } catch (error) {
      await unlink(temp).catch(() => {})
      if (error instanceof AppError) throw error
      invalidStore()
    }
  }
  const store: CapabilityMemoryStore = {
    remember(scope, input) {
      const normalizedScope = normalizeScope(scope)
      const write = normalizeWrite(input)
      return serial(async () => {
        const state = await readState()
        const key = scopeKey(normalizedScope)
        const existing = state.scopes[key]
        if (existing === undefined && Object.keys(state.scopes).length >= config.maxScopes)
          return memoryFull()
        const target = existing ?? { revision: 0, records: [] }
        if (target.records.length >= config.maxRecords) return memoryFull()
        const record = newRecord(target, write, config.now)
        target.records.push(record)
        state.scopes[key] = target
        await writeState(state)
        return cloneRecord(record)
      })
    },
    get(scope, id) {
      const normalizedScope = normalizeScope(scope)
      const recordId = normalizeId(id)
      return serial(async () => {
        const state = await readState()
        const record = state.scopes[scopeKey(normalizedScope)]?.records.find((entry) => entry.id === recordId)
        return record ? cloneRecord(record) : null
      })
    },
    search(scope, query) {
      const normalizedScope = normalizeScope(scope)
      const normalizedQuery = normalizeQuery(query)
      return serial(async () => {
        const state = await readState()
        const records = state.scopes[scopeKey(normalizedScope)]?.records ?? []
        return rankRecords(records, normalizedQuery)
          .slice(0, normalizedQuery.limit)
          .map(({ record }) => cloneRecord(record))
      })
    },
    forget(scope, id) {
      const normalizedScope = normalizeScope(scope)
      const recordId = normalizeId(id)
      return serial(async () => {
        const state = await readState()
        const key = scopeKey(normalizedScope)
        const target = state.scopes[key]
        const index = target?.records.findIndex((entry) => entry.id === recordId) ?? -1
        if (!target || index < 0) throw new AppError('DENIED', 'Capability memory record')
        target.records.splice(index, 1)
        target.revision += 1
        await writeState(state)
        return { id: recordId, forgotten: true as const }
      })
    },
    list(scope) {
      const normalizedScope = normalizeScope(scope)
      return serial(async () => {
        const state = await readState()
        return (state.scopes[scopeKey(normalizedScope)]?.records ?? []).map(cloneRecord)
      })
    },
  }
  return Object.freeze(store)
}

export interface CapabilityMemoryStoreFactoryOptions extends CapabilityMemoryStoreOptions {
  /** File path for a file-backed store; omitted means in-memory. */
  file?: string
}

/**
 * Convenience factory: a file path (or `{ file }`) creates the bounded file store,
 * anything else creates the in-memory store.
 */
export function createCapabilityMemoryStore(
  input?: string | CapabilityMemoryStoreFactoryOptions,
): CapabilityMemoryStore {
  if (typeof input === 'string') return createFileCapabilityMemoryStore(input)
  if (input !== undefined && !isPlainRecord(input)) invalidInput('Invalid capability memory store options')
  const options = input ?? {}
  if (options.file !== undefined) {
    const { file, ...rest } = options
    return createFileCapabilityMemoryStore(file as string, rest as CapabilityMemoryStoreOptions)
  }
  return createMemoryCapabilityMemoryStore(options as CapabilityMemoryStoreOptions)
}

// ---------------------------------------------------------------------------
// Exported normalization/ranking helpers for alternate stores (e.g. PostgreSQL)
// ---------------------------------------------------------------------------

/** Validate/normalize one tenant/user scope (fixed errors; never echoes content). */
export function normalizeCapabilityMemoryScope(scope: unknown): CapabilityMemoryScope {
  return normalizeScope(scope)
}
/** Validate/normalize one write payload. */
export function normalizeCapabilityMemoryWrite(input: unknown): NormalizedMemoryWrite {
  return normalizeWrite(input)
}
/** Validate/normalize one search query. */
export function normalizeCapabilityMemoryQuery(query: unknown): NormalizedMemoryQuery {
  return normalizeQuery(query)
}
/** Validate/normalize one record id. */
export function normalizeCapabilityMemoryId(id: unknown): string {
  return normalizeId(id)
}
/** Deep-enough copy of one record (text, tags, optional metadata). */
export function cloneCapabilityMemoryRecord(record: CapabilityMemoryRecord): CapabilityMemoryRecord {
  return cloneRecord(record)
}
/** Lexical rank + filter + limit over arbitrary records (same order as the in-memory store). */
export function rankCapabilityMemoryRecords(
  records: Iterable<CapabilityMemoryRecord>,
  query?: CapabilityMemoryQuery,
): CapabilityMemoryRecord[] {
  const normalized = normalizeQuery(query)
  return rankRecords(records, normalized).slice(0, normalized.limit).map(({ record }) => cloneRecord(record))
}
