import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from './core.js'
import {
  DocumentRevisionConflict,
  scanMarkdown,
  syncMetadata,
  type MarkdownKnowledge,
} from './knowledge.js'
import type { PostgresKnowledge } from './postgres.js'

export type KnowledgeChange =
  | {
      op: 'upsert'
      id: string
      markdown: string
      readers?: readonly string[]
      /** Required for any change to an existing document, including its ACL or embedding space. */
      expectedRevision?: string
    }
  | { op: 'remove'; id: string; expectedRevision: string }

export interface SyncOptions {
  tenant: string
  /** Stable host-owned source identifier. Defaults to "default". */
  source?: string
  dryRun?: boolean
  /** Distinguish revision conflicts and attach the processed prefix on a write race. */
  reportPartial?: boolean
  changes: readonly KnowledgeChange[]
}

type Status = 'created' | 'updated' | 'unchanged' | 'removed'
export interface SyncReport {
  dryRun: boolean
  created: number
  updated: number
  unchanged: number
  removed: number
  /** Dry runs return a revision only for unchanged documents. */
  results: { id: string; status: Status; revision?: string }[]
}

const value = z.string().refine((s) => !!s.trim() && !/[\0\p{Surrogate}]/u.test(s))
const revisionPattern = /^sync\.v1\.([0-9a-f]{64})\.([0-9a-f]{64})\.([0-9a-f-]{36})$/
const request = z.strictObject({
  tenant: value,
  source: value.default('default'),
  dryRun: z.boolean().default(false),
  reportPartial: z.boolean().default(false),
  changes: z
    .array(
      z.discriminatedUnion('op', [
        z.strictObject({
          op: z.literal('upsert'),
          id: value,
          markdown: value,
          readers: z.array(value).optional(),
          expectedRevision: value.optional(),
        }),
        z.strictObject({ op: z.literal('remove'), id: value, expectedRevision: value }),
      ]),
    )
    .max(100),
})

function hash(parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

// Keep reader names and even their digest out of reader-visible revisions.
function fingerprint(
  body: string,
  readers: string[] | undefined,
  space: { model?: string; dimensions?: number },
) {
  return hash([body, readers && [...new Set(readers)].sort(), space.model, space.dimensions])
}

/** Undefined during preflight. Otherwise changes[completed.length] conflicted. */
export class SyncConflictError extends AppError {
  constructor(readonly completed?: SyncReport['results']) {
    super('REVISION_CONFLICT')
  }
}

/** Trusted ingestion only. Preflight the batch, then commit changes atomically per document. */
export async function syncKnowledge(
  index: MarkdownKnowledge | PostgresKnowledge,
  options: SyncOptions,
  checkWrite?: () => Promise<void>,
): Promise<SyncReport> {
  const metadata = syncMetadata.get(index)
  if (!metadata) throw new AppError('NOT_CONFIGURED', 'Expected a built-in knowledge index')
  const parsed = request.safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid knowledge changes')
  const { tenant, source, changes, dryRun, reportPartial } = parsed.data
  const ids = changes.map((c) => c.id)
  if (new Set(ids).size !== ids.length) throw new AppError('INVALID_INPUT', 'Duplicate document ID')

  const existing = await metadata.read(tenant, ids)
  const report: SyncReport = {
    dryRun,
    created: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    results: [],
  }
  async function conflict(position?: number): Promise<never> {
    if (!reportPartial) throw new DocumentRevisionConflict()
    // The session or the batch grant may have changed while waiting for a write.
    await checkWrite?.()
    throw new SyncConflictError(position === undefined ? undefined : report.results.slice(0, position))
  }
  // Keep positions aligned with the original batch, including no-op entries.
  const writes: Array<(() => Promise<void>) | null> = []
  for (const change of changes) {
    const { id, expectedRevision } = change
    const previous = existing.get(id)
    const owner = hash([tenant, source, id])
    const stored = previous && revisionPattern.exec(previous.revision)
    if (previous && stored?.[1] !== owner)
      throw new AppError('DENIED', 'Document belongs to a different source')
    if (expectedRevision !== undefined && expectedRevision !== previous?.revision) return conflict()
    if (change.op === 'remove') {
      report.removed++
      report.results.push({ id, status: 'removed' })
      writes.push(async () => {
        if (!(await index.remove(tenant, id, change.expectedRevision, checkWrite)))
          throw new DocumentRevisionConflict()
      })
      continue
    }

    const markdown = change.markdown.replace(/\r\n?/g, '\n')
    const body = hash([owner, markdown])
    const readers = change.readers ? [...new Set(change.readers)] : previous?.readers
    if (previous && stored) {
      if (
        fingerprint(stored[2], previous.readers, previous) === fingerprint(body, readers, metadata)
      ) {
        report.unchanged++
        report.results.push({ id, status: 'unchanged', revision: previous.revision })
        writes.push(null)
        continue
      }
      if (expectedRevision === undefined) return conflict()
    }

    // The random suffix distinguishes A -> B -> A and delete/recreate from a stale A.
    const revision = ['sync', 'v1', owner, body, randomUUID()].join('.')
    const doc = { tenant, id, revision, markdown, readers }
    scanMarkdown(markdown)
    const status = previous ? 'updated' : 'created'
    report[status]++
    report.results.push({ id, status, ...(!dryRun && { revision }) })
    writes.push(async () => {
      await index.upsert(doc, expectedRevision, checkWrite)
    })
  }
  if (!dryRun) {
    for (const [position, write] of writes.entries()) {
      if (!write) continue
      if (checkWrite) await checkWrite()
      try {
        await write()
      } catch (error) {
        if (error instanceof DocumentRevisionConflict) return conflict(position)
        // Storage or model failures can have uncertain outcomes. Never infer a receipt.
        throw error
      }
    }
  }
  return report
}
