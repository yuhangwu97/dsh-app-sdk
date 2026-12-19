import type { InboxDecision, InboxEvent, InboxFilter, InboxItem, InboxPage } from '../contracts/inbox.js'
import { ClientError } from './chat-client.js'

type Options = { signal?: AbortSignal }
type WriteOptions = Options & Pick<InboxDecision, 'expectedRevision'>
type Post = (body: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>

function input(): never { throw new ClientError('INVALID_INPUT') }
function invalid(): never { throw new ClientError('INVALID_RESPONSE') }
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function text(value: unknown, max = 256): value is string {
  return typeof value === 'string' && value.length <= max && /\S/.test(value)
}
export function isInboxRevision(value: unknown): value is string {
  return text(value, 128)
}
function revisionField(expectedRevision: unknown) {
  if (expectedRevision === undefined) return {}
  if (!isInboxRevision(expectedRevision)) input()
  return { expectedRevision }
}
function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function decision(value: unknown): value is InboxDecision['decision'] {
  return value === 'approve' || value === 'reject' || value === 'reconcile'
}

function projectEvent(raw: unknown): InboxEvent {
  if (!record(raw)) invalid()
  const { user, at, action, role, comment, assignee } = raw
  if (!text(user) || !timestamp(at) ||
      (!decision(action) && action !== 'assign' && action !== 'withdraw')) invalid()
  const event: InboxEvent = { user, at, action }
  if (role !== undefined) event.role = text(role) ? role : invalid()
  if (comment !== undefined) event.comment = text(comment, 2048) ? comment : invalid()
  if (assignee !== undefined) event.assignee = text(assignee) ? assignee : invalid()
  return event
}

function projectItem(raw: unknown): InboxItem {
  if (!record(raw) || 'error' in raw) invalid()
  const { runId, tool, owner, message, createdAt, status, overdue, stage, reference, assignee, history, revision } = raw
  if (!text(runId) || !text(tool) || !text(owner) || !text(message, 2048) || !timestamp(createdAt) ||
      typeof overdue !== 'boolean' || !Array.isArray(history) ||
      (status !== 'pending_approval' && status !== 'running' && status !== 'completed' &&
       status !== 'failed' && status !== 'rejected' && status !== 'withdrawn')) invalid()
  const item: InboxItem = { runId, tool, owner, message, createdAt, status, overdue, history: history.map(projectEvent) }
  if (raw.canResume !== undefined) {
    if (typeof raw.canResume !== 'boolean' || status !== 'running') invalid()
    item.canResume = raw.canResume
  }
  if (revision !== undefined) item.revision = isInboxRevision(revision) ? revision : invalid()
  if (stage !== undefined) item.stage = text(stage) ? stage : invalid()
  if (reference !== undefined) item.reference = text(reference) ? reference : invalid()
  if (assignee !== undefined) item.assignee = text(assignee) ? assignee : invalid()
  return item
}

export function inboxMethods(post: Post) {
  async function request(runId: string, operation: Record<string, unknown>, options?: Options): Promise<InboxItem> {
    if (!text(runId)) input()
    const item = projectItem(await post({ ...operation, runId }, options?.signal))
    if (item.runId !== runId) invalid()
    return item
  }
  return {
    async list(filter: InboxFilter = {}, options?: Options): Promise<InboxPage> {
      if (!record(filter)) input()
      const { view, cursor, limit } = filter
      if ((view !== undefined && view !== 'mine' && view !== 'pending' && view !== 'handled') ||
          (cursor !== undefined && !text(cursor, 2048)) ||
          (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100))) input()
      const data = await post({ op: 'list', view, cursor, limit }, options?.signal)
      if (!record(data) || 'error' in data || !Array.isArray(data.items) || data.items.length > (limit ?? 100)) invalid()
      const items = data.items.map(projectItem)
      if (new Set(items.map(item => item.runId)).size !== items.length) invalid()
      if (data.cursor === undefined) return { items }
      if (!text(data.cursor, 2048) || data.cursor === cursor) invalid()
      return { items, cursor: data.cursor }
    },
    get(runId: string, options?: Options) {
      return request(runId, { op: 'get' }, options)
    },
    async review(runId: string, review: InboxDecision, options?: Options) {
      if (!record(review) || !decision(review.decision) ||
          (review.comment !== undefined && !text(review.comment, 2048))) input()
      return request(runId, {
        op: 'review', decision: review.decision, comment: review.comment, ...revisionField(review.expectedRevision),
      }, options)
    },
    async assign(runId: string, assignee: string, options?: WriteOptions) {
      if (!text(assignee)) input()
      return request(runId, { op: 'assign', assignee, ...revisionField(options?.expectedRevision) }, options)
    },
    async withdraw(runId: string, options?: WriteOptions) {
      return request(runId, { op: 'withdraw', ...revisionField(options?.expectedRevision) }, options)
    },
  }
}

export type InboxClient = ReturnType<typeof inboxMethods>
