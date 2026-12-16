import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import {
  hasSyncMetadata,
  type Knowledge,
  type SyncableKnowledge,
} from '../contracts/knowledge.js'
import type { Principal } from '../contracts/principal.js'
import { syncKnowledge } from './sync.js'

const value = z.string().refine((s) => !!s.trim() && !/[\0\p{Surrogate}]/u.test(s))
const change = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('upsert'),
    id: value,
    markdown: value,
    expectedRevision: value.optional(),
  }),
  z.strictObject({ op: z.literal('remove'), id: value, expectedRevision: value }),
])
export const syncInput = z.strictObject({
  changes: z.array(change).min(1).max(100),
  dryRun: z.boolean().optional(),
  reportPartial: z.boolean().optional(),
})

export type SyncRequest = {
  changes: readonly z.infer<typeof change>[]
  dryRun?: boolean
  reportPartial?: boolean
}

export type IngestionPolicy = {
  /** Use a distinct source per write trust boundary. */
  source: string
  /** Mandatory server-owned ACL. Applied to creates AND replacements. */
  readers: readonly string[]
  /** Invoked before preflight and again before writes. Must not have side effects. */
  authorize: (
    principal: Principal,
    changes: readonly Readonly<z.infer<typeof change>>[],
  ) => boolean | Promise<boolean>
}

export function bindIngestion(index: Knowledge | undefined, policy?: IngestionPolicy) {
  if (policy === undefined) return
  const config = z
    .strictObject({ source: value, readers: z.array(value).min(1) })
    .safeParse({ source: policy?.source, readers: policy?.readers })
  if (
    !config.success ||
    !index ||
    !hasSyncMetadata(index) ||
    typeof policy?.authorize !== 'function'
  )
    throw new AppError(
      'INVALID_INPUT',
      'Ingestion requires a built-in index, readers and authorization',
    )
  const { source, readers } = config.data
  const { authorize } = policy
  return async (who: Principal, input: SyncRequest, checkSession: () => Promise<void>) => {
    const parsed = syncInput.safeParse(input)
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    const changes = Object.freeze(parsed.data.changes.map((item) => Object.freeze(item)))
    const check = async () => {
      await checkSession()
      if ((await authorize(who, changes)) !== true) throw new AppError('DENIED')
      await checkSession()
    }
    await check()
    const report = await syncKnowledge(
      index as SyncableKnowledge,
      {
        tenant: who.tenant,
        source,
        dryRun: parsed.data.dryRun,
        reportPartial: parsed.data.reportPartial,
        changes: changes.map((item) => (item.op === 'upsert' ? { ...item, readers } : item)),
      },
      check,
    )
    await check()
    return report
  }
}
