import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import {
  markdownKnowledge,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createHttpHandler,
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  syncKnowledge,
} from '@yuhangwu97/dsh-app-sdk/knowledge'
import { businessCapabilities } from './business.mjs'

const env = process.env
const port = Number(env.PORT ?? 8787)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid PORT')
const explicitToken = env.DSH_SESSION_TOKEN?.trim() || ''
if (explicitToken && !/^[A-Za-z0-9._~+/-]{32,512}=*$/.test(explicitToken))
  throw Error('Set DSH_SESSION_TOKEN to a random bearer token. See README.md.')
// Zero-friction local demo: when DSH_SESSION_TOKEN is omitted (or DSH_LOCAL_DEMO=1),
// mint an ephemeral in-memory loopback token and auto-unlock same-origin browser tabs.
// Explicit DSH_SESSION_TOKEN without DSH_LOCAL_DEMO=1 remains fail-closed.
const demoAutoUnlock = !explicitToken || env.DSH_LOCAL_DEMO === '1'
const sessionToken = explicitToken || randomBytes(32).toString('base64url')
const digest = (token) => createHash('sha256').update(token).digest()
const expected = digest(sessionToken)
const principal = { tenant: 'local', user: 'operator' }
// Replace with a revocable session lookup for real callers. Both routes use this check.
function authenticate(token) {
  return token && timingSafeEqual(digest(token), expected) ? principal : null
}

const live = env.DSH_LIVE_MODEL === '1'
if (live && !env.DEEPSEEK_API_KEY?.trim()) throw Error('Set DEEPSEEK_API_KEY for live use')
const extensions = ['DSH_TRUST_CALC', 'DSH_ENABLE_TICKETS', 'DSH_TRUST_TODO', 'DSH_ENABLE_SKILLS']
if (!live && extensions.some(name => env[name] === '1'))
  throw Error('Optional tools and skills require explicit DSH_LIVE_MODEL=1')

function toOpenAiSchema(paramMap) {
  const properties = {}
  const required = []
  for (const [key, node] of Object.entries(paramMap || {})) {
    const { required: isRequired, ...rest } = node || {}
    properties[key] = rest
    if (isRequired) required.push(key)
  }
  return {
    type: 'object',
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  }
}

function createDeepSeekHostModel(apiKey, modelName = 'deepseek-chat') {
  return {
    protocol: 'host',
    name: modelName,
    async step({ input, tools, results, signal, maxTokens }) {
      const messages = [{ role: 'user', content: input }]
      for (let i = 0; i < results.length; i++) {
        const r = results[i]
        const callId = 'call_' + i
        messages.push({
          role: 'assistant',
          content: null,
          tool_calls: [{ id: callId, type: 'function', function: { name: r.tool, arguments: JSON.stringify(r.args ?? {}) } }],
        })
        messages.push({ role: 'tool', tool_call_id: callId, content: r.result })
      }
      const payload = {
        model: modelName,
        messages,
        max_tokens: maxTokens ?? 1024,
        ...(tools.length
          ? {
              tools: tools.map(t => ({
                type: 'function',
                function: {
                  name: t.name,
                  description: t.description,
                  parameters: toOpenAiSchema(t.parameters),
                },
              })),
            }
          : {}),
      }
      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw Error('DeepSeek API error ' + response.status + (detail ? ': ' + detail.slice(0, 160) : ''))
      }
      const data = await response.json()
      const choice = data?.choices?.[0]?.message
      const usage = data?.usage
        ? {
            inputTokens: data.usage.prompt_tokens ?? 0,
            outputTokens: data.usage.completion_tokens ?? 0,
            totalTokens: data.usage.total_tokens ?? (data.usage.prompt_tokens ?? 0) + (data.usage.completion_tokens ?? 0),
            cacheReadTokens: data.usage.prompt_cache_hit_tokens ?? null,
          }
        : null
      const call = choice?.tool_calls?.[0]?.function
      if (call?.name) {
        let args = {}
        try {
          args = JSON.parse(call.arguments || '{}')
        } catch {
          args = {}
        }
        return { tool: call.name, args, usage }
      }
      return { text: String(choice?.content ?? ''), usage }
    },
  }
}

// Local loopback approval inbox demonstrating the standard POST /v1/inbox contract
// with CAS expectedRevision, separation-of-duties checks, idempotency keys and receipts.
const inboxItems = new Map([
  ['PO-2026-041', {
    runId: 'PO-2026-041',
    tool: 'request_purchase',
    formType: 'purchase',
    owner: 'li',
    ownerName: '李航',
    summary: '东仓补货采购下单 · USB-C × 8 · 报价单 Q-001',
    amountLabel: '¥2,000.00',
    stage: 'buyer',
    routeLabel: 'buyer → finance',
    status: 'pending_approval',
    revision: 'rev-po-041-v1',
    idempotencyKey: 'sha256:local:request_purchase:Q-001',
    args: { item: 'USB-C 扩展坞', quantity: 8, costCenter: 'SALES', quoteId: 'Q-001', amountYuan: 2000, reason: '东仓季度安全库存补货' },
    createdAt: Date.now() - 18 * 60 * 1000,
    history: [],
    receiptRef: 'PO-001',
  }],
  ['TRF-2026-018', {
    runId: 'TRF-2026-018',
    tool: 'transfer_stock',
    formType: 'transfer',
    owner: 'yan',
    ownerName: '颜悦',
    summary: '跨仓调拨补货 · WEST → EAST · USB-C × 8',
    amountLabel: '8 件',
    stage: 'keeper',
    routeLabel: 'keeper',
    status: 'pending_approval',
    revision: 'rev-trf-018-v1',
    idempotencyKey: 'sha256:local:transfer_stock:WEST-EAST-v1',
    args: { sku: 'USB-C', quantity: 8, fromWarehouse: 'WEST', toWarehouse: 'EAST', reason: '优先跨仓平衡库存' },
    createdAt: Date.now() - 42 * 60 * 1000,
    history: [],
    receiptRef: 'TRANSFER-001',
  }],
  ['RET-2026-A41', {
    runId: 'RET-2026-A41',
    tool: 'request_refund',
    formType: 'refund',
    owner: 'yan',
    ownerName: '颜悦',
    summary: '订单 A41 售后退款 · ¥200.00',
    amountLabel: '¥200.00',
    stage: 'manager',
    routeLabel: 'manager',
    status: 'completed',
    revision: 'rev-ret-a41-v2',
    idempotencyKey: 'sha256:local:request_refund:A41:r7',
    args: { orderId: 'A41', amountYuan: 200, reason: '外包装破损退货' },
    reference: 'RET-A41',
    createdAt: Date.now() - 95 * 60 * 1000,
    history: [{ user: '周宁', action: 'approve', at: Date.now() - 88 * 60 * 1000, comment: '已核对签收记录与退货单' }],
  }],
])

let proposalSeq = 100
function formatYuan(amount) {
  return '¥' + Number(amount).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function summarizeApproval(formType, args) {
  if (formType === 'purchase') {
    const parts = [`采购申请 · ${args.item} × ${args.quantity}`]
    if (args.costCenter) parts.push(`成本中心 ${args.costCenter}`)
    if (args.quoteId) parts.push(`报价单 ${args.quoteId}`)
    return parts.join(' · ')
  }
  if (formType === 'refund') {
    return `订单 ${args.orderId} 退款申请 · ${formatYuan(args.amountYuan)}`
  }
  return `跨仓调拨 · ${args.fromWarehouse} → ${args.toWarehouse} · ${args.sku} × ${args.quantity}`
}

function createGuardrailTools() {
  const outputSchema = z.object({
    status: z.literal('pending_approval'),
    runId: z.string(),
    idempotencyKey: z.string(),
    route: z.string(),
    amountLabel: z.string(),
    summary: z.string(),
  })
  const allowLocal = who => who.tenant === principal.tenant && who.user === principal.user

  const requestPurchase = tool({
    name: 'request_purchase',
    description: 'Submit a write-guardrailed purchase approval form. Does NOT execute ERP purchase until human-approved.',
    input: z.object({
      item: z.string().min(1).max(120).describe('Item or SKU name to purchase'),
      quantity: z.number().int().min(1).max(10000).describe('Quantity to purchase'),
      amountYuan: z.number().positive().max(10000000).describe('Total estimated budget in CNY yuan'),
      costCenter: z.string().min(1).max(60).describe('Department or cost center'),
      quoteId: z.string().max(60).optional().describe('Supplier quote reference ID if provided'),
      reason: z.string().max(200).optional().describe('Business justification'),
    }),
    output: outputSchema,
    authorize: allowLocal,
    async execute(data) {
      proposalSeq += 1
      const runId = 'PO-2026-' + String(proposalSeq).padStart(3, '0')
      const route = data.amountYuan > 5000 ? 'buyer → finance' : 'buyer'
      const amountLabel = formatYuan(data.amountYuan)
      const args = {
        item: data.item,
        quantity: data.quantity,
        amountYuan: data.amountYuan,
        costCenter: data.costCenter,
        ...(data.quoteId ? { quoteId: data.quoteId } : {}),
        ...(data.reason ? { reason: data.reason } : {}),
      }
      const summary = summarizeApproval('purchase', args)
      const idempotencyKey = 'sha256:' + createHash('sha256').update(runId + ':' + JSON.stringify(args)).digest('hex').slice(0, 16)
      inboxItems.set(runId, {
        runId,
        tool: 'request_purchase',
        formType: 'purchase',
        owner: 'requester',
        ownerName: '对话发起人（待独立复核）',
        summary,
        amountLabel,
        stage: 'buyer',
        routeLabel: route,
        status: 'pending_approval',
        revision: 'rev-' + runId.toLowerCase() + '-v1',
        idempotencyKey,
        args,
        createdAt: Date.now(),
        history: [],
        receiptRef: 'PO-ERP-' + proposalSeq,
      })
      return { status: 'pending_approval', runId, idempotencyKey, route, amountLabel, summary }
    },
  })

  const requestRefund = tool({
    name: 'request_refund',
    description: 'Submit a write-guardrailed order refund approval form. Does NOT refund until human-approved.',
    input: z.object({
      orderId: z.string().min(1).max(60).describe('Order ID to refund'),
      amountYuan: z.number().positive().max(1000000).describe('Refund amount in CNY yuan'),
      reason: z.string().min(1).max(200).describe('Refund reason'),
    }),
    output: outputSchema,
    authorize: allowLocal,
    async execute(data) {
      proposalSeq += 1
      const runId = 'RET-2026-' + String(proposalSeq).padStart(3, '0')
      const route = data.amountYuan > 500 ? 'manager → finance' : 'manager'
      const amountLabel = formatYuan(data.amountYuan)
      const args = { orderId: data.orderId, amountYuan: data.amountYuan, reason: data.reason }
      const summary = summarizeApproval('refund', args)
      const idempotencyKey = 'sha256:' + createHash('sha256').update(runId + ':' + JSON.stringify(args)).digest('hex').slice(0, 16)
      inboxItems.set(runId, {
        runId,
        tool: 'request_refund',
        formType: 'refund',
        owner: 'requester',
        ownerName: '对话发起人（待独立复核）',
        summary,
        amountLabel,
        stage: 'manager',
        routeLabel: route,
        status: 'pending_approval',
        revision: 'rev-' + runId.toLowerCase() + '-v1',
        idempotencyKey,
        args,
        createdAt: Date.now(),
        history: [],
        receiptRef: 'RET-' + data.orderId,
      })
      return { status: 'pending_approval', runId, idempotencyKey, route, amountLabel, summary }
    },
  })

  const transferStock = tool({
    name: 'transfer_stock',
    description: 'Submit a write-guardrailed warehouse stock transfer approval form. Does NOT transfer until human-approved.',
    input: z.object({
      sku: z.string().min(1).max(80).describe('SKU code or product name'),
      quantity: z.number().int().min(1).max(10000).describe('Quantity to transfer'),
      fromWarehouse: z.string().min(1).max(40).describe('Source warehouse'),
      toWarehouse: z.string().min(1).max(40).describe('Destination warehouse'),
      reason: z.string().max(200).optional().describe('Transfer justification'),
    }),
    output: outputSchema,
    authorize: allowLocal,
    async execute(data) {
      proposalSeq += 1
      const runId = 'TRF-2026-' + String(proposalSeq).padStart(3, '0')
      const route = 'keeper'
      const amountLabel = `${data.quantity} 件`
      const args = {
        sku: data.sku,
        quantity: data.quantity,
        fromWarehouse: data.fromWarehouse,
        toWarehouse: data.toWarehouse,
        ...(data.reason ? { reason: data.reason } : {}),
      }
      const summary = summarizeApproval('transfer', args)
      const idempotencyKey = 'sha256:' + createHash('sha256').update(runId + ':' + JSON.stringify(args)).digest('hex').slice(0, 16)
      inboxItems.set(runId, {
        runId,
        tool: 'transfer_stock',
        formType: 'transfer',
        owner: 'requester',
        ownerName: '对话发起人（待独立复核）',
        summary,
        amountLabel,
        stage: 'keeper',
        routeLabel: route,
        status: 'pending_approval',
        revision: 'rev-' + runId.toLowerCase() + '-v1',
        idempotencyKey,
        args,
        createdAt: Date.now(),
        history: [],
        receiptRef: 'TRANSFER-' + proposalSeq,
      })
      return { status: 'pending_approval', runId, idempotencyKey, route, amountLabel, summary }
    },
  })

  return [requestPurchase, requestRefund, transferStock]
}

const knowledge = markdownKnowledge()
const markdown = await readFile(new URL('./handbook.md', import.meta.url), 'utf8')
await syncKnowledge(knowledge, {
  tenant: principal.tenant,
  source: 'workbench',
  changes: [{ op: 'upsert', id: 'handbook', readers: [principal.user], markdown }],
})
const modes = live ? ['search', 'ask', 'run'] : ['search']
const capabilities = await businessCapabilities(principal, env)
const guardrailTools = live ? createGuardrailTools() : []
const gateway = createTenantGateway({
  authenticate,
  tenants: [{
    tenant: principal.tenant,
    authorizeOperation: (_, op) => modes.includes(op),
    knowledge,
    agent: {
      model: live ? createDeepSeekHostModel(env.DEEPSEEK_API_KEY.trim(), env.DSH_APP_MODEL?.trim() || 'deepseek-chat') : undefined,
      instructions: live
        ? [
            '你是 DSH Workspace 企业智能体助手，默认用简洁、专业的纯中文文本回复（不要使用 Markdown 星号或代码块）。',
            '当用户提出采购申请、订单退款、跨仓调拨或需要提交审批的写操作意图时，务必直接调用对应的护栏工具（request_purchase / request_refund / transfer_stock）生成挂起的审批表单，不要仅用纯文本拒绝或推辞。',
            '严格按用户提供的数量、金额、部门、报价单号或仓库传参；未提供的可选字段可留空。',
            '工具返回 pending_approval 与 runId 后，请在回复中简明告知已触发写操作护栏并生成可交互审批表单（附上单号 runId 与审批路径），提醒用户直接在下方表单核对并点击通过或驳回。',
          ].join('\n')
        : undefined,
      maxModelCalls: 4,
      maxTokens: 1024,
      ...capabilities,
      tools: [...capabilities.tools, ...guardrailTools],
    },
  }],
})
const api = createHttpHandler(gateway, { healthChecks: {} })

// Read only the public UI at startup. Never use a client-provided path for disk access.
const web = new URL(import.meta.url.endsWith('/enterprise.mjs') ? '../../studio/enterprise-web/' : './web/', import.meta.url)
const assets = new Map()
for (const [file, mime] of [
  ['index.html', 'text/html'],
  ['workbench.js', 'text/javascript'],
  ['workbench.css', 'text/css'],
  ['NOTICE.txt', 'text/plain'],
]) {
  assets.set('/' + file, { mime, bytes: await readFile(new URL(file, web)) })
}
assets.set('/', assets.get('/index.html'))

// Only the local operator has access to this entire handbook. Never reuse the
// preview across users with different document grants.
function handbookPreview(source) {
  const chapters = []
  let remaining = 32 * 1024 - 2 // JSON array brackets
  for (const section of source.split(/^#[ \t]+/m, 25).slice(1)) {
    const newline = section.indexOf('\n')
    if (newline < 0) continue
    const title = section.slice(0, newline).split('·', 1)[0].trim()
    const text = section.slice(newline + 1).trim()
    if (!title || !text) continue
    const chapter = { title, text }
    remaining -= Buffer.byteLength(JSON.stringify(chapter)) + (chapters.length ? 1 : 0)
    if (remaining < 0) break
    chapters.push(chapter)
  }
  return chapters
}

const tools = guardrailTools.map(t => t.name)
if (capabilities.plugins.some(plugin => plugin.tools.includes('calc'))) tools.push('calc')
if (capabilities.tools.some(t => t.name === 'ticket_status')) tools.push('ticket_status')
if (capabilities.plugins.some(plugin => plugin.tools.includes('todo_write'))) tools.push('todo_write')
const skills = capabilities.skills.map(skill => skill.name)
const localSession = JSON.stringify({ modes, tools, ...(skills.length ? { skills } : {}), inbox: true, chapters: handbookPreview(markdown) })

function toInboxView(row) {
  const { receiptRef: _internal, ...publicRow } = row
  return { ...publicRow, selfOwned: row.owner === principal.user }
}

const EDITABLE_ARGS = {
  purchase: {
    item: 'string',
    quantity: 'int',
    amountYuan: 'number',
    costCenter: 'string',
    quoteId: 'string',
    reason: 'string',
  },
  refund: {
    orderId: 'string',
    amountYuan: 'number',
    reason: 'string',
  },
  transfer: {
    sku: 'string',
    quantity: 'int',
    fromWarehouse: 'string',
    toWarehouse: 'string',
    reason: 'string',
  },
}

function applyEditedArgs(row, patch) {
  const schema = EDITABLE_ARGS[row.formType]
  if (!schema || !patch || typeof patch !== 'object' || Array.isArray(patch)) return []
  const next = { ...(row.args || {}) }
  const edited = []
  for (const [key, kind] of Object.entries(schema)) {
    if (!Object.hasOwn(patch, key)) continue
    const raw = patch[key]
    if (kind === 'string') {
      const value = typeof raw === 'string' ? raw.trim().slice(0, 200) : ''
      if (value !== (next[key] ?? '')) {
        if (value) next[key] = value
        else if (key === 'quoteId' || key === 'reason') delete next[key]
        else continue
        edited.push(key)
      }
    } else if (kind === 'int') {
      const num = Number(raw)
      if (Number.isInteger(num) && num >= 1 && num <= 10000 && num !== next[key]) {
        next[key] = num
        edited.push(key)
      }
    } else if (kind === 'number') {
      const num = Number(raw)
      if (Number.isFinite(num) && num > 0 && num <= 10000000 && num !== next[key]) {
        next[key] = num
        edited.push(key)
      }
    }
  }
  if (!edited.length) return []
  row.args = next
  row.summary = summarizeApproval(row.formType, next)
  if (row.formType === 'purchase' && typeof next.amountYuan === 'number') {
    row.amountLabel = formatYuan(next.amountYuan)
    row.routeLabel = next.amountYuan > 5000 ? 'buyer → finance' : 'buyer'
  } else if (row.formType === 'refund' && typeof next.amountYuan === 'number') {
    row.amountLabel = formatYuan(next.amountYuan)
    row.routeLabel = next.amountYuan > 500 ? 'manager → finance' : 'manager'
  } else if (row.formType === 'transfer' && typeof next.quantity === 'number') {
    row.amountLabel = `${next.quantity} 件`
  }
  return edited
}

async function handleInbox(req, res) {
  const auth = req.headersDistinct.authorization
  const token = auth?.length === 1 ? /^Bearer +([a-zA-Z0-9._~+/-]+=*)$/i.exec(auth[0])?.[1] : null
  if (authenticate(token) !== principal) {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED' } }))
  }
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 16 * 1024) {
      res.writeHead(413, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: { code: 'BODY_TOO_LARGE' } }))
    }
  }
  let body
  try {
    body = JSON.parse(raw || '{}')
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: { code: 'INVALID_INPUT' } }))
  }
  const sendJson = (status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(payload))
  }
  if (body.op === 'list') {
    const sorted = [...inboxItems.values()].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    return sendJson(200, { items: sorted.map(toInboxView) })
  }
  const row = typeof body.runId === 'string' ? inboxItems.get(body.runId) : null
  if (!row) return sendJson(404, { error: { code: 'NOT_FOUND' } })
  if (body.op === 'get') return sendJson(200, toInboxView(row))
  if (body.op === 'review' && ['approve', 'reject', 'reconcile'].includes(body.decision)) {
    if (row.owner === principal.user) {
      return sendJson(403, { error: { code: 'DENIED', message: '申请人不能审批自己发起的写操作。' } })
    }
    if (body.expectedRevision && body.expectedRevision !== row.revision) {
      return sendJson(409, { error: { code: 'REVISION_CONFLICT', message: '记录版本已变化，请刷新后再操作。' } })
    }
    if (row.status !== 'pending_approval' && row.status !== 'running') {
      return sendJson(409, { error: { code: 'REVISION_CONFLICT', message: '该审批已结束，不能重复提交。' } })
    }
    const editedFields = body.decision === 'approve' ? applyEditedArgs(row, body.args) : []
    const baseComment = typeof body.comment === 'string' && body.comment.trim() ? body.comment.trim().slice(0, 200) : ''
    const editNote = editedFields.length ? `已修订字段：${editedFields.join('、')}` : ''
    const comment = [baseComment, editNote].filter(Boolean).join(' · ') || undefined
    row.history = [...row.history, { user: principal.user, action: body.decision, at: Date.now(), ...(comment ? { comment } : {}) }]
    row.revision = 'rev-' + createHash('sha256').update(row.revision + ':' + row.history.length).digest('hex').slice(0, 10)
    if (body.decision === 'reject') {
      row.status = 'rejected'
    } else {
      row.status = 'completed'
      row.reference = row.receiptRef || row.runId
    }
    return sendJson(200, toInboxView(row))
  }
  return sendJson(400, { error: { code: 'INVALID_INPUT' } })
}

const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
  const origin = new URL('http://127.0.0.1:' + req.socket.localPort)
  if (req.headers.host !== origin.host ||
      (req.headers.origin !== undefined && req.headers.origin !== origin.origin) ||
      req.headers['sec-fetch-site'] === 'cross-site') {
    res.writeHead(403, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: { code: 'DENIED' } }))
  }
  if (req.method === 'POST' && req.url === '/demo-session' && demoAutoUnlock) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ token: sessionToken, ...JSON.parse(localSession) }))
  }
  if (req.method === 'GET' && req.url === '/session') {
    const auth = req.headersDistinct.authorization
    const token = auth?.length === 1 ? /^Bearer +([a-zA-Z0-9._~+/-]+=*)$/i.exec(auth[0])?.[1] : null
    const ok = authenticate(token) === principal
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' })
    return res.end(ok ? localSession : JSON.stringify({ error: { code: 'UNAUTHORIZED' } }))
  }
  if (req.method === 'POST' && req.url === '/v1/inbox') {
    handleInbox(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'RUNTIME_FAILED' } }))
    })
    return
  }
  const asset = req.method === 'GET' && assets.get(req.url)
  if (!asset) return api(req, res)
  res.writeHead(200, { 'Content-Type': asset.mime + '; charset=utf-8' })
  res.end(asset.bytes)
})
server.listen(port, '127.0.0.1', () => {
  console.log('http://127.0.0.1:' + server.address().port + (live ? ' · live model enabled' : ' · local search'))
})
