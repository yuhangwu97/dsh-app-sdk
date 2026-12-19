import type { Knowledge } from './knowledge.js'

/** Host-owned catalog of tenant and application scoped knowledge sources. */
export interface KnowledgeRegistry {
  list(tenant: string): { ref: string; name: string; revision: number; apps: string[] }[]
  resolve(tenant: string, app: string, ref: string): { ref: string; name: string; revision: number; knowledge: Knowledge }
}

export function isResourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value)
}
