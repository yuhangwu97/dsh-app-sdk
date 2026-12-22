import { z } from 'zod'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import { connectorTrials, type trialCommand } from './connector-trial.js'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { invalid } from '@yuhangwu97/dsh-app-sdk/internal/connectors/base.js'
import { demoHttpOrigins, isDemoHttpHost, httpPlan, httpResponseEnvelopes, httpSteps, type HttpStepReport } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import { checkProfileSecret, checkIssuer, oauthRoutes, type OAuthRoute } from './connector-auth.js'
import { connectionFields, connectorServices, connectorSources, sourceId, type ConnectorSources } from './connector-sources.js'
import { httpOperations, type HttpBinding, type HttpService, type SubmitWrite } from './connector-http.js'
import { connectorStaging, stagingTarget, type StagingTarget } from './connector-staging.js'
import { mappingFields } from '@yuhangwu97/dsh-app-sdk/internal/connectors/mapped.js'
import { inspectConnectorApi } from '@yuhangwu97/dsh-app-sdk/internal/connectors/openapi.js'
import { connectorAccess, connectorPolicy } from './connector-policy.js'
import { connectorVaultState, createConnectorVault, serviceTokens } from './connector-vault.js'
import { allowConnectorList, connectorFields, createStudioConnectors, wizardRecipe, type StudioConnectorBinding } from './connectors.js'
import { studioRuntime, type StudioOptions } from './studio.js'

type State = { connectorVault?: z.infer<typeof connectorVaultState>
  members: { id: string; role: string; department: string; active: boolean }[] }
const core = {
  kind: z.literal('openapi'), id: connectorFields.id, name: connectorFields.name,
  apps: connectorFields.apps, baseURL: connectionFields.baseURL,
  access: connectorAccess, authHeader: connectionFields.authHeader,
}
const config = z.union([z.strictObject({ ...core, ...mappingFields }), z.strictObject({
  ...core, plan: httpPlan, flowOwner: connectorFields.id.optional(), profile: connectionFields.profile, sourceId: sourceId.optional(), services: connectorServices.optional(),
}).refine(row => {
  if (row.flowOwner && (row.flowOwner === row.id || row.plan.request.method === 'GET' ||
      row.apps.length !== 1 || row.apps[0] !== row.id)) return false
  if (row.profile && row.authHeader) return false
  const slots = new Set(httpSteps(row.plan).flatMap(step => step.service ? [step.service] : []))
  const services = row.services ?? []
  return slots.size === services.length && services.every(service => slots.has(service.id))
})])
// A preview may carry the same public HTTP plan as a draft but no token
// fields, credential values, write operations or release identifiers.
export const stagingPreview = stagingTarget.omit({ id: true, slot: true, revision: true })
  .extend({ config, reverify: z.literal(true).optional() })
  .refine(value => 'plan' in value.config && value.config.plan.request.method === 'GET')
const [demoOrigin] = demoHttpOrigins
const subject = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const command = { id: connectorFields.id, version: z.int().positive() }
// Only the two reversible, read-only adjustments supported by the automatic
// debugger. Never accept a replacement plan, destination or credential here.
const stepNumber = z.int().min(1).max(6)
const trial = z.strictObject({
  revision: z.string().regex(/^[0-9a-f]{24}$/),
  edits: z.array(z.union([
    z.strictObject({ step: stepNumber, responsePath: z.enum(httpResponseEnvelopes) }),
    z.strictObject({ step: stepNumber, retry: z.union([z.literal(1), z.literal(2)]) }),
  ])).max(3),
})
export const connectorCommand = z.union([
  z.strictObject({ version: command.version, type: z.literal('reviewWrite'), runId: z.string().min(1).max(200),
    decision: z.enum(['approve', 'reject', 'reconcile']) }),
  z.strictObject({ ...command, type: z.literal('draft'), config, token: z.string().max(8192).optional(),
    serviceTokens: serviceTokens.optional(),
    actions: z.array(z.strictObject({ config, token: z.string().max(8192).optional() })).min(1).max(6).optional() }),
  z.strictObject({ ...command, type: z.literal('probe'), user: subject, input: z.string().min(1).max(2000),
    debugStep: stepNumber.optional(), trial: trial.optional(),
    publishActions: z.array(z.strictObject({
      id: command.id, revision: z.string().regex(/^[0-9a-f]{24}$/),
    })).min(1).max(6).optional(),
    publishAndActivate: z.literal(true).optional(), createApp: subject.optional() })
    .refine(cmd => !cmd.debugStep || !(cmd.publishAndActivate || cmd.createApp))
    .refine(cmd => !cmd.trial || !!cmd.debugStep)
    .refine(cmd => !cmd.publishActions || cmd.publishAndActivate === true)
    .refine(cmd => !cmd.createApp || cmd.publishAndActivate === true),
  z.strictObject({ ...command, type: z.enum(['publish', 'rollback']), activate: z.boolean().optional() }),
  z.strictObject({ ...command, type: z.enum(['discard', 'disable']) }),
])
type Command = z.infer<typeof connectorCommand>
type Version = { config: Record<string, unknown>; token: string; serviceTokens?: Record<string, string>; revision: string }

export function connectorControl(tenant: string, options: {
  store: CheckpointStore; connectorAllow?: (who: Principal, app: string, signal: AbortSignal) => boolean | Promise<boolean>
  studio?: StudioOptions; connectors?: readonly StudioConnectorBinding[]; demoConnectors?: boolean
  connectorDemoKey?: string; connectorSources?: ConnectorSources; connectorStagingSources?: ConnectorSources; modelManagement?: { key: string; connectorOrigins?: readonly string[]; connectorIssuers?: readonly OAuthRoute[] }
}, submit: SubmitWrite) {
  const fixed = options.connectors ?? []
  const demo = options.demoConnectors === true
  const http = httpOperations(demo, submit)
  const key = demo ? options.connectorDemoKey : options.modelManagement?.key
  const hosts = new Set(demo ? demoHttpOrigins : options.modelManagement?.connectorOrigins ??
    fixed.flatMap(row => row.kind === 'openapi' ? [new URL(row.baseURL).origin] : []))
  if (hosts.size > 64 || [...hosts].some(url => typeof url !== 'string' || !url.startsWith('https://') ||
      !URL.canParse(url) || new URL(url).origin !== url || (!demo && isDemoHttpHost(new URL(url))))) invalid()
  function allowedService(url: unknown) {
    return typeof url === 'string' && URL.canParse(url) && hosts.has(new URL(url).origin) && (!demo || hosts.has(url))
  }
  if ((demo && options.connectorSources) || options.connectorSources?.grants.some(g => g?.trialWrite)) invalid()
  const parsedRoutes = oauthRoutes.safeParse(demo ? [] : options.modelManagement?.connectorIssuers ?? [])
  if (!parsedRoutes.success || parsedRoutes.data.some(r => !hosts.has(r.origin) || isDemoHttpHost(new URL(r.endpoint)))) invalid()
  const routes = parsedRoutes.data
  const sources = connectorSources(options.connectorSources, hosts)
  const staging = connectorStaging(tenant, demo, http, options.connectorStagingSources, options.connectorSources,
    [...hosts, ...routes.map(r => r.endpoint), ...fixed.flatMap(row => 'baseURL' in row ? [row.baseURL] : [])])
  const vault = key ? createConnectorVault(tenant, key) : undefined
  // A wizard binding stays static until the administrator actually publishes or disables it.
  // Never flatten per-user ACLs or dynamic host callbacks into a broader rule.
  const original = new Map<string, z.infer<typeof connectorVaultState>[number]>()
  if (vault && !demo) for (const row of fixed) {
    const recipe = wizardRecipe(row)
    if (!recipe || row.kind !== 'openapi' || !hosts.has(new URL(row.baseURL).origin)) continue
    const { token: _token, authorize: _authorize, revision: _revision, ...rest } = row
    const op = inspectConnectorApi(row.spec)[0]
    if (!op || 'reason' in op) continue
    const initial = { ...rest, spec: op.spec, access: { mode: 'records', users: [recipe.user], ids: recipe.ids } }
    try {
      const draft = vault.apply(undefined, { id: row.id, type: 'draft', config: initial, token: recipe.token }, 'system')
      original.set(row.id, vault.apply(draft, { id: row.id, type: 'publish' }, 'system')[0])
    } catch (error) {
      // A valid legacy binding beyond the online editor's stricter limits remains host-managed.
      if (!(error instanceof AppError && ['INVALID_INPUT', 'QUOTA_EXCEEDED'].includes(error.code))) throw error
    }
  }
  const available = () => {
    if (!vault) throw new AppError('NOT_CONFIGURED')
    return vault
  }
  function binding(snapshot: Version, data: State): StudioConnectorBinding | HttpBinding {
    const parsed = config.safeParse(snapshot.config)
    if (!parsed.success) invalid()
    const { access, ...row } = parsed.data
    if (!original.has(row.id) && fixed.some(item => item.id === row.id)) throw new AppError('REVISION_CONFLICT')
    if (!allowedService(row.baseURL)) throw new AppError('DENIED')
    const policy = connectorPolicy(tenant, access, data.members)
    if ('plan' in row) {
      if (access.mode === 'records' && row.plan.request.method === 'POST') invalid()
      function service(target: Omit<HttpService, 'token' | 'resolveSecret'>, token?: string): HttpService {
        if (!allowedService(target.baseURL)) throw new AppError('DENIED')
        if (!token) invalid()
        if (!target.sourceId) {
          if (!demo && target.profile) checkProfileSecret(target.profile, token)
          if (!target.profile && !target.authHeader && !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) invalid()
        }
        // Removed grants must stop operations, without blocking the admin from repairing the draft.
        return { ...target, token, ...(target.sourceId && { resolveSecret: async () => {
          const resolve = sources.select({ ...target, id: row.id })
          if (!resolve) throw new AppError('DENIED')
          return resolve()
        } }) }
      }
      const { services, ...primary } = row
      return { ...primary, ...service(primary, snapshot.token), policy, routes, revision: snapshot.revision,
        services: services?.map(s => service(s, snapshot.serviceTokens?.[s.id])) }
    }
    if (demo && (row.baseURL !== demoOrigin || !['getTicket', 'listTickets'].includes(row.operationId))) invalid()
    if (!row.authHeader && !/^[A-Za-z0-9._~+/-]+=*$/.test(snapshot.token)) invalid()
    allowConnectorList(policy.authorize, policy.authorizeList)
    return { ...row, revision: snapshot.revision, token: () => snapshot.token, authorize: policy.authorize }
  }
  function build(rows: readonly (StudioConnectorBinding | HttpBinding)[]) {
    if (rows.length > 48) throw new AppError('QUOTA_EXCEEDED')
    const bindings = rows.filter((row): row is StudioConnectorBinding => !('plan' in row))
    const connectors = createStudioConnectors({ tenant, bindings, demo })
    const plans = new Map<string, HttpBinding>()
    const writes = new Set<string>()
    for (const row of rows) {
      if (!('plan' in row)) continue
      const { entry, catalog } = http.plugin(row)
      plans.set(entry.id, row)
      if (row.plan.request.method !== 'GET' || row.plan.review) writes.add(entry.id)
      connectors.plugins.push(entry)
      connectors.catalog.unshift(catalog)
    }
    const queries = new Map<string, readonly string[] | 'demo'>()
    const receipts = new Map<string, readonly string[] | 'demo'>()
    for (const { kind, binding } of connectors.catalog) {
      if (!binding || !['order', 'expense', 'openapi', 'demo'].includes(kind)) continue
      const scope = kind === 'demo' ? 'demo' : [...binding.apps]
      queries.set(binding.plugin, scope)
      if (!binding.http && !binding.mapping?.array) receipts.set(binding.plugin, scope)
    }
    const studio = studioRuntime(tenant, {
      ...options.studio, plugins: [...(options.studio?.plugins ?? []), ...connectors.plugins],
    }, receipts, writes)
    return { studio, connectors, queries, plans, writes }
  }
  const base = build(fixed)
  // A run and its authorization checks use the same immutable version as their loaded tenant snapshot.
  const snapshots = new WeakMap<State, typeof base>()
  function runtime(data: State) {
    const controlled = new Set(data.connectorVault?.filter(item => item.live || item.previous).map(item => item.id))
    if (!controlled.size) return base
    const existing = snapshots.get(data)
    if (existing) return existing
    const rows = available().active(data.connectorVault)
    const current = build([...fixed.filter(row => !controlled.has(row.id)), ...rows.filter(row => {
      const services = connectorServices.safeParse(row.config.services ?? [])
      return allowedService(row.config.baseURL) && services.success && services.data.every(s => allowedService(s.baseURL))
    }).map(row => binding(row, data))])
    snapshots.set(data, current)
    return current
  }
  function validateConnections(row: HttpBinding) {
    for (const service of [row, ...(row.services ?? [])]) {
      checkIssuer(service.baseURL, service.profile, routes)
      sources.select({ ...service, id: row.id })
    }
  }
  function pending(data: State, id: string, debugStep?: number, preview?: z.infer<typeof trial>) {
    const row = binding(available().pending(data.connectorVault, id), data)
    if (debugStep !== undefined && (!('plan' in row) || row.plan.request.method !== 'GET' ||
        debugStep > httpSteps(row.plan).length)) invalid()
    if ('plan' in row) {
      if (preview) {
        if (row.revision !== preview.revision) throw new AppError('REVISION_CONFLICT')
        // binding() parsed a private copy of the saved draft. A probe never
        // writes its edits back to the vault or changes the published release.
        const steps = httpSteps(row.plan)
        if (debugStep !== steps.length) invalid()
        const paths = new Set<number>()
        for (const edit of preview.edits) {
          const step = steps[edit.step - 1]
          if (!step || step.method !== 'GET') invalid()
          if ('responsePath' in edit) {
            if (paths.has(edit.step) || step.responsePath === edit.responsePath) invalid()
            paths.add(edit.step)
            step.responsePath = edit.responsePath
          } else {
            if ((step.retry ?? 0) >= edit.retry) invalid()
            step.retry = edit.retry
          }
        }
        if (!httpPlan.safeParse(row.plan).success) invalid()
      }
      validateConnections(row)
      const trace: HttpStepReport[] = []
      return { plugin: http.plugin(row, true, trace, debugStep).entry, plan: row.plan, review: row.plan.review, app: row.apps[0], singleApp: row.apps.length === 1, dryRun: row.plan.request.method !== 'GET', trace }
    }
    const { plugins } = createStudioConnectors({ tenant, bindings: [row], demo })
    const plugin = plugins.find(item => item.id === 'connector-' + id)
    if (!plugin) invalid()
    return { plugin, app: row.apps[0], dryRun: false }
  }
  function change(data: State, command: Exclude<Command, { type: 'probe' | 'reviewWrite' }>, actor: string) {
    const { id, type } = command
    const previous = data.connectorVault?.find(item => item.id === id)
    const inherited = !previous?.live && !previous?.previous && original.get(id)
    if (command.type === 'draft') {
      // Never retain unrelated paths, credentials, examples, extensions or document metadata.
      let safe = command.config
      if (previous) {
        const existing = available().view([previous])[0]
        const owner = (existing.draft ?? existing.live ?? existing.previous)?.config.flowOwner
        if (owner !== ('flowOwner' in safe ? safe.flowOwner : undefined)) throw new AppError('REVISION_CONFLICT')
      }
      if (!('plan' in safe)) {
        const operations = inspectConnectorApi(safe.spec)
        const op = operations[0]
        if (operations.length !== 1 || !op || 'reason' in op || op.id !== safe.operationId) invalid()
        safe = { ...safe, spec: op.spec }
      }
      let token = demo ? 'studio-demo-placeholder' : command.token
      if ('plan' in safe && safe.sourceId) {
        if (command.token || !sources.select(safe)) invalid()
        // Only the source reference is stored. No value from DSH enters the checkpoint.
        token = 'dsh-managed-reference'
      }
      if (!token && inherited && !previous?.draft && !('plan' in safe && safe.profile)) {
        const prior = available().active([inherited])[0]
        if (prior.config.baseURL === safe.baseURL && prior.config.authHeader === safe.authHeader) token = prior.token
      }
      const secrets = { ...command.serviceTokens }
      if ('plan' in safe) for (const service of safe.services ?? []) {
        if (demo) secrets[service.id] = 'studio-demo-placeholder'
        if (service.sourceId) {
          if (command.serviceTokens?.[service.id] || !sources.select({ ...service, id })) invalid()
          secrets[service.id] = 'dsh-managed-reference'
        }
      }
      data.connectorVault = available().apply(data.connectorVault, { type, id, config: safe, token, serviceTokens: secrets }, actor)
      pending(data, id)
    } else {
      if (inherited && (type === 'publish' || type === 'disable')) {
        data.connectorVault = [...(data.connectorVault ?? []).filter(item => item.id !== id),
          { ...inherited, draft: previous?.draft }]
      }
      data.connectorVault = available().apply(data.connectorVault, { type, id }, actor)
      snapshots.delete(data)
      if (type === 'publish' || type === 'rollback') {
        const next = available().active(data.connectorVault).find(row => row.config.id === id)
        if (!next) invalid()
        const target = binding(next, data)
        if ('plan' in target) validateConnections(target)
        runtime(data)
      }
    }
  }
  const trials = connectorTrials({ tenant, demo, store: options.store, staging, vault: available, http, allow: options.connectorAllow })
  function stageWrite(data: State, cmd: z.infer<typeof trialCommand>, owner: string, signal: AbortSignal, check: () => Promise<void>) {
    const rows = available().view(data.connectorVault)
    return trials.run((id, slot, revision) => {
      const snapshot = rows.find(row => row.id === id)?.[slot]
      if (!snapshot || snapshot.revision !== revision) throw new AppError('REVISION_CONFLICT')
      const saved = config.safeParse(snapshot.config)
      if (!saved.success || !('plan' in saved.data) || saved.data.id !== id) invalid()
      const { apps, access, name, plan, flowOwner } = saved.data
      return { id, revision, apps, name, plan, flowOwner, policy: connectorPolicy(tenant, access, data.members) }
    }, cmd, owner, signal, check)
  }
  async function stage(data: State, target: StagingTarget, signal: AbortSignal, check: () => Promise<void>) {
    const parsed = stagingTarget.safeParse(target)
    if (!parsed.success) invalid()
    const { id, slot, revision } = parsed.data
    const snapshot = available().view(data.connectorVault?.filter(row => row.id === id))[0]?.[slot]
    if (!snapshot || snapshot.revision !== revision) throw new AppError('REVISION_CONFLICT')
    const saved = config.safeParse(snapshot.config)
    if (!saved.success || !('plan' in saved.data) || saved.data.id !== id) invalid()
    const { apps, access, name, plan } = saved.data
    const policy = connectorPolicy(tenant, access, data.members)
    return staging.stage({ apps, name, plan, policy }, parsed.data, signal, check)
  }
  async function stagePreview(data: State, input: unknown, signal: AbortSignal, check: () => Promise<void>) {
    const parsed = stagingPreview.safeParse(input)
    if (!parsed.success || !('plan' in parsed.data.config)) invalid()
    const { config: row, reverify, ...target } = parsed.data
    const { id, apps, access, name, plan } = row
    const policy = connectorPolicy(tenant, access, data.members)
    return staging.stage({ apps, name, plan, policy },
      { id, slot: 'draft', revision: 'preview', ...target }, signal, check, reverify)
  }
  function view(data: State) {
    if (!vault) return {}
    const rows = vault.view(data.connectorVault)
    for (const initial of original.values()) {
      const current = rows.find(row => row.id === initial.id)
      if (current?.live || current?.previous) continue
      const [item] = vault.view([initial])
      if (item.live) {
        item.live.time = 0
        item.live.revision = fixed.find(row => row.id === initial.id)!.revision
      }
      if (current) current.live = item.live
      else rows.push(item)
    }
    return { connectorVault: rows, connectorHosts: [...hosts], connectorSources: sources.view(), connectorStagingSources: staging.view(), connectorIssuers: structuredClone(routes) }
  }
  return { runtime, invalidate: (data: State) => snapshots.delete(data), view, change, pending, stage, stagePreview, stageWrite, viewTrials: trials.viewTrials, run: http.run, observe: http.observe }
}
