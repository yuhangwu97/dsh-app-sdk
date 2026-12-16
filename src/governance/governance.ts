import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Knowledge, Passage } from '../contracts/knowledge.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { OrganizationOptions } from './organization.js'

export interface KnowledgeVersion {
  /** Stable policy key across all revisions and source document IDs. */
  policy: string
  revision: string
  /** Exact passage IDs, including the fragment when a document has several passages. */
  passages: readonly string[]
  /** Unix milliseconds. The interval includes from and excludes until. */
  from: number
  until?: number
  withdrawn?: boolean
  role?: string
  department?: string
  position?: string
  group?: string
}

export interface GovernanceOptions {
  tenant: string
  source: Knowledge
  /** Return all competing versions for this tenant, including versions outside the search results. */
  versions: (
    tenant: string,
    signal: AbortSignal,
  ) => readonly KnowledgeVersion[] | Promise<readonly KnowledgeVersion[]>
  member?: OrganizationOptions['member']
  /** Trusted business date for a historical question. Never use a later date than now. */
  effectiveAt?: number
  now?: () => number
}

export type KnowledgeFeedback = 'useful' | 'incorrect' | 'outdated' | 'missing'
const id = z
  .string()
  .min(1)
  .refine((s) => s.trim() === s)
const time = z.int().nonnegative()
const catalog = z.array(
  z
    .strictObject({
      policy: id,
      revision: id,
      passages: z.array(id).min(1),
      from: time,
      until: time.optional(),
      withdrawn: z.boolean().optional(),
      role: id.optional(),
      department: id.optional(),
      position: id.optional(),
      group: id.optional(),
    })
    .refine((v) => v.until === undefined || v.until > v.from),
)
const employee = z.object({
  tenant: id,
  user: id,
  active: z.literal(true),
  roles: z.array(id),
  groups: z.array(id),
  department: id,
  position: id,
})
const passages = z.array(z.object({ id, revision: id, text: z.string().regex(/\S/) }))

function applies(v: KnowledgeVersion, m: z.infer<typeof employee> | undefined) {
  return (
    (v.role === undefined || m?.roles.includes(v.role)) &&
    (v.group === undefined || m?.groups.includes(v.group)) &&
    (v.department === undefined || v.department === m?.department) &&
    (v.position === undefined || v.position === m?.position)
  )
}

/** Read-only filter over an ACL-enforcing source. Keep the catalog and metrics in the host. */
export function createKnowledgeGovernance(options: GovernanceOptions) {
  const { tenant, source, versions, now = Date.now, member, effectiveAt } = options ?? {}
  if (
    !id.safeParse(tenant).success ||
    typeof source?.search !== 'function' ||
    (source.reload !== undefined && typeof source.reload !== 'function') ||
    (effectiveAt !== undefined && !time.safeParse(effectiveAt).success) ||
    typeof versions !== 'function' ||
    typeof now !== 'function' ||
    (member !== undefined && typeof member !== 'function')
  )
    throw new AppError('INVALID_INPUT')

  const search = source.search.bind(source)
  const reload = source.reload?.bind(source)
  const votes = { useful: 0, incorrect: 0, outdated: 0, missing: 0 }
  let searches = 0,
    gaps = 0,
    conflicts = 0

  function principal(who: Principal) {
    const p = identity(who)
    if (p.tenant !== tenant) throw new AppError('DENIED')
    return p
  }
  async function snapshot(who?: Principal) {
    const signal = AbortSignal.timeout(3000)
    let stop: () => void
    const timeout = new Promise<never>((_, reject) => {
      stop = () => reject(new AppError('DENIED'))
      signal.addEventListener('abort', stop, { once: true })
    })
    try {
      const checks = Promise.all([
        Promise.resolve().then(() => versions(tenant, signal)),
        Promise.resolve().then(() => (who && member ? member(who, signal) : undefined)),
      ])
      const [list, record] = await Promise.race([timeout, checks])
      const rules = catalog.parse(list)
      const m = who && member ? employee.parse(record) : undefined
      const at = time.parse(now())
      if (signal.aborted || (m && (m.user !== who?.user || m.tenant !== tenant))) throw Error()
      return { rules, m, at }
    } catch {
      throw new AppError('DENIED')
    } finally {
      signal.removeEventListener('abort', stop!)
    }
  }
  async function filter(raw: Passage[], who: Principal, limit: number, ids?: Set<string>) {
    const parsed = passages.safeParse(raw)
    if (
      !parsed.success ||
      parsed.data.length > limit ||
      new Set(parsed.data.map((p) => p.id)).size !== parsed.data.length ||
      (ids && parsed.data.some((p) => !ids.has(p.id)))
    )
      throw new AppError('INVALID_OUTPUT')
    const { rules, m, at } = await snapshot(who)
    const date = effectiveAt ?? at
    if (date > at) throw new AppError('INVALID_INPUT', 'Future business date')
    const policies = new Set<string>()
    const collisions = new Set<string>()
    const key = (id: string, revision: string) => JSON.stringify([id, revision])
    const owners = new Map<string, string | null>()
    for (const v of rules) {
      const active =
        !v.withdrawn && v.from <= date && (v.until === undefined || date < v.until) && applies(v, m)
      for (const passage of v.passages) {
        const ref = key(passage, v.revision)
        if (owners.has(ref)) throw new AppError('INVALID_INPUT', 'Duplicate passage revision')
        owners.set(ref, active ? v.policy : null)
      }
      if (!active) continue
      if (policies.has(v.policy)) collisions.add(v.policy)
      policies.add(v.policy)
    }
    const rows = parsed.data.filter((p) => {
      const policy = owners.get(key(p.id, p.revision))
      if (!policy) return false
      if (collisions.has(policy)) {
        conflicts++
        throw new AppError('INSUFFICIENT_EVIDENCE')
      }
      return true
    })
    return rows
  }

  const knowledge: Knowledge = {
    async search(query, who, limit = 5) {
      const p = principal(who)
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new AppError('INVALID_INPUT')
      const rows = await filter(await search(query, p, limit), p, limit)
      searches++
      if (rows.length === 0) gaps++
      return rows
    },
    ...(reload && {
      async reload(ids: readonly string[], who: Principal) {
        const p = principal(who)
        const keys = z.array(id).max(50).safeParse(ids)
        if (!keys.success) throw new AppError('INVALID_INPUT')
        const requested = new Set(keys.data)
        return filter(await reload(keys.data, p), p, requested.size, requested)
      },
    }),
  }
  return Object.freeze({
    knowledge: Object.freeze(knowledge),
    async expiring(withinMs: number) {
      if (!time.safeParse(withinMs).success) throw new AppError('INVALID_INPUT')
      const { rules, at } = await snapshot()
      return rules
        .flatMap(({ policy, revision, from, until, withdrawn }) =>
          !withdrawn && from <= at && until !== undefined && until > at && until - at <= withinMs
            ? [{ policy, revision, until }]
            : [],
        )
        .sort((a, b) => a.until - b.until)
    },
    feedback(value: KnowledgeFeedback) {
      if (typeof value !== 'string' || !Object.hasOwn(votes, value))
        throw new AppError('INVALID_INPUT')
      votes[value]++
    },
    summary() {
      const total = votes.useful + votes.incorrect + votes.outdated + votes.missing
      return {
        searches,
        gaps,
        conflicts,
        feedback: { ...votes },
        coverage: searches ? (searches - gaps) / searches : null,
        usefulRate: total ? votes.useful / total : null,
      }
    },
  })
}
