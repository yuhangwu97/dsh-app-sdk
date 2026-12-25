import { readFile } from 'node:fs/promises'
import { createServer, type RequestListener, type IncomingMessage } from 'node:http'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createStudioQueue, type StudioQueue } from './queue.js'
import { studioMetrics } from './operations.js'
import { ProbeStepError } from './connector-http.js'
import { readConnectorDocument } from './connector-document.js'
import { designConnector } from './connector-design.js'
import { createStudioScheduler, type StudioScheduler } from './schedules.js'
import { once } from 'node:events'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { identity, type Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { createEnterpriseConsole, type EnterpriseConsole } from './console.js'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/orchestration/checkpoint.js'
import { createPublishedAppHandler } from './published.js'
import { readRequestBody } from './request-body.js'
import {
  CAPABILITY_AUDIT_ACTIONS,
  CAPABILITY_AUDIT_DEFAULT_LIMIT,
  CAPABILITY_AUDIT_MAX_LIMIT,
  CAPABILITY_POLICY_BODY_LIMIT,
  capabilityAppScope,
  capabilityPolicySummary,
  createCapabilitiesService,
  mergeNotificationHistory,
  type CapabilitiesOptions,
} from './capabilities.js'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/adapters/memory.js'
import { createKnowledgeRegistry } from '@yuhangwu97/dsh-app-sdk/internal/governance/resources.js'
import type { Passage } from '@yuhangwu97/dsh-app-sdk/internal/contracts/knowledge.js'
import type { StudioProvider } from './cost.js'
import { createStudioBudget } from './metered-provider.js'
import type { StudioOptions } from './studio.js'
import { keyPrefix } from './keys.js'
import { demoExtensions } from './extensions.js'
import { verifyEnterprise } from '../enterprise/verify.js'

type ConsoleSlot = {
  console: EnterpriseConsole
  billing?: Pick<ReturnType<typeof createStudioBudget>, 'tenant' | 'summary'> &
    Partial<Pick<ReturnType<typeof createStudioBudget>, 'page'>>
  scheduler?: StudioScheduler
  queue?: StudioQueue
}

export interface ConsoleHttpOptions extends ConsoleSlot {
  /** Resolve an existing server-managed session, including expiration and offboarding. */
  authenticate: (token: string, signal: AbortSignal) => Promise<Principal | null> | Principal | null
  /** Canonical HTTPS origin of the dedicated console, with no path or trailing slash. */
  origin: string
  /** Optional dedicated service for employee app pages and API requests. */
  publishOrigin?: string
  /**
   * Optional capabilities panel, notification test and policy editor settings.
   * Notification history and `capabilityNotify`/`capabilityPolicy` audit events
   * use the console's own CheckpointStore; policy reads/writes use the core file
   * policy store under this root. This object selects files, channels and policy.
   */
  capabilities?: CapabilitiesOptions
}

export interface MultiTenantConsoleHttpOptions extends Omit<ConsoleHttpOptions, keyof ConsoleSlot> {
  /** Each console owns its tenant ID, storage boundary and permission checks. */
  tenants: readonly (ConsoleSlot & { name: string })[]
}

async function body(req: IncomingMessage, limit = 65536, signal?: AbortSignal) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new AppError('INVALID_INPUT')
  const raw = await readRequestBody(req, limit, signal)
  try {
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(raw))
  } catch {
    throw new AppError('INVALID_INPUT')
  }
}

const files = new Map([
  ['/', ['@web/index.html', 'text/html']],
  ['/workbench.js', ['@web/workbench.js', 'text/javascript']],
  ['/workbench.css', ['@web/workbench.css', 'text/css']],
  ['/NOTICE.txt', ['@web/NOTICE.txt', 'text/plain']],
  ['/legacy', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/releases.js', ['releases.js', 'text/javascript']],
  ['/releases.css', ['releases.css', 'text/css']],
  ['/tenancy.js', ['tenancy.js', 'text/javascript']],
  ['/tenancy.css', ['tenancy.css', 'text/css']],
  ['/designer.js', ['designer.js', 'text/javascript']],
  ['/designer.css', ['designer.css', 'text/css']],
  ['/directory.js', ['directory.js', 'text/javascript']],
  ['/directory.css', ['directory.css', 'text/css']],
  ['/costs.js', ['costs.js', 'text/javascript']],
  ['/costs.css', ['costs.css', 'text/css']],
  ['/model-evaluation.js', ['model-evaluation.js', 'text/javascript']],
  ['/model-evaluation.css', ['model-evaluation.css', 'text/css']],
  ['/prompts.js', ['prompts.js', 'text/javascript']],
  ['/prompts.css', ['prompts.css', 'text/css']],
  ['/regressions.js', ['regressions.js', 'text/javascript']],
  ['/regressions.css', ['regressions.css', 'text/css']],
  ['/smart-routing.js', ['smart-routing.js', 'text/javascript']],
  ['/smart-routing.css', ['smart-routing.css', 'text/css']],
  ['/model-catalog.js', ['model-catalog.js', 'text/javascript']],
  ['/model-health.js', ['model-health.js', 'text/javascript']],
  ['/model-estimate.js', ['model-estimate.js', 'text/javascript']],
  ['/model-estimate.css', ['model-estimate.css', 'text/css']],
  ['/exchange.js', ['exchange.js', 'text/javascript']],
  ['/exchange.css', ['exchange.css', 'text/css']],
  ['/webhooks.js', ['webhooks.js', 'text/javascript']],
  ['/webhooks.css', ['webhooks.css', 'text/css']],
  ['/schedules.js', ['schedules.js', 'text/javascript']],
  ['/schedules.css', ['schedules.css', 'text/css']],
  ['/queue.js', ['queue.js', 'text/javascript']],
  ['/queue.css', ['queue.css', 'text/css']],
  ['/operations.js', ['operations.js', 'text/javascript']],
  ['/operations.css', ['operations.css', 'text/css']],
  ['/connectors.js', ['connectors.js', 'text/javascript']],
  ['/connector-review.js', ['connector-review.js', 'text/javascript']],
  ['/http-designer.js', ['http-designer.js', 'text/javascript']],
  ['/http-auth.js', ['http-auth.js', 'text/javascript']],
  ['/http-sources.js', ['http-sources.js', 'text/javascript']],
  ['/http-intent.js', ['http-intent.js', 'text/javascript']],
  ['/http-after.js', ['http-after.js', 'text/javascript']],
  ['/http-repair.js', ['http-repair.js', 'text/javascript']],
  ['/http-debug.js', ['http-debug.js', 'text/javascript']],
  ['/http-dialogue.js', ['http-dialogue.js', 'text/javascript']],
  ['/http-services.js', ['http-services.js', 'text/javascript']],
  ['/http-canvas.js', ['http-canvas.js', 'text/javascript']],
  ['/http-recognize.js', ['http-recognize.js', 'text/javascript']],
  ['/crm-api.md', ['@core/examples/templates/config-examples/crm-api.md', 'text/plain']],
  ['/benefits-api.md', ['@core/examples/templates/config-examples/benefits-api.md', 'text/plain']],
  ['/tickets-api-brief.md', ['@core/examples/templates/config-examples/tickets-api-brief.md', 'text/plain']],
  ['/cross-system.md', ['@core/examples/templates/config-examples/cross-system.md', 'text/plain']],
  ['/http-irregular.js', ['http-irregular.js', 'text/javascript']],
  ['/http-planner.js', ['http-planner.js', 'text/javascript']],
  ['/http-document.js', ['http-document.js', 'text/javascript']],
  ['/ticket-writes.json', ['@core/examples/templates/config-examples/ticket-writes.json', 'application/json']],
  ['/task-writes.json', ['@core/examples/templates/config-examples/task-writes.json', 'application/json']],
  ['/http-discovery.js', ['http-discovery.js', 'text/javascript']],
  ['/http-trial.js', ['http-trial.js', 'text/javascript']],
  ['/http-group.js', ['http-group.js', 'text/javascript']],
  ['/http-staging.js', ['http-staging.js', 'text/javascript']],
  ['/http-maintenance.js', ['http-maintenance.js', 'text/javascript']],
  ['/http-action-choice.js', ['http-action-choice.js', 'text/javascript']],
  ['/http-bundle.js', ['http-bundle.js', 'text/javascript']],
  ['/http-assist.js', ['http-assist.js', 'text/javascript']],
  ['/http-assist.css', ['http-assist.css', 'text/css']],
  ['/tickets-api.md', ['@core/examples/templates/config-examples/tickets-api.md', 'text/plain']],
  ['/http-yaml.js', ['../dist/http-yaml.js', 'text/javascript']],
  ['/http-import.js', ['http-import.js', 'text/javascript']],
  ['/http-templates.js', ['http-templates.js', 'text/javascript']],
  ['/http-market.js', ['http-market.js', 'text/javascript']],
  ['/http-designer.css', ['http-designer.css', 'text/css']],
  ['/http-market.css', ['http-market.css', 'text/css']],
  ['/connectors.css', ['connectors.css', 'text/css']],
  ['/connector-designer.js', ['@core/examples/templates/configure/designer.js', 'text/javascript']],
  ['/connector-designer.css', ['@core/examples/templates/configure/designer.css', 'text/css']],
  ['/manual-api.js', ['@core/examples/templates/configure/manual-api.js', 'text/javascript']],
  ['/connector-preview.js', ['@core/examples/templates/configure/preview.js', 'text/javascript']],
  ['/keys.js', ['keys.js', 'text/javascript']],
  ['/keys.css', ['keys.css', 'text/css']],
  ['/sso.js', ['sso.js', 'text/javascript']],
  ['/library.js', ['library.js', 'text/javascript']],
  ['/library.css', ['library.css', 'text/css']],
  ['/runs.js', ['runs.js', 'text/javascript']],
  ['/runs.css', ['runs.css', 'text/css']],
  ['/market.js', ['market.js', 'text/javascript']],
  ['/market.css', ['market.css', 'text/css']],
])

// Console assets live in studio/console; the unified React Studio & Workbench UI
// lives in studio/enterprise-web. Shared config examples stay in the core package.
const consoleAssets = new URL('../../console/', import.meta.url)
const workbenchAssets = new URL('../../enterprise-web/', import.meta.url)
function corePackageRoot() {
  return dirname(createRequire(import.meta.url).resolve('@yuhangwu97/dsh-app-sdk/package.json'))
}
function assetUrl(entry: string) {
  if (entry.startsWith('@core/')) return pathToFileURL(join(corePackageRoot(), entry.slice('@core/'.length)))
  if (entry.startsWith('@web/')) return new URL(entry.slice('@web/'.length), workbenchAssets)
  return new URL(entry, consoleAssets)
}

function handler(
  { authenticate, origin, publishOrigin, capabilities: capabilitiesOptions }: Omit<ConsoleHttpOptions, 'console'>,
  consoles: ReadonlyMap<string, ConsoleSlot & { name?: string }>,
  demo = false,
): RequestListener {
  if (typeof authenticate !== 'function') throw new AppError('INVALID_INPUT')
  const capabilityService = createCapabilitiesService(capabilitiesOptions)
  let host: string
  try {
    const url = new URL(origin)
    if (
      url.origin !== origin ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
    )
      throw Error()
    if (publishOrigin !== undefined) {
      const apps = new URL(publishOrigin)
      if (apps.origin !== publishOrigin || apps.origin === origin ||
        (apps.protocol !== 'https:' && !(apps.protocol === 'http:' && apps.hostname === '127.0.0.1')))
        throw Error()
    }
    host = url.host
  } catch {
    throw new AppError('INVALID_INPUT')
  }
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" +
        (demo && publishOrigin ? '; frame-src ' + publishOrigin : ''),
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(value))
    }
    const evaluations = req.url === '/api/evaluations' && req.method === 'POST'
    try {
      if (
        req.headers.host !== host ||
        (req.headers.origin !== undefined && req.headers.origin !== origin) ||
        req.headers['sec-fetch-site'] === 'cross-site'
      )
        return reply(403, { code: 'DENIED' })
      const file = files.get(req.url ?? '')
      if (file && req.method === 'GET') {
        const bytes = await readFile(assetUrl(file[0]))
        res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8' })
        res.end(bytes)
        return
      }
      if (req.url === '/api/info' && req.method === 'GET') return reply(200, { demo })
      const queryIndex = (req.url ?? '').indexOf('?')
      const requestPath = queryIndex === -1 ? (req.url ?? '') : req.url!.slice(0, queryIndex)
      const capabilitiesGet = requestPath === '/api/capabilities' && req.method === 'GET'
      const notificationsGet = requestPath === '/api/capabilities/notifications' && req.method === 'GET'
      const notificationTest = requestPath === '/api/capabilities/notifications/test' && req.method === 'POST'
      const policyGet = requestPath === '/api/capabilities/policy' && req.method === 'GET'
      const policyPost = requestPath === '/api/capabilities/policy' && req.method === 'POST'
      const auditGet = requestPath === '/api/capabilities/audit' && req.method === 'GET'
      const write = req.url === '/api/action' && req.method === 'POST'
      const run = req.url === '/api/studio/run' && req.method === 'POST'
      const inspect = req.url === '/api/library/inspect' && req.method === 'POST'
      const offers = req.url === '/api/templates/offers' && req.method === 'POST'
      const keys = req.url === '/api/keys' && req.method === 'POST'
      const models = req.url === '/api/models' && req.method === 'POST'
      if ((models || evaluations || notificationTest || policyPost) && req.headers.origin !== origin) return reply(403, { code: 'DENIED' })
      const schedule = req.url === '/api/schedules' && req.method === 'POST'
      const fileImport = req.url === '/api/library/import' && req.method === 'POST'
      const queue = req.url === '/api/queue' && req.method === 'POST'
      const metrics = req.url === '/api/observability' && req.method === 'POST'
      const management = req.url === '/api/connectors' && req.method === 'POST'
      const document = req.url === '/api/connector-document' && req.method === 'POST'
      const design = management || document || (req.url === '/api/connector-design' && req.method === 'POST')
      const budget = req.url === '/api/budget' && req.method === 'POST'
      if (!design && !budget && !metrics && !queue && !fileImport && !schedule && !keys && !write && !run && !inspect && !offers && !models && !evaluations && !capabilitiesGet && !notificationsGet && !notificationTest && !policyGet && !policyPost && !auditGet && !(req.url === '/api/state' && req.method === 'GET'))
        return reply(404, { code: 'NOT_FOUND' })
      const authHeaders = req.headersDistinct.authorization
      const token = authHeaders?.length === 1
        ? authHeaders[0].match(/^Bearer ([a-zA-Z0-9._~+/-]{1,8192}=*)$/i)?.[1]
        : undefined
      if (!token || token.startsWith(keyPrefix)) return reply(401, { code: 'DENIED' })
      const deadline = AbortSignal.timeout(evaluations ? 125000 : write ? 190000 : schedule || inspect || fileImport || document ? 65000 : notificationTest ? 25000 : 15000)
      const controller = new AbortController()
      let signal = AbortSignal.any([deadline, controller.signal])
      res.on('close', () => controller.abort())
      const auth = async () => {
        signal.throwIfAborted()
        const p = await authenticate(token, signal)
        signal.throwIfAborted()
        return p ? identity(p) : null
      }
      const who = await auth()
      if (!who) return reply(401, { code: 'DENIED' })
      // Route solely by verified identity. The header only guards against a
      // stale editor submitting changes after the active tenant has changed.
      const binding = consoles.get(who.tenant)
      if (!binding) throw new AppError('DENIED')
      const { console: admin, name: tenantName } = binding
      if (design || write || run || budget || metrics || queue || fileImport || inspect || offers || keys || schedule || models || evaluations || notificationTest || policyPost) {
        const expected = req.headersDistinct['x-console-tenant']
        const required = design || budget || fileImport || metrics || queue || schedule || keys || models || evaluations || notificationTest || policyPost || (tenantName !== undefined && !(demo && !publishOrigin && who.tenant === 'demo'))
        if (expected ? expected.length !== 1 || expected[0] !== who.tenant : required)
          throw new AppError('DENIED')
      }
      const guard = async () => {
        const next = await auth()
        if (!next || next.tenant !== who.tenant || next.user !== who.user)
          throw new AppError('DENIED')
      }
      if (capabilitiesGet || notificationsGet || notificationTest || policyGet || policyPost || auditGet) {
        const snapshot = await admin.view(who)
        if (snapshot.role !== 'admin') throw new AppError('DENIED')
        if (policyGet) {
          if (queryIndex !== -1) throw new AppError('INVALID_INPUT')
          const result = await capabilityService.readPolicy()
          await guard()
          return reply(200, result)
        }
        if (auditGet) {
          const rawQuery = queryIndex === -1 ? '' : req.url!.slice(queryIndex + 1)
          const params = new URLSearchParams(rawQuery)
          for (const key of params.keys()) {
            if (key !== 'limit') throw new AppError('INVALID_INPUT')
          }
          if (params.getAll('limit').length > 1) throw new AppError('INVALID_INPUT')
          const rawLimit = params.get('limit')
          let limit = CAPABILITY_AUDIT_DEFAULT_LIMIT
          if (rawLimit !== null) {
            if (!/^[1-9][0-9]{0,2}$/.test(rawLimit)) throw new AppError('INVALID_INPUT')
            limit = Number(rawLimit)
            if (limit < 1 || limit > CAPABILITY_AUDIT_MAX_LIMIT) throw new AppError('INVALID_INPUT')
          }
          const events = snapshot.events
            .filter((row) => (CAPABILITY_AUDIT_ACTIONS as readonly string[]).includes(row.action))
            .slice()
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
            .slice(0, limit)
            .map((row) => ({
              actor: row.actor,
              action: row.action,
              target: row.target,
              at: row.at,
              ...(row.requestId !== undefined && { requestId: row.requestId }),
              ...(row.revision !== undefined && { revision: row.revision }),
              ...(row.capabilityNotify !== undefined && { capabilityNotify: row.capabilityNotify }),
              ...(row.capabilityPolicy !== undefined && { capabilityPolicy: row.capabilityPolicy }),
            }))
          await guard()
          return reply(200, { ok: true, events, limit })
        }
        if (policyPost) {
          if (queryIndex !== -1) throw new AppError('INVALID_INPUT')
          const input = await body(req, CAPABILITY_POLICY_BODY_LIMIT, signal)
          if (!input || typeof input !== 'object' || Array.isArray(input))
            throw new AppError('INVALID_INPUT')
          const keys = Object.keys(input)
          if (keys.length !== 2 || !keys.includes('expectedRevision') || !keys.includes('policy'))
            throw new AppError('INVALID_INPUT')
          const expectedRevision = (input as { expectedRevision?: unknown }).expectedRevision
          if (expectedRevision !== null &&
              (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)))
            throw new AppError('INVALID_INPUT')
          await guard()
          const result = await capabilityService.writePolicy(expectedRevision, (input as { policy?: unknown }).policy)
          if (result.revision !== null) {
            try {
              // Best-effort audit: the policy file is already durably written, so an
              // audit store failure must not fail the policy response.
              await admin.auditCapabilityPolicy(who, capabilityPolicySummary(result.revision, result.policy))
            } catch {
              // Audit is best-effort; the new policy revision is already durable.
            }
          }
          await guard()
          return reply(200, { ok: true, revision: result.revision, policy: result.policy })
        }
        if (capabilitiesGet) {
          let app: string | undefined
          const rawQuery = queryIndex === -1 ? '' : req.url!.slice(queryIndex + 1)
          const params = new URLSearchParams(rawQuery)
          for (const key of params.keys()) {
            if (key !== 'app') throw new AppError('INVALID_INPUT')
          }
          if (params.getAll('app').length > 1) throw new AppError('INVALID_INPUT')
          const rawApp = params.get('app')
          if (rawApp !== null) app = capabilityAppScope(rawApp)
          const result = await capabilityService.view(who, app)
          await guard()
          return reply(200, result)
        }
        if (notificationsGet) {
          if (queryIndex !== -1) throw new AppError('INVALID_INPUT')
          await guard()
          const view = capabilityService.notifications(who.tenant)
          try {
            // The console CheckpointStore is authoritative; in-memory results only
            // cover entries that could not be persisted yet.
            const stored = await admin.capabilityNotificationHistory(who)
            view.recent = mergeNotificationHistory(stored, view.recent, view.retention)
          } catch {
            // Store-backed history unavailable: keep this handler's in-memory fallback.
          }
          return reply(200, view)
        }
        if (queryIndex !== -1) throw new AppError('INVALID_INPUT')
        const input = await body(req, 4096, signal)
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            Object.keys(input).some((key) => key !== 'app'))
          throw new AppError('INVALID_INPUT')
        let app: string | undefined
        if ((input as { app?: unknown }).app !== undefined)
          app = capabilityAppScope((input as { app?: unknown }).app)
        await guard()
        const result = await capabilityService.sendTestNotification(who, app, signal)
        try {
          // Best-effort persistence: a store failure keeps the in-memory fallback
          // and must not turn a sent notification into an error response.
          await admin.appendCapabilityNotification(who, result)
        } catch {
          // History persistence is best-effort; the in-memory fallback is served.
        }
        try {
          // Audit failures must not fail the notification test response.
          await admin.auditCapabilityNotification(who, result)
        } catch {
          // Audit is best-effort here; the notification result is already final.
        }
        await guard()
        return reply(200, result)
      }
      if (budget || design) {
        const snapshot = await admin.view(who)
        if (snapshot.role !== 'admin' || (design && req.headers.origin !== origin)) throw new AppError('DENIED')
        if (document && snapshot.policy.paused) throw new AppError('DENIED')
        const input = await body(req, document ? 14 * 1024 * 1024 : design ? 2 * 1024 * 1024 : 65536, signal)
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('INVALID_INPUT')
        let result
        if (design) {
          if (document) {
            await guard()
            result = await readConnectorDocument(input, 'connectorDocumentOrigins' in snapshot ? snapshot.connectorDocumentOrigins : [], signal, who.tenant)
          } else if (management) {
            if (input.type === 'stage' || input.type === 'stagePreview' || input.type === 'stageWrite' || input.type === 'stageGroup')
              signal = AbortSignal.any([AbortSignal.timeout(55000), controller.signal])
            result = await admin.manageConnector(who, input, guard, signal)
          }
          else if (input.method === 'httpAssist') {
            signal = AbortSignal.any([AbortSignal.timeout(75_000), controller.signal])
            result = await admin.generateConnector(who, input, guard, signal)
          } else {
            if (input.method === 'httpSandbox' && snapshot.policy.paused) throw new AppError('DENIED')
            result = await designConnector(input.method, { ...input, tenant: who.tenant })
          }
        } else {
          if (!binding.billing) throw new AppError('DENIED')
          if (input.page !== undefined) {
            if (!binding.billing.page) throw new AppError('NOT_CONFIGURED')
            result = await binding.billing.page(input.page)
          } else result = await binding.billing.summary()
        }
        if ((await admin.view(who)).role !== 'admin') throw new AppError('DENIED')
        await guard()
        return reply(200, result)
      }
      if (queue) {
        if (!binding.queue) throw new AppError('DENIED')
        const result = await binding.queue.manage(who, await body(req, 65536, signal), guard, signal)
        await guard()
        return reply(200, result)
      }
      if (schedule) {
        if (!binding.scheduler) throw new AppError('DENIED')
        const result = await binding.scheduler.manage(who, await body(req, 65536, signal), guard, signal)
        await guard()
        return reply(200, result)
      }
      if (keys || models) {
        if (models && demo) throw new AppError('NOT_CONFIGURED')
        const input = await body(req, 65536, signal)
        await guard()
        if (models && input?.type === 'modelProbe')
          signal = AbortSignal.any([AbortSignal.timeout(130000), controller.signal])
        const result = models ? await admin.manageModel(who, input, guard, signal)
          : await admin.manageApiKey(who, input, guard)
        await guard()
        return reply(200, result)
      }
      if (evaluations) {
        if ((await admin.view(who)).role !== 'admin') throw new AppError('DENIED')
        const input = await body(req, 65536, signal)
        await guard()
        const result = await admin.evaluate(who, input, guard, signal)
        if ((await admin.view(who)).role !== 'admin') throw new AppError('DENIED')
        await guard()
        return reply(200, result)
      }
      if (offers) {
        const { version } = await body(req, 65536, signal)
        const verify = async () => {
          await guard()
          const snapshot = await admin.view(who)
          if (snapshot.role !== 'admin' || snapshot.policy.paused) throw new AppError('DENIED')
          if (snapshot.version !== version) throw new AppError('REVISION_CONFLICT')
        }
        await verify()
        const incoming = []
        for (const [id, source] of consoles) {
          if (id === who.tenant) continue
          incoming.push(...await source.console.sharedTemplates(who.tenant))
          if (incoming.length > 200) throw new AppError('QUOTA_EXCEEDED')
        }
        await verify()
        return reply(200, { incoming })
      }
      if (inspect || fileImport) {
        if (fileImport) {
          const snapshot = await admin.view(who)
          if (snapshot.role !== 'admin' || snapshot.policy.paused) throw new AppError('DENIED')
          await guard()
        }
        const input = await body(req, fileImport ? 3 * 1024 * 1024 : 65536, signal)
        if (fileImport !== (input?.type === 'extract')) throw new AppError('INVALID_INPUT')
        const result = await admin.inspect(who, input, guard, signal)
        await guard()
        return reply(200, result)
      }
      if (run) {
        const input = await body(req, 65536, signal)
        await guard()
        const result = await admin.runStudio(who, input, guard)
        await guard()
        return reply(200, result)
      }
      if (write) {
        const input = await body(req, 65536, signal)
        if (['smartRoute', 'promptSave', 'promptRestore', 'promptApply', 'suiteSave', 'suiteDelete'].includes(input?.type)) {
          if (req.headers.origin !== origin || !req.headersDistinct['x-console-tenant']) throw new AppError('DENIED')
          if ((await admin.view(who)).role !== 'admin') throw new AppError('DENIED')
          await guard()
        }
        await admin.apply(who, input, guard, signal)
      }
      const query = metrics ? await body(req, 65536, signal) : undefined
      const snapshot = await admin.view(who)
      const tasks = binding.queue && snapshot.role === 'admin'
        ? { queue: await binding.queue.view(who) } : {}
      const jobs = binding.scheduler && snapshot.role === 'admin'
        ? { schedules: await binding.scheduler.view(who, snapshot) } : {}
      await guard()
      if (metrics) return reply(200, studioMetrics(snapshot, query, { ...tasks, ...jobs }))
      reply(200, { ...snapshot, ...tasks, ...jobs, tenantName, publishOrigin,
        ...(snapshot.role === 'admin' && binding.billing && { hasBudget: true }) })
    } catch (error) {
      if (res.destroyed || res.headersSent) return
      if (evaluations && error instanceof DOMException && error.name === 'TimeoutError')
        return reply(504, { code: 'ABORTED' })
      const code = error instanceof AppError ? error.code : 'RUNTIME_FAILED'
      if (code === 'ABORTED') res.setHeader('Connection', 'close')
      const details = error instanceof ProbeStepError ? { code, step: error.step, trace: error.trace } : { code }
      switch (code) {
        case 'DENIED':
          return reply(403, details)
        case 'QUOTA_EXCEEDED':
        case 'REVISION_CONFLICT':
        case 'MISSING_RECEIPT':
        case 'PLUGIN_CAPABILITY_MISSING':
        case 'PLUGIN_CONFLICT':
          return reply(409, details)
        case 'INVALID_INPUT':
          return reply(400, details)
        case 'MODEL_LIMIT':
        case 'TENANT_BUSY':
          return reply(429, details)
        case 'INSTALL_FAILED':
        case 'TOOL_FAILED':
        case 'MODEL_UNAVAILABLE':
        case 'INVALID_OUTPUT':
          return reply(502, details)
        case 'NOT_CONFIGURED':
          return reply(503, details)
        case 'ABORTED':
          return reply(504, details)
        default:
          return reply(503, { code: 'RUNTIME_FAILED' })
      }
    }
  }
}

/** Serve on a dedicated origin. No built-in identities or default tenant are configured. */
export function createConsoleHandler(options: ConsoleHttpOptions): RequestListener {
  if (options.billing && options.billing.tenant !== options.console.tenant) throw new AppError('INVALID_INPUT')
  if (options.queue && options.queue.tenant !== options.console.tenant) throw new AppError('INVALID_INPUT')
  if (options.scheduler && options.scheduler.tenant !== options.console.tenant) throw new AppError('INVALID_INPUT')
  return handler(options, new Map([[options.console.tenant, { console: options.console, billing: options.billing, scheduler: options.scheduler, queue: options.queue }]]))
}

function multiTenantHandler(options: MultiTenantConsoleHttpOptions, demo: boolean) {
  if (!Array.isArray(options.tenants) || !options.tenants.length)
    throw new AppError('INVALID_INPUT')
  const consoles = new Map<string, ConsoleSlot & { name: string }>()
  for (const entry of options.tenants) {
    const tenant = entry?.console?.tenant
    if (
      typeof tenant !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(tenant) ||
      (entry.billing && entry.billing.tenant !== tenant) ||
      (entry.queue && entry.queue.tenant !== tenant) || consoles.has(tenant) || (entry.scheduler && entry.scheduler.tenant !== tenant) ||
      typeof entry.name !== 'string' ||
      !entry.name.trim() ||
      entry.name.length > 100 ||
      /\p{C}/u.test(entry.name)
    )
      throw new AppError('INVALID_INPUT')
    consoles.set(tenant, { console: entry.console, billing: entry.billing, scheduler: entry.scheduler, queue: entry.queue, name: entry.name.trim() })
  }
  return handler(options, consoles, demo)
}

/** POST requests must echo the session's tenant ID in X-Console-Tenant. */
export function createMultiTenantConsoleHandler(options: MultiTenantConsoleHttpOptions): RequestListener {
  return multiTenantHandler(options, false)
}

function demoProvider(compact: boolean): StudioProvider {
  return {
    id: compact ? 'compact' : 'echo', name: compact ? '本机简报' : '本机回显',
    model: compact ? 'compact-demo' : 'echo-demo', demo: true,
    knowledgeBinding: () => compact ? 'compact' : 'echo',
    rates: { inputPerMillion: compact ? 1 : 2, outputPerMillion: compact ? 3 : 6 },
    execute({ instruction, input, responseFormat, nodeId }) {
      const prefix = nodeId === 'model-evaluation' ? '[本机模拟 · 未调用外部模型] '
        : compact ? '[本机演示 · 截取前 80 字，未调用模型] ' : '[本机演示 · 提示词回显，未调用模型] '
      let text = prefix + (compact ? Array.from(input).slice(0, 80).join('') : instruction + '\n' + input)
      if (responseFormat === 'knowledge') {
        // The built-in demo quotes an authorized passage. It never calls a model or an external service.
        const [first] = JSON.parse(input.slice(input.lastIndexOf('\n') + 1)).passages
        text = JSON.stringify({ answer: '[本机演示 · 原文摘录，未调用模型] ' + first.text, citations: [first.number] })
      }
      const inputTokens = Array.from(instruction + input).length
      const outputTokens = Array.from(text).length
      return { text, usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cacheReadTokens: 0 } }
    },
  }
}

function demoStudio(tenant: string, previewDocuments: Passage[]): StudioOptions {
  const knowledge = markdownKnowledge()
  for (const doc of previewDocuments)
    knowledge.upsert({ tenant, id: doc.id, revision: doc.revision, markdown: doc.text })
  return {
    recovery: true, previewDocuments, knowledge, extensions: demoExtensions(),
    knowledgeRegistry: createKnowledgeRegistry({ tenant, sources: [{
      ref: 'staff-policy', name: '员工制度（本机演示）', revision: 1, apps: ['policy'], knowledge,
    }] }),
  }
}

async function listen(port: number) {
  const server = createServer()
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new AppError('RUNTIME_FAILED')
  }
  return { server, origin: 'http://127.0.0.1:' + address.port }
}

export async function startConsoleDemo(port = 0, studioOnly = false, appPort = 0) {
  if (!Number.isInteger(appPort) || appPort < 0 || appPort > 65535 || (appPort && appPort === port))
    throw new AppError('INVALID_INPUT')
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new AppError('INVALID_INPUT')
  const tenant = 'demo'
  const automation = () => studioOnly ? {
    vectors: { provider: 'local', mode: 'hybrid' } as const,
    demoConnectors: true, localWebhookReceiver: true,
    connectorDemoKey: randomBytes(32).toString('hex'),
    connectorAllow: (principal: Principal) => principal.user === 'yan',
    webhooks: { targets: [{ id: 'summary-notify', name: '会议纪要回执', app: 'summary',
      url: 'https://local.invalid/', secret: randomBytes(32).toString('hex') }] },
  } : {}
  const store = memoryCheckpointStore()
  const providers = [demoProvider(false), demoProvider(true)]
  const billing = studioOnly ? createStudioBudget({
    tenant, store, providers, budget: { period: '本机演示', ceiling: 100_000_000, reserve: 100_000 },
  }) : undefined
  const admin = createEnterpriseConsole({
    ...automation(),
    tenant,
    apiKeys: studioOnly,
    store,
    providers: billing?.providers ?? providers,
    templateRecipients: ['north'],
    studio: demoStudio(tenant, [
      { id: 'expenses', text: '差旅报销需在返程后 30 天内提交发票。', revision: 'v1' },
      { id: 'returns', text: '未拆封商品签收后 7 天内可申请退货，请提供订单号。', revision: 'v1' },
      { id: 'leave', text: '申请休假请提前 3 个工作日向主管提交申请。', revision: 'v1' },
    ]),
  })
  const who = (user: string) => ({ tenant, user })
  const yuan = 1_000_000
  await admin.bootstrap({
    members: [
      { id: 'admin', name: '林可', department: '信息中心', role: 'admin', active: true },
      { id: 'reviewer', name: '周宁', department: '财务部', role: 'reviewer', active: true },
      { id: 'auditor', name: '陈川', department: '审计部', role: 'auditor', active: true },
      { id: 'yan', name: '颜悦', department: '客户服务部', role: 'member', active: true },
      { id: 'li', name: '李航', department: '研发部', role: 'member', active: true },
      { id: 'lu', name: '陆云', department: '人力资源部', role: 'member', active: false },
    ],
    apps: [
      { id: 'support', name: '客户服务助手', enabled: true, budget: 3000 * yuan },
      { id: 'travel', name: '差旅报销助手', enabled: true, budget: 1800 * yuan },
      { id: 'knowledge', name: '制度知识库', enabled: true, budget: 2400 * yuan },
      { id: 'code', name: '研发工单助手', enabled: false, budget: 1200 * yuan },
    ],
  })
  for (const [app, cost] of [
    ['support', 1950],
    ['travel', 558],
    ['knowledge', 960],
  ] as const) {
    await admin.reserve(who('yan'), app, app, cost * yuan)
    await admin.settle(app, cost * yuan)
  }
  await admin.reserve(who('li'), 'knowledge', 'batch', 120 * yuan)
  await admin.submit(who('li'), {
    app: 'travel',
    id: 'BX-1024',
    amount: 350 * yuan,
    summary: '杭州出差住宿报销',
  })
  await admin.submit(who('yan'), {
    app: 'support',
    id: 'CS-1048',
    amount: 120 * yuan,
    summary: '订单退货运费补偿',
  })
  await admin.submit(who('li'), {
    app: 'knowledge',
    id: 'KB-021',
    amount: 0,
    summary: '更新差旅制度版本',
  })
  await admin.apply(who('reviewer'), {
    version: (await admin.view(who('reviewer'))).version,
    type: 'review',
    id: 'KB-021',
    decision: 'approve',
  })
  if (!studioOnly) {
    await admin.apply(who('admin'), {
      version: (await admin.view(who('admin'))).version,
      type: 'report',
      report: await verifyEnterprise(),
    })
  }
  const sessions = new Map(
    ['admin', 'reviewer', 'auditor'].map((user) => ['demo-' + user, who(user)]),
  )
  // Reuse IDs across isolated stores so a tenant change is visible even for
  // the same user and application identifiers.
  const north = createEnterpriseConsole({
    ...automation(),
    tenant: 'north',
    apiKeys: studioOnly,
    store: memoryCheckpointStore(),
    providers: [demoProvider(false), demoProvider(true)],
    templateRecipients: ['demo'],
    studio: demoStudio('north', [
      { id: 'expenses', text: '示例租户 B 差旅报销需在返程后 15 天内提交发票。', revision: 'v1' },
      { id: 'purchase', text: '备件采购需填写设备编号、零件规格和使用产线。', revision: 'v1' },
    ]),
  })
  await north.bootstrap({
    members: [
      { id: 'admin', name: '秦越', department: '数字化中心', role: 'admin', active: true },
      { id: 'reviewer', name: '马晓', department: '采购部', role: 'reviewer', active: true },
      { id: 'auditor', name: '何澄', department: '内控部', role: 'auditor', active: true },
      { id: 'yan', name: '严博', department: '生产部', role: 'member', active: true },
    ],
    apps: [
      { id: 'knowledge', name: '设备维保手册', enabled: true, budget: 800 * yuan },
      { id: 'purchase', name: '备件采购助手', enabled: true, budget: 1600 * yuan },
    ],
  })
  await north.submit({ tenant: 'north', user: 'yan' }, {
    app: 'purchase',
    id: 'PO-018',
    amount: 480 * yuan,
    summary: '更换一号产线传动皮带',
  })
  for (const user of ['admin', 'reviewer', 'auditor'])
    sessions.set('demo-north-' + user, { tenant: 'north', user })
  const { server, origin } = await listen(port)
  let apps: Awaited<ReturnType<typeof listen>> | undefined
  try {
    const authenticate = (token: string) => sessions.get(token) ?? null
    if (studioOnly) {
      apps = await listen(appPort)
      const appServer = apps.server
      server.once('close', () => appServer.close())
      const members = new Map([
        ['demo-member', who('yan')],
        ['demo-north-member', { tenant: 'north', user: 'yan' }],
      ])
      appServer.on('request', createPublishedAppHandler({
        origin: apps.origin, tenants: [admin, north], demo: true, embedOrigins: [origin],
        authenticate: token => members.get(token) ?? null,
        allow: principal => principal.user === 'yan',
      }))
    }
    const workers = (instance: EnterpriseConsole) => {
      if (!studioOnly) return
      const scheduler = createStudioScheduler({ console: instance, store: memoryCheckpointStore(),
        allow: principal => principal.user === 'yan' })
      const queue = createStudioQueue({ console: instance, store: memoryCheckpointStore(),
        config: { key: randomBytes(32).toString('hex') }, allow: principal => principal.user === 'yan' })
      const stopQueue = queue.start()
      const stop = scheduler.start()
      const closeHooks = instance.startWebhooks()
      const stopRecovery = instance.startFlowRecovery()
      const stopWatch = instance.startConnectorWatch()
      server.once('close', () => { void stopQueue(); void stop(); void closeHooks(); void stopRecovery(); void stopWatch() })
      return { scheduler, queue }
    }
    server.on('request', multiTenantHandler({
      tenants: [
        { console: admin, billing, ...workers(admin), name: '示例租户 A' },
        { console: north, ...workers(north), name: '示例租户 B' },
      ],
      origin, publishOrigin: apps?.origin, authenticate,
    }, true))
    return { server, origin, publishOrigin: apps?.origin }
  } catch (error) {
    server.close()
    throw error
  }
}
