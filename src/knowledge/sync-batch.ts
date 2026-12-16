import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { getSyncMetadata, type SyncableKnowledge } from '../contracts/knowledge.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import { syncInput, type SyncRequest } from './ingestion.js'
import { SyncConflictError, syncKnowledge } from './sync.js'

type Changes = SyncRequest['changes']
type Action = 'apply' | 'status' | 'reconcile'
const id = z.string().max(256).refine((s) => !!s.trim() && !/[\0\p{Surrogate}]/u.test(s))
const receipt = z.strictObject({
  id,
  status: z.enum(['created', 'updated', 'unchanged', 'removed', 'verified']),
  revision: z.string().min(1).max(256).optional(),
})
const rowSchema = z.strictObject({
  scope: z.hash('sha256'),
  digest: z.hash('sha256'),
  status: z.enum(['ready', 'running', 'conflict', 'completed']),
  total: z.int().min(1).max(100),
  completed: z.array(receipt).max(100),
})
type Row = z.infer<typeof rowSchema>
export type SyncBatchProgress = Pick<Row, 'status' | 'total' | 'completed'>

export interface SyncBatchOptions {
  index: SyncableKnowledge
  store: CheckpointStore
  tenant: string
  source: string
  readers: readonly string[]
  /** Check the live session and its grant for the whole batch. Status has no input documents. */
  authorize: (request: {
    principal: Principal
    source: string
    batchId: string
    action: Action
    changes?: Changes
  }) => boolean | Promise<boolean>
}

function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function decode(raw: string): Row {
  try {
    const row = rowSchema.parse(JSON.parse(raw))
    const n = row.completed.length
    if (
      n <= row.total &&
      (row.status === 'completed') === (n === row.total) &&
      new Set(row.completed.map((x) => x.id)).size === n
    )
      return row
  } catch {
    // Never include raw checkpoint data in an error.
  }
  throw new AppError('RUNTIME_FAILED', 'Invalid sync checkpoint')
}

/** Trusted ingestion helper. The host keeps the original batch outside the checkpoint store. */
export function createSyncBatches(options: SyncBatchOptions) {
  const { index, store, tenant, source, authorize } = options
  const adapter = getSyncMetadata(index)
  if (!adapter) throw new AppError('NOT_CONFIGURED')
  const { model, dimensions, read } = adapter
  const acl = z.array(id).min(1).safeParse(options.readers)
  if (
    !acl.success ||
    !id.safeParse(tenant).success ||
    !id.safeParse(source).success ||
    !store ||
    typeof authorize !== 'function'
  )
    throw new AppError('INVALID_INPUT')
  const readers = [...new Set(acl.data)].sort()

  async function run(
    action: Action,
    batchId: string,
    who: Principal,
    input?: Changes,
  ): Promise<SyncBatchProgress> {
    const principal = identity(who)
    if (principal.tenant !== tenant || (store.tenant !== undefined && store.tenant !== tenant))
      throw new AppError('DENIED')
    if (!id.safeParse(batchId).success) throw new AppError('INVALID_INPUT')
    let changes: Changes | undefined
    if (action !== 'status') {
      const parsed = syncInput.safeParse({ changes: input })
      if (!parsed.success || parsed.data.changes.some((c) => !id.safeParse(c.id).success))
        throw new AppError('INVALID_INPUT')
      changes = Object.freeze(parsed.data.changes.map((c) => Object.freeze(c)))
    }
    const check = async () => {
      try {
        if ((await authorize({ principal, source, batchId, action, changes })) === true) return
      } catch {
        // A failed lookup cannot authorize reading or writing a receipt.
      }
      throw new AppError('DENIED')
    }
    const key = 'sync.batch.v1.' + hash([tenant, source, batchId])
    const scope = hash([key, principal.user, readers, model, dimensions])
    const digest = hash([scope, changes])
    await check()
    let raw = await store.read(key)
    await check()
    let row: Row
    const save = async (next: Row) => {
      const serialized = JSON.stringify(next)
      await check()
      if (!(await store.compareAndSwap(key, raw, serialized)))
        throw new AppError('INVALID_INPUT', 'Batch changed. Read status before continuing.')
      raw = serialized
      row = next
    }
    const append = async (item: Row['completed'][number]) => {
      const completed = [...row.completed, item]
      await save({ ...row, completed, status: completed.length === row.total ? 'completed' : 'ready' })
    }
    const tasks = changes?.map((c) => (c.op === 'upsert' ? { ...c, readers } : c))
    const config = { tenant, source, reportPartial: true }
    if (raw === null) {
      if (action !== 'apply' || !tasks) throw new AppError('DENIED')
      // Preserve the complete preflight before claiming the first document.
      await syncKnowledge(index, { ...config, changes: tasks, dryRun: true }, check)
      row = { scope, digest, status: 'ready', total: tasks.length, completed: [] }
    } else {
      row = decode(raw)
      if (row.scope !== scope) throw new AppError('DENIED')
      if (
        tasks &&
        (row.digest !== digest ||
          row.total !== tasks.length ||
          row.completed.some((item, i) => item.id !== tasks[i].id))
      )
        throw new AppError('INVALID_INPUT', 'Batch input differs')
    }

    if (action === 'apply' && tasks) {
      while (row.status === 'ready') {
        const task = tasks[row.completed.length]
        await save({ ...row, status: 'running' })
        await check()
        let report
        try {
          report = await syncKnowledge(index, { ...config, changes: [task] }, check)
        } catch (error) {
          if (!(error instanceof SyncConflictError)) throw error
          await save({ ...row, status: 'conflict' })
          break
        }
        await append(report.results[0])
      }
    } else if (action === 'reconcile' && tasks) {
      if (row.status !== 'running' && row.status !== 'conflict') throw new AppError('INVALID_INPUT')
      const task = tasks[row.completed.length]
      // Confirm the desired state only. Never retry or attribute another writer's change to this job.
      if (task.op === 'remove') {
        const current = await read(tenant, [task.id])
        if (!current.has(task.id)) await append({ id: task.id, status: 'verified' })
      } else {
        try {
          const preview = await syncKnowledge(
            index,
            { ...config, dryRun: true, changes: [{ ...task, expectedRevision: undefined }] },
            check,
          )
          if (preview.unchanged)
            await append({ id: task.id, status: 'verified', revision: preview.results[0].revision })
        } catch (error) {
          if (!(error instanceof SyncConflictError)) throw error
        }
      }
    }
    await check()
    return { status: row.status, total: row.total, completed: row.completed }
  }

  return {
    apply: (batchId: string, changes: Changes, who: Principal) => run('apply', batchId, who, changes),
    status: (batchId: string, who: Principal) => run('status', batchId, who),
    reconcile: (batchId: string, changes: Changes, who: Principal) =>
      run('reconcile', batchId, who, changes),
  }
}
