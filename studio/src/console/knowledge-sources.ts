import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Knowledge } from '@yuhangwu97/dsh-app-sdk/internal/contracts/knowledge.js'
import type { KnowledgeRegistry } from '@yuhangwu97/dsh-app-sdk/internal/contracts/resources.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { createKnowledgeRegistry } from '@yuhangwu97/dsh-app-sdk/internal/governance/resources.js'
import { difyKnowledge, ragflowKnowledge } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/adapters/rag.js'
import { targetURL } from '../enterprise/production-reliability.js'

const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const distinct = (values: string[]) => new Set(values).size === values.length
const documentId = z.string().min(1).max(512).refine(s => s === s.trim() && !/[\p{C}]/u.test(s))
const source = {
  ref: key, name: z.string().trim().min(1).max(100).regex(/^[^\p{C}]+$/u),
  revision: z.int().positive(), apps: z.array(key).min(1).max(500).refine(distinct),
  baseURL: targetURL.refine(s => !/\/(?:api\/)?v1\/*$/i.test(s)),
  apiKey: z.string().max(8192).regex(/^[\x21-\x7e]+$/),
  datasetId: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._~-]{0,255}$/),
  timeoutMs: z.int().positive().max(60000).optional(),
}
const settings = z.array(z.discriminatedUnion('scope', [
  z.strictObject({
    ...source, provider: z.enum(['dify', 'ragflow']), scope: z.literal('dataset'),
    readers: z.array(key).min(1).max(1000).refine(distinct),
  }),
  z.strictObject({
    ...source, provider: z.literal('ragflow'), scope: z.literal('documents'),
    grants: z.array(z.strictObject({
      user: key, documents: z.array(documentId).min(1).max(100).refine(distinct),
    })).min(1).max(1000).refine(rows => distinct(rows.map(row => row.user))),
  }),
])).max(64)

/** Parse deployment-owned JSON only. Browser clients may select a ref, never an endpoint or ACL. */
export function parseStudioKnowledgeSettings(tenant: string, input: unknown): KnowledgeRegistry {
  const parsed = settings.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Knowledge source configuration')
  const sources = parsed.data.map(entry => {
    const { ref, name, revision, provider, apps, baseURL, apiKey, datasetId, timeoutMs } = entry
    const grants = new Map<string, string[]>()
    if (entry.scope === 'documents') {
      for (const { user, documents } of entry.grants) grants.set(user, documents.toSorted())
    }
    const readers = new Set(entry.scope === 'dataset' ? entry.readers : grants.keys())
    const config = {
      tenant, baseURL, apiKey, datasetId, timeoutMs,
      authorize: (who: Principal) => who.tenant === tenant && readers.has(who.user),
    }
    const adapter = entry.scope === 'documents'
      ? ragflowKnowledge({
          ...config,
          documentIds: who => grants.get(who.user) ?? [],
          allowDocument: (who, id) => grants.get(who.user)?.includes(id) === true,
        })
      : provider === 'dify' ? difyKnowledge(config) : ragflowKnowledge(config)
    // Changing the target or any grant invalidates a published binding even if its version
    // was accidentally reused. Rotating a key with the same authority needs no republish.
    const policy = [...readers].sort().map(user => [user, grants.get(user)])
    const bindingId = createHash('sha256').update(JSON.stringify([
      provider, new URL(baseURL).href.replace(/\/+$/, ''), datasetId, entry.scope, apps.toSorted(), policy,
    ])).digest('hex')
    const knowledge: Knowledge = { ...adapter, bindingId }
    return { ref, name, revision, apps, knowledge }
  })
  return createKnowledgeRegistry({ tenant, sources })
}
