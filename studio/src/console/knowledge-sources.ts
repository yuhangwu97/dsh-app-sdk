import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Knowledge } from '@yuhangwu97/dsh-app-sdk/internal/contracts/knowledge.js'
import type { KnowledgeRegistry } from '@yuhangwu97/dsh-app-sdk/internal/contracts/resources.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { createKnowledgeRegistry } from '@yuhangwu97/dsh-app-sdk/internal/governance/resources.js'
import { customRagKnowledge, difyKnowledge, ragflowKnowledge } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/adapters/rag.js'
import { unifiedKnowledge } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/unified.js'
import { targetURL } from '../enterprise/production-reliability.js'

const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const distinct = (values: string[]) => new Set(values).size === values.length
const documentId = z.string().min(1).max(512).refine(s => s === s.trim() && !/[\p{C}]/u.test(s))
const entryFields = {
  ref: key, name: z.string().trim().min(1).max(100).regex(/^[^\p{C}]+$/u),
  revision: z.int().positive(), apps: z.array(key).min(1).max(500).refine(distinct),
}
const source = {
  ...entryFields,
  baseURL: targetURL,
  apiKey: z.string().max(8192).regex(/^[\x21-\x7e]+$/),
  datasetId: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._~-]{0,255}$/),
  timeoutMs: z.int().positive().max(60000).optional(),
}
const settings = z.array(z.discriminatedUnion('scope', [
  z.strictObject({
    ...source, provider: z.enum(['dify', 'ragflow', 'custom']), scope: z.literal('dataset'),
    readers: z.array(key).max(1000).refine(distinct),
  }),
  z.strictObject({
    ...source, provider: z.literal('ragflow'), scope: z.literal('documents'),
    grants: z.array(z.strictObject({
      user: key, documents: z.array(documentId).min(1).max(100).refine(distinct),
    })).max(1000).refine(rows => distinct(rows.map(row => row.user))),
  }),
  z.strictObject({
    ...entryFields, scope: z.literal('federated'),
    sources: z.array(key).min(2).max(8).refine(distinct),
  }),
])).max(64).refine(entries => entries.every(entry => entry.scope === 'federated' ||
  entry.provider === 'custom' || !/\/(?:api\/)?v1\/*$/i.test(entry.baseURL)))

/** Parse deployment-owned JSON only. Browser clients may select a ref, never an endpoint or ACL. */
export function parseStudioKnowledgeSettings(
  tenant: string,
  input: unknown,
  checkReader?: (ref: string, who: Principal) => boolean | Promise<boolean>,
): KnowledgeRegistry {
  const parsed = settings.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Knowledge source configuration')
  const refs = parsed.data.map(({ ref }) => ref)
  if (!distinct(refs)) throw new AppError('INVALID_INPUT', 'Duplicate knowledge source')
  const individual = parsed.data.filter(entry => entry.scope !== 'federated').map(entry => {
    const { ref, name, revision, provider, apps, baseURL, apiKey, datasetId, timeoutMs } = entry
    const grants = new Map<string, string[]>()
    if (entry.scope === 'documents') {
      for (const { user, documents } of entry.grants) grants.set(user, documents.toSorted())
    }
    const readers = new Set(entry.scope === 'dataset' ? entry.readers : grants.keys())
    const authorize = async (who: Principal) => who.tenant === tenant && readers.has(who.user) &&
      (!checkReader || await checkReader(ref, who) === true)
    const config = { tenant, baseURL, apiKey, datasetId, timeoutMs, authorize }
    const adapter = entry.scope === 'documents'
      ? ragflowKnowledge({
          ...config,
          documentIds: who => grants.get(who.user) ?? [],
          allowDocument: (who, id) => grants.get(who.user)?.includes(id) === true,
        })
      : provider === 'dify' ? difyKnowledge(config)
      : provider === 'custom' ? customRagKnowledge(config) : ragflowKnowledge(config)
    // Changing the target or any grant invalidates a published binding even if its version
    // was accidentally reused. Rotating a key with the same authority needs no republish.
    const policy = [...readers].sort().map(user => [user, grants.get(user)])
    const bindingId = createHash('sha256').update(JSON.stringify([
      provider, provider === 'custom' ? new URL(baseURL).href : new URL(baseURL).href.replace(/\/+$/, ''), datasetId, entry.scope, apps.toSorted(), policy,
    ])).digest('hex')
    const knowledge: Knowledge = { ...adapter, bindingId }
    return { ref, name, revision, apps, knowledge, authorize }
  })
  const byRef = new Map(individual.map(entry => [entry.ref, entry]))
  const grouped = parsed.data.filter(entry => entry.scope === 'federated').map(group => {
    const members = group.sources.map(ref => {
      const member = byRef.get(ref)
      if (!member || !group.apps.every(app => member.apps.includes(app)))
        throw new AppError('INVALID_INPUT', 'Invalid federated knowledge member')
      return member
    })
    const bindingId = createHash('sha256').update(JSON.stringify([
      'federated-named-v1', group.apps.toSorted(),
      members.map(member => [member.ref, member.revision, member.knowledge.bindingId]),
    ])).digest('hex')
    const combined = unifiedKnowledge({
      tenant, sources: members.map(({ ref, knowledge }) => ({ ref, knowledge })),
    })
    const knowledge: Knowledge = {
      ...combined,
      bindingId,
      async search(query, who, limit, signal) {
        // Reject a disallowed group before sending the query to any connector.
        async function check() {
          if (!(await Promise.all(members.map(member => member.authorize(who)))).every(Boolean))
            throw new AppError('DENIED')
        }
        await check()
        const passages = await combined.search(query, who, limit, signal)
        await check()
        return passages
      },
    }
    return { ref: group.ref, name: group.name, revision: group.revision, apps: group.apps, knowledge }
  })
  return createKnowledgeRegistry({ tenant, sources: [...individual, ...grouped] })
}
