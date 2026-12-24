// Procurement approval template: PostgreSQL checkpoints/receipts in production,
// explicit memory store for the offline demo, and Feishu approval notifications.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import {
  AppError,
  createApp,
  defineConnector,
  enterpriseIdentity,
  memoryCheckpointStore,
} from '@yuhangwu97/dsh-app-sdk/app'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { notificationEvents, notifyChannel } from '@yuhangwu97/dsh-app-sdk/capabilities'

export const DEFAULT_TENANT = 'demo'
export const BUYER_ONLY_LIMIT_CENTS = 50_000
export const DEMO_AT = '2026-01-01T00:00:00.000Z'
export const FEISHU_ENV_NAMES = Object.freeze({
  webhookUrl: 'FEISHU_WEBHOOK_URL',
  secret: 'FEISHU_WEBHOOK_SECRET',
})
export const ERP_ENV_NAMES = Object.freeze({
  baseUrl: 'PROCUREMENT_ERP_BASE_URL',
  token: 'PROCUREMENT_ERP_TOKEN',
})
export const DEMO_REQUEST = Object.freeze({
  sku: 'LAPTOP-14',
  quantity: 2,
  costCenter: 'IT',
  maxTotalCents: 120_000,
  quoteId: 'Q-001',
})
export const DEMO_SMALL_REQUEST = Object.freeze({
  sku: 'HEADSET-01',
  quantity: 2,
  costCenter: 'IT',
  maxTotalCents: 20_000,
  quoteId: 'Q-002',
})
export const DEMO_BUDGET = Object.freeze({ costCenter: 'IT', availableCents: 500_000, revision: 1 })
export const USAGE = [
  'Usage: node app.mjs [--memory|--demo] [approve|small|reject|pending]',
  '',
  '  --memory, --demo       Offline demo: memory checkpoints/receipts, deterministic Feishu dry-run.',
  '                         Alias: PROCUREMENT_FEISHU_DEMO=1.',
  '  approve (default)      CNY 1,200 purchase: buyer then finance approval, receipt PO-Q-001.',
  '  small                  CNY 200 purchase: buyer approval only, receipt PO-Q-002.',
  '  reject                 Buyer rejects the purchase request; no purchase order is written.',
  '  pending                Stop at the first pending approval; no write or receipt.',
  '  --reject/--small/--pending  Flags equivalent to the matching mode.',
  '  --help                 Show this help.',
  '',
  'Production (no --memory): DATABASE_URL is required; missing it fails closed.',
  '  DATABASE_URL=postgres://procurement_workflow:PASSWORD@127.0.0.1:5432/procurement npm start',
  '  Optional: PROCUREMENT_TENANT (default demo), PROCUREMENT_ERP_BASE_URL + PROCUREMENT_ERP_TOKEN,',
  '            FEISHU_WEBHOOK_URL + FEISHU_WEBHOOK_SECRET (production Feishu notifications).',
].join('\n')

const MODES = ['approve', 'small', 'reject', 'pending']

function invalidUsage() {
  return new AppError('INVALID_INPUT', 'Use approve, small, reject or pending (see --help)')
}

/** Parse CLI flags and positionals without touching storage, ERP or network. */
export function parseArguments(argv = process.argv.slice(2)) {
  const args = Array.isArray(argv) ? [...argv] : []
  const help = args.includes('--help') || args.includes('-h')
  const memory = args.includes('--memory') || args.includes('--demo')
  const flags = []
  let mode
  for (const arg of args) {
    if (['--help', '-h', '--memory', '--demo'].includes(arg)) continue
    if (['--reject', '--small', '--pending'].includes(arg)) {
      flags.push(arg.slice(2))
      continue
    }
    if (typeof arg === 'string' && arg.startsWith('-')) throw invalidUsage()
    if (!MODES.includes(arg)) throw invalidUsage()
    flags.push(arg)
  }
  if (new Set(flags).size > 1 || flags.length > 1) throw invalidUsage()
  mode = flags[0] ?? 'approve'
  return { help, memory, mode }
}

/** True when the caller explicitly opted into the offline demo (flag or env). */
export function demoMode({ argv = process.argv.slice(2), env = process.env } = {}) {
  return (
    argv.includes('--memory') ||
    argv.includes('--demo') ||
    env.PROCUREMENT_FEISHU_DEMO === '1' ||
    env.PROCUREMENT_FEISHU_DEMO === 'true'
  )
}

/** Tenant used for storage/identity. Input must be a bounded identifier. */
export function tenantFromEnv(env = process.env) {
  const value = typeof env.PROCUREMENT_TENANT === 'string' && env.PROCUREMENT_TENANT.trim()
    ? env.PROCUREMENT_TENANT.trim()
    : DEFAULT_TENANT
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(value))
    throw new AppError('INVALID_INPUT', 'Invalid PROCUREMENT_TENANT')
  return value
}

/** Store selection: production requires DATABASE_URL; only explicit demo flags/env use memory. */
export function storageMode({ argv = process.argv.slice(2), env = process.env } = {}) {
  if (demoMode({ argv, env })) return 'memory'
  if (typeof env.DATABASE_URL !== 'string' || !env.DATABASE_URL.trim())
    throw new AppError(
      'NOT_CONFIGURED',
      'DATABASE_URL is required for production storage; pass --memory or set PROCUREMENT_FEISHU_DEMO=1 for the offline demo',
    )
  return 'postgres'
}

async function createPostgresPool(env) {
  let pg
  try {
    pg = await import('pg')
  } catch {
    throw new AppError(
      'NOT_CONFIGURED',
      'PostgreSQL storage requires the pg package; run npm install --ignore-scripts or pass --memory for the offline demo',
    )
  }
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL.trim(),
    max: 5,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
    application_name: 'procurement-feishu',
  })
  pool.on?.('error', () => {})
  return pool
}

/**
 * Open the checkpoint/receipt store. Production uses postgresCheckpointStore
 * (dsh_app.checkpoints; provision with compose.yaml + db/init.sh). `--memory`
 * (or explicit demo env) uses memoryCheckpointStore and is never a silent fallback.
 */
export async function openStorage({
  argv = process.argv.slice(2),
  env = process.env,
  tenant = tenantFromEnv(env),
  memory = memoryCheckpointStore,
  createPool,
} = {}) {
  const mode = storageMode({ argv, env })
  if (mode === 'memory') {
    return {
      mode,
      tenant,
      persistent: false,
      store: memory(),
      close: async () => {},
    }
  }
  let pool
  try {
    pool = createPool
      ? await createPool({ connectionString: env.DATABASE_URL.trim(), tenant, env })
      : await createPostgresPool(env)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('NOT_CONFIGURED', 'PostgreSQL storage is not available; pass --memory for the offline demo')
  }
  return {
    mode,
    tenant,
    persistent: true,
    store: postgresCheckpointStore({ tenant, pool }),
    close: async () => {
      try {
        await pool.end?.()
      } catch {
        /* best-effort pool shutdown */
      }
    },
  }
}

/** Approval route: up to CNY 500 buyer only; above that buyer then finance. */
export function procurementRoutes() {
  return {
    requestPurchase: [
      { upToCents: BUYER_ONLY_LIMIT_CENTS, reviewers: ['buyer'] },
      { reviewers: ['buyer', 'finance'] },
    ],
  }
}

export function reviewersFor(request) {
  return request.maxTotalCents <= BUYER_ONLY_LIMIT_CENTS ? ['buyer'] : ['buyer', 'finance']
}

export function createProcurementIdentity(tenant = DEFAULT_TENANT) {
  const users = new Set(['employee', 'buyer', 'finance'])
  return enterpriseIdentity({
    directory(who) {
      if (who.tenant !== tenant || !users.has(who.user)) return null
      return {
        ...who,
        employeeId: 'E-' + who.user,
        roles: [who.user],
        active: true,
        costCenters: ['IT'],
        warehouses: ['HQ'],
      }
    },
    grants: {
      getBudget: ['employee'],
      requestPurchase: ['employee'],
    },
    reviewers: {
      requestPurchase: ['buyer', 'finance'],
    },
  })
}

export async function startDemoErp() {
  const token = randomUUID()
  const receipts = new Map()
  let writes = 0
  let receiptReads = 0
  let purchase = null
  const server = createServer(async (req, res) => {
    const reply = (status, body) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (req.headers.authorization !== 'Bearer ' + token) return reply(403, null)
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/finance/getBudget') {
      if (url.searchParams.get('costCenter') !== DEMO_BUDGET.costCenter) return reply(404, null)
      return reply(200, DEMO_BUDGET)
    }
    if (req.method === 'GET' && url.pathname.startsWith('/procurement/requestPurchase/receipts/')) {
      receiptReads++
      const key = url.pathname.slice('/procurement/requestPurchase/receipts/'.length)
      const row = receipts.get(key)
      // Standard businessHttp receipt envelope: { status: 'completed', output }.
      return row ? reply(200, { status: 'completed', output: row }) : reply(404, null)
    }
    if (req.method === 'POST' && url.pathname === '/procurement/requestPurchase') {
      const key = req.headers['idempotency-key']
      let raw = ''
      let input
      try {
        for await (const chunk of req) raw += chunk
        input = JSON.parse(raw)
      } catch {
        return reply(400, null)
      }
      if (typeof key !== 'string' || !key) return reply(400, null)
      writes++
      if (!receipts.has(key)) {
        if (
          input?.sku !== DEMO_REQUEST.sku && input?.sku !== DEMO_SMALL_REQUEST.sku ||
          !Number.isSafeInteger(input?.quantity) || input.quantity < 1 ||
          input.costCenter !== DEMO_BUDGET.costCenter ||
          !Number.isSafeInteger(input.maxTotalCents) || input.maxTotalCents < 1 ||
          input.maxTotalCents > DEMO_BUDGET.availableCents ||
          purchase !== null
        )
          return reply(409, null)
        purchase = { ...input }
        receipts.set(key, { reference: 'PO-' + input.quoteId })
      }
      return reply(201, receipts.get(key))
    }
    return reply(404, null)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    baseURL: 'http://127.0.0.1:' + server.address().port,
    token,
    close: () => new Promise((resolve) => server.close(resolve)),
    report: () => ({ writes, receiptReads, purchase }),
  }
}

/** Resolve FEISHU_WEBHOOK_URL (+ optional FEISHU_WEBHOOK_SECRET) for production sends. */
export function feishuNotificationConfig(env = process.env) {
  const webhookUrl = typeof env.FEISHU_WEBHOOK_URL === 'string' ? env.FEISHU_WEBHOOK_URL.trim() : ''
  if (!webhookUrl)
    throw new AppError(
      'NOT_CONFIGURED',
      'FEISHU_WEBHOOK_URL is required for production Feishu approval notifications; pass --memory for the offline demo',
    )
  const secret = typeof env.FEISHU_WEBHOOK_SECRET === 'string' ? env.FEISHU_WEBHOOK_SECRET.trim() : ''
  return { webhookUrl, ...(secret ? { secret } : {}) }
}

/** Deterministic Feishu interactive-card preview for the offline demo. */
export function feishuCardPayload(event) {
  const elements = [{ tag: 'div', text: { tag: 'lark_md', content: event.text } }]
  if (event.url !== undefined) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: 'Open' },
          type: 'primary',
          url: event.url,
        },
      ],
    })
  }
  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: [event.type, event.tenant, ...(event.app === undefined ? [] : [event.app]), event.id].join(' · '),
      },
    ],
  })
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: { title: { tag: 'plain_text', content: event.subject }, template: 'blue' },
      elements,
    },
  }
}

function safeEventId(value) {
  return String(value).replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 64)
}

/** Build a deterministic approval notification event (pending, completed or rejected). */
export function approvalNotification({
  phase = 'pending',
  request,
  stage,
  reviewers = reviewersFor(request),
  actor,
  decision,
  comment,
  reference,
  tenant = DEFAULT_TENANT,
  app = 'procurement-feishu',
  at = DEMO_AT,
}) {
  if (!request || typeof request !== 'object') throw new AppError('INVALID_INPUT', 'Invalid purchase request')
  const base = { tenant, app, at }
  const requestId = safeEventId(request.quoteId)
  const data = {
    requestId: request.quoteId,
    sku: request.sku,
    quantity: request.quantity,
    costCenter: request.costCenter,
    maxTotalCents: request.maxTotalCents,
    quoteId: request.quoteId,
  }
  if (phase === 'pending') {
    if (!reviewers.length) throw new AppError('INVALID_INPUT', 'Missing reviewers')
    return notificationEvents.approvalPending({
      ...base,
      id: `procurement-feishu:${requestId}:${safeEventId(stage)}:pending`,
      subject: `采购审批待办 · ${request.quoteId}`,
      text: `采购申请 ${request.quoteId}：${request.quantity} × ${request.sku}，成本中心 ${request.costCenter}，总额上限 ${request.maxTotalCents} 分，待 ${stage} 审批（${reviewers.join(' → ')}）。`,
      data: { ...data, stage, reviewers, status: 'pending_approval' },
    })
  }
  if (phase === 'completed') {
    if (typeof reference !== 'string' || !reference.trim()) throw new AppError('INVALID_INPUT', 'Missing receipt reference')
    return notificationEvents.runCompleted({
      ...base,
      id: `procurement-feishu:${requestId}:completed`,
      subject: `采购审批完成 · ${request.quoteId}`,
      text: `采购申请 ${request.quoteId} 已完成审批，采购单回执 ${reference}。`,
      data: { ...data, stages: reviewers, reference, status: 'completed' },
    })
  }
  if (phase === 'rejected') {
    return notificationEvents.system({
      ...base,
      id: `procurement-feishu:${requestId}:rejected`,
      subject: `采购审批驳回 · ${request.quoteId}`,
      text: `采购申请 ${request.quoteId} 被 ${actor ?? stage ?? 'reviewer'} 驳回${comment ? '：' + comment : '。'}`,
      data: {
        ...data,
        stage,
        reviewers,
        ...(actor !== undefined && { actor }),
        ...(decision !== undefined && { decision }),
        ...(comment !== undefined && { comment }),
        status: 'rejected',
      },
    })
  }
  throw new AppError('INVALID_INPUT', 'Invalid notification phase')
}

/**
 * Approval notifier. Dry-run prints a deterministic card preview and never uses
 * the network. Production reads FEISHU_WEBHOOK_URL(+_SECRET) and sends through
 * the SDK Feishu sender best-effort: missing config or send errors are reported
 * in the summary and never block approval/receipt processing.
 */
export function createApprovalNotifier({ env = process.env, dryRun = false, send } = {}) {
  return {
    async notify(event) {
      if (dryRun) {
        return { dryRun: true, delivered: false, payload: feishuCardPayload(event), event }
      }
      let config
      try {
        config = feishuNotificationConfig(env)
      } catch (error) {
        return {
          dryRun: false,
          delivered: false,
          skipped: true,
          code: error instanceof AppError ? error.code : 'NOT_CONFIGURED',
        }
      }
      try {
        const result = send
          ? await send(event, config)
          : await notifyChannel(
              {
                kind: 'feishu',
                webhookUrl: config.webhookUrl,
                ...(config.secret ? { secret: config.secret } : {}),
                format: 'card',
              },
              { retries: 1, timeoutMs: 5_000 },
            ).send(event)
        const ok = result === true || result?.ok === true
        return {
          dryRun: false,
          delivered: ok,
          ...(ok ? {} : { code: result?.error ?? result?.code ?? 'TOOL_FAILED' }),
          ...(result?.status !== undefined && { status: result.status }),
        }
      } catch (error) {
        return {
          dryRun: false,
          delivered: false,
          code: error instanceof AppError ? error.code : 'TOOL_FAILED',
        }
      }
    },
  }
}

export function resolveErp(env) {
  const baseURL = typeof env.PROCUREMENT_ERP_BASE_URL === 'string' ? env.PROCUREMENT_ERP_BASE_URL.trim() : ''
  if (!baseURL) return null
  const token = typeof env.PROCUREMENT_ERP_TOKEN === 'string' ? env.PROCUREMENT_ERP_TOKEN.trim() : ''
  if (!token)
    throw new AppError('NOT_CONFIGURED', 'PROCUREMENT_ERP_TOKEN is required when PROCUREMENT_ERP_BASE_URL is set')
  return { baseURL, token }
}

/** Run the procurement approval flow and return its deterministic summary. */
export async function runProcurement({
  argv = process.argv.slice(2),
  env = process.env,
  stdout = (text) => console.log(text),
} = {}) {
  const parsed = parseArguments(argv)
  if (parsed.help) {
    stdout(USAGE)
    return { help: true }
  }
  const demo = demoMode({ argv, env })
  const tenant = tenantFromEnv(env)
  const storage = await openStorage({ argv, env, tenant })
  let erp
  let app
  const audit = []
  const notifications = []
  try {
    const erpEnv = demo ? null : resolveErp(env)
    if (!erpEnv) {
      if (!demo)
        throw new AppError(
          'NOT_CONFIGURED',
          'PROCUREMENT_ERP_BASE_URL is required for production ERP; pass --memory or set PROCUREMENT_FEISHU_DEMO=1 for the offline demo',
        )
      erp = await startDemoErp()
    } else {
      erp = { baseURL: erpEnv.baseURL, token: erpEnv.token, close: async () => {} }
    }
    const identity = createProcurementIdentity(tenant)
    const connector = defineConnector({
      baseURL: erp.baseURL,
      timeoutMs: 5_000,
      token: (who) => (who.tenant === tenant && who.user === 'employee' ? erp.token : ''),
      authorize: identity.authorize,
      reviewer: identity.reviewer,
      idempotencyKey: ({ quoteId }) => quoteId,
      operations: {
        getBudget: { path: '/finance/getBudget' },
        requestPurchase: {
          path: '/procurement/requestPurchase',
          receiptPath: '/procurement/requestPurchase/receipts/{idempotencyKey}',
        },
      },
    })
    const request = { ...(parsed.mode === 'small' ? DEMO_SMALL_REQUEST : DEMO_REQUEST) }
    const reviewers = reviewersFor(request)
    const model = {
      protocol: 'host',
      name: 'procurement-scripted',
      step(stepRequest) {
        if (stepRequest.results.length === 0)
          return { tool: 'getBudget', args: { costCenter: request.costCenter } }
        if (stepRequest.results.length === 1)
          return { tool: 'requestPurchase', args: request }
        return { text: `采购申请 ${request.quoteId} 已完成流程，请查看审批与回执。` }
      },
    }
    app = await createApp({
      preset: 'office',
      name: 'procurement-feishu',
      tenant,
      storage: storage.store,
      authenticate: (session) =>
        session === 'employee-session'
          ? { tenant, user: 'employee' }
          : session === 'buyer-session'
            ? { tenant, user: 'buyer' }
            : session === 'finance-session'
              ? { tenant, user: 'finance' }
              : null,
      identity,
      business: connector,
      inbox: { receiptAttempts: 1, routes: procurementRoutes() },
      model,
    })
    const notifier = createApprovalNotifier({ env, dryRun: demo })
    const at = demo ? DEMO_AT : new Date().toISOString()
    const result = await app.run(
      'employee-session',
      `采购申请：${request.quantity} × ${request.sku}，报价单 ${request.quoteId}`,
    )
    if (result.status !== 'pending_approval')
      throw new AppError('RUNTIME_FAILED', 'Procurement flow did not request approval')
    const runId = result.runId
    let item = await app.inbox.get('employee-session', runId)
    const firstStage = item.stage ?? reviewers[0]
    notifications.push(
      await notifier.notify(
        approvalNotification({
          phase: 'pending',
          request,
          stage: firstStage,
          reviewers,
          tenant,
          at,
        }),
      ),
    )
    audit.push({ event: 'approval.pending', requestId: request.quoteId, stage: firstStage, reviewers })

    if (parsed.mode !== 'pending') {
      for (const stage of reviewers) {
        if (item.status !== 'pending_approval') break
        if (item.stage !== undefined && item.stage !== stage) continue
        const session = stage + '-session'
        if (parsed.mode === 'reject' && stage === 'buyer') {
          item = await app.inbox.review(session, runId, { decision: 'reject', comment: '预算不符合' })
          audit.push({ event: 'approval.rejected', requestId: request.quoteId, stage, reviewer: stage, decision: 'reject' })
          notifications.push(
            await notifier.notify(
              approvalNotification({
                phase: 'rejected',
                request,
                stage,
                reviewers,
                actor: stage,
                decision: 'reject',
                comment: '预算不符合',
                tenant,
                at,
              }),
            ),
          )
          break
        }
        item = await app.inbox.review(session, runId, { decision: 'approve', comment: stage + ' approved' })
        audit.push({ event: 'approval.approved', requestId: request.quoteId, stage, reviewer: stage, decision: 'approve' })
        if (item.status === 'pending_approval') {
          const nextStage = item.stage ?? reviewers[reviewers.indexOf(stage) + 1]
          notifications.push(
            await notifier.notify(
              approvalNotification({
                phase: 'pending',
                request,
                stage: nextStage,
                reviewers,
                tenant,
                at,
              }),
            ),
          )
          audit.push({ event: 'approval.pending', requestId: request.quoteId, stage: nextStage, reviewers })
        } else if (item.status === 'completed' && typeof item.reference === 'string') {
          notifications.push(
            await notifier.notify(
              approvalNotification({
                phase: 'completed',
                request,
                reviewers,
                reference: item.reference,
                tenant,
                at,
              }),
            ),
          )
          audit.push({ event: 'receipt.completed', requestId: request.quoteId, reference: item.reference })
        }
      }
    }
    const receipt =
      item.status === 'completed' && typeof item.reference === 'string'
        ? { reference: item.reference, status: 'completed' }
        : null
    const summary = {
      template: 'procurement-feishu',
      mode: parsed.mode,
      demo,
      storage: { mode: storage.mode, tenant, persistent: storage.persistent },
      policy: {
        tool: 'requestPurchase',
        buyerOnlyUpToCents: BUYER_ONLY_LIMIT_CENTS,
        stages: reviewers,
      },
      request: { ...request, currency: 'CNY' },
      status: item.status,
      receipt,
      audit,
      notifications,
    }
    stdout(JSON.stringify(summary, null, 2))
    return summary
  } finally {
    await app?.close?.()
    await erp?.close?.()
    await storage.close?.()
  }
}

if (import.meta.main) {
  try {
    await runProcurement()
  } catch (error) {
    console.error(error instanceof AppError ? error.message : 'procurement-feishu failed')
    process.exitCode = 1
  }
}
