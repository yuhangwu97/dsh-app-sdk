import { createHash } from 'node:crypto'
import { AppError } from '../contracts/errors.js'
import {
  getSyncMetadata, registerSyncMetadata, type Knowledge, type Passage, type SyncableKnowledge,
} from '../contracts/knowledge.js'
import { identity, type Principal } from '../contracts/principal.js'

export interface NamedKnowledgeSource {
  /** A stable source reference, unique within this federation. */
  ref: string
  knowledge: Knowledge
}

const sourceRef = /^[A-Za-z0-9_-]{1,64}$/
const DEGRADABLE_ERROR_CODES = new Set([
  'UPSTREAM_ERROR',
  'MODEL_UNAVAILABLE',
  'TIMEOUT',
  'ABORTED',
  'RUNTIME_FAILED',
  'TENANT_BUSY',
  'TOOL_FAILED',
])
const FAIL_CLOSED_CODES = new Set(['DENIED', 'UNAUTHORIZED', 'INVALID_INPUT', 'INVALID_OUTPUT'])

function classifySourceError(error: unknown, callerAborted: boolean): { degradable: boolean; code: string } {
  if (callerAborted) return { degradable: false, code: 'ABORTED' }
  if (error instanceof AppError) {
    return { degradable: DEGRADABLE_ERROR_CODES.has(error.code), code: error.code }
  }
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    const code = (error as { code: string }).code
    if (FAIL_CLOSED_CODES.has(code)) return { degradable: false, code }
    if (DEGRADABLE_ERROR_CODES.has(code)) return { degradable: true, code }
  }
  return { degradable: true, code: 'RUNTIME_FAILED' }
}

const FORBIDDEN_METADATA_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isScalarMetadataValue(value: unknown): value is string | number | boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
}

function isPlainMetadata(metadata: unknown): metadata is Record<string, string | number | boolean> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false
  const proto = Object.getPrototypeOf(metadata)
  if (proto !== Object.prototype && proto !== null) return false
  for (const key of Object.keys(metadata)) {
    if (FORBIDDEN_METADATA_KEYS.has(key)) return false
    if (!isScalarMetadataValue((metadata as Record<string, unknown>)[key])) return false
  }
  return true
}

function clonePassageMetadata(
  metadata: Readonly<Record<string, string | number | boolean>> | undefined,
): Record<string, string | number | boolean> | undefined {
  if (metadata === undefined) return undefined
  const out: Record<string, string | number | boolean> = {}
  for (const key of Object.keys(metadata)) {
    out[key] = metadata[key]
  }
  return out
}

function projectPassage(item: Passage, id: string): Passage {
  const metadata = clonePassageMetadata(item.metadata)
  return metadata !== undefined
    ? { id, revision: item.revision, text: item.text, metadata }
    : { id, revision: item.revision, text: item.text }
}

function sameMetadata(
  a: Readonly<Record<string, string | number | boolean>> | undefined,
  b: Readonly<Record<string, string | number | boolean>> | undefined,
): boolean {
  if (a === undefined && b === undefined) return true
  if (a === undefined || b === undefined) return false
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !Object.is(a[key], b[key])) return false
  }
  return true
}

function isPassage(item: unknown): item is Passage {
  if (
    !item ||
    typeof item !== 'object' ||
    Array.isArray(item) ||
    typeof (item as Passage).id !== 'string' ||
    typeof (item as Passage).revision !== 'string' ||
    typeof (item as Passage).text !== 'string'
  ) {
    return false
  }
  const metadata = (item as Passage).metadata
  return metadata === undefined || isPlainMetadata(metadata)
}

export interface UnifiedKnowledgeOptions {
  tenant: string
  /** Each source must enforce its own current access policy. */
  sources: readonly (Knowledge | NamedKnowledgeSource)[]
  /** Optional writable Markdown or PostgreSQL index. Remote sources stay read-only. */
  local?: SyncableKnowledge
  /** Result merging strategy across sources. Defaults to `'round-robin'`. */
  merge?: 'round-robin' | 'rrf'
  /** Optional host-injected reranker applied to merged passages before returning up to `limit`. */
  rerank?: (
    query: string,
    passages: readonly Passage[],
    who: Principal,
    signal?: AbortSignal,
  ) => readonly Passage[] | Promise<readonly Passage[]>
  /** Fault-tolerance policy for transient source errors. Defaults to `'fail'`. */
  onSourceError?: 'fail' | 'degrade'
  /** Best-effort notification when a source degrades under `onSourceError: 'degrade'`. */
  onDegraded?: (info: { ref?: string; code: string }) => void
}

export function unifiedKnowledge(options: UnifiedKnowledgeOptions & { local: SyncableKnowledge }): SyncableKnowledge
export function unifiedKnowledge(options: UnifiedKnowledgeOptions): Knowledge
export function unifiedKnowledge(options: UnifiedKnowledgeOptions): Knowledge {
  if (!options || typeof options !== 'object') throw new AppError('INVALID_INPUT')
  const { tenant, local, sources, merge = 'round-robin', rerank, onSourceError = 'fail', onDegraded } = options
  if (typeof tenant !== 'string' || !tenant.trim() || !Array.isArray(sources) ||
    sources.length > 8 || (!sources.length && !local))
    throw new AppError('INVALID_INPUT')
  if (merge !== 'round-robin' && merge !== 'rrf') throw new AppError('INVALID_INPUT')
  if (rerank !== undefined && typeof rerank !== 'function') throw new AppError('INVALID_INPUT')
  if (onSourceError !== 'fail' && onSourceError !== 'degrade') throw new AppError('INVALID_INPUT')
  if (onDegraded !== undefined && typeof onDegraded !== 'function') throw new AppError('INVALID_INPUT')
  const metadata = local && getSyncMetadata(local)
  if (local && !metadata) throw new AppError('INVALID_INPUT')
  const refs = new Set<string>()
  const members = Array.from(sources, (source): { ref?: string; knowledge: Knowledge } => {
    if (!source || typeof source !== 'object') throw new AppError('INVALID_INPUT')
    if ('search' in source && typeof source.search === 'function') return { knowledge: source }
    if (!('ref' in source) || !('knowledge' in source) || typeof source.ref !== 'string' ||
      !sourceRef.test(source.ref) || typeof source.knowledge?.search !== 'function' || refs.has(source.ref))
      throw new AppError('INVALID_INPUT')
    refs.add(source.ref)
    return { ref: source.ref, knowledge: source.knowledge }
  })
  if (local) members.unshift({ knowledge: local })
  const readers = members.map(member => member.knowledge)
  if (new Set(readers).size !== readers.length) throw new AppError('INVALID_INPUT')

  function citationId(item: Passage, ref: string | undefined) {
    if (ref !== undefined) return 'federated:' + ref + ':' + item.id
    // Keep legacy IDs. In a mixed federation, reserve the namespace for named sources.
    return refs.size && item.id.startsWith('federated:') ? 'federated::' + item.id : item.id
  }

  function checkTenant(value: string) {
    if (value !== tenant) throw new AppError('DENIED')
  }

  const protectedSource = readers.some(reader => reader.revalidateHistory)
  const bindings = readers.map(reader => reader.bindingId)
  const historyBinding = refs.size
    ? ['named-v1', members.map((member, index) => [member.ref ?? null, bindings[index]])]
    : bindings
  if (protectedSource && bindings.some(binding => typeof binding !== 'string' || !binding.trim()))
    throw new AppError('INVALID_INPUT', 'Protected federation requires source bindings')
  const index: Knowledge = {
    ...(protectedSource && {
      revalidateHistory: true as const,
      bindingId: createHash('sha256').update(JSON.stringify([tenant, historyBinding])).digest('hex'),
    }),
    async search(query, who: Principal, limit = 5, signal?: AbortSignal) {
      if (signal !== undefined && !(signal instanceof AbortSignal))
        throw new AppError('INVALID_INPUT')
      const principal = identity(who)
      checkTenant(principal.tenant)
      if (!Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new AppError('INVALID_INPUT')
      if (signal?.aborted) throw new AppError('ABORTED')

      let sourceLists: { index: number; list: Passage[] }[]
      if (onSourceError === 'degrade') {
        const settled = await Promise.allSettled(
          readers.map((reader) => reader.search(query, principal, limit, signal)),
        )
        if (signal?.aborted) throw new AppError('ABORTED')
        if (who.tenant !== principal.tenant || who.user !== principal.user)
          throw new AppError('DENIED')

        const succeeded: { index: number; list: Passage[] }[] = []
        const degraded: { ref?: string; code: string; reason: unknown }[] = []
        for (const [index, outcome] of settled.entries()) {
          if (outcome.status === 'fulfilled') {
            succeeded.push({ index, list: outcome.value })
            continue
          }
          const { degradable, code } = classifySourceError(outcome.reason, Boolean(signal?.aborted))
          if (!degradable) throw outcome.reason
          degraded.push({
            ...(members[index].ref !== undefined && { ref: members[index].ref }),
            code,
            reason: outcome.reason,
          })
        }
        if (!succeeded.length) {
          const first = degraded[0]
          throw first.reason instanceof AppError
            ? first.reason
            : new AppError(first.code as 'RUNTIME_FAILED')
        }
        if (onDegraded) {
          for (const { ref, code } of degraded) {
            try {
              onDegraded(ref !== undefined ? { ref, code } : { code })
            } catch {
              // Best-effort notification only.
            }
          }
        }
        sourceLists = succeeded
      } else {
        // A rejected source invalidates the entire result. All sources receive the
        // same immutable identity and must complete authorization before merging.
        const lists = await Promise.all(
          readers.map((reader) => reader.search(query, principal, limit, signal)),
        )
        if (signal?.aborted) throw new AppError('ABORTED')
        if (who.tenant !== principal.tenant || who.user !== principal.user)
          throw new AppError('DENIED')
        sourceLists = lists.map((list, index) => ({ index, list }))
      }

      const maxLen = sourceLists.reduce((max, { list }) => {
        if (!Array.isArray(list)) throw new AppError('INVALID_OUTPUT')
        return Math.max(max, list.length)
      }, 0)
      const seen = new Map<string, { passage: Passage; score: number; firstSeen: number }>()
      const seenInSource = sourceLists.map(() => new Set<string>())
      let seq = 0
      for (let rank = 0; rank < maxLen; rank++) {
        for (const [pos, { index, list }] of sourceLists.entries()) {
          const item = list[rank]
          if (!item) continue
          if (!isPassage(item)) throw new AppError('INVALID_OUTPUT')
          const id = citationId(item, members[index].ref)
          const projected = projectPassage(item, id)
          const previous = seen.get(id)
          if (
            previous &&
            (previous.passage.revision !== projected.revision ||
              previous.passage.text !== projected.text ||
              !sameMetadata(previous.passage.metadata, projected.metadata))
          )
            throw new AppError('INVALID_OUTPUT')
          let entry = previous
          if (!entry) {
            entry = { passage: projected, score: 0, firstSeen: seq++ }
            seen.set(id, entry)
          }
          if (!seenInSource[pos].has(id)) {
            seenInSource[pos].add(id)
            entry.score += 1 / (60 + rank + 1)
          }
        }
      }

      const merged =
        merge === 'rrf'
          ? [...seen.values()]
              .sort((a, b) => b.score - a.score || a.firstSeen - b.firstSeen)
              .map((entry) => entry.passage)
          : [...seen.values()].map((entry) => entry.passage)

      if (!rerank) return merged.slice(0, limit)
      if (!merged.length) return []

      let reranked: readonly Passage[]
      try {
        reranked = await rerank(query, structuredClone(merged), principal, signal)
      } catch (error) {
        if (signal?.aborted) throw new AppError('ABORTED')
        if (error instanceof AppError) throw error
        throw new AppError('RUNTIME_FAILED', 'Reranker failed')
      }
      if (signal?.aborted) throw new AppError('ABORTED')
      if (who.tenant !== principal.tenant || who.user !== principal.user)
        throw new AppError('DENIED')
      if (!Array.isArray(reranked)) throw new AppError('INVALID_OUTPUT')
      const byId = new Map(merged.map((p) => [p.id, p]))
      const seenOut = new Set<string>()
      const validated: Passage[] = []
      for (const item of reranked) {
        if (!isPassage(item)) throw new AppError('INVALID_OUTPUT')
        const expected = byId.get(item.id)
        if (
          !expected ||
          seenOut.has(item.id) ||
          item.revision !== expected.revision ||
          item.text !== expected.text ||
          (item.metadata !== undefined && !sameMetadata(item.metadata, expected.metadata))
        )
          throw new AppError('INVALID_OUTPUT')
        seenOut.add(item.id)
        validated.push(projectPassage(expected, expected.id))
      }
      return validated.slice(0, limit)
    },
  }
  // Federated citations use a fresh authorized search for verification.
  if (local && !sources.length && local.reload) {
    const reload = local.reload.bind(local)
    index.reload = (ids, who) => {
      const principal = identity(who)
      checkTenant(principal.tenant)
      return reload(ids, principal)
    }
  }
  if (!local || !metadata) return index
  const writable: SyncableKnowledge = Object.assign(index, {
    upsert(doc: Parameters<SyncableKnowledge['upsert']>[0], expected?: string, check?: () => Promise<void>) {
      checkTenant(doc?.tenant)
      return local.upsert(doc, expected, check)
    },
    remove(target: string, id: string, expected: string, check?: () => Promise<void>) {
      checkTenant(target)
      return local.remove(target, id, expected, check)
    },
  })
  registerSyncMetadata(writable, {
    ...metadata,
    read(target, ids) {
      checkTenant(target)
      return metadata.read(target, ids)
    },
  })
  return writable
}
