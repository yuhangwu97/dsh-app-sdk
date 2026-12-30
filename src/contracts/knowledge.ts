import { z } from 'zod'
import { AppError } from './errors.js'
import type { Principal } from './principal.js'

export interface Passage {
  id: string
  revision: string
  text: string
  readonly metadata?: Readonly<Record<string, string | number | boolean>>
}

export interface Knowledge {
  /** Require a verified source manifest before reopening a saved knowledge answer. */
  readonly revalidateHistory?: true
  /** Stable identity of the source and its authorization scope for history revalidation. */
  readonly bindingId?: string
  /** Optional direct reload by source ID. Enforce the same permissions as search. */
  reload?(ids: readonly string[], who: Principal): Promise<Passage[]>
  search(query: string, who: Principal, limit?: number, signal?: AbortSignal): Promise<Passage[]>
}

export class DocumentRevisionConflict extends AppError {
  constructor() {
    super('INVALID_INPUT', 'Document revision conflict')
  }
}

export interface MarkdownDocument {
  tenant: string
  id: string
  revision: string
  markdown: string
  /** Omit on create for tenant-wide access. Omit on update to keep the current ACL. */
  readers?: readonly string[]
}

export interface MarkdownKnowledge extends Knowledge {
  /** Create without a precondition. Replacing a document requires its current revision. */
  upsert(document: MarkdownDocument, expectedRevision?: string): void
  /** Remove a specific revision. Returns false if the document is already absent. */
  remove(tenant: string, id: string, expectedRevision: string): boolean
}

export interface SyncableKnowledge extends Knowledge {
  upsert(
    document: MarkdownDocument,
    expectedRevision?: string,
    checkWrite?: () => Promise<void>,
  ): void | Promise<void>
  remove(
    tenant: string,
    id: string,
    expectedRevision: string,
    checkWrite?: () => Promise<void>,
  ): boolean | Promise<boolean>
}

const key = z.string().refine((value) => value.trim().length > 0)
export const documentSchema = z.strictObject({
  tenant: key,
  id: key,
  revision: key,
  markdown: key,
  readers: z.array(key).optional(),
})

// Ingestion-only metadata. Neither the public Knowledge API nor a spread of an index
// should give a reader access to the ACLs and revisions of arbitrary documents.
export interface SyncRecord {
  revision: string
  readers?: string[]
  model?: string
  dimensions?: number
}

export interface SyncMetadataReader {
  model?: string
  dimensions?: number
  read(tenant: string, ids: string[]): Promise<Map<string, SyncRecord>>
}

const syncMetadata = new WeakMap<Knowledge, SyncMetadataReader>()

export function registerSyncMetadata(index: Knowledge, reader: SyncMetadataReader): void {
  syncMetadata.set(index, reader)
}

export function getSyncMetadata(index: Knowledge): SyncMetadataReader | undefined {
  return syncMetadata.get(index)
}

export function hasSyncMetadata(index: Knowledge): boolean {
  return syncMetadata.has(index)
}
