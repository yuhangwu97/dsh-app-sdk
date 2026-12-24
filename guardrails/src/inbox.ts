/**
 * Standalone approval inbox for the guardrails kernel: multi-level approval chains,
 * dual-control/SoD (owner cannot approve, distinct reviewers, no self/requester
 * delegation, no widening), delegation, escalation, reminders, timeouts, idempotent
 * decisions, tenant isolation, bounded audit and structural channel payloads for
 * Feishu, DingTalk, WeCom, Slack, Teams and Email.
 *
 * No background timers: the host calls tick(). No DSH/core dependency; no real
 * channel credentials or network are required in tests.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { GuardrailError } from './errors.js'
import { assertPlainObject, fail, isPlainObject, MAX_SUMMARY_CHARS, type MaybePromise } from './internal.js'
import { identity, type GuardrailPrincipal } from './principal.js'

export type { GuardrailPrincipal } from './principal.js'

export type InboxPrincipal = GuardrailPrincipal & { readonly roles?: readonly string[] }
export type InboxStatus = 'pending' | 'approved' | 'rejected' | 'expired'
export type InboxDecision = 'approve' | 'reject'
export type InboxEvent = 'requested' | 'reminder' | 'escalated'
export type InboxChannelKind = 'feishu' | 'dingtalk' | 'wecom' | 'slack' | 'teams' | 'email'
export type InboxAuditType = 'request' | 'decision' | 'delegate' | 'escalate' | 'reminder' | 'expire' | 'channel' | 'deny'

const MAX_LEVELS = 10
const MAX_REVIEWERS = 32
const MAX_ROLES = 16
const MAX_DELEGATIONS = 32
const MAX_TIMER = 30 * 24 * 60 * 60 * 1000
const MAX_COMMENT = 512
const MAX_LIST = 100
const CHANNEL_KINDS = new Set<InboxChannelKind>(['feishu', 'dingtalk', 'wecom', 'slack', 'teams', 'email'])
const WEBHOOK_KINDS = ['feishu', 'dingtalk', 'wecom', 'slack', 'teams'] as const
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const RESERVED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'proxy-connection', 'keep-alive'])

export interface InboxLevelInput {
  reviewers?: readonly string[]
  roles?: readonly string[]
  required?: number
}

export interface InboxEscalationInput {
  afterMs?: number
  to?: string | readonly string[]
  role?: string
}

export interface InboxApprovalInput {
  requestId?: string
  tool: string
  tenant?: string
  owner: GuardrailPrincipal
  summary?: string
  /** Ignored when present (allows an ApprovalView to be passed through with reviewers added). */
  status?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  levels?: readonly InboxLevelInput[]
  reviewers?: readonly string[]
  roles?: readonly string[]
  required?: number
  timeoutMs?: number
  reminderMs?: number
  escalation?: InboxEscalationInput
  channels?: readonly string[]
}

export interface InboxRequestOptions {
  channel?: string
  channels?: readonly string[]
}

export interface InboxDecisionOptions {
  comment?: string
}

export interface InboxNotificationPayload {
  event: InboxEvent
  requestId: string
  tool: string
  tenant: string
  summary: string
  level: number
  levelCount: number
  expiresAt: string | null
  createdAt: string
  status: InboxStatus
}

export interface InboxChannelContext {
  event: InboxEvent
  requestId: string
  kind: InboxChannelKind
}

export interface ApprovalChannel {
  id: string
  kind: string
  send(notification: InboxNotificationPayload, context: { event: InboxEvent; requestId: string }): void | Promise<void>
}

export interface InboxChannelOptions {
  id?: string
  /** Receives the built structural payload and a safe context; if provided, no webhook fetch is made. */
  send?: (payload: unknown, context: InboxChannelContext) => void | Promise<void>
  fetch?: typeof fetch
  webhookUrl?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface InboxAuditEvent {
  type: InboxAuditType
  at: string
  tenant?: string
  user?: string
  tool?: string
  requestId?: string
  level?: number
  decision?: InboxDecision
  status?: string
  code?: string
  channel?: string
  event?: string
}

export type InboxAuditSink = (event: InboxAuditEvent) => void | Promise<void>

interface InboxLevelRecord {
  index: number
  reviewers: string[]
  roles: string[]
  required: number
  approvals: { by: GuardrailPrincipal; at: string; comment?: string }[]
}

interface InboxEscalation {
  afterMs: number
  to: string[]
  role?: string
}

interface InboxDelegation {
  level: number
  from: GuardrailPrincipal
  to: string
  at: string
}

interface InboxRequestRecord {
  id: string
  tool: string
  tenant: string
  owner: GuardrailPrincipal
  summary: string
  levels: InboxLevelRecord[]
  currentLevel: number
  status: InboxStatus
  createdAt: number
  updatedAt: number
  levelStartedAt: number
  expiresAt: number | null
  reminderMs: number | null
  lastRemindedAt: number | null
  escalation: InboxEscalation | null
  escalatedLevels: number[]
  delegations: InboxDelegation[]
  channels: string[]
  decision?: { by: GuardrailPrincipal; decision: InboxDecision; at: string; comment?: string }
}

export interface InboxRequestView {
  requestId: string
  tool: string
  tenant: string
  owner: GuardrailPrincipal
  summary: string
  status: InboxStatus
  currentLevel: number
  levelCount: number
  levels: {
    level: number
    reviewers: string[]
    roles: string[]
    required: number
    approved: number
    delegated: string[]
  }[]
  approvals: { level: number; by: GuardrailPrincipal; at: string; comment?: string }[]
  createdAt: string
  updatedAt: string
  expiresAt: string | null
  reminderMs: number | null
  lastRemindedAt: string | null
  escalated: boolean
  delegations: { level: number; from: GuardrailPrincipal; to: string; at: string }[]
  decision?: { by: GuardrailPrincipal; decision: InboxDecision; at: string; comment?: string }
  idempotent?: boolean
}

export interface InboxTickResult {
  reminded: string[]
  escalated: string[]
  expired: string[]
}

export interface InboxState {
  version: 1
  requests: Record<string, InboxRequestRecord>
  audit: InboxAuditEvent[]
}

export interface ApprovalInboxStore {
  load(): Promise<InboxState | null>
  save(state: InboxState): Promise<void>
}

export interface ApprovalInboxOptions {
  channels?: readonly ApprovalChannel[]
  store?: ApprovalInboxStore
  now?: () => number
  reminderMs?: number
  escalation?: InboxEscalationInput
  timeoutMs?: number
  tenant?: string
  maxApprovals?: number
  maxAuditEvents?: number
  fetch?: typeof fetch
  webhook?: Partial<Record<(typeof WEBHOOK_KINDS)[number], string>>
  audit?: InboxAuditSink
}

export interface ApprovalInbox {
  request(approval: InboxApprovalInput, options?: InboxRequestOptions): Promise<InboxRequestView>
  decide(
    principal: InboxPrincipal,
    requestId: string,
    decision: InboxDecision,
    options?: InboxDecisionOptions,
  ): Promise<InboxRequestView>
  delegate(principal: InboxPrincipal, requestId: string, to: string | GuardrailPrincipal): Promise<InboxRequestView>
  escalate(requestId: string, target?: InboxEscalationInput): Promise<InboxRequestView>
  remind(requestId: string): Promise<InboxRequestView>
  expire(requestId: string): Promise<InboxRequestView>
  tick(): Promise<InboxTickResult>
  pending(principal?: InboxPrincipal): Promise<InboxRequestView[]>
  get(requestId: string, principal?: InboxPrincipal): InboxRequestView | null
  auditEvents(): InboxAuditEvent[]
  close(): Promise<void>
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function normalizePrincipal(value: unknown): { tenant: string; user: string; roles: string[] } {
  if (!isPlainObject(value)) throw new GuardrailError('DENIED')
  const base = identity(value)
  let roles: string[] = []
  if (value.roles !== undefined) {
    if (!Array.isArray(value.roles) || value.roles.length > MAX_ROLES) throw new GuardrailError('DENIED')
    roles = []
    for (const role of value.roles) {
      if (typeof role !== 'string' || !role.trim() || role.length > 128 || /[\u0000-\u001f\u007f]/.test(role))
        throw new GuardrailError('DENIED')
      if (!roles.includes(role)) roles.push(role)
    }
  }
  return { tenant: base.tenant, user: base.user, roles }
}

function toIso(ms: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) throw new GuardrailError('RUNTIME_FAILED', 'Invalid clock')
  return new Date(ms).toISOString()
}

function normalizeUserList(value: unknown, max: number, label: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > max) fail('INVALID_INPUT', 'Invalid ' + label)
  const users: string[] = []
  for (const user of value) {
    if (typeof user !== 'string' || !user.trim() || user.length > 128 || /[\u0000-\u001f\u007f]/.test(user))
      fail('INVALID_INPUT', 'Invalid ' + label)
    if (!users.includes(user)) users.push(user)
  }
  return users
}

function normalizeRoleList(value: unknown, max: number, label: string): string[] {
  return normalizeUserList(value, max, label)
}

function normalizeDuration(value: unknown, label: string, allowZero = false): number {
  if (!Number.isInteger(value) || (allowZero ? (value as number) < 0 : (value as number) <= 0) || (value as number) > MAX_TIMER)
    fail('INVALID_INPUT', 'Invalid ' + label)
  return value as number
}

function normalizeEscalation(value: unknown, defaultAfterMs: number | null): InboxEscalation | null {
  if (value === undefined || value === null) return null
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid escalation')
  const allowed = new Set(['afterMs', 'to', 'role'])
  if (Object.keys(value).some((key) => !allowed.has(key))) fail('INVALID_INPUT', 'Invalid escalation')
  const to = value.to === undefined ? [] : typeof value.to === 'string' ? normalizeUserList([value.to], 1, 'escalation.to') : normalizeUserList(value.to, 32, 'escalation.to')
  let role: string | undefined
  if (value.role !== undefined) {
    if (typeof value.role !== 'string' || !value.role.trim() || value.role.length > 128 || /[\u0000-\u001f\u007f]/.test(value.role))
      fail('INVALID_INPUT', 'Invalid escalation.role')
    role = value.role
  }
  if (!to.length && role === undefined) fail('INVALID_INPUT', 'Escalation requires a target')
  const afterMs =
    value.afterMs === undefined
      ? (defaultAfterMs ?? 0)
      : normalizeDuration(value.afterMs, 'escalation.afterMs', true)
  return { afterMs, to, ...(role !== undefined && { role }) }
}

function normalizeLevels(input: InboxApprovalInput): InboxLevelRecord[] {
  const rawLevels: InboxLevelInput[] =
    input.levels !== undefined
      ? [...input.levels]
      : [{ reviewers: input.reviewers, roles: input.roles, required: input.required }]
  if (!Array.isArray(rawLevels) || rawLevels.length < 1 || rawLevels.length > MAX_LEVELS)
    fail('INVALID_INPUT', 'Invalid approval levels')
  return rawLevels.map((level, index) => {
    if (!isPlainObject(level)) fail('INVALID_INPUT', 'Invalid approval level')
    const allowed = new Set(['reviewers', 'roles', 'required'])
    if (Object.keys(level).some((key) => !allowed.has(key))) fail('INVALID_INPUT', 'Invalid approval level')
    const reviewers = normalizeUserList(level.reviewers, MAX_REVIEWERS, 'level.reviewers')
    const roles = normalizeRoleList(level.roles, MAX_ROLES, 'level.roles')
    if (!reviewers.length && !roles.length) fail('INVALID_INPUT', 'Approval level requires reviewers or roles')
    const required = level.required === undefined ? 1 : level.required
    if (!Number.isInteger(required) || (required as number) < 1 || (required as number) > 10)
      fail('INVALID_INPUT', 'Invalid level.required')
    return { index, reviewers, roles, required: required as number, approvals: [] }
  })
}

function normalizeChannelIds(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_LIST) fail('INVALID_INPUT', 'Invalid channel list')
  const ids: string[] = []
  for (const id of value) {
    if (typeof id !== 'string' || !id.trim() || id.length > 64 || /[\u0000-\u001f\u007f]/.test(id))
      fail('INVALID_INPUT', 'Invalid channel id')
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

function normalizeHeaderRecord(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  if (!isPlainObject(value)) fail('INVALID_INPUT', 'Invalid channel headers')
  const keys = Object.keys(value)
  if (keys.length > 64) fail('INVALID_INPUT', 'Invalid channel headers')
  const result: Record<string, string> = {}
  let total = 0
  for (const name of keys) {
    if (name.length > 128 || !HEADER_NAME.test(name) || RESERVED_HEADERS.has(name.toLowerCase()))
      fail('INVALID_INPUT', 'Invalid channel headers')
    const headerValue = value[name]
    if (typeof headerValue !== 'string' || headerValue.length > 4096 || /[\r\n\u0000]/.test(headerValue))
      fail('INVALID_INPUT', 'Invalid channel headers')
    total += name.length + headerValue.length
    if (total > 16 * 1024) fail('INVALID_INPUT', 'Invalid channel headers')
    result[name] = headerValue
  }
  return result
}

function normalizeWebhookUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value))
    fail('INVALID_INPUT', 'Invalid webhookUrl')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    fail('INVALID_INPUT', 'Invalid webhookUrl')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.hash)
    fail('INVALID_INPUT', 'Invalid webhookUrl')
  return url.href
}

// ---------------------------------------------------------------------------
// Structural channel payload builders
// ---------------------------------------------------------------------------

function notificationTitle(payload: InboxNotificationPayload): string {
  const verb = payload.event === 'requested' ? 'Approval required' : payload.event === 'reminder' ? 'Approval reminder' : 'Approval escalated'
  return `${verb}: ${payload.tool}`
}

function notificationText(payload: InboxNotificationPayload): string {
  const lines = [
    notificationTitle(payload),
    `Request: ${payload.requestId}`,
    `Tenant: ${payload.tenant}`,
    `Summary: ${payload.summary}`,
    `Level: ${payload.level}/${payload.levelCount}`,
    `Status: ${payload.status}`,
    `Expires: ${payload.expiresAt ?? 'never'}`,
  ]
  return lines.join('\n')
}

export function buildFeishuCard(payload: InboxNotificationPayload): Record<string, unknown> {
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: notificationTitle(payload) },
        template: payload.event === 'escalated' ? 'red' : 'orange',
      },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: notificationText(payload) } },
        {
          tag: 'action',
          actions: [
            { tag: 'button', text: { tag: 'plain_text', content: 'Approve' }, type: 'primary', value: { requestId: payload.requestId, action: 'approve' } },
            { tag: 'button', text: { tag: 'plain_text', content: 'Reject' }, type: 'danger', value: { requestId: payload.requestId, action: 'reject' } },
          ],
        },
      ],
    },
  }
}

export function buildDingTalkPayload(payload: InboxNotificationPayload): Record<string, unknown> {
  return {
    msgtype: 'actionCard',
    actionCard: {
      title: notificationTitle(payload),
      text: notificationText(payload),
      btnOrientation: '0',
    },
  }
}

export function buildWeComPayload(payload: InboxNotificationPayload): Record<string, unknown> {
  return {
    msgtype: 'markdown',
    markdown: { content: notificationText(payload) },
  }
}

export function buildSlackPayload(payload: InboxNotificationPayload): Record<string, unknown> {
  return {
    text: notificationTitle(payload),
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: notificationTitle(payload), emoji: true } },
      { type: 'section', text: { type: 'mrkdwn', text: notificationText(payload) } },
      {
        type: 'actions',
        elements: [
          { type: 'button', text: { type: 'plain_text', text: 'Approve' }, style: 'primary', action_id: 'approve', value: payload.requestId },
          { type: 'button', text: { type: 'plain_text', text: 'Reject' }, style: 'danger', action_id: 'reject', value: payload.requestId },
        ],
      },
    ],
  }
}

export function buildTeamsPayload(payload: InboxNotificationPayload): Record<string, unknown> {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: notificationTitle(payload), weight: 'Bolder', wrap: true },
            { type: 'TextBlock', text: notificationText(payload), wrap: true },
          ],
          actions: [
            { type: 'Action.Submit', title: 'Approve', data: { action: 'approve', requestId: payload.requestId } },
            { type: 'Action.Submit', title: 'Reject', data: { action: 'reject', requestId: payload.requestId } },
          ],
        },
      },
    ],
  }
}

export function buildEmailPayload(payload: InboxNotificationPayload): Record<string, unknown> {
  return { subject: `[${payload.event}] ${notificationTitle(payload)}`, text: notificationText(payload) }
}

function buildChannelPayload(kind: InboxChannelKind, payload: InboxNotificationPayload): unknown {
  switch (kind) {
    case 'feishu': return buildFeishuCard(payload)
    case 'dingtalk': return buildDingTalkPayload(payload)
    case 'wecom': return buildWeComPayload(payload)
    case 'slack': return buildSlackPayload(payload)
    case 'teams': return buildTeamsPayload(payload)
    case 'email': return buildEmailPayload(payload)
  }
}

/** Create a structural channel adapter. No real credentials/network are required; `send` or webhook fetch is injectable. */
export function createInboxChannel(kind: InboxChannelKind, options: InboxChannelOptions = {}): ApprovalChannel {
  if (!CHANNEL_KINDS.has(kind)) fail('INVALID_INPUT', 'Invalid channel kind')
  assertPlainObject(options, 'Invalid channel options')
  const allowed = new Set(['id', 'send', 'fetch', 'webhookUrl', 'headers', 'timeoutMs'])
  if (Object.keys(options).some((key) => !allowed.has(key))) fail('INVALID_INPUT', 'Invalid channel options')
  const id = options.id === undefined ? kind : options.id
  if (typeof id !== 'string' || !id.trim() || id.length > 64 || /[\u0000-\u001f\u007f]/.test(id))
    fail('INVALID_INPUT', 'Invalid channel id')
  if (options.send !== undefined && typeof options.send !== 'function') fail('INVALID_INPUT', 'Invalid channel send')
  if (options.fetch !== undefined && typeof options.fetch !== 'function') fail('INVALID_INPUT', 'Invalid channel fetch')
  const headers = normalizeHeaderRecord(options.headers)
  const timeoutMs = options.timeoutMs === undefined ? 10_000 : normalizeDuration(options.timeoutMs, 'channel timeoutMs')
  let webhookUrl: string | undefined
  if (options.webhookUrl !== undefined) webhookUrl = normalizeWebhookUrl(options.webhookUrl)
  if (options.send === undefined) {
    if (kind === 'email') fail('INVALID_INPUT', 'Email channel requires send')
    if (webhookUrl === undefined) fail('INVALID_INPUT', 'Channel requires send or webhookUrl')
  }
  const fetchImpl = options.fetch ?? fetch
  return {
    id,
    kind,
    async send(notification, context) {
      const payload = buildChannelPayload(kind, notification)
      if (options.send) {
        await options.send(payload, { event: context.event, requestId: context.requestId, kind })
        return
      }
      if (webhookUrl === undefined) fail('INVALID_INPUT', 'Channel requires send or webhookUrl')
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetchImpl(webhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(payload),
          signal: controller.signal,
        })
        if (!response.ok) throw new GuardrailError('TOOL_FAILED', 'Channel webhook failed')
      } catch (error) {
        if (error instanceof GuardrailError) throw error
        if (controller.signal.aborted) throw new GuardrailError('ABORTED', 'Channel webhook timed out')
        throw new GuardrailError('TOOL_FAILED', 'Channel webhook failed')
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Inbox stores (memory / file / custom)
// ---------------------------------------------------------------------------

function cloneState(state: InboxState): InboxState {
  return structuredClone(state)
}

function validateState(value: unknown): InboxState {
  if (!isPlainObject(value) || value.version !== 1 || !isPlainObject(value.requests) || !Array.isArray(value.audit))
    throw new GuardrailError('INVALID_OUTPUT', 'Invalid inbox store state')
  if (value.audit.length > 10_000) throw new GuardrailError('INVALID_OUTPUT', 'Invalid inbox store state')
  for (const [id, request] of Object.entries(value.requests)) {
    if (!isPlainObject(request) || request.id !== id || typeof request.tool !== 'string' || typeof request.tenant !== 'string' ||
        typeof request.summary !== 'string' || !Array.isArray(request.levels) || !Array.isArray(request.delegations) ||
        typeof request.createdAt !== 'number' || typeof request.updatedAt !== 'number' ||
        !['pending', 'approved', 'rejected', 'expired'].includes(request.status as string))
      throw new GuardrailError('INVALID_OUTPUT', 'Invalid inbox store state')
  }
  return value as unknown as InboxState
}

/** Process-local inbox store (serialized snapshot). */
export function createMemoryInboxStore(): ApprovalInboxStore {
  let state: InboxState | null = null
  return {
    async load() {
      return state === null ? null : cloneState(state)
    },
    async save(next) {
      state = cloneState(next)
    },
  }
}

/** Single-process atomic file inbox store (JSON, temp + rename, 0600). No cross-process lock. */
export function createFileInboxStore(file: string): ApprovalInboxStore {
  if (typeof file !== 'string' || !file.trim() || !isAbsolute(file))
    fail('INVALID_INPUT', 'Expected an absolute inbox store path')
  return {
    async load() {
      let raw: string
      try {
        raw = await readFile(file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
        throw new GuardrailError('INVALID_OUTPUT', 'Inbox store is unreadable')
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new GuardrailError('INVALID_OUTPUT', 'Inbox store is invalid')
      }
      return validateState(parsed)
    },
    async save(next) {
      const directory = dirname(file)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const temp = join(directory, '.' + basename(file) + '.' + process.pid + '.' + randomUUID() + '.tmp')
      try {
        await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(temp, file)
      } catch {
        await unlink(temp).catch(() => {})
        throw new GuardrailError('INVALID_OUTPUT', 'Inbox store write failed')
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

function toView(request: InboxRequestRecord, idempotent?: boolean): InboxRequestView {
  const approvals = request.levels.flatMap((level) =>
    level.approvals.map((approval) => ({
      level: level.index + 1,
      by: { ...approval.by },
      at: approval.at,
      ...(approval.comment !== undefined && { comment: approval.comment }),
    })),
  )
  return {
    requestId: request.id,
    tool: request.tool,
    tenant: request.tenant,
    owner: { ...request.owner },
    summary: request.summary,
    status: request.status,
    currentLevel: request.currentLevel + 1,
    levelCount: request.levels.length,
    levels: request.levels.map((level) => ({
      level: level.index + 1,
      reviewers: [...level.reviewers],
      roles: [...level.roles],
      required: level.required,
      approved: level.approvals.length,
      delegated: request.delegations.filter((entry) => entry.level === level.index).map((entry) => entry.to),
    })),
    approvals,
    createdAt: toIso(request.createdAt),
    updatedAt: toIso(request.updatedAt),
    expiresAt: request.expiresAt === null ? null : toIso(request.expiresAt),
    reminderMs: request.reminderMs,
    lastRemindedAt: request.lastRemindedAt === null ? null : toIso(request.lastRemindedAt),
    escalated: request.escalatedLevels.includes(request.currentLevel),
    delegations: request.delegations.map((entry) => ({
      level: entry.level + 1,
      from: { ...entry.from },
      to: entry.to,
      at: entry.at,
    })),
    ...(request.decision && {
      decision: {
        by: { ...request.decision.by },
        decision: request.decision.decision,
        at: request.decision.at,
        ...(request.decision.comment !== undefined && { comment: request.decision.comment }),
      },
    }),
    ...(idempotent === true && { idempotent: true }),
  }
}

/**
 * Create an approval inbox. The returned object is the approval UI/notification
 * layer: it does not execute business writes; the host applies the outcome through
 * the guardrail/kernel. The host calls tick() for reminders/escalation/timeouts.
 */
export async function createApprovalInbox(options: ApprovalInboxOptions = {}): Promise<ApprovalInbox> {
  assertPlainObject(options, 'Invalid inbox options')
  const allowed = new Set([
    'channels', 'store', 'now', 'reminderMs', 'escalation', 'timeoutMs', 'tenant', 'maxApprovals',
    'maxAuditEvents', 'fetch', 'webhook', 'audit',
  ])
  if (Object.keys(options).some((key) => !allowed.has(key))) fail('INVALID_INPUT', 'Invalid inbox options')
  if (options.channels !== undefined && !Array.isArray(options.channels)) fail('INVALID_INPUT', 'Invalid inbox channels')
  if (options.store !== undefined) {
    assertPlainObject(options.store, 'Invalid inbox store')
    if (typeof options.store.load !== 'function' || typeof options.store.save !== 'function')
      fail('INVALID_INPUT', 'Invalid inbox store')
  }
  if (options.now !== undefined && typeof options.now !== 'function') fail('INVALID_INPUT', 'Invalid inbox now')
  if (options.fetch !== undefined && typeof options.fetch !== 'function') fail('INVALID_INPUT', 'Invalid inbox fetch')
  if (options.audit !== undefined && typeof options.audit !== 'function') fail('INVALID_INPUT', 'Invalid inbox audit')
  if (options.tenant !== undefined && (typeof options.tenant !== 'string' || !options.tenant.trim() || options.tenant.length > 256 || /[\u0000-\u001f\u007f]/.test(options.tenant)))
    fail('INVALID_INPUT', 'Invalid inbox tenant')
  const tenant = options.tenant
  const reminderMs = options.reminderMs === undefined ? null : normalizeDuration(options.reminderMs, 'reminderMs')
  const timeoutMs = options.timeoutMs === undefined ? null : normalizeDuration(options.timeoutMs, 'timeoutMs')
  const escalation = normalizeEscalation(options.escalation, reminderMs)
  const maxApprovals = options.maxApprovals === undefined ? 500 : options.maxApprovals
  if (!Number.isInteger(maxApprovals) || maxApprovals < 1 || maxApprovals > 10_000) fail('INVALID_INPUT', 'Invalid maxApprovals')
  const maxAuditEvents = options.maxAuditEvents === undefined ? 500 : options.maxAuditEvents
  if (!Number.isInteger(maxAuditEvents) || maxAuditEvents < 1 || maxAuditEvents > 10_000) fail('INVALID_INPUT', 'Invalid maxAuditEvents')

  // Channels: explicit adapters plus auto webhook channels.
  const channels = new Map<string, ApprovalChannel>()
  const register = (channel: ApprovalChannel): void => {
    if (!isPlainObject(channel) || typeof channel.id !== 'string' || !channel.id.trim() || channel.id.length > 64 ||
        /[\u0000-\u001f\u007f]/.test(channel.id) || typeof channel.send !== 'function')
      fail('INVALID_INPUT', 'Invalid inbox channel')
    if (channels.has(channel.id)) fail('INVALID_INPUT', 'Duplicate inbox channel')
    channels.set(channel.id, channel)
  }
  for (const channel of options.channels ?? []) register(channel)
  if (options.webhook !== undefined) {
    assertPlainObject(options.webhook, 'Invalid inbox webhook')
    const allowedKinds = new Set(WEBHOOK_KINDS)
    for (const [kind, url] of Object.entries(options.webhook)) {
      if (!allowedKinds.has(kind as (typeof WEBHOOK_KINDS)[number])) fail('INVALID_INPUT', 'Invalid inbox webhook')
      register(createInboxChannel(kind as InboxChannelKind, {
        webhookUrl: url as string,
        ...(options.fetch !== undefined && { fetch: options.fetch }),
      }))
    }
  }

  const store = options.store ?? createMemoryInboxStore()
  const loaded = await store.load()
  const state: InboxState = loaded === null ? { version: 1, requests: {}, audit: [] } : validateState(loaded)
  const requests = new Map<string, InboxRequestRecord>(Object.entries(state.requests))
  const audit: InboxAuditEvent[] = [...state.audit].slice(-maxAuditEvents)
  const nowFn = (options.now as (() => number) | undefined) ?? Date.now
  function now(): number {
    const value = nowFn()
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new GuardrailError('RUNTIME_FAILED', 'Invalid clock')
    return value
  }

  function recordAudit(event: Omit<InboxAuditEvent, 'at'>): void {
    const clean: InboxAuditEvent = {
      type: event.type,
      at: new Date(now()).toISOString(),
      ...(typeof event.tenant === 'string' && { tenant: event.tenant }),
      ...(typeof event.user === 'string' && { user: event.user }),
      ...(typeof event.tool === 'string' && { tool: event.tool }),
      ...(typeof event.requestId === 'string' && { requestId: event.requestId }),
      ...(typeof event.level === 'number' && { level: event.level }),
      ...(typeof event.decision === 'string' && { decision: event.decision }),
      ...(typeof event.status === 'string' && { status: event.status }),
      ...(typeof event.code === 'string' && { code: event.code }),
      ...(typeof event.channel === 'string' && { channel: event.channel }),
      ...(typeof event.event === 'string' && { event: event.event }),
    }
    audit.push(clean)
    if (audit.length > maxAuditEvents) audit.shift()
    if (options.audit) {
      try {
        void Promise.resolve(options.audit({ ...clean })).catch(() => {})
      } catch {
        /* best-effort audit */
      }
    }
  }

  function deny(principal: { tenant: string; user: string }, request: InboxRequestRecord | undefined, tool: string | undefined, code: 'DENIED' | 'INVALID_INPUT' | 'NOT_FOUND' = 'DENIED'): void {
    recordAudit({
      type: 'deny',
      tenant: principal.tenant,
      user: principal.user,
      ...(tool !== undefined && { tool }),
      ...(request && { requestId: request.id, level: request.currentLevel + 1 }),
      code,
    })
  }

  async function persist(): Promise<void> {
    const snapshot: InboxState = {
      version: 1,
      requests: Object.fromEntries(requests),
      audit: audit.map((event) => ({ ...event })),
    }
    try {
      await store.save(snapshot)
    } catch (error) {
      if (error instanceof GuardrailError) throw error
      throw new GuardrailError('INVALID_OUTPUT', 'Inbox store unavailable')
    }
  }

  function view(request: InboxRequestRecord, idempotent?: boolean): InboxRequestView {
    return toView(request, idempotent)
  }

  function isOwner(principal: { user: string }, request: InboxRequestRecord): boolean {
    return principal.user === request.owner.user
  }

  function eligibleUsers(request: InboxRequestRecord, level: InboxLevelRecord): Set<string> {
    const users = new Set(level.reviewers)
    for (const entry of request.delegations) if (entry.level === request.currentLevel) users.add(entry.to)
    return users
  }

  function isEligible(principal: { user: string; roles: string[] }, request: InboxRequestRecord, level: InboxLevelRecord): boolean {
    if (eligibleUsers(request, level).has(principal.user)) return true
    return level.roles.some((role) => principal.roles.includes(role))
  }

  function isOriginalEligible(principal: { user: string; roles: string[] }, request: InboxRequestRecord, level: InboxLevelRecord): boolean {
    if (level.reviewers.includes(principal.user)) return true
    return level.roles.some((role) => principal.roles.includes(role))
  }

  function approvedUsers(request: InboxRequestRecord): Set<string> {
    const users = new Set<string>()
    for (const level of request.levels) for (const approval of level.approvals) users.add(approval.by.user)
    return users
  }

  async function deliver(request: InboxRequestRecord, event: InboxEvent, channelIds?: string[]): Promise<void> {
    const ids = channelIds ?? request.channels
    if (!ids.length) return
    const payload: InboxNotificationPayload = {
      event,
      requestId: request.id,
      tool: request.tool,
      tenant: request.tenant,
      summary: request.summary,
      level: request.currentLevel + 1,
      levelCount: request.levels.length,
      expiresAt: request.expiresAt === null ? null : toIso(request.expiresAt),
      createdAt: toIso(request.createdAt),
      status: request.status,
    }
    for (const id of ids) {
      const channel = channels.get(id)
      if (!channel) {
        recordAudit({ type: 'channel', tenant: request.tenant, user: request.owner.user, tool: request.tool, requestId: request.id, channel: id, event, status: 'failed', code: 'NOT_CONFIGURED' })
        continue
      }
      try {
        await channel.send(payload, { event, requestId: request.id })
        recordAudit({ type: 'channel', tenant: request.tenant, user: request.owner.user, tool: request.tool, requestId: request.id, channel: id, event, status: 'sent' })
      } catch (error) {
        recordAudit({
          type: 'channel', tenant: request.tenant, user: request.owner.user, tool: request.tool, requestId: request.id,
          channel: id, event, status: 'failed',
          code: error instanceof GuardrailError ? error.code : 'TOOL_FAILED',
        })
      }
    }
  }

  function resolveChannelSelection(requestChannels: string[]): string[] {
    if (!requestChannels.length) return [...channels.keys()]
    for (const id of requestChannels) if (!channels.has(id)) fail('INVALID_INPUT', 'Unknown inbox channel')
    return requestChannels
  }

  function inTenant(principal: { tenant: string; user: string }, request: InboxRequestRecord): void {
    if (tenant !== undefined && principal.tenant !== tenant) {
      deny(principal, request, request.tool, 'DENIED')
      throw new GuardrailError('DENIED')
    }
    if (principal.tenant !== request.tenant) {
      deny(principal, request, request.tool, 'DENIED')
      throw new GuardrailError('DENIED')
    }
  }

  function findRequest(requestId: unknown): InboxRequestRecord | undefined {
    return typeof requestId === 'string' ? requests.get(requestId) : undefined
  }

  function applyEscalation(request: InboxRequestRecord, target: InboxEscalation): void {
    const level = request.levels[request.currentLevel]
    for (const user of target.to) if (!level.reviewers.includes(user)) level.reviewers.push(user)
    if (target.role !== undefined && !level.roles.includes(target.role)) level.roles.push(target.role)
    if (!request.escalatedLevels.includes(request.currentLevel)) request.escalatedLevels.push(request.currentLevel)
  }

  return {
    async request(approval, requestOptions = {}) {
      if (!isPlainObject(approval)) fail('INVALID_INPUT', 'Invalid approval request')
      if (!isPlainObject(requestOptions)) fail('INVALID_INPUT', 'Invalid request options')
      const optionKeys = Object.keys(requestOptions)
      if (optionKeys.some((key) => key !== 'channel' && key !== 'channels')) fail('INVALID_INPUT', 'Invalid request options')
      if (requestOptions.channel !== undefined && requestOptions.channels !== undefined)
        fail('INVALID_INPUT', 'Use channel or channels, not both')
      const optionChannels =
        requestOptions.channel !== undefined
          ? normalizeChannelIds([requestOptions.channel])
          : normalizeChannelIds(requestOptions.channels)
      if (optionChannels.length) for (const id of optionChannels) if (!channels.has(id)) fail('INVALID_INPUT', 'Unknown inbox channel')
      const inputKeys = new Set([
        'requestId', 'tool', 'tenant', 'owner', 'summary', 'levels', 'reviewers', 'roles', 'required',
        'timeoutMs', 'reminderMs', 'escalation', 'channels', 'status', 'createdAt', 'updatedAt',
      ])
      if (Object.keys(approval).some((key) => !inputKeys.has(key))) fail('INVALID_INPUT', 'Invalid approval request')
      const owner = identity(approval.owner)
      if (tenant !== undefined && owner.tenant !== tenant) throw new GuardrailError('DENIED')
      if (approval.tenant !== undefined) {
        if (typeof approval.tenant !== 'string' || approval.tenant !== owner.tenant) fail('INVALID_INPUT', 'Invalid approval tenant')
      }
      if (typeof approval.tool !== 'string' || !approval.tool.trim() || approval.tool.length > 128 || /[\u0000-\u001f\u007f]/.test(approval.tool))
        fail('INVALID_INPUT', 'Invalid approval tool')
      let summary: string
      if (approval.summary === undefined) summary = ('Approve ' + approval.tool).slice(0, MAX_SUMMARY_CHARS)
      else {
        if (typeof approval.summary !== 'string' || !approval.summary.trim() || approval.summary.length > MAX_SUMMARY_CHARS || /[\u0000-\u001f\u007f]/.test(approval.summary))
          fail('INVALID_INPUT', 'Invalid approval summary')
        summary = approval.summary.trim()
      }
      let id: string
      if (approval.requestId === undefined) id = randomUUID()
      else {
        if (typeof approval.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(approval.requestId))
          fail('INVALID_INPUT', 'Invalid requestId')
        id = approval.requestId
      }
      const existing = requests.get(id)
      if (existing) {
        if (existing.tenant !== owner.tenant || existing.owner.user !== owner.user) {
          deny(owner, existing, existing.tool, 'DENIED')
          throw new GuardrailError('DENIED')
        }
        if (existing.tool !== approval.tool) fail('INVALID_INPUT', 'Conflicting inbox request')
        return view(existing, true)
      }
      if (requests.size >= maxApprovals) throw new GuardrailError('TENANT_BUSY', 'Inbox is full')
      const levels = normalizeLevels(approval)
      const reqTimeout = approval.timeoutMs === undefined ? timeoutMs : normalizeDuration(approval.timeoutMs, 'timeoutMs')
      const reqReminder = approval.reminderMs === undefined ? reminderMs : normalizeDuration(approval.reminderMs, 'reminderMs')
      const reqEscalation = approval.escalation === undefined ? escalation : normalizeEscalation(approval.escalation, reqReminder)
      const inputChannels = optionChannels.length ? optionChannels : normalizeChannelIds(approval.channels)
      const selected = resolveChannelSelection(inputChannels)
      const createdAt = now()
      const record: InboxRequestRecord = {
        id,
        tool: approval.tool,
        tenant: owner.tenant,
        owner,
        summary,
        levels,
        currentLevel: 0,
        status: 'pending',
        createdAt,
        updatedAt: createdAt,
        levelStartedAt: createdAt,
        expiresAt: reqTimeout === null ? null : createdAt + reqTimeout,
        reminderMs: reqReminder,
        lastRemindedAt: null,
        escalation: reqEscalation,
        escalatedLevels: [],
        delegations: [],
        channels: selected,
      }
      requests.set(id, record)
      recordAudit({ type: 'request', tenant: owner.tenant, user: owner.user, tool: record.tool, requestId: id, level: 1, status: 'pending' })
      await deliver(record, 'requested', selected)
      await persist()
      return view(record)
    },

    async decide(principalInput, requestId, decision, decisionOptions = {}) {
      const principal = normalizePrincipal(principalInput)
      if (!isPlainObject(decisionOptions)) fail('INVALID_INPUT', 'Invalid decision options')
      if (Object.keys(decisionOptions).some((key) => key !== 'comment')) fail('INVALID_INPUT', 'Invalid decision options')
      let comment: string | undefined
      if (decisionOptions.comment !== undefined) {
        if (typeof decisionOptions.comment !== 'string' || decisionOptions.comment.length > MAX_COMMENT || /[\u0000-\u001f\u007f]/.test(decisionOptions.comment))
          fail('INVALID_INPUT', 'Invalid decision comment')
        comment = decisionOptions.comment.trim() || undefined
      }
      if (decision !== 'approve' && decision !== 'reject') fail('INVALID_INPUT', 'Invalid decision')
      const request = findRequest(requestId)
      if (!request) {
        deny(principal, undefined, undefined, 'NOT_FOUND')
        throw new GuardrailError('NOT_FOUND')
      }
      inTenant(principal, request)
      if (request.status !== 'pending') {
        if ((request.status === 'approved' && decision === 'approve') || (request.status === 'rejected' && decision === 'reject'))
          return view(request, true)
        throw new GuardrailError('INVALID_INPUT', 'Approval is already final')
      }
      const level = request.levels[request.currentLevel]
      const isRequester = isOwner(principal, request)
      const approvedBy = approvedUsers(request)
      if (decision === 'approve') {
        if (isRequester) {
          deny(principal, request, request.tool, 'DENIED')
          throw new GuardrailError('DENIED')
        }
        if (level.approvals.some((approval) => approval.by.user === principal.user)) return view(request, true)
        if (approvedBy.has(principal.user)) {
          deny(principal, request, request.tool, 'DENIED')
          throw new GuardrailError('DENIED')
        }
        if (!isEligible(principal, request, level)) {
          deny(principal, request, request.tool, 'DENIED')
          throw new GuardrailError('DENIED')
        }
        const at = toIso(now())
        level.approvals.push({ by: { tenant: principal.tenant, user: principal.user }, at, ...(comment !== undefined && { comment }) })
        request.updatedAt = now()
        let idempotent: boolean | undefined
        if (level.approvals.length >= level.required) {
          if (request.currentLevel + 1 < request.levels.length) {
            request.currentLevel += 1
            request.levelStartedAt = request.updatedAt
            recordAudit({ type: 'decision', tenant: principal.tenant, user: principal.user, tool: request.tool, requestId: request.id, level: request.currentLevel, decision: 'approve', status: 'level-approved' })
          } else {
            request.status = 'approved'
            request.decision = { by: { tenant: principal.tenant, user: principal.user }, decision: 'approve', at, ...(comment !== undefined && { comment }) }
            recordAudit({ type: 'decision', tenant: principal.tenant, user: principal.user, tool: request.tool, requestId: request.id, level: request.currentLevel + 1, decision: 'approve', status: 'approved' })
          }
        } else {
          recordAudit({ type: 'decision', tenant: principal.tenant, user: principal.user, tool: request.tool, requestId: request.id, level: request.currentLevel + 1, decision: 'approve', status: 'pending' })
        }
        await persist()
        return view(request, idempotent)
      }
      // reject: owner may withdraw; other actors must be eligible and must not have approved this request.
      if (!isRequester) {
        if (approvedBy.has(principal.user)) {
          deny(principal, request, request.tool, 'DENIED')
          throw new GuardrailError('DENIED')
        }
        if (!isEligible(principal, request, level)) {
          deny(principal, request, request.tool, 'DENIED')
          throw new GuardrailError('DENIED')
        }
      }
      const at = toIso(now())
      request.status = 'rejected'
      request.decision = { by: { tenant: principal.tenant, user: principal.user }, decision: 'reject', at, ...(comment !== undefined && { comment }) }
      request.updatedAt = now()
      recordAudit({ type: 'decision', tenant: principal.tenant, user: principal.user, tool: request.tool, requestId: request.id, level: request.currentLevel + 1, decision: 'reject', status: 'rejected' })
      await persist()
      return view(request)
    },

    async delegate(principalInput, requestId, to) {
      const principal = normalizePrincipal(principalInput)
      const request = findRequest(requestId)
      if (!request) {
        deny(principal, undefined, undefined, 'NOT_FOUND')
        throw new GuardrailError('NOT_FOUND')
      }
      inTenant(principal, request)
      if (request.status !== 'pending') throw new GuardrailError('INVALID_INPUT', 'Approval is already final')
      if (isOwner(principal, request)) {
        deny(principal, request, request.tool, 'DENIED')
        throw new GuardrailError('DENIED')
      }
      const level = request.levels[request.currentLevel]
      // Delegation is allowed only for an originally eligible reviewer of the current level
      // (no delegation chains / no widening). Delegated-only reviewers cannot re-delegate.
      if (!isOriginalEligible(principal, request, level)) {
        deny(principal, request, request.tool, 'DENIED')
        throw new GuardrailError('DENIED')
      }
      let targetUser: string
      if (typeof to === 'string') targetUser = to
      else if (isPlainObject(to)) {
        if (Object.keys(to).some((key) => key !== 'tenant' && key !== 'user')) fail('INVALID_INPUT', 'Invalid delegation target')
        if (to.tenant !== undefined && to.tenant !== request.tenant) {
          deny(principal, request, request.tool, 'DENIED')
          throw new GuardrailError('DENIED')
        }
        if (typeof to.user !== 'string') fail('INVALID_INPUT', 'Invalid delegation target')
        targetUser = to.user
      } else fail('INVALID_INPUT', 'Invalid delegation target')
      if (!targetUser.trim() || targetUser.length > 128 || /[\u0000-\u001f\u007f]/.test(targetUser))
        fail('INVALID_INPUT', 'Invalid delegation target')
      if (targetUser === principal.user) {
        deny(principal, request, request.tool, 'DENIED')
        throw new GuardrailError('DENIED')
      }
      if (targetUser === request.owner.user) {
        deny(principal, request, request.tool, 'DENIED')
        throw new GuardrailError('DENIED')
      }
      if (approvedUsers(request).has(targetUser)) {
        deny(principal, request, request.tool, 'DENIED')
        throw new GuardrailError('DENIED')
      }
      const existing = request.delegations.find((entry) => entry.level === request.currentLevel && entry.to === targetUser)
      if (existing) return view(request, true)
      if (level.reviewers.includes(targetUser) || level.roles.some((role) => role === targetUser)) return view(request, true)
      if (request.delegations.length >= MAX_DELEGATIONS) throw new GuardrailError('TENANT_BUSY', 'Delegation limit reached')
      request.delegations.push({ level: request.currentLevel, from: { tenant: principal.tenant, user: principal.user }, to: targetUser, at: toIso(now()) })
      request.updatedAt = now()
      recordAudit({ type: 'delegate', tenant: principal.tenant, user: principal.user, tool: request.tool, requestId: request.id, level: request.currentLevel + 1, status: 'delegated' })
      await persist()
      return view(request)
    },

    async escalate(requestId, target) {
      const request = findRequest(requestId)
      if (!request) throw new GuardrailError('NOT_FOUND')
      if (request.status !== 'pending') return view(request)
      const escalation = target === undefined ? request.escalation : normalizeEscalation(target, request.reminderMs)
      if (!escalation) fail('INVALID_INPUT', 'No escalation target configured')
      if (request.escalatedLevels.includes(request.currentLevel) && target === undefined) return view(request, true)
      applyEscalation(request, escalation)
      request.updatedAt = now()
      recordAudit({ type: 'escalate', tenant: request.tenant, tool: request.tool, requestId: request.id, level: request.currentLevel + 1, status: 'escalated' })
      await deliver(request, 'escalated')
      await persist()
      return view(request)
    },

    async remind(requestId) {
      const request = findRequest(requestId)
      if (!request) throw new GuardrailError('NOT_FOUND')
      if (request.status !== 'pending') return view(request)
      request.lastRemindedAt = now()
      request.updatedAt = request.lastRemindedAt
      recordAudit({ type: 'reminder', tenant: request.tenant, tool: request.tool, requestId: request.id, level: request.currentLevel + 1, status: 'sent' })
      await deliver(request, 'reminder')
      await persist()
      return view(request)
    },

    async expire(requestId) {
      const request = findRequest(requestId)
      if (!request) throw new GuardrailError('NOT_FOUND')
      if (request.status !== 'pending') return view(request)
      request.status = 'expired'
      request.updatedAt = now()
      recordAudit({ type: 'expire', tenant: request.tenant, tool: request.tool, requestId: request.id, level: request.currentLevel + 1, status: 'expired' })
      await persist()
      return view(request)
    },

    async tick() {
      const result: InboxTickResult = { reminded: [], escalated: [], expired: [] }
      const current = now()
      for (const request of requests.values()) {
        if (request.status !== 'pending') continue
        let changed = false
        if (request.expiresAt !== null && current >= request.expiresAt) {
          request.status = 'expired'
          request.updatedAt = current
          recordAudit({ type: 'expire', tenant: request.tenant, tool: request.tool, requestId: request.id, level: request.currentLevel + 1, status: 'expired' })
          result.expired.push(request.id)
          changed = true
          if (changed) continue
        }
        const level = request.levels[request.currentLevel]
        if (request.escalation && !request.escalatedLevels.includes(request.currentLevel) && current - request.levelStartedAt >= request.escalation.afterMs) {
          applyEscalation(request, request.escalation)
          request.updatedAt = current
          recordAudit({ type: 'escalate', tenant: request.tenant, tool: request.tool, requestId: request.id, level: request.currentLevel + 1, status: 'escalated' })
          await deliver(request, 'escalated')
          result.escalated.push(request.id)
          changed = true
        }
        if (request.reminderMs !== null && current - (request.lastRemindedAt ?? request.createdAt) >= request.reminderMs) {
          request.lastRemindedAt = current
          request.updatedAt = current
          recordAudit({ type: 'reminder', tenant: request.tenant, tool: request.tool, requestId: request.id, level: level.index + 1, status: 'sent' })
          await deliver(request, 'reminder')
          result.reminded.push(request.id)
          changed = true
        }
        if (changed) await persist()
      }
      return result
    },

    async pending(principalInput) {
      let principal: { tenant: string; user: string; roles: string[] } | undefined
      if (principalInput !== undefined) {
        principal = normalizePrincipal(principalInput)
        if (tenant !== undefined && principal.tenant !== tenant) throw new GuardrailError('DENIED')
      }
      const result: InboxRequestView[] = []
      for (const request of requests.values()) {
        if (request.status !== 'pending') continue
        if (tenant !== undefined && request.tenant !== tenant) continue
        if (principal) {
          if (request.tenant !== principal.tenant) continue
          const level = request.levels[request.currentLevel]
          const visible = request.owner.user === principal.user || isEligible(principal, request, level)
          if (!visible) continue
        }
        result.push(view(request))
      }
      return result
    },

    get(requestId, principalInput) {
      const request = findRequest(requestId)
      if (!request) return null
      if (tenant !== undefined && request.tenant !== tenant) return null
      if (principalInput !== undefined) {
        const principal = normalizePrincipal(principalInput)
        if (principal.tenant !== request.tenant) throw new GuardrailError('DENIED')
      }
      return view(request)
    },

    auditEvents() {
      return audit.map((event) => ({ ...event }))
    },

    async close() {
      /* state is persisted on each mutation; nothing to close */
    },
  }
}
