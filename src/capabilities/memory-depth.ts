import { AppError } from '../contracts/errors.js'
import {
  cloneCapabilityMemoryRecord,
  memoryMatchScore,
  normalizeCapabilityMemoryId,
  normalizeCapabilityMemoryQuery,
  normalizeCapabilityMemoryScope,
  normalizeCapabilityMemoryWrite,
  rankCapabilityMemoryRecords,
  type CapabilityMemoryForgetResult,
  type CapabilityMemoryQuery,
  type CapabilityMemoryRecord,
  type CapabilityMemoryScope,
  type CapabilityMemoryStore,
  type CapabilityMemoryWrite,
  type NormalizedMemoryQuery,
} from './memory-store.js'

// ---------------------------------------------------------------------------
// Semantic / hybrid recall wrapper
// ---------------------------------------------------------------------------

/** Host-injected embedding function; vectors are never persisted or emitted. */
export type MemoryEmbedding = (text: string) => readonly number[] | Promise<readonly number[]>

export interface SemanticMemoryCandidate {
  record: CapabilityMemoryRecord
  /** Lexical match score (0 = no lexical match). */
  lexical: number
  /** Normalized cosine similarity in [0, 1]. */
  semantic: number
  /** Combined score before reranking. */
  score: number
}

/** Host-injected reranker; return one finite score per candidate (higher is better). */
export type MemoryRerank = (
  query: string,
  candidates: readonly SemanticMemoryCandidate[],
) => readonly number[] | Promise<readonly number[]>

export interface SemanticMemoryOptions {
  embed: MemoryEmbedding
  rerank?: MemoryRerank
  /** Combine lexical + vector scores; default true. Set false for pure vector similarity. */
  hybrid?: boolean
  /** Relative weights (default lexical 0.5 / semantic 0.5); normalized to sum 1. */
  weights?: { lexical?: number; semantic?: number }
  /** Required embedding vector length; when omitted vectors must be non-empty and equal length. */
  dimensions?: number
}

const MAX_EMBED_DIMENSIONS = 4096

function semanticInvalid(detail = 'Invalid semantic memory options'): never {
  throw new AppError('INVALID_INPUT', detail)
}

function embeddingError(): never {
  throw new AppError('RUNTIME_FAILED', 'Capability memory embedding failed')
}

function rerankError(): never {
  throw new AppError('RUNTIME_FAILED', 'Capability memory rerank failed')
}

function cosine(left: readonly number[], right: readonly number[]): number {
  let dot = 0
  let ln = 0
  let rn = 0
  for (let i = 0; i < left.length; i++) {
    dot += left[i]! * right[i]!
    ln += left[i]! * left[i]!
    rn += right[i]! * right[i]!
  }
  if (ln === 0 || rn === 0) return 0
  return dot / Math.sqrt(ln * rn)
}

/**
 * Wrap a memory store with optional semantic/hybrid recall.
 *
 * The wrapper is opt-in: existing lexical stores/providers are unchanged. Embeddings
 * are computed per search from record text and never stored, logged, audited or
 * returned; memory_search receives only `score`/`kind` metadata. `set` weights are
 * normalized to sum 1; hybrid combines normalized lexical (`min(1, lexical/16)`) and
 * normalized cosine (`(cos+1)/2`). `rerank` replaces the combined score with the
 * host scores (aligned by candidate index) and reports kind `rerank`. Embedding or
 * reranker failure, or a malformed vector/score, fails closed (`RUNTIME_FAILED` or
 * `INVALID_OUTPUT`) with fixed messages — there is no silent lexical fallback for a
 * failed semantic search. An empty query uses the lexical path (no embed call).
 * Without `list()` on the wrapped store, semantic search can only rerank the
 * wrapped store's lexical results (bounded by its query limit).
 */
export function createSemanticMemoryStore(
  store: CapabilityMemoryStore,
  options: SemanticMemoryOptions,
): CapabilityMemoryStore {
  if (!store || typeof store !== 'object' || typeof store.remember !== 'function' || typeof store.get !== 'function' || typeof store.search !== 'function' || typeof store.forget !== 'function')
    semanticInvalid('Invalid capability memory store')
  if (!options || typeof options !== 'object' || Array.isArray(options)) semanticInvalid()
  for (const key of Object.keys(options)) {
    if (!['embed', 'rerank', 'hybrid', 'weights', 'dimensions'].includes(key)) semanticInvalid()
  }
  if (typeof options.embed !== 'function') semanticInvalid()
  if (options.rerank !== undefined && typeof options.rerank !== 'function') semanticInvalid()
  if (options.hybrid !== undefined && typeof options.hybrid !== 'boolean') semanticInvalid()
  const hybrid = options.hybrid !== false
  let weights = { lexical: 0.5, semantic: 0.5 }
  if (options.weights !== undefined) {
    if (typeof options.weights !== 'object' || options.weights === null || Array.isArray(options.weights)) semanticInvalid()
    for (const key of Object.keys(options.weights)) if (!['lexical', 'semantic'].includes(key)) semanticInvalid()
    const lexical = options.weights.lexical ?? 0.5
    const semantic = options.weights.semantic ?? 0.5
    if (typeof lexical !== 'number' || typeof semantic !== 'number' || !Number.isFinite(lexical) || !Number.isFinite(semantic) || lexical < 0 || semantic < 0 || lexical + semantic <= 0)
      semanticInvalid()
    const total = lexical + semantic
    weights = { lexical: lexical / total, semantic: semantic / total }
  }
  let dimensions: number | undefined
  if (options.dimensions !== undefined) {
    if (!Number.isSafeInteger(options.dimensions) || options.dimensions < 1 || options.dimensions > MAX_EMBED_DIMENSIONS)
      semanticInvalid()
    dimensions = options.dimensions
  }

  async function vector(text: string): Promise<number[]> {
    let raw: unknown
    try {
      raw = await options.embed(text)
    } catch {
      embeddingError()
    }
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_EMBED_DIMENSIONS ||
        raw.some((value) => typeof value !== 'number' || !Number.isFinite(value)))
      throw new AppError('INVALID_OUTPUT', 'Capability memory embedding')
    if (dimensions !== undefined && raw.length !== dimensions)
      throw new AppError('INVALID_OUTPUT', 'Capability memory embedding')
    return [...(raw as number[])]
  }

  function scored(records: readonly CapabilityMemoryRecord[]): CapabilityMemoryRecord[] {
    return records.map((record) => {
      const lexical = memoryMatchScore(record, record.score === undefined ? undefined : undefined)
      return { ...cloneCapabilityMemoryRecord(record), ...(record.score !== undefined ? { score: record.score } : {}), ...(record.kind !== undefined ? { kind: record.kind } : {}) }
    })
  }

  return {
    async remember(scope, input) {
      return store.remember(scope, input)
    },
    async get(scope, id) {
      const record = await store.get(scope, id)
      return record ? cloneCapabilityMemoryRecord(record) : null
    },
    async search(scope, query) {
      const normalized: NormalizedMemoryQuery = normalizeCapabilityMemoryQuery(query)
      const base = store.list
        ? await store.list(scope)
        : await store.search(scope, query)
      const candidatesBase = base.filter((record) =>
        (normalized.namespace === undefined || record.namespace === normalized.namespace) &&
        normalized.tags.every((tag) => record.tags.includes(tag)))
      if (normalized.query === '') {
        const ranked = rankCapabilityMemoryRecords(candidatesBase, normalized)
        return ranked.map((record) => ({ ...cloneCapabilityMemoryRecord(record), score: memoryMatchScore(record, undefined), kind: 'lexical' as const }))
      }
      const queryVector = await vector(normalized.query)
      const candidates: SemanticMemoryCandidate[] = []
      for (const record of candidatesBase) {
        const recordVector = await vector(record.text)
        const lexical = memoryMatchScore(record, normalized.query)
        const semantic = (cosine(queryVector, recordVector) + 1) / 2
        const score = hybrid ? weights.lexical * Math.min(1, lexical / 16) + weights.semantic * semantic : semantic
        candidates.push({ record, lexical, semantic, score })
      }
      let ranked = candidates
      let kind: 'semantic' | 'hybrid' | 'rerank' = hybrid ? 'hybrid' : 'semantic'
      if (options.rerank !== undefined) {
        let raw: unknown
        try {
          raw = await options.rerank(normalized.query, candidates.map((candidate) => ({ ...candidate })))
        } catch {
          rerankError()
        }
        if (!Array.isArray(raw) || raw.length !== candidates.length ||
            raw.some((value) => typeof value !== 'number' || !Number.isFinite(value)))
          throw new AppError('INVALID_OUTPUT', 'Capability memory rerank')
        ranked = candidates.map((candidate, index) => ({ ...candidate, score: raw[index] as number }))
        kind = 'rerank'
      }
      ranked.sort((left, right) => {
        if (left.score !== right.score) return right.score - left.score
        if (left.record.updatedAt !== right.record.updatedAt)
          return left.record.updatedAt < right.record.updatedAt ? 1 : -1
        if (left.record.revision !== right.record.revision) return right.record.revision - left.record.revision
        return left.record.id < right.record.id ? -1 : left.record.id > right.record.id ? 1 : 0
      })
      return ranked.slice(0, normalized.limit).map(({ record, score }) => ({
        ...cloneCapabilityMemoryRecord(record), score, kind,
      }))
    },
    async forget(scope, id) {
      return store.forget(scope, id)
    },
    ...(store.list ? {
      async list(scope: CapabilityMemoryScope) {
        const records = await store.list!(scope)
        return records.map((record) => cloneCapabilityMemoryRecord(record))
      },
    } : {}),
    ...(store.close ? { close: () => store.close!() } : {}),
  }
}

// ---------------------------------------------------------------------------
// Retention / compression / ACL wrapper
// ---------------------------------------------------------------------------

export type MemoryAuthorizeAction = 'read' | 'write' | 'forget'

/**
 * Host ACL hook. The wrapped store already scopes every operation to the
 * caller's `{tenant, user}`; this hook can add sharing/role rules. Return true
 * to allow; any other result or a throw fails closed with DENIED.
 */
export type MemoryAuthorize = (
  principal: CapabilityMemoryScope,
  record: CapabilityMemoryRecord | null,
  action: MemoryAuthorizeAction,
) => boolean | Promise<boolean>

/** Host compression hook applied to writes before the wrapped store persists them. */
export type MemoryCompress = (
  write: CapabilityMemoryWrite,
  scope: CapabilityMemoryScope,
) => CapabilityMemoryWrite | Promise<CapabilityMemoryWrite>

export interface MemoryDepthOptions {
  /** Record TTL in milliseconds; expired records are hidden and removed by prune/expire. */
  ttlMs?: number
  /** Alias for ttlMs; provide at most one with a different value. */
  maxAgeMs?: number
  now?: () => number
  /** Per-scope record cap enforced by the wrapper (oldest records are pruned); 1..10000. */
  maxRecords?: number
  authorize?: MemoryAuthorize
  compress?: MemoryCompress
}

export interface MemoryDepthPruneResult {
  removed: number
  expired: number
  overLimit: number
}

export interface MemoryDepthStore extends CapabilityMemoryStore {
  /** Remove expired records and enforce maxRecords for the given scope (or all scopes seen by this wrapper). */
  prune(scope?: CapabilityMemoryScope): Promise<MemoryDepthPruneResult>
  /** Alias of prune(). */
  expire(scope?: CapabilityMemoryScope): Promise<MemoryDepthPruneResult>
}

const MAX_TTL = 10 * 365 * 24 * 60 * 60 * 1000

function depthInvalid(detail = 'Invalid memory depth options'): never {
  throw new AppError('INVALID_INPUT', detail)
}

function depthDenied(): never {
  throw new AppError('DENIED', 'Capability memory record')
}

/**
 * Wrap a memory store with retention TTL, a per-scope record cap, host
 * compression and a host ACL hook.
 *
 * - Retention: records older than `ttlMs`/`maxAgeMs` (based on `updatedAt` and
 *   the injected clock) are hidden from get/search/list and deleted by `prune()`;
 *   `prune(scope?)` removes expired records first, then the oldest records above
 *   `maxRecords`. `prune()` without a scope covers scopes this wrapper has seen
 *   (or the underlying store's `listScopes` when available) — pass a scope
 *   explicitly for scopes no operation has touched yet.
 * - Compression: `compress(write, scope)` runs on remember before persistence; a
 *   throw or malformed result fails closed (`RUNTIME_FAILED`/`INVALID_INPUT`)
 *   with fixed messages (no memory content).
 * - ACL: `authorize(scope, record|null, action)` is consulted for write (before
 *   compression), read (get/search/list) and forget; records remain owner-scoped
 *   by the underlying store. A false/non-true/throw result is DENIED. No ACL
 *   metadata is persisted; the hook can use tags/namespace/source/record ids.
 * - Errors never echo memory text, tags, queries or ids; there is no silent
 *   capture and no content in audit metadata.
 */
export function createMemoryDepthStore(
  store: CapabilityMemoryStore,
  options: MemoryDepthOptions = {},
): MemoryDepthStore {
  if (!store || typeof store !== 'object' || typeof store.remember !== 'function' || typeof store.get !== 'function' || typeof store.search !== 'function' || typeof store.forget !== 'function')
    depthInvalid('Invalid capability memory store')
  if (!options || typeof options !== 'object' || Array.isArray(options)) depthInvalid()
  for (const key of Object.keys(options)) {
    if (!['ttlMs', 'maxAgeMs', 'now', 'maxRecords', 'authorize', 'compress'].includes(key)) depthInvalid()
  }
  if (options.ttlMs !== undefined && options.maxAgeMs !== undefined && options.ttlMs !== options.maxAgeMs)
    depthInvalid()
  const ttl = options.ttlMs ?? options.maxAgeMs
  if (ttl !== undefined && (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > MAX_TTL)) depthInvalid()
  const now = options.now ?? Date.now
  if (typeof now !== 'function') depthInvalid()
  const maxRecords = options.maxRecords
  if (maxRecords !== undefined && (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > 10_000)) depthInvalid()
  if (options.authorize !== undefined && typeof options.authorize !== 'function') depthInvalid()
  if (options.compress !== undefined && typeof options.compress !== 'function') depthInvalid()
  const seenScopes = new Map<string, CapabilityMemoryScope>()

  function track(scope: CapabilityMemoryScope): CapabilityMemoryScope {
    const normalized = normalizeCapabilityMemoryScope(scope)
    seenScopes.set(JSON.stringify([normalized.tenant, normalized.user]), normalized)
    return normalized
  }
  function at(): number {
    const value = now()
    if (!Number.isFinite(value)) throw new AppError('RUNTIME_FAILED', 'Capability memory store unavailable')
    return value
  }
  function expired(record: CapabilityMemoryRecord, time: number): boolean {
    if (ttl === undefined) return false
    const updated = Date.parse(record.updatedAt)
    return !Number.isFinite(updated) || time - updated > ttl
  }
  async function allowed(scope: CapabilityMemoryScope, record: CapabilityMemoryRecord | null, action: MemoryAuthorizeAction): Promise<true> {
    if (options.authorize === undefined) return true
    let result: unknown
    try {
      result = await options.authorize(scope, record, action)
    } catch {
      depthDenied()
    }
    if (result !== true) depthDenied()
    return true
  }

  async function pruneScope(scope: CapabilityMemoryScope): Promise<MemoryDepthPruneResult> {
    const target = track(scope)
    const result: MemoryDepthPruneResult = { removed: 0, expired: 0, overLimit: 0 }
    if (!store.list) return result
    const time = at()
    const records = await store.list(target)
    const expiredRecords = records.filter((record) => expired(record, time))
    const live = records.filter((record) => !expired(record, time))
    let excess: CapabilityMemoryRecord[] = []
    if (maxRecords !== undefined && live.length > maxRecords) {
      excess = [...live].sort((left, right) => {
        if (left.updatedAt !== right.updatedAt) return left.updatedAt < right.updatedAt ? -1 : 1
        if (left.revision !== right.revision) return left.revision - right.revision
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
      }).slice(0, live.length - maxRecords)
    }
    for (const record of [...expiredRecords, ...excess]) {
      try {
        await store.forget(target, record.id)
        result.removed += 1
        if (expiredRecords.includes(record)) result.expired += 1
        else result.overLimit += 1
      } catch (error) {
        if (error instanceof AppError && error.code === 'DENIED') continue
        throw error
      }
    }
    return result
  }

  return {
    async remember(scope, input) {
      const target = track(scope)
      const write = normalizeCapabilityMemoryWrite(input)
      await allowed(target, null, 'write')
      let compressed = write
      if (options.compress !== undefined) {
        let raw: unknown
        try {
          raw = await options.compress(write, target)
        } catch {
          throw new AppError('RUNTIME_FAILED', 'Capability memory compression failed')
        }
        try {
          compressed = normalizeCapabilityMemoryWrite(raw)
        } catch {
          throw new AppError('INVALID_INPUT', 'Capability memory compression failed')
        }
      }
      const record = await store.remember(target, compressed)
      if (maxRecords !== undefined && store.list) await pruneScope(target)
      return cloneCapabilityMemoryRecord(record)
    },
    async get(scope, id) {
      const target = track(scope)
      const recordId = normalizeCapabilityMemoryId(id)
      const record = await store.get(target, recordId)
      if (record === null) return null
      if (expired(record, at())) return null
      await allowed(target, record, 'read')
      return cloneCapabilityMemoryRecord(record)
    },
    async search(scope, query) {
      const target = track(scope)
      const normalized: NormalizedMemoryQuery = normalizeCapabilityMemoryQuery(query)
      const time = at()
      const base = store.list ? await store.list(target) : await store.search(target, query)
      const candidates = base.filter((record) =>
        !expired(record, time) &&
        (normalized.namespace === undefined || record.namespace === normalized.namespace) &&
        normalized.tags.every((tag) => record.tags.includes(tag)))
      const visible: CapabilityMemoryRecord[] = []
      for (const record of candidates) {
        try {
          await allowed(target, record, 'read')
          visible.push(record)
        } catch (error) {
          if (error instanceof AppError && error.code === 'DENIED') continue
          throw error
        }
      }
      return rankCapabilityMemoryRecords(visible, normalized)
    },
    async forget(scope, id) {
      const target = track(scope)
      const recordId = normalizeCapabilityMemoryId(id)
      const existing = await store.get(target, recordId)
      if (existing !== null) await allowed(target, existing, 'forget')
      const result = await store.forget(target, recordId)
      return result satisfies CapabilityMemoryForgetResult
    },
    async prune(scope) {
      if (scope !== undefined) return pruneScope(scope)
      const result: MemoryDepthPruneResult = { removed: 0, expired: 0, overLimit: 0 }
      for (const target of [...seenScopes.values()]) {
        const part = await pruneScope(target)
        result.removed += part.removed
        result.expired += part.expired
        result.overLimit += part.overLimit
      }
      return result
    },
    async expire(scope) {
      return this.prune!(scope)
    },
    ...(store.list ? {
      async list(scope: CapabilityMemoryScope) {
        const target = track(scope)
        const time = at()
        const records = await store.list!(target)
        const visible: CapabilityMemoryRecord[] = []
        for (const record of records) {
          if (expired(record, time)) continue
          try {
            await allowed(target, record, 'read')
            visible.push(cloneCapabilityMemoryRecord(record))
          } catch (error) {
            if (error instanceof AppError && error.code === 'DENIED') continue
            throw error
          }
        }
        return visible
      },
    } : {}),
    ...(store.close ? { close: () => store.close!() } : {}),
  }
}

/** Convenience alias: a depth store with compression enabled (compress is required here). */
export function createCompressedMemory(
  store: CapabilityMemoryStore,
  options: MemoryDepthOptions & { compress: MemoryCompress },
): MemoryDepthStore {
  if (!options || typeof options.compress !== 'function') depthInvalid('Invalid memory depth options')
  return createMemoryDepthStore(store, options)
}
