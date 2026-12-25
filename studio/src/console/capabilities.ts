/**
 * Read-only Studio capabilities and notification helpers.
 *
 * Consumes the public core `@yuhangwu97/dsh-app-sdk/capabilities` subpath to list
 * native web tools and installed DSH plugin tools under the local capability
 * policy, and to send bounded test notifications through environment-configured
 * channels. Responses never include filesystem paths, outbound URLs or secrets.
 */
import { existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import {
  NOTIFY_ENV_NAMES,
  createCapabilityRuntime,
  createFileCapabilityPolicyStore,
  createNotifier,
  isCapabilityAllowed,
  notificationEvents,
  parseCapabilityPolicy,
  readCapabilityPolicy,
  type CapabilityDescriptor,
  type CapabilityHealth,
  type CapabilityPolicy,
  type CapabilityTool,
  type DshPluginProviderOptions,
  type NotifyChannelConfig,
  type NotifyChannelKind,
} from '@yuhangwu97/dsh-app-sdk/capabilities'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'

const POLICY_FILE = 'dsh.capabilities.json'
const MANIFEST_FILE = 'plugins.json'
/** Maximum notification test results retained per tenant (store-backed and in-memory fallback). */
export const NOTIFICATION_HISTORY_LIMIT = 20
/** Maximum request body bytes for `POST /api/capabilities/policy`. */
export const CAPABILITY_POLICY_BODY_LIMIT = 64 * 1024
/** Maximum tenant names listed in a `capabilityPolicy` audit event (counts stay complete). */
export const CAPABILITY_POLICY_TENANT_LIMIT = 50
/** Default and maximum page sizes for `GET /api/capabilities/audit`. */
export const CAPABILITY_AUDIT_DEFAULT_LIMIT = 50
export const CAPABILITY_AUDIT_MAX_LIMIT = 100
/** Console audit actions exposed through `GET /api/capabilities/audit`. */
export const CAPABILITY_AUDIT_ACTIONS = Object.freeze(['capabilityNotify', 'capabilityPolicy'] as const)
const MAX_PROVIDERS = 50
const MAX_TOOLS = 200
const MAX_BLOCKED = 100
const MAX_DESCRIPTION_CHARS = 300
const MAX_DETAIL_CHARS = 200
const MAX_REASON_CHARS = 120
const MAX_NAME_CHARS = 64
const MAX_ERROR_CHARS = 64
const DEFAULT_CACHE_TTL_MS = 30_000
const DEFAULT_NOTIFY_TIMEOUT_MS = 8_000
/** Policy-scope name rule from the capability layer (non-control characters, 1..128). */
const APP_NAME = /^[^\u0000-\u001f]{1,128}$/

export interface CapabilitiesOptions {
  /** Directory holding plugins.json and dsh.capabilities.json. Defaults to process.cwd(). */
  root?: string
  /** Allow loopback/private notification targets (tests and self-hosted only; default false). */
  allowPrivateNotify?: boolean
  /** Provider inventory cache lifetime in milliseconds. Defaults to 30000. */
  providerCacheTtlMs?: number
  /** Notification timeout per attempt in milliseconds (1..60000). Defaults to 8000. */
  notifyTimeoutMs?: number
  /** Environment used for notification channels. Defaults to process.env. */
  env?: Readonly<Record<string, string | undefined>>
  /** Optional DSH plugin read-only/write classification (readOnlyTools, readOnlyPlugins, writeTools); DSH plugin tools require approval by default. */
  dshPlugins?: Omit<DshPluginProviderOptions, 'plugins'>
}

export interface CapabilityHealthView {
  state: CapabilityHealth['state']
  code?: string
  detail?: string
}

export interface CapabilityToolView {
  name: string
  provider: string
  source: string
  readOnly: boolean
  allowed: boolean
  description: string
  origin?: string
  originalName?: string
}

export interface CapabilityProviderView {
  id: string
  source: string
  version: string
  health: CapabilityHealthView
  blocked: { name: string; reason: string }[]
  tools: CapabilityToolView[]
}

export interface CapabilitiesView {
  ok: true
  tenant: string
  app: string | null
  manifest: { file: string; present: boolean }
  policy: { file: string; present: boolean; version: number }
  providers: CapabilityProviderView[]
  tools: CapabilityToolView[]
  counts: { providers: number; tools: number; allowed: number; blocked: number }
  truncated: boolean
}

export interface NotificationChannelView {
  kind: NotifyChannelKind
  name: string
}

/** Capability app scope rule shared by requests, history entries and audit events. */
export const notificationScopeSchema = z.string().min(1).max(128)
  .refine((value) => value.trim().length > 0 && !/[\u0000-\u001f]/.test(value))

export const notificationSendResultSchema = z.strictObject({
  channel: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  kind: z.enum(['webhook', 'feishu']),
  ok: z.boolean(),
  status: z.int().min(100).max(599).optional(),
  error: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/).optional(),
  attempts: z.int().min(0).max(4),
})

export const notificationSendSchema = z.strictObject({
  ok: z.boolean(),
  id: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/),
  type: z.literal('system'),
  at: z.iso.datetime(),
  app: notificationScopeSchema.optional(),
  results: z.array(notificationSendResultSchema).max(16),
})

export const notificationHistorySchema = z.array(notificationSendSchema).max(NOTIFICATION_HISTORY_LIMIT)

/** Bounded counts stored in a `capabilityPolicy` audit event; never policy tool names or secrets. */
export const capabilityPolicyAuditSchema = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  tenants: z.array(notificationScopeSchema).max(CAPABILITY_POLICY_TENANT_LIMIT),
  approval: z.int().min(0).max(256),
  allow: z.int().min(0).max(4096),
  deny: z.int().min(0).max(4096),
})

export type NotificationSendResultView = z.infer<typeof notificationSendResultSchema>
export type NotificationSendView = z.infer<typeof notificationSendSchema>
export type CapabilityPolicyAuditView = z.infer<typeof capabilityPolicyAuditSchema>

export interface CapabilityPolicyView {
  ok: true
  file: string
  present: boolean
  revision: string | null
  policy: CapabilityPolicy
}

export interface NotificationsView {
  ok: true
  tenant: string
  configured: boolean
  channels: NotificationChannelView[]
  env: typeof NOTIFY_ENV_NAMES
  retention: number
  recent: NotificationSendView[]
}

export interface CapabilitiesService {
  /** Read-only provider/tool inventory and tenant/app policy allow state. */
  view(principal: Principal, app?: string): Promise<CapabilitiesView>
  /** Configured channel labels only plus bounded recent in-memory send results for one tenant. */
  notifications(tenant: string): NotificationsView
  /** Send one bounded system test event through environment-configured channels. */
  sendTestNotification(principal: Principal, app?: string, signal?: AbortSignal): Promise<NotificationSendView>
  /** Read the local capability policy file and its CAS revision (missing = empty policy, revision null). */
  readPolicy(): Promise<CapabilityPolicyView>
  /** Validate and CAS-write the local capability policy file with the store's expected revision. */
  writePolicy(expectedRevision: string | null, policy: unknown): Promise<CapabilityPolicyView>
}

function clampText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return ''
  return value.length > limit ? value.slice(0, limit) : value
}

function healthView(health: CapabilityHealth): CapabilityHealthView {
  return {
    state: health.state,
    ...(typeof health.code === 'string' && health.code
      ? { code: clampText(health.code, MAX_ERROR_CHARS) } : {}),
    ...(typeof health.detail === 'string' && health.detail
      ? { detail: clampText(health.detail, MAX_DETAIL_CHARS) } : {}),
  }
}

/** Validate an optional app scope name using the same rule as the capability policy. */
export function capabilityAppScope(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !APP_NAME.test(value) || !value.trim())
    throw new AppError('INVALID_INPUT')
  return value
}

/**
 * Bounded audit summary for a saved policy: revision, sorted tenant names (max 50)
 * and entry counts only. Tool names, rules and file paths are never included.
 */
export function capabilityPolicySummary(
  revision: string,
  policy: CapabilityPolicy,
): CapabilityPolicyAuditView {
  const tenants = Object.keys(policy.tenants ?? {}).sort()
  let allow = 0
  let deny = policy.deny?.length ?? 0
  for (const tenant of Object.values(policy.tenants ?? {})) {
    allow += tenant.allow?.length ?? 0
    deny += tenant.deny?.length ?? 0
    for (const rule of Object.values(tenant.apps ?? {})) {
      allow += rule.allow?.length ?? 0
      deny += rule.deny?.length ?? 0
    }
  }
  return {
    revision,
    tenants: tenants.slice(0, CAPABILITY_POLICY_TENANT_LIMIT),
    approval: policy.approval?.length ?? 0,
    allow,
    deny,
  }
}

/**
 * Merge store-backed history with this handler's in-memory results. The store is
 * authoritative; in-memory entries the store has not persisted yet (for example
 * after a transient store failure) are kept newest-first ahead of stored rows.
 * Entries are matched as a multiset so duplicate notification ids stay distinct.
 */
export function mergeNotificationHistory(
  stored: readonly NotificationSendView[],
  memory: readonly NotificationSendView[],
  limit = NOTIFICATION_HISTORY_LIMIT,
): NotificationSendView[] {
  const counts = new Map<string, number>()
  for (const entry of stored) {
    const key = JSON.stringify(entry)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const pending: NotificationSendView[] = []
  for (const entry of memory) {
    const key = JSON.stringify(entry)
    const count = counts.get(key) ?? 0
    if (count > 0) counts.set(key, count - 1)
    else pending.push(entry)
  }
  return [...pending, ...stored].slice(0, Math.max(0, limit))
    .map((entry) => ({ ...entry, results: entry.results.map((result) => ({ ...result })) }))
}

export function createCapabilitiesService(options: CapabilitiesOptions = {}): CapabilitiesService {
  const root = resolve(options.root ?? process.cwd())
  const manifestPath = join(root, MANIFEST_FILE)
  const policyPath = join(root, POLICY_FILE)
  const policyStore = createFileCapabilityPolicyStore(policyPath)
  const env = options.env ?? process.env
  const cacheTtlMs = options.providerCacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const allowPrivateNotify = options.allowPrivateNotify === true
  const notifyTimeoutMs = options.notifyTimeoutMs ?? DEFAULT_NOTIFY_TIMEOUT_MS
  const recentByTenant = new Map<string, NotificationSendView[]>()
  let cached: { key: string; at: number; providers: CapabilityDescriptor[] } | undefined

  const manifestSignature = () => {
    try {
      const info = statSync(manifestPath)
      return `${info.size}:${info.mtimeMs}`
    } catch {
      return 'unreadable'
    }
  }

  const loadProviders = async (): Promise<CapabilityDescriptor[]> => {
    const present = existsSync(manifestPath)
    const key = present ? manifestSignature() : 'missing'
    const now = Date.now()
    if (cached && cached.key === key && now - cached.at < cacheTtlMs) return cached.providers
    let descriptors: CapabilityDescriptor[] = []
    let runtime: Awaited<ReturnType<typeof createCapabilityRuntime>> | undefined
    try {
      runtime = await createCapabilityRuntime({
        web: {},
        plugins: present ? manifestPath : false,
        ...(present && options.dshPlugins !== undefined && { dshPlugins: options.dshPlugins }),
      })
      descriptors = [...await runtime.list()]
    } catch {
      // A broken or unavailable plugin manifest must not hide the native web pack.
      try {
        const fallback = await createCapabilityRuntime({ web: {}, plugins: false })
        try {
          descriptors = [...await fallback.list()]
        } finally {
          await fallback.close().catch(() => {})
        }
      } catch {
        descriptors = []
      }
      if (present) {
        descriptors = [...descriptors, {
          id: 'dsh-plugins',
          source: 'dsh-plugin',
          version: 'unavailable',
          tools: [],
          blocked: [],
          health: { state: 'unavailable', code: 'DSH_UNAVAILABLE', detail: 'DSH runtime or plugin manifest unavailable' },
        }]
      }
    } finally {
      if (runtime) await runtime.close().catch(() => {})
    }
    cached = { key, at: Date.now(), providers: descriptors }
    return descriptors
  }

  const view = async (principal: Principal, app?: string): Promise<CapabilitiesView> => {
    const policyPresent = existsSync(policyPath)
    let policy: CapabilityPolicy
    if (policyPresent) {
      try {
        policy = await readCapabilityPolicy(policyPath)
      } catch (error) {
        if (error instanceof AppError) throw error
        throw new AppError('INVALID_INPUT')
      }
    } else {
      policy = { version: 1 }
    }
    const descriptors = await loadProviders()
    const providers: CapabilityProviderView[] = []
    const tools: CapabilityToolView[] = []
    let blocked = 0
    let truncated = false
    for (const descriptor of descriptors) {
      if (providers.length >= MAX_PROVIDERS) {
        truncated = true
        break
      }
      const providerTools: CapabilityTool[] = []
      for (const tool of descriptor.tools) {
        if (tools.length >= MAX_TOOLS) {
          truncated = true
          break
        }
        providerTools.push(tool)
      }
      const providerBlocked = descriptor.blocked.slice(0, Math.max(0, MAX_BLOCKED - blocked))
      if (descriptor.blocked.length > providerBlocked.length) truncated = true
      blocked += providerBlocked.length
      const toolViews = providerTools.map((tool) => {
        const allowed = isCapabilityAllowed(
          policy,
          { name: tool.name, source: descriptor.source, readOnly: tool.readOnly === true },
          principal,
          app,
        )
        const entry: CapabilityToolView = {
          name: clampText(tool.name, MAX_NAME_CHARS),
          provider: clampText(descriptor.id, MAX_NAME_CHARS),
          source: descriptor.source,
          readOnly: tool.readOnly === true,
          allowed,
          description: clampText(tool.description, MAX_DESCRIPTION_CHARS),
          ...(typeof tool.origin === 'string' && tool.origin
            ? { origin: clampText(tool.origin, MAX_NAME_CHARS) } : {}),
          ...(typeof tool.originalName === 'string' && tool.originalName
            ? { originalName: clampText(tool.originalName, MAX_NAME_CHARS) } : {}),
        }
        tools.push(entry)
        return entry
      })
      providers.push({
        id: clampText(descriptor.id, MAX_NAME_CHARS),
        source: descriptor.source,
        version: clampText(descriptor.version, MAX_NAME_CHARS),
        health: healthView(descriptor.health),
        blocked: providerBlocked.map((item) => ({
          name: clampText(item.name, MAX_NAME_CHARS),
          reason: clampText(item.reason, MAX_REASON_CHARS),
        })),
        tools: toolViews,
      })
    }
    return {
      ok: true,
      tenant: principal.tenant,
      app: app ?? null,
      manifest: { file: MANIFEST_FILE, present: existsSync(manifestPath) },
      policy: { file: POLICY_FILE, present: policyPresent, version: policy.version },
      providers,
      tools,
      counts: {
        providers: providers.length,
        tools: tools.length,
        allowed: tools.filter((tool) => tool.allowed).length,
        blocked,
      },
      truncated,
    }
  }

  const channelConfigs = (): { configs: NotifyChannelConfig[]; labels: NotificationChannelView[] } => {
    const configs: NotifyChannelConfig[] = []
    const labels: NotificationChannelView[] = []
    const webhookUrl = env[NOTIFY_ENV_NAMES.webhookUrl]
    if (typeof webhookUrl === 'string' && webhookUrl.trim()) {
      const secret = env[NOTIFY_ENV_NAMES.webhookSecret]
      configs.push({
        kind: 'webhook',
        name: 'webhook',
        url: webhookUrl.trim(),
        ...(typeof secret === 'string' && secret ? { secret } : {}),
      })
      labels.push({ kind: 'webhook', name: 'webhook' })
    }
    const feishuUrl = env[NOTIFY_ENV_NAMES.feishuWebhookUrl]
    if (typeof feishuUrl === 'string' && feishuUrl.trim()) {
      const secret = env[NOTIFY_ENV_NAMES.feishuSecret]
      configs.push({
        kind: 'feishu',
        name: 'feishu',
        webhookUrl: feishuUrl.trim(),
        ...(typeof secret === 'string' && secret ? { secret } : {}),
      })
      labels.push({ kind: 'feishu', name: 'feishu' })
    }
    return { configs, labels }
  }

  const notifications = (tenant: string): NotificationsView => {
    const { configs, labels } = channelConfigs()
    return {
      ok: true,
      tenant,
      configured: configs.length > 0,
      channels: labels,
      env: { ...NOTIFY_ENV_NAMES },
      retention: NOTIFICATION_HISTORY_LIMIT,
      recent: (recentByTenant.get(tenant) ?? []).map((entry) => ({
        ...entry,
        results: entry.results.map((result) => ({ ...result })),
      })),
    }
  }

  const sendTestNotification = async (
    principal: Principal,
    app?: string,
    signal?: AbortSignal,
  ): Promise<NotificationSendView> => {
    const { configs } = channelConfigs()
    if (!configs.length) throw new AppError('NOT_CONFIGURED')
    let notifier: ReturnType<typeof createNotifier>
    try {
      notifier = createNotifier({
        channels: configs,
        tenant: principal.tenant,
        allowPrivate: allowPrivateNotify,
        timeoutMs: notifyTimeoutMs,
      })
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('NOT_CONFIGURED')
    }
    const event = notificationEvents.system({
      tenant: principal.tenant,
      ...(app !== undefined && { app }),
      subject: 'Studio notification test',
      text: 'This is a test notification from the DSH App SDK Studio console.',
    })
    let result: Awaited<ReturnType<typeof notifier.send>>
    try {
      result = await notifier.send(event, signal === undefined ? undefined : { signal })
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('RUNTIME_FAILED')
    }
    const record: NotificationSendView = {
      ok: result.ok,
      id: clampText(result.id, MAX_NAME_CHARS),
      type: 'system',
      at: new Date().toISOString(),
      ...(app !== undefined && { app }),
      results: result.results.slice(0, 16).map((item) => ({
        channel: clampText(item.channel, MAX_NAME_CHARS),
        kind: item.kind,
        ok: item.ok,
        ...(typeof item.status === 'number' ? { status: item.status } : {}),
        ...(typeof item.error === 'string' && item.error
          ? { error: clampText(item.error, MAX_ERROR_CHARS) } : {}),
        attempts: Number.isInteger(item.attempts) ? item.attempts : 0,
      })),
    }
    const recent = recentByTenant.get(principal.tenant) ?? []
    recentByTenant.set(principal.tenant, [record, ...recent].slice(0, NOTIFICATION_HISTORY_LIMIT))
    return record
  }

  const readPolicy = async (): Promise<CapabilityPolicyView> => {
    const snapshot = await policyStore.read()
    return {
      ok: true,
      file: POLICY_FILE,
      present: snapshot.revision !== null,
      revision: snapshot.revision,
      policy: snapshot.policy,
    }
  }

  const writePolicy = async (expectedRevision: string | null, policy: unknown): Promise<CapabilityPolicyView> => {
    if (expectedRevision !== null &&
        (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)))
      throw new AppError('INVALID_INPUT')
    const parsed = parseCapabilityPolicy(policy)
    // Fail closed on an unreadable/corrupt existing policy (INVALID_INPUT) and
    // report a stale revision (REVISION_CONFLICT) before attempting the store CAS.
    // The store write still performs its own atomic CAS for concurrent writers.
    const current = await policyStore.read()
    if (current.revision !== expectedRevision) throw new AppError('REVISION_CONFLICT')
    const snapshot = await policyStore.write(parsed, expectedRevision)
    return {
      ok: true,
      file: POLICY_FILE,
      present: snapshot.revision !== null,
      revision: snapshot.revision,
      policy: snapshot.policy,
    }
  }

  return { view, notifications, sendTestNotification, readPolicy, writePolicy }
}
