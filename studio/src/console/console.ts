import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { identity, type Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import type { GatewayEvent } from '@yuhangwu97/dsh-app-sdk/internal/contracts/gateway.js'
import { parseEnterpriseReport } from '../enterprise/report.js'

import { apiKeyAction, apiKeyId, apiKeyList, apiKeyStore, changeKey, readKey, revokeKey, type ConsoleApiKeyAction } from './keys.js'
export type { ConsoleApiKeyAction } from './keys.js'
import type { StudioConnectorBinding } from './connectors.js'
import { assistConnector, httpAssist } from './connector-assist.js'
import { httpSandbox } from './connector-sandbox.js'
import { releaseGroup, addReleaseSample } from './connector-group.js'
import { trialCommand } from './connector-trial.js'
import { connectorWatch } from './connector-watch.js'
import { historySignature, regressConnector, regressQueries, type HistoryReport } from './connector-history.js'
import { applyPaths, completeTrace, connectorReleases, groupCommand, revertGroup, type GroupCommand, stageCommand, stopCommand, stopRelease,
  type Candidate, type ConnectorRelease, type StageCommand, type StageReport } from './connector-release.js'
import { connectorCommand, connectorControl, stagingPreview } from './connector-control.js'
import type { ConnectorSources } from './connector-sources.js'
import { FinalHttpRefusal, httpList, httpSteps, type HttpStepReport, type HttpPlan } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import { formFields, httpInput, type HttpBinding } from './connector-http.js'
import { flowRecovery } from './flow-recovery.js'
import { continuation, continuationTargets, destinationApps, continueApproved, prepareContinuation, progress, resumable, verifyContinuation,
  type Continuation } from './connector-continuation.js'
import { connectorWrites, type WriteRequest } from './connector-writes.js'
import type { ReceiptConnectorContext } from '@yuhangwu97/dsh-app-sdk/internal/connectors/receipt-connector.js'
import type { StudioContext } from './studio.js'
import { connectorVaultState, createConnectorVault } from './connector-vault.js'
import { extensionActions } from './extensions.js'
import { createLibraryVectors, type LibraryVectorOptions } from './vectors.js'
export { createLibraryVectors, type LibraryVectorOptions } from './vectors.js'
import { webhookActions, webhookCenter, webhookData, type StudioWebhookHeaders, type StudioWebhooks } from './webhooks.js'
import { recoveryCenter, type Recovery } from './recovery.js'
import { beginRun, runHistory } from './runs.js'
import { changeLibrary, inspectLibrary, libraryData, libraryIndex, removeDocument, saveDocument, type LibraryInspection } from './library.js'
import { packStudioTemplate, recipients, shelf, templateActions } from './exchange.js'
export type { LibraryInspection, LibraryInspectionResult } from './library.js'
export type { StudioExtension } from './extensions.js'
export { packStudioTemplate, parseStudioTemplate, type StudioTemplate } from './exchange.js'
import { modelCenter, modelCostReceipt, modelData, smartRoutePolicy, type StudioProvider } from './cost.js'
import { catalogAction, createModelCatalog, modelCatalog, type ModelManagementOptions } from './model-catalog.js'
export type { ModelManagementOptions } from './model-catalog.js'
import { evaluationAction, evaluationData, evaluationView, evaluateModels, type EvaluationAction, type EvaluationContext } from './model-evaluation.js'
import { promptActions, promptData, changePrompt, resolvePrompt } from './prompts.js'
import { suiteActions, suiteData, changeSuite } from './regressions.js'
import {
  NOTIFICATION_HISTORY_LIMIT,
  capabilityPolicyAuditSchema,
  notificationHistorySchema,
  notificationScopeSchema,
  notificationSendResultSchema,
  notificationSendSchema,
  type CapabilityPolicyAuditView,
  type NotificationSendView,
} from './capabilities.js'
export type { EvaluationAction } from './model-evaluation.js'
import {
  studioRuntime, studioData, install, flow, grant as pluginGrant, preview, invocation,
  type StudioInvocation, type StudioOptions, type StudioPreview,
} from './studio.js'
export type { StudioProvider } from './cost.js'
export type { StudioContext, StudioOptions, StudioPlugin, StudioStep, StudioPreview, StudioInvocation } from './studio.js'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const label = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((s) => !/[\p{C}]/u.test(s))
const amount = z.int().nonnegative()
const version = z.int().positive()
// Only an explicitly projected record ID may be included in the inbox.
function httpBatch(http: HttpBinding, reports: HttpStepReport[] | undefined, output: string) {
  if (!reports?.length) throw new AppError('INVALID_OUTPUT')
  const data = JSON.parse(output)
  const rows: Record<string, unknown>[] = httpList(http.plan) ? data.items : [data]
  if (!Array.isArray(rows)) throw new AppError('INVALID_OUTPUT')
  const sum = (key: 'filtered' | 'omitted' | 'skippedErrors') =>
    reports.reduce((n, row) => n + (row[key] ?? 0), 0)
  const request = http.plan.request
  const ref = http.plan.review && request.outputs.find(o => o.field === request.owner.id && o.transform === 'keep')
  const references = ref ? rows.map(row => String(row[ref.alias])) : []
  return { rows, count: rows.length, filtered: sum('filtered'), omitted: sum('omitted'), skippedErrors: sum('skippedErrors'),
    references: references.every(value => /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(value)) ? references : [] }
}
const member = z.strictObject({
  id,
  name: label,
  department: label,
  active: z.boolean(),
  role: z.enum(['admin', 'auditor', 'reviewer', 'member']),
})
const application = z.strictObject({ id, name: label, enabled: z.boolean(), budget: amount })
const submission = z.strictObject({ id, app: id, summary: label, amount })
const flowReview = z.strictObject({
  signature: z.string().regex(/^[a-f0-9]{64}$/).optional(), canary: z.uuid().optional(),
  revision: version, connector: id, count: z.int().min(1).max(50),
  references: z.array(z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/)).max(50),
  filtered: amount, omitted: amount,
})
const approval = submission.extend({
  // This can only be produced from a published, authenticated read in the
  // server transaction. The general submission schema cannot mint this field.
  flow: flowReview.optional(), execution: continuation.optional(),
  sourceKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  applicant: id,
  status: z.enum(['pending', 'approved', 'rejected']),
  reviewer: id.optional(),
  // Only preliminary reviews are stored here. reviewer remains the final decision maker.
  signoffs: z.array(z.strictObject({ user: id, at: z.iso.datetime() })).max(2).optional(),
})
// maxBudget caps the sum of all assigned application budgets, in integer micro-units.
const quotas = z.strictObject({
  maxApps: z.int().min(0).max(500),
  maxSeats: z.int().min(1).max(1000),
  maxBudget: amount.nullable(),
})
const policy = quotas.extend({ paused: z.boolean() })
const defaultPolicy = { maxApps: 500, maxSeats: 1000, maxBudget: null, paused: false }
const percent = z.int().min(1).max(99)
const action = z.discriminatedUnion('type', [
  ...webhookActions, ...templateActions, saveDocument, removeDocument,
  install, flow, pluginGrant, ...extensionActions,
  ...promptActions, ...suiteActions,
  z.strictObject({ type: z.literal('provider'), id, version }),
  z.strictObject({ type: z.literal('providerToggle'), id, enabled: z.boolean(), version }),
  z.strictObject({ type: z.literal('appProvider'), app: id, id: id.nullable(), version }),
  z.strictObject({ type: z.literal('smartRoute'), app: id, policy: smartRoutePolicy.nullable(), version }),
  quotas.extend({ type: z.literal('quota'), version }),
  z.strictObject({ type: z.literal('pause'), version }),
  z.strictObject({ type: z.literal('resume'), version }),
  z.strictObject({ type: z.literal('unpublish'), id, version }),
  z.strictObject({ type: z.literal('rollout'), id, version, percent }),
  z.strictObject({ type: z.literal('promote'), id, version }),
  z.strictObject({ type: z.literal('cancelRollout'), id, version }),
  z.strictObject({ type: z.literal('rollback'), id, version, revision: version }),
  member.extend({ version, type: z.literal('member') }),
  application.extend({ version, type: z.literal('app') }),
  z.strictObject({
    version,
    type: z.literal('review'),
    id,
    decision: z.enum(['approve', 'reject']), confirmExecution: z.literal(true).optional(),
  }),
  z.strictObject({ type: z.literal('continueFlow'), id, version, confirmExecution: z.literal(true) }),
  z.strictObject({ version, type: z.literal('report'), report: z.unknown() }),
])
const charge = z.strictObject({
  id,
  app: id,
  actor: id,
  reserved: z.int().positive(),
  billed: amount.nullable(),
})
const probeCode = z.enum([
  'ABORTED', 'DENIED', 'INVALID_INPUT', 'INVALID_OUTPUT', 'MISSING_RECEIPT',
  'MODEL_LIMIT', 'MODEL_UNAVAILABLE', 'NOT_CONFIGURED', 'QUOTA_EXCEEDED',
  'REVISION_CONFLICT', 'RUNTIME_FAILED', 'TENANT_BUSY',
])
const capabilityNotify = z.strictObject({
  ok: z.boolean(),
  app: notificationScopeSchema.optional(),
  channels: z.array(z.enum(['webhook', 'feishu'])).max(16),
  failed: z.int().min(0).max(16),
  results: z.array(notificationSendResultSchema).max(16),
  code: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/).optional(),
})
const event = z.strictObject({
  actor: id,
  keyId: apiKeyId.optional(), keyApp: id.optional(), keyUser: id.optional(),
  at: z.iso.datetime(),
  target: id,
  policy: policy.optional(),
  routePolicy: smartRoutePolicy.nullable().optional(),
  pluginVersion: z.string().max(96).optional(),
  pluginPin: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  locked: z.boolean().optional(),
  revision: version.optional(),
  sourceRevision: version.optional(),
  promptApp: id.optional(),
  promptIndex: z.int().min(0).max(15).optional(),
  percent: percent.optional(),
  recipient: id.optional(), enabled: z.boolean().optional(),
  provider: id.nullable().optional(),
  debugStep: z.int().min(1).max(6).optional(),
  requestId: id.optional(), code: probeCode.optional(), latencyMs: amount.optional(),
  capabilityNotify: capabilityNotify.optional(),
  capabilityPolicy: capabilityPolicyAuditSchema.optional(),
  action: z.enum([
    'saveDocument', 'removeDocument', 'saveTemplate', 'importTemplate', 'installTemplate', 'shareTemplate', 'removeTemplate',
    'webhookToggle', 'webhookTest', 'webhookRetry', 'quota', 'pause', 'resume', 'keyCreate', 'keyRotate', 'keyRevoke',
    'bootstrap', 'install', 'draft', 'publish', 'grant', 'revoke', 'unpublish', 'run',
    'pluginInstall', 'pluginUpgrade', 'pluginRemove', 'pluginLock',
    'connectorDraft', 'connectorPublish', 'connectorRollback', 'connectorDisable', 'connectorDiscard', 'connectorProbe',
    'connectorStage', 'connectorGroup', 'connectorWatch', 'connectorStop', 'connectorCanary', 'connectorRevert', 'connectorPromote',
    'provider', 'providerToggle', 'appProvider', 'smartRoute', 'rollout', 'promote', 'cancelRollout', 'rollback',
    'vendorCreate', 'vendorRename', 'vendorRotate', 'vendorRemove', 'modelCreate', 'modelUpdate', 'modelRemove',
    'modelProbe', 'modelProbeSuccess', 'modelProbeFailure',
    'evaluate', 'evaluateDone', 'score', 'connectorAssist', 'connectorAssistDone', 'connectorAssistFailed',
    'promptSave', 'promptRestore', 'promptApply', 'suiteSave', 'suiteDelete',
    'member',
    'app',
    'approve',
    'signoff',
    'continueFlow',
    'recoverFlow',
    'reject',
    'submit',
    'reserve',
    'settle',
    'report',
    'capabilityNotify',
    'capabilityPolicy',
  ]),
})
const distinct = (items: { id: string }[]) => new Set(items.map((x) => x.id)).size === items.length
const seed = z.strictObject({
  policy: policy.default(defaultPolicy),
  members: z
    .array(member)
    .max(1000)
    .refine(distinct)
    .refine((rows) => rows.some((r) => r.active && r.role === 'admin')),
  apps: z.array(application).max(500).refine(distinct),
})
const state = seed.extend({
  tenant: id,
  version,
  lastPause: amount.default(0),
  lastRestrictions: z.array(z.strictObject({ id, version })).max(1000).refine(distinct).optional(),
  approvals: z.array(approval).max(5000).refine(distinct),
  charges: z.array(charge).max(10000).refine(distinct),
  events: z.array(event).max(1000),
  webhooks: webhookData.default({ disabled: [], queue: [], evicted: 0 }),
  runs: runHistory.default([]),
  apiKeys: apiKeyStore.default([]),
  library: libraryData.default({ revision: 0, documents: [] }),
  templates: shelf.default([]),
  models: modelData.default({ changedAtVersion: 0, receipts: [] }),
  modelCatalog: modelCatalog.optional(),
  connectorVault: connectorVaultState.optional(), connectorReleases: connectorReleases.optional(),
  evaluations: evaluationData.optional(),
  prompts: promptData.optional(),
  suites: suiteData.optional(),
  studio: studioData.default({ grants: [], installed: [] }),
  report: z.unknown(),
})
type Data = z.infer<typeof state>
type RunWrite = { signal: AbortSignal; checkpoint?: Recovery }
type Installation = Data['studio']['installed'][number]
type Release = NonNullable<Installation['release']>
type EventDetails = Pick<z.infer<typeof event>, 'pluginVersion' | 'pluginPin' | 'locked' | 'revision' | 'sourceRevision' | 'promptApp' | 'promptIndex' | 'percent' | 'recipient' | 'enabled' | 'provider' | 'routePolicy' | 'keyId' | 'keyApp' | 'keyUser' | 'requestId' | 'code' | 'latencyMs' | 'debugStep' | 'capabilityNotify' | 'capabilityPolicy'>
export type ConsolePolicy = z.infer<typeof policy>
export type ConsoleSeed = z.input<typeof seed>
export type ConsoleAction = z.input<typeof action>
export type ConsoleModelAction = z.input<typeof catalogAction>
export type ConsoleSubmission = z.input<typeof submission>
export type ConsoleMember = z.infer<typeof member>

function valid<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  return parsed.data
}
class CommitUncertain extends AppError {
  constructor() { super('RUNTIME_FAILED') }
}
function deny(): never {
  throw new AppError('DENIED')
}
function conflict(): never {
  throw new AppError('REVISION_CONFLICT')
}
// Only versions that reached full publication are valid rollback targets.
function archive(item: Installation) {
  if (!item.release) return
  item.history = [item.release, ...(item.history ?? [])].slice(0, 10)
  delete item.release
  delete item.canary
}
function bucket(tenant: string, app: string, user: string) {
  const hash = createHash('sha256').update(JSON.stringify([tenant, app, user])).digest('hex')
  return Number.parseInt(hash.slice(0, 8), 16) % 100
}
function enforceQuotas(data: Data) {
  const { maxApps, maxSeats, maxBudget } = data.policy
  if (
    data.apps.length > maxApps ||
    data.members.filter(member => member.active).length > maxSeats ||
    (maxBudget !== null && data.apps.reduce((sum, app) => sum + BigInt(app.budget), 0n) > BigInt(maxBudget))
  ) throw new AppError('QUOTA_EXCEEDED')
}
function enforceBudget(data: Data, additional = 0) {
  const cap = data.policy.maxBudget
  if (cap === null) return
  const committed = data.charges.reduce((sum, row) => sum + BigInt(row.billed ?? row.reserved), 0n)
  if (committed + BigInt(additional) > BigInt(cap)) throw new AppError('QUOTA_EXCEEDED')
}
function requireRunning(data: Data) {
  if (data.policy.paused) deny()
}
function usesModel(step: Release['steps'][number]): boolean {
  return step.kind === 'subflow' ? step.steps.some(usesModel)
    : step.kind === 'agent' || step.kind === 'team' || step.kind === 'knowledgeAnswer'
}
function totals(data: Data) {
  const apps = data.apps.map((app) => ({ ...app, held: 0, spent: 0 }))
  const map = new Map(apps.map((a) => [a.id, a]))
  for (const c of data.charges) {
    const app = map.get(c.app)
    if (!app) throw new AppError('RUNTIME_FAILED')
    if (c.billed === null) app.held += c.reserved
    else app.spent += c.billed
    if (!Number.isSafeInteger(app.held + app.spent)) throw new AppError('RUNTIME_FAILED')
  }
  return apps
}
function replace<T extends { id: string }>(rows: T[], item: T) {
  const i = rows.findIndex((r) => r.id === item.id)
  if (i === -1) rows.push(item)
  else rows[i] = item
}
function checkedReport(input: unknown) {
  try {
    return parseEnterpriseReport(input)
  } catch {
    throw new AppError('INVALID_INPUT')
  }
}

/** One store-bound tenant. Only the trusted backend may bootstrap or supply a principal. */
export function createEnterpriseConsole(options: { tenant: string; store: CheckpointStore; studio?: StudioOptions; providers?: readonly StudioProvider[]; modelManagement?: ModelManagementOptions; templateRecipients?: readonly string[]; apiKeys?: boolean; vectors?: LibraryVectorOptions; webhooks?: StudioWebhooks; localWebhookReceiver?: boolean; connectors?: readonly StudioConnectorBinding[]; demoConnectors?: boolean; connectorDemoKey?: string; connectorSources?: ConnectorSources; connectorStagingSources?: ConnectorSources; connectorAllow?: (principal: Principal, app: string, signal: AbortSignal) => boolean | Promise<boolean> }) {
  const keysEnabled = options.apiKeys === true
  const tenant = valid(id, options.tenant)
  const targets = valid(recipients, options.templateRecipients ?? [])
  if (targets.includes(tenant)) throw new AppError('INVALID_INPUT')
  const staticCenter = modelCenter(options.providers)
  const catalog = options.modelManagement === undefined ? undefined
    : createModelCatalog(tenant, options.modelManagement, options.providers ?? [])
  const modelSnapshots = new WeakMap<Data, ReturnType<typeof staticCenter.withManaged>>()
  function availableCatalog(configured: NonNullable<Data['modelCatalog']>) {
    return { ...configured, routes: configured.routes.filter(route => !staticCenter.has(route.id)) }
  }
  function modelsFor(data: Data) {
    const configured = data.modelCatalog
    if (!configured?.routes.length) return staticCenter
    const cached = modelSnapshots.get(data)
    if (cached) return cached
    const ids = new Set(configured.routes.map(route => route.id))
    const center = staticCenter.withManaged(ids, catalog ? catalog.providers(availableCatalog(configured)) : [])
    modelSnapshots.set(data, center)
    return center
  }
  const store = options.store
  const control = connectorControl(tenant, options, submitWrite)
  const connectorDocumentOrigins = valid(z.array(z.string().max(2048).refine(value =>
    value.startsWith('https://') && URL.parse(value)?.origin === value)).max(64),
    options.demoConnectors ? [] : options.modelManagement?.connectorDocumentOrigins ?? [])
  const { runtime } = control

  // A plugin can enqueue a proposal only for an explicitly published single-action app.
  // The reviewer gets the original arguments. No upstream credential is stored in the proposal.
  function activeHttp(data: Data, principal: Principal, app: string) {
    const release = publishedRelease(data, principal, app)
    const [step] = release.steps
    if (release.steps.length !== 1 || step.kind !== 'plugin') deny()
    const row = runtime(data).plans.get(step.plugin)
    if (!row || !row.apps.includes(app) || !row.policy.authorizeList(principal)) deny()
    if ((row.plan.request.method !== 'GET' || row.plan.review) && access(data, principal).role !== 'member') deny()
    return { row, release: release.revision }
  }

  // A generated action belongs to one source connector. It may never be
  // requested as a standalone tool or reused by a different workflow.
  function flowHttp(data: Data, principal: Principal, owner: string, app: string) {
    const active = activeHttp(data, principal, app)
    if (active.row.flowOwner && active.row.flowOwner !== owner) deny()
    return active
  }

  // The principal is freshly created for this one run. Bind only an opaque fingerprint
  // to a service-key submission, never the credential or a live authorization closure.
  const writeKeys = new WeakMap<Principal, string>()
  const keyBinding = (id: string, digest: string) => createHash('sha256')
    .update(JSON.stringify(['connector-auth', tenant, id, digest])).digest('hex')
  function requireSourceKey(data: Data, binding: string | undefined, user: string, app: string) {
    if (binding && (!keysEnabled || !data.apiKeys.some(key =>
      key.digest && key.user === user && key.app === app && Date.parse(key.expiresAt) > Date.now() &&
      keyBinding(key.id, key.digest) === binding))) deny()
  }
  function availableReviewers(data: Data, count: number, excluded: string[] = []) {
    if (count < 1) return
    const eligible = data.members.filter(m => m.active && (m.role === 'admin' || m.role === 'reviewer') &&
      !excluded.includes(m.id))
    if (eligible.length < count || !eligible.some(m => m.role === 'admin')) deny()
  }
  function checkContinuation(data: Data, task: Data['approvals'][number], actor: Principal, preliminary = false) {
    if (actor.user === task.applicant || !task.flow || !task.execution) deny()
    const role = access(data, actor).role
    if (role !== 'admin' && !(preliminary && role === 'reviewer')) deny()
    const signed = (task.signoffs ?? []).map(s => s.user)
    const levels = task.execution.levels ?? 1
    if (signed.length >= levels || preliminary !== (signed.length + 1 < levels) ||
        new Set([...signed, actor.user, task.applicant]).size !== signed.length + 2) deny()
    for (const user of signed) {
      const signer = access(data, { tenant, user })
      if (signer.role !== 'admin' && signer.role !== 'reviewer') deny()
    }
    if (preliminary) availableReviewers(data, levels - signed.length - 1, [...signed, actor.user, task.applicant])
    requireSourceKey(data, task.sourceKey, task.applicant, task.app)
    const who = { tenant, user: task.applicant }
    const live = activeHttp(data, who, task.app)
    if (live.release !== task.flow.revision || live.row.id !== task.flow.connector) conflict()
    const resolve = (app: string) => flowHttp(data, who, live.row.id, app)
    verifyContinuation(task.execution, live.row.plan, resolve)
    return { who, resolve }
  }
  async function allowDestinations(who: Principal, apps: string[], signal: AbortSignal) {
    for (const app of apps) {
      signal.throwIfAborted()
      if (!options.connectorAllow || await options.connectorAllow(who, app, signal) !== true) deny()
    }
  }
  async function checkWrite(req: WriteRequest, reviewer?: Principal, decision?: string) {
    const { data } = await load()
    if (reviewer && (access(data, reviewer).role !== 'admin' || reviewer.user === req.user)) deny()
    if (decision === 'reject') return
    if (decision === 'approve') requireSourceKey(data, req.keyBinding, req.user, req.app)
    const principal = { tenant, user: req.user }
    const { row, release } = activeHttp(data, principal, req.app)
    if (row.id !== req.id || row.revision !== req.revision || release !== req.release ||
        row.plan.request.method === 'GET' || access(data, principal).role !== 'member') deny()
    if (row.flowOwner && !data.approvals.some(task => task.id === req.parent && task.status === 'approved' &&
        task.applicant === req.user && task.flow?.connector === row.flowOwner)) deny()
    httpInput(row, principal, req.app, req.input)
    if (!options.connectorAllow || (await options.connectorAllow(principal, req.app, AbortSignal.timeout(5000))) !== true) deny()
  }
  async function performWrite(req: WriteRequest, ctx: ReceiptConnectorContext, lookup: boolean) {
    const { row, release } = activeHttp((await load()).data, { tenant, user: req.user }, req.app)
    if (row.id !== req.id || row.revision !== req.revision || release !== req.release) deny()
    const { runId, idempotencyKey } = ctx
    try {
      const result = await control.run(row, { tenant, user: req.user }, req.app, req.input,
        ctx.signal, ctx.checkAccess, { runId, idempotencyKey, lookup })
      return { runId, idempotencyKey, output: JSON.stringify(result) }
    } catch (error) {
      if (error instanceof FinalHttpRefusal) return { runId, idempotencyKey, failed: true as const }
      throw error
    }
  }
  const writes = connectorWrites({
    tenant, store, check: checkWrite,
    dispatch: (request, ctx) => performWrite(request, ctx, false),
    lookup: (request, ctx) => performWrite(request, ctx, true),
  })
  const auto = flowRecovery({
    tenant, store, execute: executeContinuation,
    async pending() {
      const { data } = await load()
      if (data.policy.paused) return []
      return data.approvals.flatMap(task => task.status === 'approved' && task.reviewer &&
        task.execution?.autoResume && resumable(task.execution)
        ? [{ id: task.id, reviewer: task.reviewer, signers: task.signoffs?.map(s => s.user), version: data.version }] : [])
    },
  })
  async function executeContinuation(actor: Principal, id: string, expected: number,
    guard?: () => Promise<void>, signal = AbortSignal.timeout(55000), background = false) {
    const { data } = await load()
    const locate = (snapshot: Data) => {
      const task = snapshot.approvals.find(a => a.id === id)
      if (!task?.execution || task.status !== 'approved' || task.reviewer !== actor.user) deny()
      const { who, resolve } = checkContinuation(snapshot, task, actor)
      return { task, who, resolve, execution: task.execution }
    }
    const { task, who, execution, resolve } = locate(data)
    if (!resumable(execution) || expected !== data.version) conflict()
    const apps = [task.app, ...continuationTargets(execution).map(t => t.app)]
    const recheck = async () => {
      signal.throwIfAborted()
      await guard?.()
      locate((await load()).data)
      await allowDestinations(who, apps, signal)
    }
    return continueApproved(execution, expected, {
      id, who, actor, writes, signal, resolve, guard: recheck,
      save: (before, next) => write(actor, snapshot => {
        const current = locate(snapshot)
        if (JSON.stringify(current.execution) !== JSON.stringify(before)) conflict()
        current.task.execution = next
        const flow = current.task.flow
        if (flow?.canary && (!resumable(next) || next.phase === 'compensating'))
          observeCandidate(snapshot, flow.connector, flow.canary, id, next.phase === 'completed')
        record(snapshot, actor.user, background ? 'recoverFlow' : 'continueFlow', id)
      }, recheck, { signal }),
    })
  }
  async function submitWrite(row: HttpBinding, ctx: StudioContext, input: string): Promise<string> {
    const live = activeHttp((await load()).data, ctx.principal, ctx.app)
    if (live.row.flowOwner || live.row.revision !== row.revision || live.row.id !== row.id) deny()
    const binding = writeKeys.get(ctx.principal)
    const result = await writes.submit({ user: ctx.principal.user, app: ctx.app, id: row.id,
      ...(binding && { keyBinding: binding }),
      revision: row.revision, release: live.release, requestId: ctx.requestId, input }, ctx.checkAccess, ctx.signal)
    return JSON.stringify({ status: result.status, runId: result.runId, requestId: result.requestId,
      ...(result.output && { result: JSON.parse(result.output) }) })
  }

  async function inspectHttp(caller: Principal | string, app: string, requestId: string | undefined,
    authorize: (who: Principal, app: string, signal: AbortSignal) => boolean | Promise<boolean>, signal: AbortSignal) {
    const data = (await load()).data
    const who = typeof caller === 'string' ? { tenant, user: readKey(tenant, data.apiKeys, caller, app).user } : identity(caller)
    const { row, release } = activeHttp(data, who, app)
    if (row.flowOwner) deny()
    const check = async () => {
      signal.throwIfAborted()
      if ((await authorize(who, app, signal)) !== true) deny()
      const next = (await load()).data
      if (typeof caller === 'string' && (!keysEnabled || readKey(tenant, next.apiKeys, caller, app).user !== who.user ||
          access(next, who).role !== 'member')) deny()
      const current = activeHttp(next, who, app)
      if (current.release !== release || current.row.revision !== row.revision) deny()
    }
    await check()
    if (requestId === undefined) return { name: row.name, method: row.plan.request.method, revision: release,
      fields: formFields(row.plan), list: httpList(row.plan), ...(row.plan.review && { review: row.plan.review }) }
    if (row.plan.review) {
      const task = data.approvals.find(item => item.app === app && item.applicant === who.user && item.id === requestId)
      if (!task?.flow || task.flow.connector !== row.id) deny()
      await check()
      return { requestId, approvalId: task.id, status: task.status, revision: task.flow.revision, count: task.flow.count,
        ...(task.execution && { execution: progress(task.execution) }),
        ...(task.execution?.levels && { approvedLevels: (task.signoffs?.length ?? 0) + Number(task.status === 'approved') }) }
    }
    const value = await writes.status(who, app, requestId, check)
    await check()
    return { requestId, status: value.status, runId: value.runId,
      ...(value.output && { result: JSON.parse(value.output) }) }
  }
  const watchKey = options.demoConnectors ? options.connectorDemoKey : options.modelManagement?.key
  const watchVault = watchKey && createConnectorVault(tenant, watchKey)
  // A host may rotate a secret, but replacing a grant with another URL,
  // scheme or team must not send the old scheduled input to its new owner.
  function sourcePin(data: Data, sources: StageCommand['sources']) {
    const grants = control.view(data).connectorStagingSources ?? []
    const selected = Object.keys(sources).sort().map(key => {
      const grant = grants.find(g => g.alias === sources[key])
      if (!grant) deny()
      return [key, grant]
    })
    return createHash('sha256').update(JSON.stringify(selected)).digest('hex')
  }
  const watch = connectorWatch({
    tenant, store,
    async pending() {
      const { data } = await load()
      if (data.policy.paused) return []
      const monitors = (data.connectorReleases ?? []).flatMap(({ id, owner, watch }) => watch &&
        (!watch.group || watch.group.members[0] === id) &&
        data.members.some(m => m.id === owner && m.active && m.role === 'admin')
        ? [{ id, owner, revision: watch.revision, intervalMs: watch.intervalMs }] : [])
      const recover = (await control.viewTrials()).flatMap(({ owner, user, trialId, phase, autoCleanup }) =>
        autoCleanup && phase === 'waiting_receipt' &&
        data.members.some(m => m.id === owner && m.active && m.role === 'admin') &&
        data.members.some(m => m.id === user && m.active && m.role === 'member')
          ? [{ id: 'trial-' + trialId, owner, revision: trialId, intervalMs: 30000 }] : [])
      return [...recover, ...monitors]
    },
    async execute(job, guard, signal) {
      const { data } = await load()
      if (job.id === 'trial-' + job.revision) {
        // Never reconstruct an initial write. This path can only reconcile the
        // exact approved trial and finish its receipt-bound reverse operations.
        const trial = (await control.viewTrials()).find(row => row.trialId === job.revision)
        if (!trial?.autoCleanup || trial.phase !== 'waiting_receipt' || trial.owner !== job.owner) conflict()
        const cmd = { type: 'stageWrite' as const, id: trial.id, user: trial.user, version: data.version,
          trialId: trial.trialId, resume: true, confirm: true }
        const report = await manageStage({ tenant, user: job.owner }, cmd, guard, signal)
        if (!('phase' in report) || report.phase === 'waiting_receipt') throw new AppError('MISSING_RECEIPT')
        return
      }
      const entry = data.connectorReleases?.find(r => r.id === job.id)
      const cfg = entry?.watch
      if (!watchVault || !cfg || cfg.revision !== job.revision || entry?.owner !== job.owner) conflict()
      if (cfg.group) {
        const { percent, minSuccess, intervalMs, autoCanary, group } = cfg
        const result = await runGroup({ tenant, user: job.owner }, {
          type: 'stageGroup', version: data.version, members: group.members, percent, minSuccess, intervalMs, autoCanary,
        }, guard, signal, group.id)
        if (!result.ok) throw new AppError('INVALID_OUTPUT')
        return
      }
      const { sealed, revision, live, binding, ...params } = cfg
      if (binding !== sourcePin(data, cfg.sources)) deny()
      const result = await runStage({ tenant, user: job.owner }, {
        ...params, type: 'stage', version: data.version, id: job.id, mode: 'watch', slot: 'live',
        revision: live, input: watchVault.readInput(job.id, revision, sealed),
      }, guard, signal, revision)
      if (!result.ok) throw new AppError('INVALID_OUTPUT')
    },
  })
  async function releaseView(data: Data) {
    const rows = data.connectorReleases ?? []
    const schedule = rows.some(r => r.watch) ? await watch.view() : undefined
    return rows.map(({ id, owner, last, watch, canary, observation, lastRollback }) => {
      const timing = schedule?.get(watch?.group?.members[0] ?? id)
      const { sealed: _input, binding: _binding, ...settings } = watch ?? { sealed: '', binding: '' }
      return { id, owner, last, lastRollback, ...(watch && { watch: settings }),
        ...(watch && timing?.revision === watch.revision && { schedule: timing }),
        ...(observation && { observation: { successes: observation.successes, minSuccess: observation.minSuccess } }),
        ...(canary && { canary: { revision: canary.revision, percent: canary.percent, successes: canary.successes,
          minSuccess: canary.minSuccess } }) }
    })
  }

  async function requireTrialReceipts(ids: string[], draftOnly = false) {
    if ((await control.viewTrials()).some(t => t.phase === 'waiting_receipt' && (!draftOnly || t.slot === 'draft') &&
        (ids.includes(t.id) || t.actions.some(action => ids.includes(action.id)))))
      throw new AppError('MISSING_RECEIPT')
  }

  async function manageStage(who: Principal, payload: object & Record<'type', unknown>,
    guard?: () => Promise<void>, signal = AbortSignal.timeout(55000)) {
    if (payload.type === 'stageGroup') return runGroup(who, valid(groupCommand, payload), guard, signal)
    if (payload.type === 'stopStage' || payload.type === 'revertGroup') {
      const cmd = payload.type === 'stopStage' ? valid(stopCommand, payload) : valid(revertGroup, payload)
      const version = await write(who, (data, user) => {
        if (user.role !== 'admin') deny()
        const entry = data.connectorReleases?.find(item => item.id === cmd.id)
        if (cmd.version !== data.version || !entry) conflict()
        const group = entry.watch?.group
        if (cmd.type === 'revertGroup') {
          if (!group || (!entry.canary && !entry.observation)) conflict()
          if (entry.canary) cancelCandidate(data, entry, 'GROUP_REVERTED')
          else if (!restoreCandidate(data, entry, 'GROUP_REVERTED')) conflict()
          return
        }
        for (const item of data.connectorReleases ?? []) {
          if (item !== entry && (!group || item.watch?.group?.id !== group.id)) continue
          stopRelease(item)
          record(data, user.id, 'connectorStop', item.id)
        }
      }, guard)
      return { ok: true, version }
    }
    if (payload.type === 'stageWrite') {
      const cmd = valid(trialCommand, payload)
      // Unrelated employee activity advances the tenant version and must not
      // strand a created record. After admission, pin the selected scope.
      let snapshot: Data | undefined
      const check = async () => {
        signal.throwIfAborted()
        await guard?.()
        const { data } = await load()
        if (access(data, who).role !== 'admin' || access(data, { tenant, user: cmd.user }).role !== 'member') deny()
        requireRunning(data)
        if (!snapshot) {
          if (data.version !== cmd.version) conflict()
          snapshot = data
        } else if (data.version !== snapshot.version && (data.lastPause !== snapshot.lastPause ||
            !isDeepStrictEqual(data.connectorVault, snapshot.connectorVault) ||
            !isDeepStrictEqual(data.members, snapshot.members) ||
            !isDeepStrictEqual(data.lastRestrictions, snapshot.lastRestrictions))) conflict()
        return data
      }
      const current = await check()
      const release = current.connectorReleases?.find(entry => entry.id === cmd.id)
      if (!('resume' in cmd) && cmd.slot === 'live' && (release?.canary || release?.observation)) conflict()
      const report = await control.stageWrite(current, cmd, who.user, signal, async () => { await check() })
      // A completed recovery is no longer in the worker's pending list.
      // Rechecking its lease here would incorrectly mark it failed.
      return { ...report, version: cmd.version }
    }
    if (payload.type === 'stagePreview') {
      const { version: expected, type: _type, ...raw } = payload as Record<string, unknown>
      const input = valid(stagingPreview, raw)
      const check = async () => {
        signal.throwIfAborted()
        await guard?.()
        const { data } = await load()
        if (access(data, who).role !== 'admin' || access(data, { tenant, user: input.user }).role !== 'member') deny()
        if (data.version !== expected) conflict()
        requireRunning(data)
        return data
      }
      const snapshot = await check()
      const { plan: _plan, ...report } = await control.stagePreview(snapshot, input, signal, async () => { await check() })
      await check()
      return { ...report, version: expected }
    }
    return runStage(who, valid(stageCommand, payload), guard, signal)
  }

  // All members use their previously authorized test inputs and service grants.
  // One worker lease, one snapshot for history, one CAS for the whole cohort.
  async function runGroup(who: Principal, cmd: GroupCommand, guard: (() => Promise<void>) | undefined,
    signal: AbortSignal, generation?: string) {
    const { percent, minSuccess, autoCanary, intervalMs } = cmd
    if (!watchVault) deny()
    if (!options.demoConnectors && intervalMs < 60000) throw new AppError('INVALID_INPUT')
    const ids = [...cmd.members].sort()
    const check = async () => {
      signal.throwIfAborted()
      await guard?.()
      const { data } = await load()
      if (access(data, who).role !== 'admin') deny()
      if (data.version !== cmd.version) conflict()
      requireRunning(data)
      return data
    }
    const snapshot = await check()
    const vault = control.view(snapshot).connectorVault
    const entries = ids.map(id => {
      const entry = snapshot.connectorReleases?.find(row => row.id === id)
      const config = entry?.watch
      const main = runtime(snapshot).plans.get('connector-' + id)
      if (!entry || entry.owner !== who.user || !config || !main || main.apps.length !== 1 ||
          main.revision !== config.live || main.plan.request.method !== 'GET') conflict()
      if (generation) {
        if (config.group?.id !== generation || !isDeepStrictEqual(ids, config.group.members) ||
            config.autoCanary !== autoCanary || config.percent !== percent || config.minSuccess !== minSuccess ||
            config.intervalMs !== intervalMs) conflict()
      } else if (entry.canary || entry.observation || (config.group && !isDeepStrictEqual(ids, config.group.members))) conflict()
      if (config.binding !== sourcePin(snapshot, config.sources)) deny()
      const employee = { tenant, user: config.user }
      if (access(snapshot, employee).role !== 'member' || activeHttp(snapshot, employee, main.apps[0]).row.id !== id) deny()
      const input = watchVault.readInput(id, config.revision, config.sealed)
      return { id, entry, main, config, employee, input }
    })
    if (new Set(entries.map(e => e.main.apps[0])).size !== entries.length) conflict()
    const current = entries[0].entry
    const group = { id: generation ?? randomUUID(), members: ids }
    const reports: StageReport[] = []
    for (const { id, config, main, employee, input } of entries) {
      const { user, sources, demoChange, live: revision } = config
      const authorize = async () => {
        await check()
        await allowDestinations(employee, main.apps, signal)
      }
      const { report } = await probeRelease(snapshot, main, { id, slot: 'live', revision, user, input, sources, demoChange },
        signal, authorize)
      reports.push(report)
    }
    await check()
    const drift = reports.some(r => r.repairs.length)
    if (autoCanary && drift && !current.observation) await requireTrialReceipts(ids)
    const observing = !!current.observation
    if (drift && autoCanary && !observing) reports.forEach((report, i) => {
      if (report.status === 'blocked') return
      const draft = vault?.find(row => row.id === ids[i])?.draft
      if (draft || report.history?.status !== 'passed') {
        report.status = 'blocked'
        report.code = draft ? 'DRAFT_EXISTS' : 'NO_HISTORY'
      }
    })
    const blocked = reports.some(r => r.status === 'blocked')
    const matches = current.canary && !blocked && entries.every(({ entry }, i) =>
      isDeepStrictEqual(entry.canary?.changes, reports[i].repairs))
    const unchanged = entries.every(({ entry }, i) =>
      isDeepStrictEqual({ ...entry.last, at: 0 }, JSON.parse(JSON.stringify({ ...reports[i], at: 0 }))))
    const result = (version: number) => ({ ok: !blocked, version, group,
      results: reports.map((report, i) => ({ id: ids[i], ...report })) })
    if (generation && (matches || (observing && !drift && !blocked) ||
        (unchanged && !current.canary && !(drift && autoCanary && !blocked)))) return result(cmd.version)
    const version = await write(who, (data, actor) => {
      if (data.version !== cmd.version || actor.role !== 'admin') conflict()
      const rows = ids.map(id => data.connectorReleases!.find(row => row.id === id)!)
      if (current.canary) {
        cancelCandidate(data, rows[0], 'PROBE_CHANGED')
        return
      }
      for (const [index, item] of rows.entries()) {
        const { id, main, employee, input, config } = entries[index]
        const report = reports[index]
        if (!generation) {
          item.watch = { ...config, revision: group.id, group, percent, minSuccess, autoCanary, intervalMs,
            sealed: watchVault.sealInput(id, group.id, input) }
          record(data, actor.id, 'connectorGroup', id)
        }
        if (observing) {
          if (item.last.code !== 'ROLLBACK_BLOCKED' && report.status !== 'healthy') item.last = report
          continue
        }
        item.last = report
        if (drift && autoCanary && !blocked) {
          item.canary = propose(data, main, employee, report.repairs, percent, minSuccess, group)
          report.status = 'canary'
          record(data, actor.id, 'connectorCanary', id, { percent, revision: item.canary.release })
        }
      }
      if (rows[0].canary && !releaseGroup(rows, rows[0], 'canary')) conflict()
    }, guard, { signal })
    return result(version)
  }

  async function probeRelease(data: Data, main: HttpBinding | undefined, target: Parameters<typeof control.stage>[1],
    signal: AbortSignal, check: () => Promise<void>) {
    const trial = await control.stage(data, target, signal, check)
    const report: StageReport = { at: Date.now(), slot: target.slot, count: trial.count, repairs: trial.repairs,
      status: !trial.ok ? 'blocked' : trial.repairs.length ? 'drift' : 'healthy', code: trial.code }
    if (trial.ok && main?.apps.length === 1) report.history = await replay(data, main, trial.plan, signal)
    if (report.history?.status === 'failed') {
      report.status = 'blocked'
      report.code = 'REGRESSION_FAILED'
    }
    return { trial, report }
  }

  async function runStage(who: Principal, cmd: StageCommand, guard: (() => Promise<void>) | undefined,
    signal: AbortSignal, generation?: string) {
    const { id, slot, revision, user, input, sources, demoChange, percent, minSuccess, mode } = cmd
    const employee = { tenant, user }
    const select = (data: Data) => control.view(data).connectorVault?.find(row => row.id === id)
    const check = async () => {
      signal.throwIfAborted()
      await guard?.()
      const { data } = await load()
      if (!watchVault || access(data, who).role !== 'admin' || access(data, employee).role !== 'member') deny()
      if (!generation && data.version !== cmd.version) conflict()
      requireRunning(data)
      const row = select(data)?.[slot]
      if (!row || row.revision !== revision) conflict()
      if (slot === 'live') {
        const binding = runtime(data).plans.get('connector-' + id)
        if (!binding || binding.apps.length !== 1 || activeHttp(data, employee, binding.apps[0]).row.id !== id) deny()
        await allowDestinations(employee, binding.apps, signal)
      }
      return data
    }
    if (mode === 'watch' && !options.demoConnectors && cmd.intervalMs < 60000) throw new AppError('INVALID_INPUT')
    const snapshot = await check()
    const prior = snapshot.connectorReleases?.find(r => r.id === id)
    if (!generation && (prior?.canary || prior?.observation || prior?.watch?.group) && mode !== 'inspect') conflict()
    const saved = select(snapshot)!
    const main = runtime(snapshot).plans.get('connector-' + id)
    const target = { id, slot, revision, user, input, sources, demoChange }
    const { trial, report } = await probeRelease(snapshot, main, target, signal, async () => { await check() })
    const { history } = report
    const wantsCanary = mode === 'canary' || cmd.autoCanary
    if (trial.ok && trial.repairs.length && (wantsCanary || mode === 'repair')) await requireTrialReceipts([id])
    if (trial.ok && trial.repairs.length && wantsCanary && report.status !== 'blocked') {
      if (saved.draft || history?.status !== 'passed') {
        report.code = saved.draft ? 'DRAFT_EXISTS' : 'NO_HISTORY'
        report.status = 'blocked'
      }
    }
    await check()
    // Heartbeats belong to the lease journal. An unchanged probe must not
    // invalidate an administrator's open form or an employee's pending review.
    if (generation && prior) {
      const unchanged = isDeepStrictEqual({ ...prior.last, at: 0 }, JSON.parse(JSON.stringify({ ...report, at: 0 })))
      const observing = prior.canary && report.status === 'drift' &&
        JSON.stringify(report.repairs) === JSON.stringify(prior.canary.changes)
      if (unchanged || observing || (prior.observation && report.status === 'healthy'))
        return { ok: report.status !== 'blocked', result: report, rounds: trial.rounds, history, version: snapshot.version }
    }
    const version = await write(who, (data, actor) => {
      if (actor.role !== 'admin' || access(data, employee).role !== 'member') deny()
      requireRunning(data)
      const rows = data.connectorReleases ??= []
      const existing = rows.find(r => r.id === id)
      const stored = select(data)
      if ((!generation && data.version !== cmd.version) || !stored || stored[slot]?.revision !== revision ||
          (generation && (existing?.watch?.revision !== generation || existing.owner !== who.user))) conflict()
      record(data, actor.id, mode === 'watch' && !generation ? 'connectorWatch' : 'connectorStage', id)
      if (mode === 'inspect' && (existing?.canary || existing?.observation || existing?.watch)) return
      const item: ConnectorRelease = existing ?? { id, owner: actor.id, last: report }
      if (!existing) rows.push(item)
      if (mode === 'watch' && !generation) {
        if (!watchVault) deny()
        const key = randomUUID()
        item.owner = actor.id
        item.watch = { revision: key, live: revision, user, sources, demoChange,
          intervalMs: cmd.intervalMs, autoCanary: cmd.autoCanary, percent, minSuccess,
          binding: sourcePin(data, sources), sealed: watchVault.sealInput(id, key, input) }
      }
      if (item.observation) {
        // Staging drifting again is not proof that production failed.
        // Surface the alert but never stack an unverified second release.
        if (report.status !== 'healthy' && item.last.code !== 'ROLLBACK_BLOCKED') item.last = report
        return
      }
      if (item.canary) {
        // A second change or failed probe during the observation period removes
        // the overlay. Keep the proven stable release and require fresh consent.
        if (report.status !== 'drift' || JSON.stringify(report.repairs) !== JSON.stringify(item.canary.changes)) {
          item.last = report
          cancelCandidate(data, item, report.code ?? 'PROBE_CHANGED')
        }
        return
      }
      item.last = report
      if (report.status !== 'drift') return
      if (mode === 'repair') {
        if (slot === 'live' && stored.draft) conflict()
        saveRepair(data, actor, id, stored[slot]!.config, trial.plan)
        report.status = 'repaired'
      } else if (wantsCanary) {
        if (!main || main.revision !== revision || stored.draft || data.version !== snapshot.version) conflict()
        const candidate = propose(data, main, employee, report.repairs, percent, minSuccess)
        item.canary = candidate
        item.owner = actor.id
        report.status = 'canary'
        record(data, actor.id, 'connectorCanary', id, { percent, revision: candidate.release })
      }
    }, guard, { signal })
    return { ok: report.status !== 'blocked', version, rounds: trial.rounds, result: report, history }
  }

  async function replay(data: Data, main: HttpBinding, plan: HttpPlan, signal: AbortSignal): Promise<HistoryReport> {
    const [app] = main.apps
    if (!main.plan.review && !plan.review) {
      const release = data.studio.installed.find(i => i.id === app)?.release
      if (release) return regressQueries(data.runs, main, release.revision, plan)
    }
    return regressConnector({ tenant, id: main.id, app, plan, baseline: main.plan,
      approvals: data.approvals, writes, signal,
      resolve: (who, target) => flowHttp(data, who, main.id, target),
      authorize: (who, apps, key) => {
        requireSourceKey(data, key, who.user, app)
        return allowDestinations(who, apps, signal)
      },
    })
  }
  function saveRepair(data: Data, actor: ConsoleMember, id: string, config: Record<string, unknown>, plan: HttpPlan) {
    const cmd = valid(connectorCommand, { type: 'draft', version: data.version, id, config: { ...config, plan } })
    if (cmd.type !== 'draft') deny()
    changeConnector(data, actor, cmd)
  }
  function propose(data: Data, main: HttpBinding, who: Principal, changes: Candidate['changes'],
    percent: number, minSuccess: number, group?: Candidate['group']): Candidate {
    const [app] = main.apps
    const { row, release } = activeHttp(data, who, app)
    const uses = data.studio.installed.filter(i => [i.release, i.canary].some(r =>
      r?.grants.some(g => g.id === 'connector-' + main.id)))
    const prior = data.connectorReleases?.find(r => r.id === main.id)
    if (prior?.canary || prior?.observation || main.apps.length !== 1 || main.plan.request.method !== 'GET' ||
        uses.length !== 1 || uses[0].id !== app || uses[0].canary || row.id !== main.id || row.revision !== main.revision ||
        (group ? !group.members.includes(main.id) : !changes.length)) conflict()
    applyPaths(main.plan, changes, true)
    const targets = main.plan.review?.after ? destinationApps(main.plan.review.after).map(name => {
      const pin = flowHttp(data, who, main.id, name)
      if (group?.members.includes(pin.row.id)) conflict()
      return { id: pin.row.id, app: name, revision: pin.row.revision, release: pin.release }
    }) : []
    return { revision: randomUUID(), live: main.revision, app, release, changes, group,
      percent, minSuccess, targets, successes: 0, samples: [] }
  }
  function validCandidate(data: Data, item: ConnectorRelease, candidate: Candidate) {
    if (!data.members.some(m => m.id === item.owner && m.role === 'admin' && m.active)) return false
    const phase = item.canary?.revision === candidate.revision ? 'canary' : 'observation'
    if (item[phase]?.revision !== candidate.revision) return false
    const group = releaseGroup(data.connectorReleases, item, phase)
    if (!group) return false
    const { plans } = runtime(data)
    return group.every(({ item: row, candidate: c }) => {
      if (row.watch && !data.members.some(m => m.active && m.id === row.watch?.user && m.role === 'member')) return false
      const targets = [...c.targets, { id: row.id, app: c.app, release: c.release, revision: c.live }]
      return targets.every(target => {
        const install = data.studio.installed.find(entry => entry.id === target.app)
        return !install?.canary && install?.release?.revision === target.release &&
          data.apps.some(a => a.id === target.app && a.enabled) && current(data, install, install.release) &&
          plans.get('connector-' + target.id)?.revision === target.revision
      })
    })
  }
  function cancelCandidate(data: Data, item: ConnectorRelease, reason: string) {
    if (!item.canary) return
    const group = releaseGroup(data.connectorReleases, item, 'canary')
    for (const { item: row, candidate } of group ?? [{ item, candidate: item.canary }]) {
      record(data, row.owner, 'connectorRevert', row.id, { revision: candidate.release })
      stopRelease(row, reason)
    }
  }
  function pendingRelease(data: Data, rows: { item: ConnectorRelease }[]) {
    return data.approvals.some(task => rows.some(({ item }) => task.flow?.connector === item.id) &&
      (task.status === 'pending' || (task.status === 'approved' && task.execution && resumable(task.execution))))
  }
  // Prepare all grants, revisions and history on one private snapshot. A
  // failure on the last connector must not erase a completed business receipt
  // or leave the first connector live. The outer tenant CAS is the sole commit.
  function switchCandidates(data: Data, item: ConnectorRelease, reason?: string) {
    const phase = reason ? 'observation' : 'canary'
    const source = item[phase]
    if (!source || !validCandidate(data, item, source)) conflict()
    const copy = structuredClone(data)
    const actor = access(copy, { tenant, user: item.owner })
    const entries = copy.connectorReleases!
    const group = releaseGroup(entries, entries.find(row => row.id === item.id)!, phase)
    if (!group || pendingRelease(copy, group)) conflict()
    // Only this internal transaction can replace the pinned group members.
    copy.connectorReleases = entries.filter(row => !group.some(peer => peer.item === row))
    const before = control.view(copy).connectorVault
    for (const { item: { id }, candidate } of group) {
      const stored = before?.find(row => row.id === id)
      if (!stored?.live || stored.draft || stored.live.revision !== candidate.live) conflict()
      // Unchanged peers still need successful samples, but they own no new
      // revision. Never consume their independent rollback history.
      if (!candidate.changes.length) continue
      if (reason) {
        if (!stored.previous || (candidate.previous && stored.previous.revision !== candidate.previous)) conflict()
        changeConnector(copy, actor, { type: 'rollback', id, version: copy.version, activate: true })
      } else {
        const plan = runtime(copy).plans.get('connector-' + id)?.plan
        if (!plan) conflict()
        saveRepair(copy, actor, id, stored.live.config, applyPaths(plan, candidate.changes))
        changeConnector(copy, actor, { type: 'publish', id, version: copy.version, activate: true })
      }
    }
    const after = control.view(copy).connectorVault
    copy.connectorReleases = entries
    for (const { item: row, candidate } of group) {
      const saved = after?.find(entry => entry.id === row.id)
      if (!saved?.live) conflict()
      if (row.watch) row.watch.live = saved.live.revision
      if (reason) {
        stopRelease(row, reason)
        record(copy, actor.id, 'connectorRevert', row.id, { revision: candidate.release })
      } else {
        const changed = candidate.changes.length > 0
        if (changed && !saved.previous) conflict()
        delete row.canary
        row.observation = { ...candidate, revision: randomUUID(), live: saved.live.revision,
          previous: changed ? saved.previous?.revision : undefined,
          release: changed ? copy.version + 1 : candidate.release, successes: 0, samples: [] }
        row.last = { ...row.last, at: Date.now(), status: 'promoted', code: undefined }
        record(copy, actor.id, 'connectorPromote', row.id, { revision: row.observation.release })
      }
    }
    if (!reason && !validCandidate(copy, group[0].item, group[0].item.observation!)) conflict()
    valid(state, copy)
    data.connectorVault = copy.connectorVault
    data.connectorReleases = entries
    control.invalidate(data)
    data.studio = copy.studio
    data.events = copy.events
  }
  function restoreCandidate(data: Data, item: ConnectorRelease, reason: string) {
    const group = releaseGroup(data.connectorReleases, item, 'observation')
    if (!group) return false
    try {
      switchCandidates(data, item, reason)
      return true
    } catch {
      // Keep the pins for a later retry. In particular, never strand a
      // pending approval, an unverified write or a compensating workflow.
      for (const { item: row, candidate } of group) {
        if (row.watch) row.watch.autoCanary = false
        if (row.last.code !== 'ROLLBACK_BLOCKED')
          record(data, row.owner, 'connectorStop', row.id, { revision: candidate.release })
        row.last = { ...row.last, status: 'blocked', code: 'ROLLBACK_BLOCKED', at: Date.now() }
      }
      return false
    }
  }
  // Only complete, distinct requests count. Side effects are reported
  // after the final approved stage's receipt is durable.
  function observeCandidate(data: Data, id: string, revision: string, requestId: string, success: boolean) {
    const item = data.connectorReleases?.find(row => row.id === id)
    if (!item) return
    const phase = item.observation?.revision === revision ? 'observation' : 'canary'
    const candidate = item[phase]
    if (!candidate || candidate.revision !== revision) return
    if (phase === 'observation' && (!success || item.last.code === 'ROLLBACK_BLOCKED')) {
      restoreCandidate(data, item, 'POST_RELEASE_FAILED')
      return
    }
    if (!success || !validCandidate(data, item, candidate))
      return cancelCandidate(data, item, success ? 'RELEASE_CHANGED' : 'CANARY_FAILED')
    const group = releaseGroup(data.connectorReleases, item, phase)!
    addReleaseSample(candidate, requestId)
    if (group.some(({ candidate: c }) => c.successes < c.minSuccess) || pendingRelease(data, group)) return
    if (phase === 'observation') {
      for (const peer of group) delete peer.item.observation
      return
    }
    try { switchCandidates(data, item) }
    catch { cancelCandidate(data, item, 'ACTIVATION_BLOCKED') }
  }
  const vectors = createLibraryVectors(options.vectors)
  const hooks = webhookCenter(tenant, store, options.webhooks, options.localWebhookReceiver)
  const recovery = recoveryCenter(store, options.studio?.recovery)
  if (typeof store?.read !== 'function' || typeof store.compareAndSwap !== 'function')
    throw new AppError('INVALID_INPUT')
  if (store.tenant !== undefined && store.tenant !== tenant) deny()
  const key = 'console.v1.' + createHash('sha256').update(tenant).digest('hex')
  const capabilityHistoryKey = 'studio.capabilities.notifications.v1.' +
    createHash('sha256').update(JSON.stringify([tenant])).digest('hex')
  function record(
    data: Data,
    actor: string,
    action: z.infer<typeof event>['action'],
    target: string,
    release?: EventDetails,
  ) {
    const changed = action === 'quota' || action === 'pause' || action === 'resume'
    data.events.unshift({
      actor, action, target, at: new Date().toISOString(), ...release,
      ...(changed ? { policy: { ...data.policy } } : {}),
    })
    data.events.length = Math.min(1000, data.events.length)
  }
  async function bootstrap(initial: ConsoleSeed) {
    const data: Data = {
      ...valid(seed, initial),
      tenant,
      version: 1,
      lastPause: 0,
      approvals: [],
      charges: [],
      events: [],
      library: { revision: 0, documents: [] },
      webhooks: { disabled: [], queue: [], evicted: 0 },
      templates: [], runs: [], apiKeys: [],
      models: { provider: staticCenter.initial, changedAtVersion: 0, receipts: [] },
      studio: { grants: [], installed: [] },
      report: null,
    }
    enforceQuotas(data)
    record(data, 'system', 'bootstrap', tenant)
    if ((await store.compareAndSwap(key, null, JSON.stringify(data))) !== true) conflict()
  }
  async function load() {
    const raw = await store.read(key)
    if (raw === null) throw new AppError('NOT_CONFIGURED')
    try {
      const data = state.parse(JSON.parse(raw))
      if (data.tenant !== tenant) throw Error()
      enforceQuotas(data)
      if (data.report !== null) data.report = parseEnterpriseReport(data.report)
      return { raw, data }
    } catch {
      throw new AppError('RUNTIME_FAILED')
    }
  }
  function access(data: Data, who: Principal) {
    const p = identity(who)
    if (p.tenant !== tenant) deny()
    return data.members.find((m) => m.active && m.id === p.user) ?? deny()
  }
  // A run may reapply its buffered results to a fresh tenant snapshot. Only a
  // definitive CAS miss is retryable. Keep the same @commit claim across misses.
  async function commitSnapshot(
    apply: (data: Data) => void,
    guard?: () => Promise<void>,
    run?: RunWrite,
  ) {
    const checkpoint = run?.checkpoint
    let claimed = false
    try {
      for (let attempt = 1; ; attempt++) {
        run?.signal.throwIfAborted()
        const { raw, data } = await load()
        run?.signal.throwIfAborted()
        apply(data)
        for (const entry of data.connectorReleases ?? []) {
          const active = entry.canary ?? entry.observation
          if ((active && !validCandidate(data, entry, active)) || (entry.watch &&
            (!data.members.some(m => m.active && m.id === entry.owner && m.role === 'admin') ||
              !data.members.some(m => m.active && m.id === entry.watch?.user && m.role === 'member')))) {
            stopRelease(entry)
            record(data, entry.owner, 'connectorStop', entry.id)
          }
        }
        // An emergency disable, authorization change or manual publication of
        // one member invalidates the entire watch, never a subset of siblings.
        const releases = data.connectorReleases ?? []
        for (const entry of releases) {
          const group = entry.watch?.group
          if (!group) continue
          if (group.members.some(id => releases.find(row => row.id === id)?.watch?.group?.id !== group.id)) {
            stopRelease(entry)
            record(data, entry.owner, 'connectorStop', entry.id)
          }
        }
        data.version++
        const next = JSON.stringify(valid(state, data))
        if (checkpoint && !claimed) {
          await checkpoint.claimCommit()
          claimed = true
        }
        await guard?.()
        run?.signal.throwIfAborted()
        checkpoint?.assertCommit()
        let committed
        try { committed = await store.compareAndSwap(key, raw, next) }
        catch { throw new CommitUncertain() }
        if (committed === true) return data.version
        if (committed !== false) throw new CommitUncertain()
        if (!run || attempt >= 4) conflict()
        // Spread simultaneous completions without extending the caller's deadline.
        await wait(1 + Math.floor(Math.random() * (4 << attempt)), undefined, { signal: run.signal })
      }
    } catch (error) {
      // Storage may have committed despite a lost acknowledgement. Keep the
      // journal locked in that case and never enqueue a contradictory failure.
      if (claimed && !(error instanceof CommitUncertain)) await checkpoint?.cancelCommit()
      throw error
    }
  }
  async function write(
    who: Principal,
    fn: (data: Data, user: ConsoleMember) => void,
    guard?: () => Promise<void>,
    run?: RunWrite,
  ) {
    const p = identity(who)
    return commitSnapshot(data => {
      fn(data, access(data, p))
      // Disabling and later restoring a scope must never resurrect the old credential.
      for (const entry of data.apiKeys) {
        if (!entry.digest || (data.members.some(m => m.id === entry.user && m.active && m.role === 'member') &&
            data.apps.some(app => app.id === entry.app && app.enabled) &&
            data.studio.installed.some(item => item.id === entry.app && item.release))) continue
        revokeKey(entry)
        record(data, p.user, 'keyRevoke', entry.id, { keyApp: entry.app, keyUser: entry.user })
      }
      enforceQuotas(data)
      totals(data)
    }, guard, run)
  }
  function current(data: Data, item: Installation, release: Release) {
    if (release.knowledgePin && modelsFor(data).knowledgeBinding(data.models, item.id) !== release.knowledgePin.modelBinding)
      return false
    return runtime(data).studio.current({ ...item, release }, data.studio)
  }
  function versionView(data: Data, admin: boolean) {
    const { studio } = runtime(data)
    const snapshot = studio.view(data.studio, data.apps)
    const installed = snapshot.installed.map((row, i) => {
      const item = data.studio.installed[i]
      const modelBinding = modelsFor(data).knowledgeBinding(data.models, item.id)
      const knowledgeStatus = (release: Release | undefined) => {
        const pinned = release?.knowledgePin
        if (!admin || !release || !pinned) return
        try {
          const source = studio.knowledgePin(release.steps, item.id)
          if (!source) return 'rebind'
          return source.ref === pinned.ref && source.revision === pinned.revision &&
            source.bindingId === pinned.bindingId ? 'current' : 'republish'
        } catch {
          return 'rebind'
        }
      }
      const describe = (release: Release) => ({
        revision: release.revision,
        knowledgeStatus: knowledgeStatus(release),
        steps: release.steps,
        current: current(data, item, release),
      })
      return {
        ...row,
        published: row.published && (!item.release?.knowledgePin || modelBinding === item.release.knowledgePin.modelBinding),
        ...(admin && options.studio?.knowledgeRegistry && { knowledgeModelReady: !!modelBinding }),
        knowledgeStatus: knowledgeStatus(item.release),
        canary: item.canary && { ...describe(item.canary), percent: item.canary.percent },
        history: admin ? (item.history ?? []).map(describe) : undefined,
      }
    })
    return { ...snapshot, installed, ...(admin && { knowledgeSources: studio.knowledgeSources() }) }
  }
  async function view(who: Principal) {
    const p = identity(who)
    const { data } = await load()
    const { role, id: actor } = access(data, p)
    if (role === 'member') deny()
    const { version, approvals, events, members } = data
    const recoveries = role === 'admin' && approvals.some(a => a.status === 'approved' &&
      a.execution?.autoResume && resumable(a.execution)) ? await auto.view() : undefined
    return {
      tenant,
      actor,
      role,
      version,
      approvals: approvals.map(({ sourceKey: _sourceKey, execution, ...task }) => ({
        ...task, ...(role === 'auditor' && task.flow && { flow: { ...task.flow, references: [] } }),
        ...(execution && { execution: role === 'admin' ? execution : progress(execution) }),
        ...(recoveries && execution?.autoResume && task.status === 'approved' && resumable(execution) &&
          { recovery: recoveries.get(task.id) }),
      })),
      members,
      events,
      policy: data.policy,
      apps: totals(data),
      runs: role === 'admin' || role === 'auditor' ? data.runs : undefined,
      connectors: role === 'admin' ? runtime(data).connectors.catalog : undefined,
      ...(role === 'admin' && { ...control.view(data), connectorReleases: await releaseView(data), connectorTrials: await control.viewTrials(), connectorDocumentOrigins: [...connectorDocumentOrigins] }),
      ...(role === 'admin' && data.connectorVault && { connectorWrites: (await writes.view()).filter(order => !order.parent) }),
      library: role === 'admin' ? { ...data.library, vectors: vectors.info } : undefined,
      ...(hooks.enabled && role === 'admin' ? { webhooks: await hooks.view(data.webhooks) } : {}),
      templates: role === 'admin' ? data.templates : undefined,
      ...(keysEnabled && role === 'admin' ? { apiKeys: apiKeyList(data.apiKeys) } : {}),
      templateRecipients: role === 'admin' ? [...targets] : undefined,
      models: modelsFor(data).view(data.models),
      ...(role === 'admin' && catalog && { modelCatalog: catalog.view(data.modelCatalog ?? { vendors: [], routes: [] }) }),
      ...(role === 'admin' && { evaluations: evaluationView(data.evaluations ?? []) }),
      ...(role === 'admin' && { prompts: data.prompts ?? [], suites: data.suites ?? [] }),
      studio: versionView(data, role === 'admin'),
      report: data.report === null ? null : checkedReport(data.report),
    }
  }
  async function manageConnector(who: Principal, payload: unknown, guard?: () => Promise<void>, signal?: AbortSignal) {
    if (payload && typeof payload === 'object' && 'type' in payload) {
      if (payload.type === 'stage' || payload.type === 'stagePreview' || payload.type === 'stopStage' ||
          payload.type === 'stageWrite' || payload.type === 'stageGroup' || payload.type === 'revertGroup')
        return manageStage(who, payload, guard, signal)
    }
    const cmd = valid(connectorCommand, payload)
    if (cmd.type === 'reviewWrite') {
      const checkAdmin = async () => {
        await guard?.()
        if (access((await load()).data, who).role !== 'admin') deny()
      }
      await checkAdmin()
      const result = await writes.review(who, cmd.runId, cmd.decision, checkAdmin, signal)
      return { ok: true, status: result.status, runId: result.runId }
    }
    if (cmd.type !== 'disable' && (cmd.type !== 'probe' || cmd.publishAndActivate)) {
      if (access((await load()).data, who).role !== 'admin') deny()
      const ids = [cmd.id, ...(cmd.type === 'draft' ? cmd.actions?.map(a => a.config.id) ?? [] :
        cmd.type === 'probe' ? cmd.publishActions?.map(a => a.id) ?? [] : [])]
      await requireTrialReceipts(ids, cmd.type === 'draft' || cmd.type === 'discard')
    }
    if (cmd.type === 'publish' || cmd.type === 'rollback' || cmd.type === 'disable') {
      if (access((await load()).data, who).role !== 'admin') deny()
      if ((await writes.view()).some(o => o.id === cmd.id && o.status === 'running'))
        throw new AppError('MISSING_RECEIPT')
    }
    if (cmd.type === 'draft' && cmd.actions) {
      const { config, actions } = cmd
      const after = 'plan' in config && config.plan.review?.after
      if (!after) throw new AppError('INVALID_INPUT')
      const targets = destinationApps(after)
      const version = await write(who, (data, user) => {
        if (user.role !== 'admin') deny()
        requireRunning(data)
        for (const item of actions) {
          const { config: child } = item
          if (!('plan' in child) || child.flowOwner !== cmd.id || !targets.includes(child.id) ||
              !child.plan.receiptPath || child.services?.length) throw new AppError('INVALID_INPUT')
          if (data.apps.some(a => a.id === child.id) || control.view(data).connectorVault?.some(c => c.id === child.id)) conflict()
          changeConnector(data, user, { type: 'draft', version: cmd.version, id: child.id, ...item })
        }
        changeConnector(data, user, cmd)
      }, guard)
      return { ok: true, version, prepared: actions.map(item => item.config.id) }
    }
    if (cmd.type === 'probe') {
      const checkAccess = async () => {
        await guard?.()
        const { data } = await load()
        if (access(data, who).role !== 'admin' || !data.members.some(m => m.active && m.id === cmd.user && m.role !== 'auditor')) deny()
        if (data.version !== cmd.version) conflict()
        requireRunning(data)
        return data
      }
      const snapshot = await checkAccess()
      const { plugin, app, singleApp, dryRun, trace, review, plan } = control.pending(snapshot, cmd.id, cmd.debugStep, cmd.trial)
      if (cmd.createApp) {
        if (!singleApp || cmd.createApp !== app || dryRun || !trace) throw new AppError('INVALID_INPUT')
        if (snapshot.apps.some(a => a.id === app)) conflict()
      }
      if (cmd.publishAndActivate && (dryRun || !trace)) throw new AppError('INVALID_INPUT')
      if ((dryRun || review) && !snapshot.members.some(m => m.id === cmd.user && m.role === 'member')) deny()
      const targets = review?.after ? destinationApps(review.after) : []
      const linked = (targets.length ? control.view(snapshot).connectorVault ?? [] : []).flatMap(row =>
        row.draft?.config.flowOwner === cmd.id && targets.includes(row.id) && !row.live && !row.previous
          ? [{ id: row.id, revision: row.draft.revision }] : [])
      const confirmed = cmd.publishActions ?? []
      if (cmd.publishAndActivate && (linked.length !== confirmed.length ||
          !linked.every(row => confirmed.some(c => c.id === row.id && c.revision === row.revision)))) conflict()
      // Resolve a complete release on a private snapshot first. No credential,
      // grant, install or version change can escape until the final CAS succeeds.
      const stageActions = (data: Data, user: ConsoleMember) => {
        for (const { id } of linked) {
          const { plugin } = control.pending(data, id)
          changeConnector(data, user, { type: 'publish', id, version: cmd.version, activate: true })
          publishNewConnector(data, user, id, plugin.name, plugin.id)
        }
      }
      if (linked.length) stageActions(snapshot, access(snapshot, who))
      const value = await plugin.execute({
        principal: { tenant, user: cmd.user }, app, input: cmd.input,
        requestId: randomUUID(), nodeId: 'connector-probe', instruction: '',
        signal: signal ?? AbortSignal.timeout(15000), checkAccess: async () => { await checkAccess() },
      })
      await checkAccess()
      const row = JSON.parse(value)
      const count = dryRun ? 0 : Array.isArray(row?.items) ? row.items.length : 1
      if (plan && review?.after && (!cmd.debugStep || cmd.debugStep === httpSteps(plan).length)) {
        const employee = { tenant, user: cmd.user }
        const resolve = (id: string) => flowHttp(snapshot, employee, cmd.id, id)
        if (linked.length || targets.some(app => resolve(app).row.flowOwner)) {
          const sandbox = await httpSandbox({ method: 'httpSandbox', plan,
            actions: targets.map(app => ({ app, plan: resolve(app).row.plan })) })
          if (!sandbox.ok) throw new AppError('INVALID_INPUT')
        }
        prepareContinuation(plan, httpList(plan) ? row.items : [row], employee, resolve)
        availableReviewers(snapshot, review.after.levels ?? 1)
        await allowDestinations(employee, destinationApps(review.after),
          signal ?? AbortSignal.timeout(5000))
      }
      const publish = cmd.publishAndActivate && count > 0 && trace?.length &&
        trace.every(step => step.calls > 0 && step.records > 0 && !step.alternate && !step.skippedErrors)
      if (publish && (await writes.view()).some(o => (o.id === cmd.id || o.app === cmd.createApp) && o.status === 'running'))
        throw new AppError('MISSING_RECEIPT')
      const version = await write(who, (data, user) => {
        if (user.role !== 'admin' || data.version !== cmd.version) conflict()
        record(data, user.id, 'connectorProbe', cmd.id, cmd.debugStep ? { debugStep: cmd.debugStep } : undefined)
        if (!publish) return
        stageActions(data, user)
        changeConnector(data, user, { type: 'publish', id: cmd.id, version: cmd.version, activate: true })
        if (cmd.createApp) {
          // Create only a new, single-connector query in the same versioned write.
          // Never replace an existing app or publish any of its unrelated draft steps.
          publishNewConnector(data, user, cmd.createApp, plugin.name, plugin.id)
        }
      }, guard)
      return { ok: true, version, dryRun, ...(review && { reviewPreview: review }), ...(cmd.debugStep && { debugStep: cmd.debugStep }), ...(trace?.length && { trace }), count,
        ...(cmd.publishAndActivate && { activated: Boolean(publish) }), ...(publish && linked.length && { publishedActions: linked.map(a => a.id) }), ...(publish && cmd.createApp && { createdApp: cmd.createApp }) }
    }
    const version = await write(who, (data, user) => {
      if (user.role !== 'admin') deny()
      if (cmd.type === 'publish') {
        const vault = control.view(data).connectorVault ?? []
        const row = vault.find(r => r.id === cmd.id)
        if (row?.draft?.config.flowOwner && !row.live && !row.previous) conflict()
        if (row?.draft?.config.plan) {
          const { review } = control.pending(data, cmd.id)
          if (review?.after) {
            const targets = destinationApps(review.after)
            if (vault.some(r => targets.includes(r.id) && r.draft?.config.flowOwner === cmd.id && !r.live && !r.previous)) conflict()
          }
        }
      }
      changeConnector(data, user, cmd)
    }, guard)
    return { ok: true, version }
  }

  function publishNewConnector(data: Data, user: ConsoleMember, id: string, name: string, plugin: string) {
    const item = installConnector(data, user, { id, name, budget: 0 }, plugin)
    requireApp(data, item.id)
    item.release = { steps: item.steps, revision: data.version + 1,
      grants: runtime(data).studio.dependencies(item.steps, data.studio) }
    if (!current(data, item, item.release)) deny()
    record(data, user.id, 'publish', item.id, { revision: item.release.revision })
  }

  function installConnector(data: Data, user: ConsoleMember, app: { id: string; name: string; budget: number }, plugin: string) {
    requireRunning(data)
    const { studio, queries, writes, plans } = runtime(data)
    if (data.apps.some(a => a.id === app.id)) conflict()
    const scope = queries.get(plugin)
    if (!scope || (scope !== 'demo' && !scope.includes(app.id))) deny()
    const steps = [{ kind: 'plugin' as const, plugin, label: plans.get(plugin)?.plan.review ? '查询并送审' : writes.has(plugin) ? '申请业务写入' : '查询单据', instruction: '' }]
    studio.dependencies(steps, data.studio)
    data.apps.push({ id: app.id, name: app.name, enabled: true, budget: app.budget })
    const item: Installation = { id: app.id, template: 'connector-lookup', steps }
    data.studio.installed.push(item)
    record(data, user.id, 'install', app.id)
    return item
  }

  // A release switch must not strand an outstanding receipt or replace
  // an approved compensation. Draft edits and emergency revocation remain available.
  function requireSettled(data: Data, id: string, kind: 'app' | 'connector') {
    if (data.approvals.some(task => {
      const execution = task.execution
      if (!execution || task.status !== 'approved' || !resumable(execution)) return false
      return (kind === 'app' ? task.app : task.flow?.connector) === id ||
        continuationTargets(execution).some(target => target[kind] === id)
    })) throw new AppError('MISSING_RECEIPT')
  }
  function changeConnector(data: Data, user: ConsoleMember, cmd: Parameters<typeof control.change>[1]) {
    const pluginId = 'connector-' + cmd.id
    if (user.role !== 'admin') deny()
    // A manual draft must not split a group or invalidate a rollback target.
    // Emergency disable remains available and cancels the group in commitSnapshot.
    if (cmd.type !== 'disable' && data.connectorReleases?.some(entry => {
      const active = entry.canary ?? entry.observation
      return active?.group && (entry.id === cmd.id || active.targets.some(t => t.id === cmd.id))
    })) conflict()
    if (data.version !== cmd.version) conflict()
    if (cmd.type === 'publish' || cmd.type === 'rollback') {
      requireRunning(data)
      requireSettled(data, cmd.id, 'connector')
    }
    const activate = 'activate' in cmd && cmd.activate
    const uses = (release?: Release) => release?.grants.some(grant => grant.id === pluginId)
    const affected = data.studio.installed.filter(item => uses(item.release) || uses(item.canary))
    // Only a separately confirmed admin operation can also update live releases.
    // Never publish an app draft, revive a withdrawn release or silently replace a canary.
    if (activate && affected.some(item => item.canary || !item.release || !current(data, item, item.release))) conflict()
    control.change(data, cmd, user.id)
    // New credentials, grants and plans always need a fresh staging authorization.
    const release = data.connectorReleases?.find(item => item.id === cmd.id)
    if (release && (cmd.type === 'publish' || cmd.type === 'disable' || cmd.type === 'rollback' ||
        (cmd.type === 'draft' && (release.canary || release.observation)))) stopRelease(release)
    if (!data.connectorVault?.some(row => row.id === cmd.id) && release)
      data.connectorReleases = data.connectorReleases?.filter(item => item !== release)
    const actions = {
      draft: 'connectorDraft', publish: 'connectorPublish', rollback: 'connectorRollback',
      disable: 'connectorDisable', discard: 'connectorDiscard',
    } as const
    record(data, user.id, actions[cmd.type], cmd.id)
    if (cmd.type === 'draft' || cmd.type === 'discard') return
    data.studio.grants = data.studio.grants.filter(grant => grant.id !== pluginId)
    if (activate) {
      const { studio, queries } = runtime(data)
      const plugin = studio.resolve(pluginId, data.studio)
      const scope = queries.get(pluginId)
      if (!plugin?.available || !scope || scope === 'demo') deny()
      data.studio.grants.push({ id: pluginId, pin: plugin.pin })
      record(data, user.id, 'grant', pluginId, { pluginPin: plugin.pin, pluginVersion: plugin.version })
      for (const item of affected) {
        const existing = item.release!
        if (!scope.includes(item.id)) deny()
        const next = { ...existing, revision: data.version + 1, grants: studio.dependencies(existing.steps, data.studio) }
        if (!current(data, item, next)) deny()
        archive(item)
        item.release = next
        record(data, user.id, 'publish', item.id, { revision: next.revision, sourceRevision: existing.revision })
      }
    } else withdraw(data, pluginId, user.id)
  }

  function withdraw(data: Data, plugin: string, actor: string) {
    for (const item of data.studio.installed) {
      if (item.release?.grants.some(g => g.id === plugin)) {
        record(data, actor, 'unpublish', item.id, { revision: item.release.revision })
        archive(item)
      } else if (item.canary?.grants.some(g => g.id === plugin)) {
        record(data, actor, 'cancelRollout', item.id, { revision: item.canary.revision })
        delete item.canary
      }
    }
  }

  /** Only the successful CAS caller receives the secret. Never persist it in an event or snapshot. */
  async function manageApiKey(who: Principal, input: ConsoleApiKeyAction, guard?: () => Promise<void>) {
    if (!keysEnabled) deny()
    const cmd = valid(apiKeyAction, input)
    let receipt!: { id: string; secret?: string }
    const version = await write(who, (data, user) => {
      if (user.role !== 'admin') deny()
      if (data.version !== cmd.version) conflict()
      const { row, secret } = changeKey(tenant, data.apiKeys, cmd, target => {
        requireApp(data, target.app)
        if (access(data, { tenant, user: target.user }).role !== 'member') deny()
        const item = data.studio.installed.find(i => i.id === target.app)
        if (!item?.release || !current(data, item, item.release)) deny()
      })
      record(data, user.id, cmd.type, row.id, { keyApp: row.app, keyUser: row.user })
      receipt = secret ? { id: row.id, secret } : { id: row.id }
    }, guard)
    await guard?.()
    const { data } = await load()
    if (access(data, who).role !== 'admin') deny()
    if (receipt.secret) {
      requireRunning(data)
      const entry = data.apiKeys.find(k => k.id === receipt.id) ?? deny()
      readKey(tenant, data.apiKeys, receipt.secret, entry.app)
    }
    return { ...receipt, version }
  }

  async function generateConnector(who: Principal, payload: unknown, guard?: () => Promise<void>, caller?: AbortSignal) {
    const p = identity(who)
    const cmd = valid(httpAssist, payload)
    const signal = caller ?? AbortSignal.timeout(65_000)
    async function session() {
      if (signal.aborted) throw new AppError('ABORTED')
      await guard?.()
      if (signal.aborted) throw new AppError('ABORTED')
    }
    function authorize(data: Data) {
      if (access(data, p).role !== 'admin') deny()
      requireApp(data, cmd.app)
      const app = data.studio.installed.find(item => item.id === cmd.app)
      if (!app?.release || !current(data, app, app.release)) deny()
      const route = modelsFor(data).evaluationRoute(data.models, cmd.app, cmd.provider)
      if (route.info.demo) throw new AppError('NOT_CONFIGURED')
      return { revision: app.release.revision, route }
    }
    const details = { requestId: cmd.id, provider: cmd.provider }
    let claim!: ReturnType<typeof authorize>
    const pinned = await write(p, data => {
      claim = authorize(data)
      if (data.version !== cmd.version || data.events.some(e => e.requestId === cmd.id) ||
          data.models.receipts.some(r => r.requestId === cmd.id)) conflict()
      record(data, p.user, 'connectorAssist', cmd.app, details)
    }, session)
    // Employee reads and their charges advance the tenant version. They must not
    // invalidate a paid generation. Any other intervening change requires a fresh review.
    const checkAccess = async () => {
      await session()
      const { data } = await load()
      const active = authorize(data)
      if (active.revision !== claim.revision) conflict()
      if (data.version !== pinned) {
        const start = data.events.findIndex(e => e.action === 'connectorAssist' && e.requestId === cmd.id)
        if (start < 0 || data.events.slice(0, start).some(e =>
          !['run', 'reserve', 'settle'].includes(e.action) &&
          !(e.action === 'connectorAssistDone' && e.requestId === cmd.id))) conflict()
      }
    }
    let result: Awaited<ReturnType<typeof assistConnector>> | undefined
    let version: number
    try {
      result = await assistConnector(cmd, { ...claim, principal: p, requestId: cmd.id, signal, checkAccess })
    } finally {
      // Only settle the original claim if access changes mid-flight. Never retry dispatch,
      // store the document or persist raw model output, including on invalid responses.
      version = await commitSnapshot(data => {
        if (!data.events.some(e => e.action === 'connectorAssist' && e.requestId === cmd.id && e.actor === p.user)) conflict()
        if (result) data.models.receipts = [result.receipt, ...data.models.receipts].slice(0, 500)
        record(data, p.user, result?.proposal ? 'connectorAssistDone' : 'connectorAssistFailed', cmd.app, details)
      }, undefined, { signal: AbortSignal.timeout(5000) })
    }
    await session()
    if (!result.proposal) throw new AppError('INVALID_OUTPUT')
    await checkAccess()
    return { version, proposal: result.proposal, requestId: cmd.id, usage: result.receipt.usage }
  }

  async function evaluate(
    who: Principal,
    input: EvaluationAction,
    guard?: () => Promise<void>,
    caller?: AbortSignal,
  ): ReturnType<typeof evaluateModels> {
    const p = identity(who)
    const cmd = valid(evaluationAction, input)
    const deadline = AbortSignal.timeout(120_000)
    const signal = caller ? AbortSignal.any([caller, deadline]) : deadline
    async function checkSession() {
      if (signal.aborted) throw new AppError('ABORTED')
      await guard?.()
      if (signal.aborted) throw new AppError('ABORTED')
    }
    function publishedRevision(data: Data, app: string) {
      requireApp(data, app)
      const item = data.studio.installed.find(item => item.id === app)
      if (!item?.release || !current(data, item, item.release)) deny()
      return item.release.revision
    }
    function context(data: Data): EvaluationContext {
      return {
        version: data.version,
        evaluations: data.evaluations ??= [],
        suites: data.suites ?? [],
        prompt: (id, revision) => resolvePrompt(data.prompts ?? [], id, revision),
        revision: app => publishedRevision(data, app),
        route: (app, id) => {
          publishedRevision(data, app)
          return modelsFor(data).evaluationRoute(data.models, app, id)
        },
        record: (action, app, id) => record(data, p.user, action, app, { requestId: id }),
      }
    }
    const result = await evaluateModels(p, cmd, {
      signal,
      guard: checkSession,
      read: async () => {
        const { data } = await load()
        if (access(data, p).role !== 'admin') deny()
        requireRunning(data)
        await checkSession()
        return context(data)
      },
      save: fn => write(p, (data, user) => {
        if (user.role !== 'admin') deny()
        requireRunning(data)
        fn(context(data))
      }, checkSession),
    })
    await checkSession()
    return result
  }

  async function manageModel(who: Principal, input: ConsoleModelAction, guard?: () => Promise<void>, signal?: AbortSignal) {
    const manager = catalog ?? deny()
    const cmd = valid(catalogAction, input)
    const p = identity(who)
    if (cmd.type === 'modelProbe') return probeModel(p, cmd, manager, guard, signal)
    const version = await write(p, (data, user) => {
      if (user.role !== 'admin') deny()
      requireRunning(data)
      if (data.version !== cmd.version) conflict()
      const { models } = data
      if (cmd.type === 'modelCreate' || cmd.type === 'modelRemove') {
        if (staticCenter.has(cmd.id) || models.provider === cmd.id ||
            models.overrides?.some(row => row.provider === cmd.id) ||
            models.strategies?.some(row => row.primary === cmd.id || row.backup === cmd.id)) conflict()
      }
      if (cmd.type === 'modelCreate' && (models.disabled?.includes(cmd.id) ||
          (models.receipts.some(row => row.provider === cmd.id) &&
           !data.events.some(row => row.action === 'modelRemove' && row.target === cmd.id)))) conflict()
      const configured = data.modelCatalog ??= { vendors: [], routes: [] }
      manager.change(configured, cmd)
      if (cmd.type === 'modelRemove') {
        if (models.disabled?.includes(cmd.id)) {
          const disabled = models.disabled.filter(id => id !== cmd.id)
          if (disabled.length) models.disabled = disabled
          else delete models.disabled
        }
        staticCenter.setUnhealthy(models, cmd.id, false)
      }
      const configurationChanged = (id: string) => {
        // The previous probe describes the former configuration.
        staticCenter.setUnhealthy(models, id, false)
        staticCenter.touchRoute(models, id, data.version + 1)
      }
      if (cmd.type === 'modelUpdate') configurationChanged(cmd.id)
      if (cmd.type === 'vendorRotate') {
        for (const route of configured.routes) {
          if (route.vendor === cmd.id) configurationChanged(route.id)
        }
      }
      if (cmd.type === 'modelCreate' || cmd.type === 'modelUpdate' || cmd.type === 'vendorRotate') modelsFor(data)
      record(data, user.id, cmd.type, cmd.id)
    }, guard)
    await guard?.()
    const { data } = await load()
    if (access(data, p).role !== 'admin') deny()
    requireRunning(data)
    return { version }
  }

  async function probeModel(
    p: Principal,
    cmd: Extract<ConsoleModelAction, { type: 'modelProbe' }>,
    manager: NonNullable<typeof catalog>,
    guard?: () => Promise<void>,
    caller?: AbortSignal,
  ) {
    const deadline = AbortSignal.timeout(125000)
    const signal = caller ? AbortSignal.any([caller, deadline]) : deadline
    const requestId = randomUUID()
    async function checkSession() {
      if (signal.aborted) throw new AppError('ABORTED')
      await guard?.()
      if (signal.aborted) throw new AppError('ABORTED')
    }
    function requireProbe(data: Data) {
      requireRunning(data)
      if (access(data, p).role !== 'admin' || data.models.disabled?.includes(cmd.id) || staticCenter.has(cmd.id)) deny()
      const configured = data.modelCatalog ?? deny()
      const route = configured.routes.find(row => row.id === cmd.id) ?? deny()
      return { configured, route }
    }
    let claim!: ReturnType<typeof requireProbe>
    const claimedVersion = await write(p, data => {
      claim = requireProbe(data)
      if (data.version !== cmd.version) conflict()
      record(data, p.user, 'modelProbe', cmd.id, { requestId })
    }, checkSession)
    const app = claim.route.apps?.[0] ?? 'catalog-probe'
    function requireCurrent(data: Data) {
      requireProbe(data)
      if (data.version !== claimedVersion) conflict()
    }
    const checkAccess = async () => {
      await checkSession()
      requireCurrent((await load()).data)
      if (signal.aborted) throw new AppError('ABORTED')
    }
    try {
      await checkAccess()
      const result = await manager.probe(availableCatalog(claim.configured), cmd.id, p, signal, checkAccess, requestId)
      await checkAccess()
      const latency = amount.safeParse(result.latencyMs)
      if (result.app !== app || result.requestId !== requestId || !latency.success) throw new AppError('INVALID_OUTPUT')
      const receipt = modelCostReceipt({ ...claim.route, demo: false },
        { app, revision: 1, requestId, nodeId: 'catalog-probe' }, result.usage)
      if (!receipt.usage) throw new AppError('MISSING_RECEIPT')
      const version = await write(p, data => {
        requireCurrent(data)
        modelsFor(data).evaluationRoute(data.models, app, cmd.id)
        staticCenter.setUnhealthy(data.models, cmd.id, false, data.version + 1)
        data.models.receipts = [receipt, ...data.models.receipts].slice(0, 500)
        record(data, p.user, 'modelProbeSuccess', cmd.id, { requestId, latencyMs: latency.data })
      }, checkSession)
      return { version, probe: { ok: true as const, latencyMs: latency.data, usage: receipt.usage, requestId, app } }
    } catch (error) {
      const parsed = error instanceof AppError && probeCode.safeParse(error.code)
      const code = signal.aborted ? 'ABORTED' : parsed && parsed.success ? parsed.data : 'RUNTIME_FAILED'
      let version = claimedVersion
      // The committed claim authorizes a sanitized outcome even if the caller loses access.
      try {
        const { raw, data } = await load()
        version = data.version
        if (!(error instanceof CommitUncertain)) {
          const audited = data.events.some(row =>
            row.action === 'modelProbe' && row.actor === p.user && row.target === cmd.id && row.requestId === requestId)
          let changed = false
          if ((code === 'MODEL_UNAVAILABLE' || code === 'MODEL_LIMIT') && data.version === claimedVersion) {
            try {
              // The version pins the catalog snapshot. Recheck effective registration and live access before marking it.
              requireCurrent(data)
              modelsFor(data).evaluationRoute(data.models, app, cmd.id)
              await checkSession()
              changed = staticCenter.setUnhealthy(data.models, cmd.id, true, data.version + 1)
            } catch { /* An invalidated probe can still be audited. */ }
          }
          if (audited) record(data, p.user, 'modelProbeFailure', cmd.id, { requestId, code })
          if (audited || changed) {
            data.version++
            if (await store.compareAndSwap(key, raw, JSON.stringify(valid(state, data))) === true) version = data.version
          }
        }
      } catch { /* The original claim remains the audit record if storage is unavailable. */ }
      return { version, probe: { ok: false as const, code, requestId, app } }
    }
  }

  async function apply(who: Principal, input: ConsoleAction, guard?: () => Promise<void>, signal?: AbortSignal) {
    const cmd = valid(action, input)
    if (cmd.type === 'continueFlow') return auto.run(who, cmd.id, cmd.version, guard, signal)
    let approvedFlow: string | undefined
    let failed: string | undefined
    let recheckRelease: (() => void) | undefined
    let approvalScope: { principal: Principal; apps: string[] } | undefined
    function pinKnowledge(data: Data, app: string, steps: Installation['steps']) {
      const source = runtime(data).studio.knowledgePin(steps, app)
      if (!source) return
      const modelBinding = modelsFor(data).knowledgeBinding(data.models, app)
      if (!modelBinding) throw new AppError('NOT_CONFIGURED', 'Knowledge answer model route')
      return { ...source, modelBinding }
    }
    function recheckPinnedRelease(data: Data, item: Installation, release: Release) {
      if (!release.knowledgePin) return
      recheckRelease = () => {
        if (!current(data, item, release)) deny()
      }
    }
    if (cmd.type === 'webhookRetry') {
      if (access((await load()).data, who).role !== 'admin') deny()
      failed = await hooks.failed(cmd.id)
    }
    // Stage before CAS, then revalidate both membership and tenant version in write().
    // A pending approval can be rejected after a release change, a dispatched write still
    // needs the exact original release to reconcile its receipt. Never block emergency revocation.
    if ((cmd.type === 'flow' && cmd.publish) || cmd.type === 'rollout' || cmd.type === 'promote' ||
        cmd.type === 'rollback' || cmd.type === 'cancelRollout' || cmd.type === 'unpublish') {
      if (access((await load()).data, who).role !== 'admin') deny()
      if ((await writes.view()).some(o => o.app === cmd.id && o.status === 'running'))
        throw new AppError('MISSING_RECEIPT')
    }
    // Failed or stale requests may only populate the host's immutable artifact cache.
    if (cmd.type === 'pluginInstall' || cmd.type === 'pluginUpgrade') {
      const { data } = await load()
      if (access(data, who).role !== 'admin') deny()
      if (data.version !== cmd.version) conflict()
      requireRunning(data)
      await guard?.()
      await runtime(data).studio.extensions.prepare(data.studio, cmd)
    }
    const committed = await write(
      who,
      (data, user) => {
        if (user.role !== 'admin' && !(user.role === 'reviewer' && cmd.type === 'review')) deny()
        if (data.version !== cmd.version) conflict()
        if ((cmd.type === 'flow' && cmd.publish) || cmd.type === 'rollout' || cmd.type === 'promote' ||
            cmd.type === 'rollback' || cmd.type === 'cancelRollout') requireSettled(data, cmd.id, 'app')
        const { studio } = runtime(data)
        switch (cmd.type) {
          case 'promptSave':
          case 'promptRestore':
          case 'promptApply':
            requireRunning(data)
            changePrompt(data.prompts ??= [], data.studio.installed, cmd, user.id, data.version + 1)
            record(data, user.id, cmd.type, cmd.id, {
              revision: data.version + 1,
              ...(cmd.type !== 'promptSave' && { sourceRevision: cmd.revision }),
              ...(cmd.type === 'promptApply' && { promptApp: cmd.app, promptIndex: cmd.index }),
            })
            break
          case 'suiteSave':
          case 'suiteDelete':
            requireRunning(data)
            changeSuite(data.suites ??= [], cmd, user.id, data.version + 1)
            record(data, user.id, cmd.type, cmd.id, { revision: data.version + 1 })
            break
          case 'webhookToggle':
          case 'webhookRetry':
          case 'webhookTest':
            if (cmd.type !== 'webhookToggle' || cmd.enabled) requireRunning(data)
            hooks.change(data.webhooks, cmd, failed)
            record(data, user.id, cmd.type, cmd.id, cmd.type === 'webhookToggle' ? { enabled: cmd.enabled } : {})
            break
          case 'saveDocument':
          case 'removeDocument':
            if (cmd.type === 'saveDocument') requireRunning(data)
            changeLibrary(data.library, cmd, data.members)
            record(data, user.id, cmd.type, cmd.id)
            break
          case 'saveTemplate':
          case 'importTemplate': {
            requireRunning(data)
            if (data.templates.some(t => t.id === cmd.id)) conflict()
            if (data.templates.length >= 40) throw new AppError('QUOTA_EXCEEDED')
            const packet = cmd.type === 'importTemplate' ? cmd.packet : packStudioTemplate({
              name: cmd.name,
              steps: data.studio.installed.find(item => item.id === cmd.app)?.steps ?? deny(),
            })
            data.templates.unshift({ id: cmd.id, at: new Date().toISOString(), packet, shared: [] })
            record(data, user.id, cmd.type, cmd.id)
            break
          }
          case 'shareTemplate': {
            const template = data.templates.find(t => t.id === cmd.id) ?? conflict()
            if (cmd.enabled) {
              requireRunning(data)
              if (!targets.includes(cmd.recipient)) deny()
              if (template.shared.includes(cmd.recipient)) conflict()
              template.shared.push(cmd.recipient)
            } else {
              if (!template.shared.includes(cmd.recipient)) conflict()
              template.shared = template.shared.filter(t => t !== cmd.recipient)
            }
            record(data, user.id, cmd.type, cmd.id, { recipient: cmd.recipient, enabled: cmd.enabled })
            break
          }
          case 'removeTemplate':
            if (!data.templates.some(t => t.id === cmd.id)) conflict()
            data.templates = data.templates.filter(t => t.id !== cmd.id)
            record(data, user.id, cmd.type, cmd.id)
            break
          case 'installTemplate': {
            requireRunning(data)
            const source = data.templates.find(t => t.id === cmd.template) ?? conflict()
            if (data.apps.some(a => a.id === cmd.id)) conflict()
            data.apps.push({ id: cmd.id, name: cmd.name, enabled: true, budget: cmd.budget })
            data.studio.installed.push({ id: cmd.id, template: 'private-' + source.packet.sha256.slice(0, 16),
              steps: structuredClone(source.packet.template.steps) })
            record(data, user.id, cmd.type, cmd.id)
            break
          }
          case 'provider':
            requireRunning(data)
            modelsFor(data).choose(data.models, cmd.id, data.version + 1)
            record(data, user.id, 'provider', cmd.id)
            break
          case 'providerToggle':
            if (cmd.enabled) requireRunning(data)
            modelsFor(data).toggle(data.models, cmd.id, cmd.enabled, data.version + 1)
            record(data, user.id, cmd.type, cmd.id, { enabled: cmd.enabled })
            break
          case 'appProvider':
            requireRunning(data)
            if (!data.studio.installed.some(item => item.id === cmd.app)) throw new AppError('INVALID_INPUT')
            modelsFor(data).chooseApp(data.models, cmd.app, cmd.id, data.version + 1)
            record(data, user.id, cmd.type, cmd.app, { provider: cmd.id })
            break
          case 'smartRoute':
            requireRunning(data)
            if (!data.studio.installed.some(item => item.id === cmd.app)) throw new AppError('INVALID_INPUT')
            modelsFor(data).chooseStrategy(data.models, cmd.app, cmd.policy, data.version + 1)
            record(data, user.id, cmd.type, cmd.app, { routePolicy: cmd.policy })
            break
          case 'quota': {
            const { maxApps, maxSeats, maxBudget } = cmd
            const previous = data.policy.maxBudget
            data.policy = { maxApps, maxSeats, maxBudget, paused: data.policy.paused }
            if (maxBudget !== null && (previous === null || maxBudget < previous)) enforceBudget(data)
            record(data, user.id, 'quota', tenant)
            break
          }
          case 'pause':
          case 'resume': {
            const paused = cmd.type === 'pause'
            if (data.policy.paused === paused) conflict()
            data.policy = { ...data.policy, paused }
            if (paused) data.lastPause = data.version + 1
            record(data, user.id, cmd.type, tenant)
            break
          }
          case 'unpublish': {
            const item = data.studio.installed.find(i => i.id === cmd.id)
            if (!item?.release) conflict()
            record(data, user.id, 'unpublish', item.id, { revision: item.release.revision })
            archive(item)
            break
          }
          case 'cancelRollout': {
            const item = data.studio.installed.find(i => i.id === cmd.id)
            if (!item?.canary) conflict()
            record(data, user.id, cmd.type, item.id, { revision: item.canary.revision })
            delete item.canary
            break
          }
          case 'rollout':
          case 'promote':
          case 'rollback': {
            requireApp(data, cmd.id)
            const item = data.studio.installed.find(i => i.id === cmd.id)
            if (!item?.release) conflict()
            if (!current(data, item, item.release)) deny()
            if (cmd.type === 'rollout') {
              if (item.canary) {
                if (!current(data, item, item.canary)) deny()
                if (cmd.percent === item.canary.percent) conflict()
                item.canary.percent = cmd.percent
              } else {
                if (JSON.stringify(item.steps) === JSON.stringify(item.release.steps)) conflict()
                item.canary = {
                  revision: data.version + 1, percent: cmd.percent, steps: item.steps,
                  grants: studio.dependencies(item.steps, data.studio),
                  knowledgePin: pinKnowledge(data, item.id, item.steps),
                }
              }
              recheckPinnedRelease(data, item, item.canary)
              record(data, user.id, cmd.type, item.id, { revision: item.canary.revision, percent: cmd.percent })
              break
            }
            if (cmd.type === 'rollback' && item.canary) conflict()
            const source = cmd.type === 'promote' ? item.canary : item.history?.find(h => h.revision === cmd.revision)
            if (!source) conflict()
            if (!current(data, item, source)) deny()
            archive(item)
            // Promotion keeps the candidate's identity. A rollback always gets a fresh revision.
            const revision = cmd.type === 'promote' ? source.revision : data.version + 1
            item.release = { revision, steps: source.steps, grants: source.grants, knowledgePin: source.knowledgePin }
            recheckPinnedRelease(data, item, item.release)
            record(data, user.id, cmd.type, item.id, { revision, sourceRevision: source.revision })
            break
          }
          case 'install': {
            if (data.apps.some(a => a.id === cmd.id)) conflict()
            if (cmd.connector) {
              if (cmd.template !== 'connector-lookup' || cmd.knowledge) deny()
              installConnector(data, user, cmd, cmd.connector)
              break
            }
            const template = studio.catalog.find(t => t.id === cmd.template)
            if (!template) throw new AppError('INVALID_INPUT')
            const center = modelsFor(data)
            data.apps.push({ id: cmd.id, name: cmd.name, enabled: true, budget: cmd.budget })
            const steps = cmd.knowledge
              ? [{ kind: 'knowledgeAnswer' as const, knowledgeRef: cmd.knowledge.ref, label: '受保护知识问答', instruction: '' }]
              : structuredClone(template.steps)
            if (cmd.knowledge) {
              requireRunning(data)
              if (template.id !== 'policy') throw new AppError('INVALID_INPUT')
              studio.knowledgePin(steps, cmd.id)
              if (cmd.knowledge.provider) {
                center.chooseApp(data.models, cmd.id, cmd.knowledge.provider, data.version + 1)
                record(data, user.id, 'appProvider', cmd.id, { provider: cmd.knowledge.provider })
              }
            }
            data.studio.installed.push({ id: cmd.id, template: template.id, steps })
            record(data, user.id, 'install', cmd.id)
            break
          }
          case 'flow': {
            const item = data.studio.installed.find(i => i.id === cmd.id)
            if (!item) deny()
            const pins = studio.dependencies(cmd.steps, data.studio)
            item.steps = cmd.steps
            if (cmd.publish) {
              requireApp(data, item.id)
              if (item.canary) conflict()
              archive(item)
              const knowledgePin = pinKnowledge(data, item.id, cmd.steps)
              item.release = { steps: cmd.steps, revision: data.version + 1, grants: pins, knowledgePin }
              recheckPinnedRelease(data, item, item.release)
              record(data, user.id, 'publish', cmd.id, { revision: item.release.revision })
            } else {
              studio.knowledgePin(cmd.steps, item.id)
              record(data, user.id, 'draft', cmd.id)
            }
            break
          }
          case 'pluginLock':
            record(data, user.id, cmd.type, cmd.id, {
              pluginVersion: studio.extensions.change(data.studio, cmd), pluginPin: cmd.pin, locked: cmd.locked,
            })
            break
          case 'pluginInstall':
          case 'pluginUpgrade':
          case 'pluginRemove':
          case 'grant': {
            const enabled = cmd.type === 'grant' && cmd.enabled
            if (enabled || cmd.type === 'pluginInstall' || cmd.type === 'pluginUpgrade') requireRunning(data)
            let pluginVersion: string
            if (cmd.type === 'grant') {
              const plugin = studio.resolve(cmd.id, data.studio)
              if (!plugin?.available || plugin.pin !== cmd.pin) conflict()
              const previous = data.studio.grants.find(g => g.id === cmd.id)
              if (enabled && previous?.pin === plugin.pin) conflict()
              if (!enabled && !previous) conflict()
              pluginVersion = plugin.version
            } else pluginVersion = studio.extensions.change(data.studio, cmd)
            data.studio.grants = data.studio.grants.filter(g => g.id !== cmd.id)
            if (enabled) data.studio.grants.push({ id: cmd.id, pin: cmd.pin })
            withdraw(data, cmd.id, user.id)
            const action = cmd.type === 'grant' ? (enabled ? 'grant' : 'revoke') : cmd.type
            record(data, user.id, action, cmd.id, { pluginVersion, pluginPin: cmd.pin })
            break
          }
          case 'member': {
            const { version, type, ...item } = cmd
            if (item.id === user.id && (!item.active || item.role !== 'admin')) deny()
            const previous = data.members.find(row => row.id === item.id)
            if (!item.active || item.role === 'auditor' || (previous && (previous.role !== item.role || previous.department !== item.department)))
              replace(data.lastRestrictions ??= [], { id: item.id, version: data.version + 1 })
            replace(data.members, item)
            record(data, user.id, type, item.id)
            break
          }
          case 'app': {
            const { version, type, ...app } = cmd
            const previous = totals(data).find((a) => a.id === app.id)
            if (
              previous &&
              app.budget < previous.held + previous.spent &&
              app.budget !== previous.budget
            )
              throw new AppError('QUOTA_EXCEEDED')
            if (!app.enabled && previous?.enabled) {
              const item = data.studio.installed.find(i => i.id === app.id)
              if (item) item.lastDisabled = data.version + 1
            }
            replace(data.apps, app)
            record(data, user.id, type, app.id)
            break
          }
          case 'review': {
            const task = data.approvals.find((row) => row.id === cmd.id)
            if (!task || task.applicant === user.id) deny()
            if (task.status !== 'pending') conflict()
            const preliminary = !!task.execution && (task.signoffs?.length ?? 0) + 1 < (task.execution.levels ?? 1)
            if (task.execution && user.role !== 'admin' && (!preliminary || task.signoffs?.some(s => s.user === user.id))) deny()
            if (cmd.decision === 'approve') {
              requireApp(data, task.app)
              const applicant = { tenant, user: task.applicant }
              if (access(data, applicant).role === 'auditor') deny()
              if (task.flow) {
                requireSourceKey(data, task.sourceKey, task.applicant, task.app)
                const live = activeHttp(data, applicant, task.app)
                if (!live.row.plan.review || live.row.id !== task.flow.connector || live.release !== task.flow.revision)
                  conflict()
                if (task.execution) {
                  if (!cmd.confirmExecution) throw new AppError('INVALID_INPUT')
                  checkContinuation(data, task, who, preliminary)
                  if (!preliminary) approvedFlow = task.id
                } else if (cmd.confirmExecution) conflict()
                approvalScope = { principal: applicant, apps: [task.app,
                  ...(task.execution ? continuationTargets(task.execution).map(t => t.app) : [])] }
                if (preliminary) {
                  task.signoffs = [...(task.signoffs ?? []), { user: user.id, at: new Date().toISOString() }]
                  record(data, user.id, 'signoff', cmd.id)
                  break
                }
              }
            }
            task.reviewer = user.id
            task.status = cmd.decision === 'approve' ? 'approved' : 'rejected'
            record(data, user.id, cmd.decision, cmd.id)
            break
          }
          case 'report':
            data.report = checkedReport(cmd.report)
            record(data, user.id, 'report', 'enterprise')
        }
      },
      async () => {
        await guard?.()
        recheckRelease?.()
        if (approvalScope) await allowDestinations(approvalScope.principal, approvalScope.apps, AbortSignal.timeout(5000))
      },
    )
    if (!approvedFlow) return committed
    // Approval is already durable. An interruption leaves a visible, resumable
    // record instead of presenting an ambiguous failure of the approval itself.
    try { return await auto.run(who, approvedFlow, committed, guard, signal) }
    catch { return (await load()).data.version }
  }
  function requireApp(data: Data, app: string) {
    requireRunning(data)
    if (!data.apps.some((a) => a.enabled && a.id === app)) deny()
  }
  async function submit(who: Principal, submissionData: ConsoleSubmission) {
    const request = valid(submission, submissionData)
    return write(who, (data, user) => {
      if (user.role === 'auditor') deny()
      requireApp(data, request.app)
      if (data.approvals.some((item) => item.id === request.id)) conflict()
      data.approvals.unshift({ ...request, applicant: user.id, status: 'pending' })
      record(data, user.id, 'submit', request.id)
    })
  }
  async function decision(who: Principal, app: string, requestId: string) {
    const p = identity(who)
    const { data } = await load()
    if (access(data, p).role === 'auditor') deny()
    requireApp(data, app)
    const task = data.approvals.find(
      (item) => item.id === requestId && item.app === app && item.applicant === p.user,
    )
    if (!task) deny()
    const { sourceKey: _, execution, ...safe } = task
    return { ...safe, ...(execution && { execution: progress(execution) }) }
  }
  /** Bind an existing operation policy. Both checks are mandatory. */
  function grant(
    app: string,
    allow: (principal: Principal, op: GatewayEvent['operation']) => boolean | Promise<boolean>,
  ) {
    valid(id, app)
    return async (who: Principal, op: GatewayEvent['operation']) => {
      try {
        const p = identity(who)
        if ((await allow(p, op)) !== true) return false
        const { data } = await load()
        requireApp(data, app)
        return access(data, p).role !== 'auditor'
      } catch {
        return false
      }
    }
  }
  async function reserve(who: Principal, app: string, requestId: string, units: number) {
    const item = valid(charge, {
      id: requestId,
      app,
      actor: identity(who).user,
      reserved: units,
      billed: null,
    })
    return write(who, (data, user) => {
      requireApp(data, app)
      if (user.role === 'auditor') deny()
      if (data.charges.some((c) => c.id === item.id)) conflict()
      // A receipt may exceed the reservation. Keep the actual cost and enforce
      // both limits when admitting new reservations, even across applications.
      enforceBudget(data, units)
      const current = totals(data).find((a) => a.id === app)!
      if (units > current.budget - current.held - current.spent)
        throw new AppError('QUOTA_EXCEEDED')
      data.charges.push(item)
      record(data, user.id, 'reserve', app)
    })
  }
  // Server-only invoice reconciliation. No HTTP action accepts provider charges.
  async function settle(requestId: string, billed: number) {
    valid(id, requestId)
    valid(amount, billed)
    const { data, raw } = await load()
    const charge = data.charges.find((c) => c.id === requestId)
    if (!charge) throw new AppError('MISSING_RECEIPT')
    if (charge.billed === billed) return data.version
    if (charge.billed !== null) conflict()
    charge.billed = billed
    totals(data)
    data.version++
    record(data, 'system', 'settle', charge.app)
    if ((await store.compareAndSwap(key, raw, JSON.stringify(valid(state, data)))) !== true)
      conflict()
    return data.version
  }
  /** Server-only projection. Neither the target nor the source can attach permissions. */
  async function sharedTemplates(recipient: string) {
    if (!targets.includes(recipient)) return []
    const { data } = await load()
    if (data.policy.paused) return []
    return data.templates.filter(t => t.shared.includes(recipient))
      .map(({ packet }) => ({ from: tenant, packet }))
  }

  async function inspect(who: Principal, input: LibraryInspection, guard?: () => Promise<void>, signal?: AbortSignal) {
    const p = identity(who)
    const check = async () => {
      await guard?.()
      const { data } = await load()
      requireRunning(data)
      if (access(data, p).role !== 'admin') deny()
      return data
    }
    const result = await inspectLibrary(await check(), p, input, vectors, check, signal)
    if ((await check()).version !== result.version) conflict()
    return result
  }

  /** Preview accepts only a tenant administrator's own draft. No model, external calls or writes. */
  async function runStudio(who: Principal, input: StudioPreview, guard?: () => Promise<void>) {
    const request = valid(preview, input)
    const p = identity(who)
    const check = async () => {
      await guard?.()
      const { data } = await load()
      requireRunning(data)
      if (access(data, p).role !== 'admin' || !data.studio.installed.some(i => i.id === request.id)) deny()
      if (data.version !== request.version) conflict()
      const { studio } = runtime(data)
      studio.dependencies(request.steps, data.studio)
      studio.knowledgePin(request.steps, request.id)
      const provider = data.models.overrides?.find(row => row.app === request.id)?.provider ?? data.models.provider
      if (request.steps.some(usesModel) && (data.models.strategies?.some(row => row.app === request.id) ||
          data.modelCatalog?.routes.some(route => route.id === provider))) {
        const model = modelsFor(data).select(data.models, request.id)
        if (model.error) throw new AppError(model.error)
      }
      return data
    }
    const data = await check()
    return runtime(data).studio.bind(data.studio).run(request.steps, { ...request, requestId: 'preview' }, p,
      async () => { await check() }, AbortSignal.timeout(15000), true, undefined,
      { library: libraryIndex(tenant, data.library) })
  }

  /** Server-only entry. Revalidate the session, membership, publication and grants between nodes. */
  async function runPublished(
    who: Principal,
    input: StudioInvocation,
    authorize: (principal: Principal, app: string) => boolean | Promise<boolean>,
    signal: AbortSignal = AbortSignal.timeout(60000),
    sessionFingerprint?: string,
  ) {
    return executePublished(who, input, authorize, signal, undefined, sessionFingerprint)
  }

  /** Authenticate one server credential. Host entitlements remain mandatory at every step. */
  async function runWithApiKey(
    token: string,
    input: StudioInvocation,
    allow: (principal: Principal, app: string, signal: AbortSignal) => boolean | Promise<boolean>,
    signal: AbortSignal = AbortSignal.timeout(60000),
  ) {
    if (!keysEnabled || typeof allow !== 'function') deny()
    signal.throwIfAborted()
    const request = valid(invocation, input)
    const { data } = await load()
    const key = readKey(tenant, data.apiKeys, token, request.id)
    const p = identity({ tenant, user: key.user })
    function checkKey(next: Data) {
      if (readKey(tenant, next.apiKeys, token, request.id).user !== p.user ||
          access(next, p).role !== 'member') deny()
      requireApp(next, request.id)
    }
    checkKey(data)
    const authorize = async () => {
      if ((await allow(p, request.id, signal)) !== true) deny()
      checkKey((await load()).data)
      return true
    }
    const result = await executePublished(p, request, authorize, signal, { id: key.id, digest: key.digest!, check: checkKey })
    await authorize()
    signal.throwIfAborted()
    return result
  }

  function publishedRelease(data: Data, p: Principal, app: string) {
    requireApp(data, app)
    if (access(data, p).role === 'auditor') deny()
    const item = data.studio.installed.find(i => i.id === app)
    if (!item?.release || !current(data, item, item.release)) deny()
    const candidate = item.canary
    if (candidate && bucket(tenant, item.id, p.user) < candidate.percent) {
      if (!current(data, item, candidate)) deny()
      return candidate
    }
    return item.release
  }

  /** Capture the effective release, including the member's canary bucket, before enqueue. */
  async function queueScope(owner: Principal, member: Principal, app: string) {
    const { data } = await load()
    if (access(data, owner).role !== 'admin' || access(data, member).role !== 'member') deny()
    const release = publishedRelease(data, member, app)
    const item = data.studio.installed.find(i => i.id === app)!
    const center = modelsFor(data)
    const model = release.steps.some(usesModel) ? center.select(data.models, app) : undefined
    const route = model?.route?.info ?? model?.error
    if (model?.error) throw new AppError(model.error)
    const fingerprint = createHash('sha256').update(JSON.stringify([
      tenant, owner.user, member.user, app, release, item.lastDisabled, data.lastPause,
      data.lastRestrictions?.filter(row => row.id === owner.user || row.id === member.user),
      // Keep the existing fingerprint for flows without a Model Center route.
      ...(model && route !== undefined
        ? [[route, model.version, center.checkpointBinding(model, app), ...(model.reason ? [model.reason] : [])]] : []),
    ])).digest('hex')
    return { revision: release.revision, fingerprint }
  }

  async function executePublished(
    who: Principal,
    input: StudioInvocation,
    authorize: (principal: Principal, app: string) => boolean | Promise<boolean>,
    signal: AbortSignal,
    credential?: { id: string; digest: string; check: (data: Data) => void },
    sessionFingerprint?: string,
  ) {
    const request = valid(invocation, input)
    const p = identity(who)
    const checkSession = async () => {
      signal.throwIfAborted()
      if (typeof authorize !== 'function' || (await authorize(p, request.id)) !== true) deny()
      signal.throwIfAborted()
    }
    function release(data: Data) {
      credential?.check(data)
      return publishedRelease(data, p, request.id)
    }
    await checkSession()
    const { data } = await load()
    const active = release(data)
    if (credential) writeKeys.set(p, keyBinding(credential.id, credential.digest))
    if (request.expectedRevision !== undefined && request.expectedRevision !== active.revision) conflict()
    const { studio, plans } = runtime(data)
    const only = active.steps.length === 1 ? active.steps[0] : undefined
    const http = only?.kind === 'plugin' ? plans.get(only.plugin) : undefined
    if (http?.flowOwner) deny()
    const review = http?.plan.review
    if (!!review?.after !== !!request.confirmExecution) throw new AppError('INVALID_INPUT')
    if (review) {
      if (!request.confirmReview || !request.expectedRevision || request.checkpoint) throw new AppError('INVALID_INPUT')
      activeHttp(data, p, request.id)
    } else if (request.confirmReview) throw new AppError('INVALID_INPUT')
    const lane = http && data.connectorReleases?.find(r => r.id === http.id)
    const candidate = lane?.canary && !request.checkpoint && http?.plan.request.method === 'GET' &&
      lane.canary.app === request.id && lane.canary.release === active.revision &&
      bucket(tenant, lane.canary.group?.id ?? request.id, p.user) < lane.canary.percent && validCandidate(data, lane, lane.canary)
      ? lane.canary : undefined
    const observation = !candidate && lane?.observation && !request.checkpoint &&
      lane.observation.app === request.id && lane.observation.release === active.revision &&
      validCandidate(data, lane, lane.observation) ? lane.observation : undefined
    const sample = candidate ?? observation
    const protectedKnowledge = studio.knowledgeSource(active.steps, request.id, active.knowledgePin)?.knowledge
    const usesLibrary = active.steps.some(step => step.kind === 'subflow'
      ? step.steps.some(s => s.kind === 'retrieve' && s.source === 'library')
      : step.kind === 'retrieve' && step.source === 'library')
    if (request.lookupId && !active.steps.some(step => step.kind === 'knowledgeAnswer' && step.lookup))
      throw new AppError('INVALID_INPUT')
    const center = modelsFor(data)
    const model = center.select(data.models, request.id)
    const modelBinding = center.checkpointBinding(model, request.id)
    const meter = center.begin(model, active.revision, request.checkpoint)
    const reviewing = !!review || active.steps.some(step => step.kind === 'review')
    if (request.checkpoint !== 'status' && reviewing && data.approvals.some(a => a.id === request.requestId)) conflict()
    // Brief revocations must still interrupt slow calls even if access was restored by the next check.
    const ensureCurrent = (next: Data) => {
      if (candidate && http) {
        const entry = next.connectorReleases?.find(r => r.id === http.id)
        if (entry?.canary?.revision !== candidate.revision || !validCandidate(next, entry, candidate)) conflict()
      }
      if (usesLibrary && next.library.revision !== data.library.revision) deny()
      const nextCenter = modelsFor(next)
      const selected = nextCenter.select(next.models, request.id)
      if (selected.version !== model.version || selected.route?.info.id !== model.route?.info.id ||
          selected.error !== model.error || selected.reason !== model.reason ||
          nextCenter.checkpointBinding(selected, request.id) !== modelBinding) deny()
      const item = next.studio.installed.find(i => i.id === request.id)
      const restricted = next.lastRestrictions?.find(m => m.id === p.user)
      if (next.lastPause !== data.lastPause || (item?.lastDisabled ?? 0) > data.version ||
        (restricted?.version ?? 0) > data.version || release(next).revision !== active.revision) deny()
    }
    const check = async () => {
      await checkSession()
      ensureCurrent((await load()).data)
    }
    const checkpoint = await recovery(request, p, {
      caller: credential ? ['key', credential.id, credential.digest] : ['session', sessionFingerprint],
      active, member: access(data, p), lastPause: data.lastPause,
      restriction: data.lastRestrictions?.find(m => m.id === p.user)?.version,
      disabled: data.studio.installed.find(item => item.id === request.id)?.lastDisabled,
      library: usesLibrary ? [data.library.revision, vectors.info] : undefined,
      provider: model.route?.info ?? (model.error ? null : undefined), modelVersion: model.version,
      ...(model.reason && { routeReason: model.reason }),
      ...(modelBinding && { modelBinding }),
    }, meter?.records)
    if (checkpoint && request.checkpoint === 'status') {
      await check()
      return { output: '', trace: [], revision: active.revision, approvalId: null, checkpoint: checkpoint.progress() }
    }
    const log = beginRun(request.id, active.revision, request.requestId, meter?.records, active.steps)
    let reports: HttpStepReport[] | undefined
    control.observe(p, (nodeId, trace) => {
      if (http) reports = trace
      log.http(nodeId, trace)
    }, sample && http ? {
      // Full rollout already has the repaired plan. Keep the fallback off
      // while observing it so an incompatible response triggers recovery.
      id: http.id, revision: http.revision, plan: applyPaths(http.plan, candidate?.changes ?? [], true),
    } : undefined)
    try {
      const result = await studio.bind(data.studio).run(active.steps, request, p, check, signal, false, meter?.execute,
        { library: libraryIndex(tenant, data.library, vectors, check, signal), log, checkpoint,
          protectedKnowledge, meteredAgent: model.route ? meter?.execute : undefined })
      if (checkpoint && result.paused) {
        await check()
        const progress = checkpoint.progress('paused')
        await write(p, next => {
          ensureCurrent(next)
          log.pause(next.runs, progress)
        }, checkSession, { signal, checkpoint })
        // A concurrent resume must not overtake an uncommitted pause record.
        try { await checkpoint.pause() }
        catch { throw new CommitUncertain() }
        return { output: '', trace: [], revision: active.revision, approvalId: null, checkpoint: progress }
      }
      // Approval is part of the same CAS as the completed run. Checkpoints,
      // previews and connector probes cannot submit a batch for review.
      const batch = http?.plan.request.method === 'GET' ? httpBatch(http, reports, result.output) : undefined
      if (candidate && http && !completeTrace(reports, http.plan)) throw new AppError('INSUFFICIENT_EVIDENCE')
      const sendForReview = !!(review && batch?.count && !batch.skippedErrors)
      const submit = result.reviewing || sendForReview
      let execution: Continuation | undefined
      if (review?.after && sendForReview && batch && http) {
        execution = prepareContinuation(http.plan, batch.rows, p, app => flowHttp(data, p, http.id, app))
        await allowDestinations(p, destinationApps(review.after), signal)
      }
      await write(p, (next, user) => {
        ensureCurrent(next)
        log.commit(next.runs, undefined, checkpoint?.progress('complete'))
        hooks.enqueue(next, next.runs[0])
        meter?.commit(next.models)
        if (submit) {
          if (next.approvals.some(a => a.id === request.requestId)) conflict()
          if (execution && http) {
            availableReviewers(next, execution.levels ?? 1)
            verifyContinuation(execution, http.plan, app => flowHttp(next, p, http.id, app))
          }
          next.approvals.unshift({
            ...(execution && { execution }),
            id: request.requestId, app: request.id, applicant: p.user, amount: 0, status: 'pending',
            summary: review && batch ? review.label + ' · ' + batch.count + ' 条 · v' + active.revision :
              `应用 ${request.id} · 版本 ${active.revision} · 结果复核`,
            ...(review && credential && { sourceKey: writeKeys.get(p) }),
            ...(review && batch && http && { flow: { revision: active.revision, connector: http.id, count: batch.count,
              signature: historySignature(http.plan), ...(sample && { canary: sample.revision }),
              references: batch.references, filtered: batch.filtered, omitted: batch.omitted } }),
          })
          record(next, user.id, 'submit', request.requestId)
        }
        if (sample && http && !execution && completeTrace(reports, http.plan))
          observeCandidate(next, http.id, sample.revision, request.requestId, true)
        record(next, user.id, 'run', request.id, { revision: active.revision, ...(credential && { keyId: credential.id }) })
      }, result.recheckEvidence ?? checkSession, { signal, checkpoint })
      // Once the tenant commit succeeds never fall through to failure diagnostics.
      // A lost final acknowledgement leaves the commit claim locked for reconciliation.
      if (checkpoint) await checkpoint.complete().catch(() => {})
      // Intermediate values may contain raw personal data or privileged retrievals.
      return {
        output: result.output,
        trace: result.trace.map(({ id, kind, label }) => ({ id, kind, label })),
        revision: active.revision,
        approvalId: submit ? request.requestId : null,
        ...(batch && (review || batch.skippedErrors || batch.omitted) && { httpOutcome: {
          count: batch.count, skippedErrors: batch.skippedErrors, filtered: batch.filtered, omitted: batch.omitted,
        } }),
        ...(result.citations && { citations: result.citations }),
        ...(result.businessReceipt && { businessReceipt: result.businessReceipt }),
        ...(checkpoint && { checkpoint: checkpoint.progress('complete') }),
      }
    } catch (error) {
      // A lost CAS acknowledgement can mean the success receipt and notification
      // already exist. Never enqueue a contradictory failure in this case.
      if (error instanceof CommitUncertain) throw error
      // Record a sanitized failure independently. Never re-run a provider or mask the original error.
      try {
        const aborted = signal.aborted
        await commitSnapshot(after => {
          if (sample && http && reports?.length && (candidate || reports.some(t =>
            t.failure === 'response' || t.failure === 'transport' || (t.httpStatus ?? 0) >= 500)))
            observeCandidate(after, http.id, sample.revision, request.requestId, false)
          log.commit(after.runs, { error, aborted }, checkpoint?.progress())
          hooks.enqueue(after, after.runs[0])
        }, undefined, aborted ? undefined : { signal })
      } catch { /* Diagnostics may be unavailable during a storage outage. */ }
      throw error
    }
  }
  async function receiveWebhook(source: string, headers: StudioWebhookHeaders, body: string,
    allow: (p: Principal, app: string, signal: AbortSignal) => boolean | Promise<boolean>,
    signal: AbortSignal = AbortSignal.timeout(60000)) {
    signal.throwIfAborted()
    if (typeof body !== 'string' || Buffer.byteLength(body) > 65536) throw new AppError('INVALID_INPUT')
    const { app, user, requestId, event } = hooks.verify(source, headers, body)
    let input: string
    try { input = invocation.pick({ input: true }).parse(JSON.parse(body)).input }
    catch { throw new AppError('INVALID_INPUT') }
    const p = identity({ tenant, user })
    const authorize = async () => {
      const { data } = await load()
      requireApp(data, app)
      if (data.webhooks.disabled.includes(source) || access(data, p).role !== 'member') deny()
      return (await allow(p, app, signal)) === true
    }
    const claim = await hooks.claim(source, event, requestId)
    if (claim.state === 'completed') {
      if (!(await authorize())) deny()
      return claim.result
    }
    let result: Awaited<ReturnType<typeof runPublished>>
    try {
      result = await runPublished(p, { id: app, input, requestId }, authorize, signal)
    } catch (error) {
      // A failed attempt stays retryable; a duplicate while this claim is running conflicts.
      await hooks.fail(source, event).catch(() => {})
      throw error
    }
    const response = { requestId, revision: result.revision }
    await hooks.complete(source, event, response)
    if (!(await authorize())) deny()
    return response
  }
  const flushWebhooks = (signal?: AbortSignal) => hooks.flush(load, signal)
  function startWebhooks(onError?: (error: AppError) => void) {
    const controller = new AbortController()
    let active: Promise<void> | undefined
    const poll = () => {
      if (active || controller.signal.aborted) return
      active = flushWebhooks(controller.signal).then(() => {}).catch(() => {
        if (!controller.signal.aborted) onError?.(new AppError('RUNTIME_FAILED'))
      }).finally(() => { active = undefined })
    }
    const timer = setInterval(poll, 2000)
    timer.unref()
    poll()
    return async () => {
      clearInterval(timer)
      controller.abort()
      await active
    }
  }
  /** Store-backed notification test history for the admin's tenant, newest first. */
  async function capabilityNotificationHistory(who: Principal): Promise<NotificationSendView[]> {
    const p = identity(who)
    const { data } = await load()
    if (access(data, p).role !== 'admin') deny()
    let raw: string | null
    try { raw = await store.read(capabilityHistoryKey) } catch { throw new AppError('RUNTIME_FAILED') }
    if (raw === null) return []
    try {
      return notificationHistorySchema.parse(JSON.parse(raw))
        .map((entry) => ({ ...entry, results: entry.results.map((result) => ({ ...result })) }))
    } catch {
      throw new AppError('RUNTIME_FAILED')
    }
  }
  /**
   * Append one notification test result under `studio.capabilities.notifications.v1.<sha256([tenant])>`
   * with CAS and a hard limit of 20 newest-first. Corrupt history is never overwritten.
   */
  async function appendCapabilityNotification(who: Principal, entry: NotificationSendView): Promise<void> {
    const p = identity(who)
    const { data } = await load()
    if (access(data, p).role !== 'admin') deny()
    const normalized = valid(notificationSendSchema, entry)
    for (let attempt = 1; ; attempt++) {
      let raw: string | null
      try { raw = await store.read(capabilityHistoryKey) } catch { throw new AppError('RUNTIME_FAILED') }
      let rows: NotificationSendView[] = []
      if (raw !== null) {
        try {
          rows = notificationHistorySchema.parse(JSON.parse(raw))
        } catch {
          throw new AppError('RUNTIME_FAILED')
        }
      }
      const next = JSON.stringify([normalized, ...rows].slice(0, NOTIFICATION_HISTORY_LIMIT))
      let committed: boolean
      try { committed = await store.compareAndSwap(capabilityHistoryKey, raw, next) } catch {
        throw new AppError('RUNTIME_FAILED')
      }
      if (committed === true) return
      if (committed !== false) throw new AppError('RUNTIME_FAILED')
      if (attempt >= 4) throw new AppError('REVISION_CONFLICT')
      await wait(1 + Math.floor(Math.random() * (4 << attempt)))
    }
  }
  /**
   * Append one `capabilityNotify` audit event to the tenant console state.
   * Stores only bounded result codes/counts and the app scope; never URLs or secrets.
   */
  async function auditCapabilityNotification(who: Principal, entry: NotificationSendView): Promise<void> {
    const normalized = valid(notificationSendSchema, entry)
    const channels = [...new Set(normalized.results.map((result) => result.kind))]
    const target = normalized.app !== undefined && /^[a-zA-Z0-9_-]{1,64}$/.test(normalized.app)
      ? normalized.app
      : 'notifications'
    const code = normalized.results.find((result) => !result.ok)?.error
    await write(who, (data, user) => {
      if (user.role !== 'admin') deny()
      record(data, user.id, 'capabilityNotify', target, {
        requestId: normalized.id,
        capabilityNotify: {
          ok: normalized.ok,
          ...(normalized.app !== undefined && { app: normalized.app }),
          channels,
          failed: normalized.results.filter((result) => !result.ok).length,
          results: normalized.results,
          ...(code !== undefined && { code }),
        },
      })
    })
  }
  /**
   * Append one `capabilityPolicy` audit event for a successful policy save.
   * Details hold bounded counts, the policy revision and sorted tenant names only.
   */
  async function auditCapabilityPolicy(who: Principal, summary: CapabilityPolicyAuditView): Promise<void> {
    const normalized = valid(capabilityPolicyAuditSchema, summary)
    await write(who, (data, user) => {
      if (user.role !== 'admin') deny()
      record(data, user.id, 'capabilityPolicy', 'policy', { capabilityPolicy: normalized })
    })
  }
  return Object.freeze({ tenant, queueScope, startConnectorWatch: watch.start, pollConnectorWatch: watch.tick,
    startFlowRecovery: auto.start, recoverFlows: auto.tick,
    recoveryEnabled: !!options.studio?.recovery, startWebhooks, receiveWebhook, flushWebhooks, bootstrap, inspect, sharedTemplates, view, apply, submit, decision, grant, reserve, settle, runStudio, runPublished, manageApiKey, manageModel, manageConnector, generateConnector, inspectHttp, runWithApiKey, evaluate,
    capabilityNotificationHistory, appendCapabilityNotification, auditCapabilityNotification, auditCapabilityPolicy })
}
export type EnterpriseConsole = ReturnType<typeof createEnterpriseConsole>
