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

export interface UnifiedKnowledgeOptions {
  tenant: string
  /** Each source must enforce its own current access policy. */
  sources: readonly (Knowledge | NamedKnowledgeSource)[]
  /** Optional writable Markdown or PostgreSQL index. Remote sources stay read-only. */
  local?: SyncableKnowledge
}

export function unifiedKnowledge(options: UnifiedKnowledgeOptions & { local: SyncableKnowledge }): SyncableKnowledge
export function unifiedKnowledge(options: UnifiedKnowledgeOptions): Knowledge
export function unifiedKnowledge(options: UnifiedKnowledgeOptions): Knowledge {
  if (!options || typeof options !== 'object') throw new AppError('INVALID_INPUT')
  const { tenant, local, sources } = options
  if (typeof tenant !== 'string' || !tenant.trim() || !Array.isArray(sources) ||
    sources.length > 8 || (!sources.length && !local))
    throw new AppError('INVALID_INPUT')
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
    async search(query, who: Principal, limit = 5) {
      const principal = identity(who)
      checkTenant(principal.tenant)
      if (!Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new AppError('INVALID_INPUT')
      // A rejected source invalidates the entire result. All sources receive the
      // same immutable identity and must complete authorization before merging.
      const lists = await Promise.all(readers.map((reader) => reader.search(query, principal, limit)))
      if (who.tenant !== principal.tenant || who.user !== principal.user)
        throw new AppError('DENIED')
      const seen = new Map<string, Passage>()
      for (let rank = 0; rank < limit; rank++) {
        for (const [index, list] of lists.entries()) {
          const item = list[rank]
          if (!item) continue
          const id = citationId(item, members[index].ref)
          const previous = seen.get(id)
          if (previous && (previous.revision !== item.revision || previous.text !== item.text))
            throw new AppError('INVALID_OUTPUT')
          if (!previous) seen.set(id, id === item.id ? item : { ...item, id })
        }
      }
      return [...seen.values()].slice(0, limit)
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
