import { createHash } from 'node:crypto'
import { AppError } from '../contracts/errors.js'
import type { Knowledge } from '../contracts/knowledge.js'
import { isResourceId, type KnowledgeRegistry } from '../contracts/resources.js'

interface KnowledgeSource {
  ref: string
  name: string
  revision: number
  apps: readonly string[]
  knowledge: Knowledge
}

export function createKnowledgeRegistry(options: {
  tenant: string
  sources: readonly KnowledgeSource[]
}): KnowledgeRegistry {
  if (!options || !isResourceId(options.tenant) || !Array.isArray(options.sources))
    throw new AppError('INVALID_INPUT', 'knowledge registry')
  const { tenant, sources } = options
  const entries = new Map<string, KnowledgeSource & { adapterBindingId?: string }>()
  for (const source of sources) {
    if (!source || typeof source !== 'object') throw new AppError('INVALID_INPUT', 'knowledge source')
    const { ref, name, revision, apps, knowledge } = source
    if (!isResourceId(ref) || entries.has(ref) || typeof name !== 'string' || !name.trim() ||
        !Number.isSafeInteger(revision) || revision < 1 || !Array.isArray(apps) || !apps.length ||
        !knowledge || typeof knowledge !== 'object' || Array.isArray(knowledge) ||
        typeof knowledge.search !== 'function' ||
        (knowledge.reload !== undefined && typeof knowledge.reload !== 'function'))
      throw new AppError('INVALID_INPUT', 'knowledge source')
    const allowedApps = new Set<string>()
    for (const app of apps) {
      if (!isResourceId(app) || allowedApps.has(app)) throw new AppError('INVALID_INPUT', 'knowledge source app')
      allowedApps.add(app)
    }
    const adapterBindingId = knowledge.bindingId
    if (adapterBindingId !== undefined && (typeof adapterBindingId !== 'string' || !adapterBindingId.trim()))
      throw new AppError('INVALID_INPUT', 'knowledge source binding')
    entries.set(ref, { ref, name, revision, apps: [...allowedApps], knowledge, adapterBindingId })
  }
  return {
    list(requestedTenant) {
      if (!isResourceId(requestedTenant)) throw new AppError('INVALID_INPUT', 'knowledge registry tenant')
      if (requestedTenant !== tenant) throw new AppError('DENIED', 'knowledge registry tenant')
      return Array.from(entries.values(), ({ ref, name, revision, apps }) => ({ ref, name, revision, apps: [...apps] }))
    },
    resolve(requestedTenant, app, ref) {
      if (!isResourceId(requestedTenant) || !isResourceId(app) || !isResourceId(ref))
        throw new AppError('INVALID_INPUT', 'knowledge reference')
      const entry = requestedTenant === tenant ? entries.get(ref) : undefined
      if (!entry?.apps.includes(app)) throw new AppError('DENIED', 'knowledge reference')
      const { name, revision, knowledge, adapterBindingId } = entry
      const bindingId = createHash('sha256')
        .update(JSON.stringify([tenant, app, ref, revision, adapterBindingId ?? null]))
        .digest('hex')
      const assertTenant = (value: string) => {
        if (value !== tenant) throw new AppError('DENIED', 'knowledge reference')
      }
      const search = knowledge.search.bind(knowledge)
      const bound: Knowledge = {
        bindingId,
        revalidateHistory: true,
        async search(query, who, limit, signal) {
          assertTenant(who.tenant)
          return search(query, who, limit, signal)
        },
      }
      const reload = knowledge.reload?.bind(knowledge)
      if (reload) bound.reload = async (ids, who) => {
        assertTenant(who.tenant)
        return reload(ids, who)
      }
      return { ref, name, revision, knowledge: Object.freeze(bound) }
    },
  }
}
