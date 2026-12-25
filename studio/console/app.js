import { operations } from './operations.js'
import { queue } from './queue.js'
import { connectors, sameConnectorContext } from './connectors.js'
import { schedules } from './schedules.js'
import { webhooks } from './webhooks.js'
import { keys } from './keys.js'
import { mountSso, signOutSso, ssoToken } from './sso.js'
import { library } from './library.js'
import { exchange } from './exchange.js'
import { runs } from './runs.js'
import { costs } from './costs.js'
import { modelEvaluation } from './model-evaluation.js'
import { promptCenter } from './prompts.js'
import { regressions } from './regressions.js'
import { directory } from './directory.js'
import { market, plugins } from './market.js'
import { tenancy } from './tenancy.js'
import { releases } from './releases.js'
import { designer } from './designer.js'

let selectedApp
let selectedApprovalId
let requestedRun
let pendingRegressionTarget
// All API data is rendered as text. Tokens and tenant state live in this module only.
const el = (id) => document.getElementById(id)
const editor = el('editor')
let state, token, flashTimer
let renderedVersion
let capabilityView = 0
let pending = false
let session = 0
let demo = false
const roles = { admin: '管理员', reviewer: '审批员', auditor: '审计员', member: '成员' }
const actions = {
  webhookToggle: '调整 Webhook', webhookRetry: '补投通知', webhookTest: '发送测试事件',
  capabilityNotify: '发送通知测试', capabilityPolicy: '更新能力策略',
  keyCreate: '签发 API Key', keyRotate: '轮换 API Key', keyRevoke: '撤销 API Key',
  saveTemplate: '创建模板', importTemplate: '导入模板', installTemplate: '安装私有模板',
  shareTemplate: '调整分发', removeTemplate: '移除模板',
  saveDocument: '保存文档', removeDocument: '移除文档',
  pluginInstall: '安装插件', pluginUpgrade: '升级插件', pluginRemove: '卸载插件', pluginLock: '修改版本锁',
  provider: '切换模型', providerToggle: '调整模型路由状态', appProvider: '调整应用模型路由',
  connectorGroup: '设置整组发布', connectorStage: '测试环境联调', connectorWatch: '设置接口监测', connectorStop: '停止监测与灰度',
  connectorCanary: '连接器灰度发布', connectorRevert: '连接器异常回滚', connectorPromote: '连接器全量发布',
  connectorProbe: '核验连接器', connectorDraft: '保存连接器草稿', connectorPublish: '发布连接器',
  connectorRollback: '回滚连接器', connectorDisable: '停用连接器', connectorDiscard: '丢弃连接器草稿',
  connectorAssist: '发起 AI 编排', connectorAssistDone: 'AI 返回候选编排', connectorAssistFailed: 'AI 编排失败',
  smartRoute: '调整智能路由', evaluate: '发起模型评测', evaluateDone: '完成模型评测', score: '保存评测评分',
  promptSave: '保存 Prompt', promptRestore: '恢复 Prompt 版本', promptApply: '应用 Prompt',
  suiteSave: '保存评测集', suiteDelete: '删除评测集',
  vendorCreate: '新增模型供应商', vendorRename: '重命名模型供应商',
  vendorRotate: '轮换供应商凭据', vendorRemove: '移除模型供应商',
  modelCreate: '新增模型', modelUpdate: '更新模型', modelRemove: '移除模型',
  modelProbe: '探测模型', modelProbeSuccess: '模型探测成功', modelProbeFailure: '模型探测失败',
  rollout: '设置灰度', promote: '全量发布', cancelRollout: '撤回灰度', rollback: '回滚版本',
  quota: '调整企业配额', pause: '暂停企业业务', resume: '恢复企业业务',
  install: '安装应用', draft: '保存草稿', publish: '发布编排', unpublish: '下线编排',
  grant: '批准插件', revoke: '撤销插件', run: '运行应用',
  member: '更新成员',
  app: '更新应用',
  approve: '通过审批',
  signoff: '完成前置审批',
  continueFlow: '推进审批后业务',
  recoverFlow: '后台恢复审批后业务',
  reject: '驳回审批',
  report: '导入报告',
  submit: '提交审批',
  reserve: '预占预算',
  settle: '结算费用',
  bootstrap: '初始化',
}
const labels = {
  access: '组织权限与离职撤权',
  connector: '连接器字段与隔离',
  answer: '引用与报销结论',
  audit: '脱敏审计与审批回执',
  recovery: '流程重开与重复审批',
  budget: '预算与模型选择',
  governance: '制度过期与撤回',
  isolation: '双租户并发读取',
  directory: '员工登录与离职撤权',
  externalKnowledge: '外部知识库权限',
  liveModel: '真实模型业务评测',
  billing: '供应商账单核对',
  restore: '目标环境容灾恢复',
  sustainedLoad: '持续负载与容量',
}
const statuses = {
  enabled: '已启用',
  disabled: '已停用',
  pending: '待审批',
  approved: '已通过',
  rejected: '已驳回',
  passed: '通过',
  failed: '失败',
  waiting: '待验',
}
const paths = {
  queue: 'M3 4h18v4H3zM3 11h18v4H3zM3 18h18v3H3zM6 6h1m-1 7h1',
  operations: 'M3 3v18h18M8 16v-4m5 4V5m5 11V9',
  connectors: 'M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4',
  schedules: 'M12 6v6l4 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  webhooks: 'M10 8a4 4 0 1 1 6 0M7 13a4 4 0 1 0 4 5h6m-4-8 4 7m-1 3a4 4 0 1 0 2-7M7 17l5-9',
  keys: 'M14 13a6 6 0 1 0-3-3L3 18v3h4v-3h3v-2l4-3ZM16 7h.01',
  exchange: 'M3 7l9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5',
  runs: 'M2 12h5l3-9 4 18 3-9h5',
  library: 'M3 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-3H3zM21 4h-6a3 3 0 0 0-3 3v14a4 4 0 0 1 4-3h5z',
  directory: 'M9 3h6v6H9zM12 9v4H5v3m7-3h7v3M2 16h6v5H2zm14 0h6v5h-6z',
  costs: 'M3 3v18h18M8 16v-5m5 5V6m5 10V9',
  evaluations: 'M8 4H4v17h16V4h-4M8 2h8v5H8zM8 12h3m-3 4h3m2-1 2 2 3-4',
  prompts: 'M4 3h11l5 5v13H4zM15 3v6h5M8 12h8m-8 4h6',
  regressions: 'M9 3h6m-5 0v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M8 15h8',
  releases: 'M4 13v7h16v-7M12 16V3m-6 6 6-6 6 6',
  market: 'M3 10v11h18V10M2 10l2-7h16l2 7a3 3 0 0 1-5 2 4 4 0 0 1-5 0 4 4 0 0 1-5 0 3 3 0 0 1-5-2M9 21v-6h6v6',
  designer: 'M3 3h6v6H3zM15 15h6v6h-6zM9 6h6a3 3 0 0 1 3 3v6M15 18H9a3 3 0 0 1-3-3V9',
  plugins: 'M7 3v5m10-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4',
  tenants: 'M3 21V3h11v18M14 8h7v13H2M7 7h3m-3 5h3m-3 5h3m7-5h1m-1 5h1',
  overview: 'M3 3h7v8H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 15h7v6H3z',
  members:
    'M16 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M17 4a4 4 0 0 1 0 7m1 4a5 5 0 0 1 4 5',
  apps: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  approvals: 'M8 4H4v17h16V4h-4M8 2h8v5H8zm0 12 3 3 5-6',
  audit: 'M12 21H4V3h16v7M8 8h8M8 12h3m9 4a4 4 0 1 1-8 0 4 4 0 1 1 8 0m-1 3 3 3',
  capabilities: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  report: 'M12 2 3 6v5c0 6 6 10 9 11 3-1 9-5 9-11V6zM8 12l3 3 5-6',
  logout: 'M10 3H4v18h6m-1-9h12m-5-5 5 5-5 5',
  menu: 'M3 6h18M3 12h18M3 18h18',
  refresh: 'M20 3v6h-6M4 21v-6h6M20 9A8.5 8.5 0 0 0 4 8m0 7a8.5 8.5 0 0 0 16 1',
  next: 'm9 5 7 7-7 7',
  plus: 'M12 4v16M4 12h16',
  organization: 'M2 21h20M4 20V4h10v16m0-11h6v11M8 8h2m-2 4h2m-2 4h2',
  upload: 'M4 15v5h16v-5M12 3v12M6 9l6-6 6 6',
  money: 'M3 5h18v14H3zM4 9h16M7 15h4',
  close: 'M6 6l12 12M6 18 18 6',
  check: 'M4 12l5 5L20 6',
  alert: 'M12 7v6m0 4v.1M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
}
function svg(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
  return node
}
function icon(name) {
  const node = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'icon' })
  node.append(svg('path', { d: paths[name] }))
  return node
}
for (const span of document.querySelectorAll('.brand')) {
  const mark = svg('svg', { viewBox: '0 0 28 28', 'aria-hidden': 'true' })
  mark.append(
    svg('path', { d: 'M0 0H16L28 12V28H12L0 16H12L18 22H22V15L13 6H0Z', fill: '#7df3c5' }),
    svg('path', { d: 'M0 7H10L18 15H7L0 9Z', fill: '#dcff9e' }),
  )
  span.append(mark)
}
function node(tag, cls, ...children) {
  const result = document.createElement(tag)
  if (cls) result.className = cls
  result.append(...children.filter((child) => child !== undefined && child !== null))
  return result
}
const div = (cls, ...children) => node('div', cls, ...children)
const span = (cls, ...children) => node('span', cls, ...children)
const small = (text) => node('small', '', text)
function button(label, handler, cls = '', symbol) {
  const b = node('button', cls, symbol && icon(symbol), label)
  b.type = 'button'
  b.onclick = handler
  return b
}
const badge = (status) => span('badge ' + status, statuses[status])
function jump(text, page) {
  const result = node('a', 'link', text, icon('next'))
  result.href = '#' + page
  return result
}
function empty(text) {
  return div('empty', text)
}
function money(value) {
  const units = BigInt(value)
  if (units < 0n) return '−' + money(-units)
  const rest = String(units % 1000000n)
    .padStart(6, '0')
    .replace(/0+$/, '')
  return '¥' + (units / 1000000n).toLocaleString('en-US') + '.' + rest.padEnd(2, '0')
}
function toUnits(text) {
  if (!/^\d{1,10}(?:\.\d{1,6})?$/.test(text)) return null
  const [integer, fraction = ''] = text.split('.')
  const amount = Number(integer + fraction.padEnd(6, '0'))
  return Number.isSafeInteger(amount) ? amount : null
}
const format = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'medium',
  hour12: false,
})
const stamp = (value) => (Number.isNaN(Date.parse(value)) ? '—' : format.format(new Date(value)))
const nameOf = (id) => state.members.find((member) => member.id === id)?.name ?? id
const appName = (id) => state.apps.find((app) => app.id === id)?.name ?? id
const admin = () => state.role === 'admin'
const awaiting = () => state.approvals.filter((row) => row.status === 'pending')
const level = row => (row.signoffs?.length ?? 0) + 1
const earlyReview = row => level(row) < (row.execution?.levels ?? 1)
const alreadySigned = row => row.signoffs?.some(s => s.user === state.actor)
const canReview = row => row.status === 'pending' && row.applicant !== state.actor &&
  (admin() || state.role === 'reviewer' && (!row.execution || earlyReview(row) && !alreadySigned(row)))
const phases = {
  ready: ['待启动', 'pending'], running: ['写入待完成', 'pending'], waiting_receipt: ['待查原回执', 'pending'],
  compensating: ['补偿待完成', 'pending'], completed: ['写入完成', 'approved'], failed: ['写入失败', 'failed'],
  partially_compensated: ['部分补偿，待人工核对', 'failed'],
  compensated: ['写入失败，已补偿', 'waiting'], compensation_failed: ['补偿失败', 'failed'],
}
const phaseOf = row => row?.status === 'approved' && row.execution && phases[row.execution.phase]
const unfinished = row => phaseOf(row)?.[1] === 'pending'
const canContinue = row => unfinished(row) && admin() && row.reviewer === state.actor
function executionCount(exec) {
  const items = exec.items ? [exec, ...(exec.next ?? [])].flatMap(s => s.items) : []
  const done = exec.completed ?? items.filter(item => item.result?.status === 'completed').length
  const reversed = exec.compensated ?? items.filter(item => item.undo?.status === 'completed').length
  return '已写入 ' + done + '/' + (exec.total ?? items.length) + (reversed ? ' · 已补偿 ' + reversed : '')
}
function approvalState(row) {
  const phase = phaseOf(row)
  if (row.status === 'pending' && row.execution?.levels > 1)
    return div('title', span('badge pending', '第 ' + level(row) + '/' + row.execution.levels + ' 级待批'),
      small(earlyReview(row) ? '前置审批' : '需管理员终审'))
  if (!phase) return badge(row.status)
  const recovery = row.recovery
  return div('title', span('badge ' + phase[1], phase[0]), small('已批准 · ' + executionCount(row.execution)),
    unfinished(row) && row.execution.autoResume ? small(recovery?.manual ? '自动恢复已停止，需人工核对'
      : recovery?.running ? '正在按原单恢复' : recovery?.nextAt ? '自动恢复 · ' + stamp(new Date(recovery.nextAt).toISOString()) : '已授权自动恢复') : null)
}
const latest = () => [...state.events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
const adminPages = new Set(['prompts', 'evaluations', 'regressions', 'capabilities'])
const program = {
  overview: ['工作总览', overview],
  market: ['应用市场', studioPage(market, '选择模板安装到当前企业，再配置步骤与发布版本。')],
  exchange: ['私有市场', studioPage(exchange, '将已保存的编排制成独立模板，在企业内复用或分发给指定企业。')],
  designer: ['Agent 编排', studioPage(designer, '拖动节点调整布局，用连线设置分支和并行路径。试运行不调用模型。')],
  prompts: ['Prompt 管理中心', studioPage(promptCenter, '管理 Prompt 版本，并应用到指定应用的编排草稿。')],
  releases: ['发布中心', studioPage(releases, '管理灰度、全量发布和版本回滚，获取员工访问地址、API 和嵌入代码。')],
  operations: ['应用可观测中心', studioPage(operations, '按应用和时间范围核对成功率、耗时与模型用量，点击请求号查看执行路径。')],
  runs: ['运行调试', studioPage(runs, '查看员工应用的节点耗时与错误，按时间回放执行路径。')],
  library: ['企业知识库', studioPage(library, '管理知识文档与可见成员，预览分段并调试检索结果。')],
  connectors: ['连接器市场', studioPage(connectors, '按业务系统查找连接器，在企业服务端绑定凭据后按需授权给应用。')],
  plugins: ['插件管理中心', studioPage(plugins, '安装经过审核的插件，按版本和工具范围授权。')],
  queue: ['任务队列', studioPage(queue, '提交异步任务，跟踪重试与死信。结果未知的任务需要先核查业务回执。')],
  schedules: ['定时任务', studioPage(schedules, '按时间运行已发布的应用，检查执行成员、下次触发时间和运行结果。')],
  webhooks: ['Webhook 集成', studioPage(webhooks, '管理签名触发器与运行通知，核对投递结果并补投失败事件。')],
  tenants: ['企业与租户', studioPage(tenancy, '管理当前企业的资源上限和运行状态。切换企业时需要重新验证身份。')],
  directory: ['组织目录', studioPage(directory, '按部门查看人员分布，管理企业成员与访问权限。')],
  members: ['成员与权限', members],
  keys: ['API Key 管理', studioPage(keys, '为后端服务签发仅限指定企业、成员和已发布应用的密钥。')],
  costs: ['模型与成本', studioPage(costs, '管理企业默认模型和应用路由，预览变更影响，试算模型费用并核对实际用量。')],
  evaluations: ['模型评测中心', studioPage(modelEvaluation, '选择应用和模型路由运行人工盲评，为匿名回复评分。')],
  regressions: ['自动化模型评测', studioPage(regressions, '管理评测集，运行回归评测并查看批次结果。')],
  apps: ['应用与预算', applications],
  approvals: ['审批收件箱', approvals],
  audit: ['操作审计', audit],
  capabilities: ['Capabilities', capabilities],
  report: ['生产验收', report],
}
function route() {
  const key = location.hash.slice(1)
  if (key === 'operations' && !state?.runs) return 'overview'
  if (['schedules', 'webhooks', 'queue', 'connectors'].includes(key) && !state?.[key]) return 'overview'
  if (key === 'keys' && !state?.apiKeys) return 'overview'
  if (adminPages.has(key) && state?.role !== 'admin') return 'overview'
  return Object.hasOwn(program, key) ? key : 'overview'
}
function closeMenu() {
  el('sidebar').classList.remove('open')
  el('shade').hidden = true
  el('menu').setAttribute('aria-expanded', 'false')
}
function flash(text, problem = false) {
  clearTimeout(flashTimer)
  const notice = el('notice')
  notice.replaceChildren(icon(problem ? 'alert' : 'check'), text)
  notice.className = problem ? 'problem' : ''
  notice.hidden = false
  flashTimer = setTimeout(() => (notice.hidden = true), problem ? 8000 : 3500)
}
function busy(value) {
  pending = value
  el('refresh').disabled = value
  el('refresh').classList.toggle('spinning', value)
  el('token').disabled = value
  el('demo-org').disabled = value
  for (const b of document.querySelectorAll('#signin button,#editor button')) b.disabled = value
}
function logout(message = '') {
  session++
  selectedApp = undefined
  requestedRun = undefined
  pendingRegressionTarget = undefined
  queries.clear()
  token = state = undefined
  editor.close()
  closeMenu()
  el('notice').hidden = true
  el('shell').hidden = true
  for (const id of ['identity', 'role', 'initial', 'main', 'tenant', 'nav', 'editor'])
    el(id).replaceChildren()
  document.title = '企业管理控制台 · DSH App SDK'
  el('signin').hidden = false
  el('token').value = ''
  el('login-error').textContent = message
  busy(false)
  if (location.hash) history.replaceState(null, '', location.pathname)
}
async function request(credential, payload, path) {
  const headers = { Authorization: 'Bearer ' + credential }
  if (payload) {
    headers['Content-Type'] = 'application/json'
    headers['X-Console-Tenant'] = state.tenant
  }
  const response = await fetch(path ?? (payload ? '/api/action' : '/api/state'), {
    headers,
    method: payload ? 'POST' : 'GET',
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(payload?.method === 'httpAssist' ? 82000 : path === '/api/evaluations' || (path === '/api/models' && payload?.type === 'modelProbe') ? 135000 :
      ['pluginInstall', 'pluginUpgrade'].includes(payload?.type) || payload?.confirmExecution ? 200000 :
      path === '/api/connectors' ? 65000 :
      ['/api/connector-document', '/api/library/inspect', '/api/library/import', '/api/schedules'].includes(path) ? 70000 : 20000),
    cache: 'no-store',
    redirect: 'error',
    credentials: 'same-origin',
  })
  if (response.status === 401) throw Error('LOGIN')
  const result = await response.json()
  if (!response.ok) {
    const error = Error(result.code)
    if (path === '/api/connectors' && payload?.type === 'probe' && Number.isInteger(result.step))
      error.step = result.step
    if (error.step && Array.isArray(result.trace)) error.trace = result.trace
    throw error
  }
  return result
}
const writeHints = {
  __proto__: null,
  suiteSave: {
    INVALID_INPUT: '请检查评测集的 ID、名称及 1 至 5 条用例，并确认每条用例的评分规则。',
    QUOTA_EXCEEDED: '每个企业最多保存 20 个评测集。若未达到上限，请联系管理员核对企业配额。',
  },
  promptSave: {
    INVALID_INPUT: '请检查 Prompt 的 ID、名称、指令和版本备注。指令须有 1 至 600 字。',
    QUOTA_EXCEEDED: '每个企业最多保存 64 个 Prompt。若未达到上限，请联系管理员核对企业配额。',
  },
  promptRestore: {
    INVALID_INPUT: '请核对所选的 Prompt 历史版本。版本备注最多 160 字。',
    QUOTA_EXCEEDED: '企业配额已超出上限，暂时无法恢复 Prompt。请联系管理员核对配额。',
  },
  promptApply: {
    INVALID_INPUT: '请检查目标应用，并在编排草稿中重新选择要写入的 Agent 节点。',
    QUOTA_EXCEEDED: '企业配额已超出上限，暂时无法写入应用草稿。请联系管理员核对配额。',
  },
}
async function load(credential, payload) {
  if (pending || !credential) return
  const current = session
  const first = !state
  busy(true)
  el('login-error').textContent = ''
  const error = el('form-error')
  if (error) error.textContent = ''
  try {
    const result = await request(credential, payload)
    if (current !== session) return
    if (!first && (result.tenant !== state.tenant || result.actor !== state.actor))
      return logout('会话身份已变化，请重新登录。')
    if (['install', 'installTemplate'].includes(payload?.type)) selectedApp = payload.id
    token = credential
    if (first || result.version >= state.version) state = result
    el('token').value = ''
    editor.close()
    editor.replaceChildren()
    if (payload) queries.delete(route())
    render()
    if (payload?.confirmExecution) {
      const row = state.approvals.find(item => item.id === payload.id)
      const phase = phaseOf(row)
      if (row?.status === 'pending') flash('已完成第 ' + (level(row) - 1) + ' 级审批，等待下一位审批人，尚未写入。')
      else if (phase) flash('审批已通过 · ' + phase[0] + ' · ' + executionCount(row.execution), phase[1] !== 'approved')
      else flash('请刷新审批收件箱，按原单核对执行进度。', true)
      return
    }
    if (!first) flash(['install', 'installTemplate'].includes(payload?.type) ? '已安装应用，可进入 Agent 编排'
      : payload?.type === 'flow' ? (payload.publish ? '已发布新的流程版本' : '草稿已保存')
      : payload?.type === 'suiteSave' ? `已保存评测集 v${payload.version + 1}。`
      : payload?.type === 'promptSave' ? `已保存 Prompt v${payload.version + 1}。`
      : payload?.type === 'promptRestore' ? `已将 Prompt v${payload.revision} 的指令恢复为新版本 v${payload.version + 1}。`
      : payload?.type === 'promptApply' ? `已将 Prompt v${payload.revision} 的指令写入应用草稿，草稿尚未上线。`
      : payload?.type === 'unpublish' ? '已下线，草稿已保留'
      : payload?.type === 'provider' ? '已切换企业默认模型'
      : payload?.type === 'rollout' ? '灰度比例已更新'
      : payload?.type === 'promote' ? '已全量发布'
      : payload?.type === 'cancelRollout' ? '已撤回灰度'
      : payload?.type === 'rollback' ? '已从历史快照发布新版本'
      : payload ? '已保存更改' : '数据已刷新')
  } catch (e) {
    if (current !== session) return
    if (e.message === 'LOGIN')
      return logout(first ? '登录失败，请核对访问令牌。' : '登录已失效，请重新登录。')
    if (!payload && e.message === 'DENIED') return logout('当前账号没有控制台访问权限。')
    const conflict = e.message === 'REVISION_CONFLICT'
    const message = payload?.confirmExecution
      ? conflict ? '记录或应用版本已变化，请关闭窗口并刷新，按原单核对进度。'
        : e.message === 'DENIED' ? '申请人、审批人或目标应用授权已变化，请先核对原单及访问权限。'
        : '未确认最终执行结果。请关闭窗口并刷新审批收件箱，按原单查询，勿重新发起申请。'
      : conflict
      ? '数据已变更，请刷新后核对再操作。'
      : e.message === 'INSTALL_FAILED' ? '安装未完成，请核对服务端制品和依赖锁文件。'
      : e.message === 'PLUGIN_CONFLICT' ? '当前版本已锁定或发生变化，请刷新确认后再操作。'
      : e.message === 'QUOTA_EXCEEDED' && payload?.type === 'saveDocument' ? '超出知识库文档或分段容量，请拆分后再试。'
      : e.message === 'QUOTA_EXCEEDED' && ['importTemplate', 'saveTemplate'].includes(payload?.type) ? '私有市场最多保存 40 份模板。'
      : e.message === 'INVALID_INPUT' && payload?.type === 'importTemplate' ? '模板校验失败，请核对文件格式、编排和 SHA-256。'
      : e.message === 'DENIED'
        ? state?.policy.paused ? '当前企业已暂停业务，请核对权限或联系管理员。' : '当前账号没有操作权限。'
        : e.message === 'QUOTA_EXCEEDED'
          ? writeHints[payload?.type]?.QUOTA_EXCEEDED ?? '请核对企业席位、应用数和总预算上限。应用预算不能低于已用和预占之和。'
          : e.message === 'INVALID_INPUT'
            ? writeHints[payload?.type]?.INVALID_INPUT ?? '提交内容无效，请核对字段与业务约束。'
            : payload
              ? '未取得操作结果，请刷新并核对记录后再操作。'
              : '读取失败，请检查服务连接。'
    if (first) el('login-error').textContent = message
    else if (editor.open && !conflict) el('form-error').textContent = message
    else {
      editor.close()
      flash(message, true)
    }
  } finally {
    if (current === session) busy(false)
  }
}
function render(reset = false, regressionTarget) {
  if (!state) return
  closeMenu()
  const key = route()
  if (key === 'overview' && adminPages.has(location.hash.slice(1))) history.replaceState(null, '', '#overview')
  el('signin').hidden = true
  el('shell').hidden = false
  el('identity').textContent = nameOf(state.actor)
  el('identity').title = state.actor
  el('initial').textContent = Array.from(nameOf(state.actor))[0]
  el('role').textContent = roles[state.role]
  el('tenant').replaceChildren(icon('organization'), state.tenantName || state.tenant, icon('next'))
  el('environment').textContent = state.policy.paused ? '业务已暂停' : demo ? '演示环境' : '企业控制台'
  const nav = el('nav')
  nav.replaceChildren()
  for (const [id, [label]] of Object.entries(program)) {
    if (id === 'operations' && !state.runs) continue
    if (['schedules', 'webhooks', 'queue', 'connectors'].includes(id) && !state[id]) continue
    if (id === (state.queue ? 'queue' : state.schedules ? 'schedules' : 'webhooks')) nav.append(span('group-name', '自动化'))
    if (id === 'keys' && !state.apiKeys) continue
    if (adminPages.has(id) && !admin()) continue
    if (id === 'tenants') nav.append(span('group-name', '企业管理'))
    if (id === 'audit') nav.append(span('group-name', '安全与合规'))
    const item = node('a', 'nav-item', icon(id), label)
    item.href = '#' + id
    if (id === key) item.setAttribute('aria-current', 'page')
    if (id === 'approvals' && awaiting().length)
      item.append(span('counter', String(awaiting().length)))
    item.onclick = closeMenu
    nav.append(item)
  }
  const [title, draw] = program[key]
  document.title = title + ' · DSH App SDK'
  const main = el('main')
  main.replaceChildren()
  renderedVersion = state.version
  draw(main, title, key === 'regressions' ? regressionTarget : undefined)
  requestedRun = undefined
  if (reset) {
    window.scrollTo(0, 0)
    main.focus({ preventScroll: true })
  }
}

async function refreshEvaluationState(current, { actor, tenant }, version) {
  let snapshot
  try {
    snapshot = await request(token, undefined, '/api/state')
  } catch (error) {
    if (current === session && ['LOGIN', 'DENIED'].includes(error.message))
      logout('当前会话无法查看模型评测，请重新登录。')
  }
  if (current !== session) throw Error('会话已失效或切换，评测结果已隐藏。')
  if (state.actor !== actor || state.tenant !== tenant || !admin() ||
      (snapshot && (snapshot.actor !== actor || snapshot.tenant !== tenant || snapshot.role !== 'admin'))) {
    const message = '会话身份或管理员权限已变化，请重新登录。'
    logout(message)
    throw Error(message)
  }
  if (Number.isSafeInteger(snapshot?.version) && snapshot.version >= Math.max(version, state.version))
    state = snapshot
  else if (state.version < version)
    flash('评测操作已确认，控制台状态未同步。请刷新后再修改配置。', true)
}

function sameModelChoices(a, b) {
  const snapshot = ({ models, modelCatalog }) => JSON.stringify([models.providers, models.disabled, modelCatalog])
  return snapshot(a) === snapshot(b)
}

function studioPage(draw, description) {
  return (main, title, regressionTarget) => {
    const current = session
    const rendered = state
    const version = rendered.version
    const query = path => async data => {
      if (pending || current !== session) throw Error('请等待当前操作完成。')
      const evaluation = path === '/api/evaluations'
      const requestedState = state
      let result
      try {
        // An offline rehearsal consumes only the supplied plans, never the current release.
        const sandbox = path === '/api/connector-design' && data?.method === 'httpSandbox'
        const input = sandbox ? data : { ...data, version: evaluation ? data?.version ?? state.version : version }
        const assist = path === '/api/connector-design' && data?.method === 'httpAssist'
        if (path === '/api/connectors' || assist) {
          // Employee reads also advance the tenant version. Check for actual changes
          // before sending the one guarded command. Never replay a probe or release.
          const latest = await request(token)
          if (current !== session || pending || state !== rendered ||
              !Number.isSafeInteger(latest.version) || latest.version < version ||
              !sameConnectorContext(rendered, latest)) throw Error('REVISION_CONFLICT')
          if (assist && !sameModelChoices(rendered, latest)) throw Error('REVISION_CONFLICT')
          input.version = latest.version
        }
        result = await request(token, input, path)
        if (current !== session) throw Error('LOGIN')
      } catch (error) {
        if (error.message === 'LOGIN' && current === session) logout('登录已失效，请重新登录。')
        if (evaluation) {
          const hint = ({
            __proto__: null,
            INVALID_INPUT: '请核对评测样本、模型路由和评分字段。',
            REVISION_CONFLICT: '评测或应用配置已变更，请刷新后核对。',
            DENIED: '请核对管理员权限、租户状态和模型路由授权。',
            LOGIN: '登录已失效，请重新登录。',
            QUOTA_EXCEEDED: '请核对评测容量和预算额度。',
            NOT_CONFIGURED: '评测服务尚未配置，请联系管理员。',
          })[error.message]
          throw Error((hint ?? '评测操作结果未确认。') + '请按批次 ID 核对操作审计，确认前请勿重发。')
        }
        if (path === '/api/connectors' || path === '/api/connector-design' || path === '/api/connector-document') throw error
        if (path === '/api/models') {
          const hint = ({
            __proto__: null,
            INVALID_INPUT: '请核对表单字段，并确认供应商地址在可信地址列表中。',
            REVISION_CONFLICT: '请刷新并核对配置版本、重复 ID、现有引用及新密钥是否与现用密钥相同。',
            DENIED: '请确认当前账号具有租户管理员权限、租户未暂停且目标模型已启用。',
            QUOTA_EXCEEDED: '请核对模型路由数量和租户额度，按需清理闲置路由或联系管理员。',
            NOT_CONFIGURED: '请联系服务管理员核对模型供应商配置和凭据。',
          })[error.message]
          const probe = data?.type === 'modelProbe'
          if (hint && !probe) throw Error(hint)
          throw Error((hint ?? '模型管理操作结果未确认。') + (probe ? '探测可能已计费。' : '') +
            '请按原请求号核对审计日志和账单，确认前请勿重发。')
        }
        if (path === '/api/queue') throw Error(({
          DENIED: '请核对任务负责人、执行成员及应用版本与授权。',
          INVALID_INPUT: '请检查任务 ID、输入和延迟时间。',
          REVISION_CONFLICT: '队列已更新或同一任务 ID 已用于其他输入。请刷新核对。',
          QUOTA_EXCEEDED: '队列容量已满。请处理死信或等待在途任务完成。',
        })[error.message] || '任务状态未知，请按原任务 ID 核查，避免重复提交。')
        if (path === '/api/library/import') throw Error(({
          INVALID_INPUT: '文件无法解析，请检查格式、加密状态和可提取的文字。',
          QUOTA_EXCEEDED: '文件、正文或段落超过容量限制，请拆分文档。',
          NOT_CONFIGURED: '文件解析组件未安装，请联系服务管理员。',
          TENANT_BUSY: '解析服务正在处理其他文件，请稍后重试。',
          REVISION_CONFLICT: '知识库已更新，请刷新后重新导入。',
          DENIED: '请检查管理员权限和租户状态。',
        })[error.message] || '未能解析文件，请检查内容和服务状态。')
        if (path === '/api/schedules') throw Error(({
          DENIED: '请核对管理员、执行成员和应用权限。',
          INVALID_INPUT: '请核对任务名、输入和触发时间。',
          REVISION_CONFLICT: '任务已更新，请刷新并核对最近一次执行。',
          QUOTA_EXCEEDED: '最多保留 64 个定时任务。',
        })[error.message] || '请刷新并核对任务结果，避免重复执行。')
        if (path === '/api/keys') throw Error(({
          DENIED: '请核对管理员权限、成员状态和应用授权。',
          INVALID_INPUT: '请检查密钥名称、有效期和授权范围。',
          REVISION_CONFLICT: '数据已更新，请刷新后重试。',
          QUOTA_EXCEEDED: '最多保留 200 个有效密钥，请先撤销不用的密钥。',
        })[error.message] || '请刷新并核对密钥状态，避免重复签发。')
        throw Error(({
          DENIED: '请检查当前角色和步骤所需的插件授权。',
          REVISION_CONFLICT: '应用配置已变更，请刷新后重试。',
          QUOTA_EXCEEDED: '超出文档、分段或分发容量，请拆分后再试。',
          INVALID_INPUT: path === '/api/library/inspect' ? '请检查正文、段落长度和检索词。每段含标题最多 4000 字。' : '请核对输入、节点顺序和步骤配置。',
          MODEL_UNAVAILABLE: '向量服务暂时不可用，请核对服务地址与凭据。',
          MODEL_LIMIT: '向量服务正在限流，请稍后重试。',
          NOT_CONFIGURED: '请先配置所选服务。',
          ABORTED: '请求已超时，请缩小检索范围。',
          INVALID_OUTPUT: path === '/api/library/inspect' ? '向量结果无效，请核对模型和维度。' : '输出为空或过长，请缩短内容后重试。',
        })[error.message] || '试运行未完成，请检查网络或重新登录。')
      }
      if (evaluation && result?.batch && Number.isSafeInteger(result.version))
        await refreshEvaluationState(current, requestedState, result.version)
      return result
    }
    main.append(heading(title, description), draw({
      designConnector: data => query(data?.method === 'httpDocument' ? '/api/connector-document' : '/api/connector-design')(data),
      manageConnector: query('/api/connectors'),
      demoStep: demo ? async (path, data) => {
        if (pending || current !== session || state !== rendered || !admin() ||
            !rendered.connectorHosts?.includes('https://example.invalid')) throw Error('REVISION_CONFLICT')
        return request(token, data, path)
      } : undefined,
      // Pin the exact version returned by this save. Never rebase this read
      // onto an intervening edit or repeat a possibly successful operation.
      async probeSaved({ id, user, input, debugStep }, version) {
        if (pending || current !== session || state !== rendered || !Number.isSafeInteger(version)) throw Error('REVISION_CONFLICT')
        const result = await request(token, { type: 'probe', id, user, input, debugStep, version }, '/api/connectors')
        if (current !== session || state !== rendered || !result?.ok || result.debugStep !== debugStep) throw Error('REVISION_CONFLICT')
        return result
      },
      loadBudget: query('/api/budget'), parseFile: query('/api/library/import'), observe: query('/api/observability'), manageQueue: query('/api/queue'),
      manageSchedule: query('/api/schedules'), manageKey: query('/api/keys'), refresh: () => current === session && load(token),
      run: query('/api/studio/run'), inspect: query('/api/library/inspect'), offers: query('/api/templates/offers'),
      manageModel: query('/api/models'),
      evaluate: query('/api/evaluations'),
      edit: (title, fields, payload, submit) => edit(title, fields, payload, submit, version),
      state, flash, node, button, icon, money, admin, field, idInput, textInput, toUnits,
      badge, section, table, stat, switchTenant, demo, editMember, roles,
      requestedRun, regressionTarget,
      selectRegression: ({ app, prompt, promptRevision }) => {
        if (current === session) pendingRegressionTarget = { app, prompt, promptRevision }
      },
      runLink: (app, requestId, traceId) => {
        if (!state.runs?.some(row => row.app === app && row.requestId === requestId &&
            (traceId === undefined || row.traceId === traceId)))
          return node('code', '', requestId)
        const link = button(requestId, () => {
          if (current !== session) return
          requestedRun = { app, requestId, traceId }
          location.hash = 'runs'
        }, 'run-link')
        link.title = '查看运行记录'
        return link
      },
      selected: selectedApp, select: id => { if (current === session) selectedApp = id },
      apply: data => current === session && load(token, { ...data, version }),
    }))
  }
}

function switchTenant() {
  if (pending) return
  if (ssoToken()) return signOutSso(token, logout)
  if (demo) el('demo-org').value = state.tenant === 'demo' ? 'north' : 'demo'
  logout()
  el(demo ? 'demo-org' : 'token').focus()
}

function heading(title, description, action) {
  return div('heading', div('', node('h1', '', title), node('p', 'muted', description)), action)
}
function section(title, target, child) {
  return node(
    'section',
    'panel',
    div('section-title', node('h2', '', title), jump('查看全部', target)),
    child,
  )
}
function table(headers, rows) {
  if (!rows.length) return empty('暂无符合条件的记录')
  return div(
    'scroll',
    node(
      'table',
      '',
      node('thead', '', node('tr', '', ...headers.map((h) => node('th', '', h)))),
      node(
        'tbody',
        '',
        ...rows.map((row) =>
          node(
            'tr',
            '',
            ...row.map((cell, i) => {
              const td = node('td', '', cell)
              td.dataset.column = headers[i]
              return td
            }),
          ),
        ),
      ),
    ),
  )
}
function identity(name, id) {
  return div('person', span('avatar', Array.from(name)[0]), div('title', name, small(id)))
}
function progress(used, total) {
  const bar = node('progress', '')
  bar.max = total || 1
  bar.value = Math.min(total, used)
  bar.setAttribute('aria-label', '已使用及预占比例')
  return bar
}
function stat(page, symbol, label, value, note) {
  const item = node('a', '')
  item.href = '#' + page
  item.className = 'stat'
  item.replaceChildren(
    span('stat-title', icon(symbol), label),
    node('strong', 'numeric', value),
    small(note),
  )
  return item
}
function overview(main, title) {
  const live = state.members.filter((m) => m.active).length
  const enabled = state.apps.filter((app) => app.enabled).length
  const pendingRows = awaiting()
  const sum = (key) => state.apps.reduce((amount, app) => amount + BigInt(app[key]), 0n)
  const target = state.report?.checks.filter((item) => item.scope === 'target') ?? []
  const count = target.filter((c) => c.status === 'passed').length
  const stats = div(
    'panel stats',
    stat('members', 'members', '活跃成员', live, '共 ' + state.members.length + ' 位成员'),
    stat('apps', 'apps', '已启用应用', enabled, '共 ' + state.apps.length + ' 个应用'),
    stat('apps', 'money', '已用金额', money(sum('spent')), '另有 ' + money(sum('held')) + ' 预占'),
    stat(
      'approvals',
      'approvals',
      '待审批',
      pendingRows.length,
      pendingRows.filter(canReview).length + ' 项可由你处理',
    ),
  )
  const budget = section(
    '应用预算',
    'apps',
    table(
      ['应用', '状态', '已用及预占 / 预算'],
      state.apps
        .slice(0, 5)
        .map((app) => [
          div('title', app.name),
          badge(app.enabled ? 'enabled' : 'disabled'),
          div(
            'meter',
            span('', money(app.spent + app.held), ' / ', money(app.budget)),
            progress(app.spent + app.held, app.budget),
          ),
        ]),
    ),
  )
  const checks = div('checks')
  if (target.length) {
    const gauge = svg('svg', { viewBox: '0 0 100 100', class: 'gauge', 'aria-hidden': 'true' })
    const circle = { cx: 50, cy: 50, r: 41, pathLength: 100, fill: 'none', 'stroke-width': 9 }
    gauge.append(
      svg('circle', { ...circle, stroke: '#e7efed' }),
      svg('circle', {
        ...circle,
        stroke: '#008267',
        'stroke-dasharray': (100 * count) / target.length + ' 100',
        transform: 'rotate(-90 50 50)',
      }),
    )
    checks.append(
      div('ring', gauge, node('strong', '', count, ' / ', target.length)),
      div(
        'target-list',
        ...target.map((row) =>
          div(
            'check-row',
            labels[row.id],
            badge(row.status === 'pending' ? 'waiting' : row.status),
          ),
        ),
      ),
    )
  } else checks.append(empty('暂无已导入的验收记录'))
  const approvals = section(
    '待审批事项',
    'approvals',
    pendingRows.length
      ? div(
          'list',
          ...pendingRows
            .slice(0, 4)
            .map((row) =>
              div(
                'approval-item',
                div('title', row.summary, small(nameOf(row.applicant) + ' · ' + appName(row.app))),
                node('strong', 'numeric', row.flow ? row.flow.count + ' 条' : money(row.amount)),
                canReview(row)
                  ? button('处理', () => review(row), 'compact')
                  : jump('详情', 'approvals'),
              ),
            ),
        )
      : empty('当前没有待审批的事项'),
  )
  const activity = section(
    '最近操作',
    'audit',
    state.events.length
      ? div(
          'list',
          ...latest()
            .slice(0, 4)
            .map((event) =>
              div(
                'event',
                span('dot'),
                div(
                  'title',
                  nameOf(event.actor),
                  ' · ',
                  actions[event.action] ?? event.action,
                  small(stamp(event.at)),
                ),
              ),
            ),
        )
      : empty('暂无操作记录'),
  )
  main.append(
    heading(
      title,
      '组织版本 ' +
        state.version +
        ' · 数据更新于 ' +
        new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    ),
    stats,
    div('dashboard', budget, section('目标环境验收', 'report', checks), approvals, activity),
  )
}

// Rebuild only the result area while the user types, preserving selection and focus.
const queries = new Map()
function listing(main, placeholder, filters, draw) {
  const key = route()
  const previous = queries.get(key)
  const search = node('input', 'search')
  search.type = 'search'
  search.placeholder = placeholder
  search.setAttribute('aria-label', placeholder)
  search.value = previous?.text ?? ''
  const select = node('select', '')
  select.setAttribute('aria-label', '按类型或状态筛选')
  for (const [value, label] of Object.entries(filters)) select.add(new Option(label, value))
  if (previous && Object.hasOwn(filters, previous.value)) select.value = previous.value
  const result = div('result')
  function filter() {
    const query = search.value.trim().toLowerCase()
    queries.set(key, { text: search.value, value: select.value })
    const matches = (...values) =>
      values.some((value) =>
        String(value ?? '')
          .toLowerCase()
          .includes(query),
      )
    result.replaceChildren(draw(matches, select.value))
  }
  search.oninput = select.onchange = filter
  main.append(div('panel', div('controls', search, select), result))
  filter()
}
function members(main, title) {
  main.append(
    heading(
      title,
      '按组织角色控制访问权限，停用后该成员将无法继续访问。',
      admin() ? button('新增成员', () => editMember(), 'primary', 'plus') : undefined,
    ),
  )
  listing(main, '搜索姓名、成员 ID 或部门', { all: '全部角色', ...roles }, (matches, role) =>
    table(
      ['成员', '部门', '角色', '状态', '操作'],
      state.members
        .filter((m) => matches(m.name, m.id, m.department) && (role === 'all' || m.role === role))
        .map((m) => [
          identity(m.name, m.id),
          m.department,
          roles[m.role],
          badge(m.active ? 'enabled' : 'disabled'),
          admin() ? button('编辑', () => editMember(m), 'compact') : '只读',
        ]),
    ),
  )
}
function applications(main, title) {
  main.append(
    heading(
      title,
      '金额单位为人民币元，预算使用情况包括实际支出和待结算预占。',
      admin() ? button('新增应用', () => editApp(), 'primary', 'plus') : undefined,
    ),
  )
  listing(
    main,
    '搜索应用名称或 ID',
    { all: '全部状态', enabled: '已启用', disabled: '已停用' },
    (matches, status) =>
      table(
        ['应用', '访问', '预算上限', '已用', '预占', '剩余', '操作'],
        state.apps
          .filter(
            (a) =>
              matches(a.name, a.id) && (status === 'all' || a.enabled === (status === 'enabled')),
          )
          .map((a) => [
            div('title', a.name, small(a.id)),
            badge(a.enabled ? 'enabled' : 'disabled'),
            money(a.budget),
            money(a.spent),
            money(a.held),
            div('meter', money(a.budget - a.spent - a.held), progress(a.spent + a.held, a.budget)),
            admin() ? button('配置', () => editApp(a), 'compact') : '只读',
          ]),
      ),
  )
}
function approvals(main, title) {
  const all = state.approvals
  const pendingRows = all.filter((a) => a.status === 'pending')
  const approvedRows = all.filter((a) => a.status === 'approved')
  const waiting = all.filter(unfinished).length
  const totalAmount = all.reduce((sum, a) => sum + (Number.isFinite(a.amount) ? a.amount : 0), 0)

  main.append(
    heading(
      title,
      '受控写操作统一经鉴权、双人复核（SoD）与幂等键锁定；批准后仅执行一次，断线按回执对账。',
    ),
  )

  const kpi = (label, dot, value, hint) =>
    div(
      'approval-kpi',
      div('kpi-label', span('kpi-dot ' + dot, ''), label),
      node('strong', '', value),
      small(hint),
    )

  main.append(
    div(
      'approval-kpis',
      kpi('待审批写操作', 'amber', String(pendingRows.length), waiting ? `另有 ${waiting} 项已批准待核对` : '需独立审批人确认后执行'),
      kpi('已通过 / 已出回执', 'emerald', String(approvedRows.length), '审计日志与回执均已归档'),
      kpi('双人复核约束 (SoD)', 'blue', '强制开启', '审批人不可与发起人为同一账号'),
      kpi('受控写操作总额', 'slate', money(totalAmount), `当前队列共 ${all.length} 笔写请求`),
    ),
  )

  const saved = queries.get('approvals') ?? { text: '', filter: 'all' }
  const search = node('input', '')
  search.type = 'search'
  search.placeholder = '搜索申请、编号、申请人或应用'
  search.value = saved.text
  const select = node('select', '')
  for (const [k, v] of Object.entries({
    all: '全部状态',
    pending: '待审批',
    approved: '审批已通过',
    unfinished: '已批准待完成',
    rejected: '已驳回',
  })) {
    select.add(new Option(v, k, false, k === saved.filter))
  }

  const cardsHost = div('approval-cards')
  const inspectorHost = div('panel approval-inspector')
  const queuePanel = div('panel approval-queue', div('controls', search, select), cardsHost)
  const split = div('approval-split', queuePanel, inspectorHost)
  main.append(split)

  function renderInspector(sel) {
    inspectorHost.replaceChildren()
    if (!sel) {
      inspectorHost.append(empty('选择左侧审批项查看写操作护栏与回执详情'))
      return
    }
    const selfOwned = sel.applicant === state.actor
    const reviewers = [
      ...(sel.signoffs ?? []).map((s) => nameOf(s.user)),
      ...(sel.reviewer ? [nameOf(sel.reviewer)] : []),
    ]
    const idempKey = `sha256:${state.tenant}:${sel.app}:${sel.id.toLowerCase()}`
    const step2State = sel.status === 'pending' ? 'active' : sel.status === 'approved' ? 'done' : 'blocked'
    const step3State = sel.status === 'approved' ? (unfinished(sel) ? 'active' : 'done') : sel.status === 'rejected' ? 'blocked' : ''

    const head = div(
      'inspector-head',
      div(
        '',
        div('inspector-kicker', span('mono-pill', sel.id), approvalState(sel), span('mono-pill', appName(sel.app))),
        node('h2', '', sel.summary),
        small(`发起人：${nameOf(sel.applicant)}（${sel.applicant}） · 租户 ${state.tenantName || state.tenant}`),
      ),
      div('inspector-amount', node('strong', '', sel.flow ? sel.flow.count + ' 条' : money(sel.amount)), small(sel.flow ? '批量写操作' : '受控金额')),
    )

    const checks = div(
      'guardrail-checks',
      div('guardrail-chip ok', node('strong', '', '✓ authorize 鉴权通过'), small(`发起人 ${nameOf(sel.applicant)} 授权有效`)),
      div(
        'guardrail-chip ' + (selfOwned ? 'warn' : 'ok'),
        node('strong', '', selfOwned ? '⚠ 本人申请不可自批' : '✓ SoD 双人复核通过'),
        small(selfOwned ? '需交由其他审批人处理' : `当前审批人 ${nameOf(state.actor)} ≠ 申请人`),
      ),
      div('guardrail-chip ok', node('strong', '', '✓ 幂等键已绑定'), small(idempKey)),
    )

    const pipeline = div(
      'pipeline-box',
      div('pipeline-title', '写操作护栏链路 · 审批与回执状态'),
      div(
        'pipeline-steps',
        div('pipeline-step done', span('', '1 · 已挂起'), node('strong', '', '发起写请求'), small(`${nameOf(sel.applicant)} 提交检查点`)),
        div(
          'pipeline-step ' + step2State,
          span('', sel.status === 'pending' ? '2 · 待审批' : sel.status === 'approved' ? '2 · 已通过' : '2 · 已驳回'),
          node('strong', '', '人工复核'),
          small(reviewers.length ? reviewers.join(' → ') : earlyReview(sel) ? '前置审批 → 管理员终审' : '等待独立审批人决策'),
        ),
        div(
          'pipeline-step ' + step3State,
          span('', sel.status === 'approved' ? (unfinished(sel) ? '3 · 待核对' : '3 · 已出回执') : sel.status === 'rejected' ? '3 · 未执行' : '3 · 待执行'),
          node('strong', '', '幂等写入与对账'),
          small(
            sel.status === 'approved'
              ? unfinished(sel)
                ? '等待按原单回执核对'
                : '仅写入一次 · 回执已归档'
              : sel.status === 'rejected'
                ? '已拦截，下游零写入'
                : '批准后按幂等键执行',
          ),
        ),
      ),
    )

    const kvRows = [
      ['requestId', sel.id],
      ['tenant / app', `${state.tenant} / ${sel.app} (${appName(sel.app)})`],
      ['applicant', `${nameOf(sel.applicant)} (${sel.applicant})`],
      ['impact', sel.flow ? `批量 ${sel.flow.count} 条（连接器 ${sel.flow.connector} · v${sel.flow.revision}）` : `${money(sel.amount)} · 写操作受控阈值拦截`],
      ['idempotencyKey', idempKey],
      ['reconcilePolicy', 'receipt-only（断线只查回执，禁止盲目重试）'],
    ]
    const payloadGrid = div('payload-grid')
    for (const [k, v] of kvRows) {
      payloadGrid.append(span('payload-key', k), span('payload-val', v))
    }
    const payload = div(
      'payload-card',
      div('payload-header', span('', '写工具调用参数与护栏契约'), span('mono-pill', 'CAS Checkpoint')),
      payloadGrid,
    )

    const footer = div('inspector-actions')
    if (canReview(sel)) {
      footer.append(
        small('提交后将写入不可抵赖审计日志，同一人仅可通过一级。'),
        div(
          'btn-group',
          button('驳回申请', () => review(sel, 'reject'), 'danger'),
          button('通过审批', () => review(sel, 'approve'), 'primary'),
        ),
      )
    } else if (sel.execution) {
      footer.append(
        small('存在下游执行记录，请先核对原单回执状态。'),
        button(canContinue(sel) ? '核对并继续' : '查看执行详情', () => review(sel), 'primary'),
      )
    } else if (sel.status === 'approved') {
      footer.append(
        div(
          'receipt-banner',
          span('', `✓ 已由 ${reviewers.join(' → ') || '审批员'} 批准并完成归档`),
          span('mono-pill', `Receipt · ${sel.id}`),
        ),
      )
    } else if (sel.status === 'pending' && selfOwned) {
      footer.append(small('触发双人复核（SoD）拦截：你不能审批自己发起的写请求。'))
    } else {
      footer.append(small('当前记录为只读状态。'))
    }

    inspectorHost.append(head, checks, pipeline, payload, footer)
  }

  function update() {
    queries.set('approvals', { text: search.value, filter: select.value })
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const matches = (...fields) => {
      const text = fields.filter(Boolean).join(' ').toLowerCase()
      return words.every((w) => text.includes(w))
    }
    const status = select.value
    const rows = all.filter(
      (a) =>
        matches(
          a.id,
          a.summary,
          a.applicant,
          nameOf(a.applicant),
          a.app,
          appName(a.app),
          a.execution?.action?.app,
          a.execution?.app,
          phaseOf(a)?.[0],
        ) &&
        (status === 'all' || status === a.status || (status === 'unfinished' && unfinished(a))),
    )

    if (!rows.some((r) => r.id === selectedApprovalId)) {
      selectedApprovalId = (rows.find((r) => r.status === 'pending') ?? rows[0])?.id
    }

    cardsHost.replaceChildren()
    if (!rows.length) {
      cardsHost.append(empty('没有符合条件的审批记录'))
      renderInspector(null)
      return
    }
    for (const a of rows) {
      const selected = a.id === selectedApprovalId
      const reviewers = [
        ...(a.signoffs ?? []).map((s) => nameOf(s.user)),
        ...(a.reviewer ? [nameOf(a.reviewer)] : []),
      ].join(' → ')
      const card = node(
        'button',
        'approval-row-card',
        div('approval-row-top', span('approval-row-title', a.summary), approvalState(a)),
        div(
          'approval-row-meta',
          div('', span('mono-pill', a.id), ' · ', nameOf(a.applicant), ' · ', appName(a.app), reviewers ? ' · 审批人 ' + reviewers : ''),
          span('approval-row-amount', a.flow ? a.flow.count + ' 条' : money(a.amount)),
        ),
      )
      card.type = 'button'
      card.dataset.selected = String(selected)
      card.onclick = () => {
        selectedApprovalId = a.id
        update()
      }
      cardsHost.append(card)
    }
    renderInspector(rows.find((r) => r.id === selectedApprovalId) ?? rows[0])
  }

  search.oninput = update
  select.onchange = update
  update()
}
function audit(main, title) {
  function actionLabel(e) {
    if (e.action === 'providerToggle' && typeof e.enabled === 'boolean') {
      return e.enabled ? '启用模型路由' : '停用模型路由'
    }
    if (e.action === 'appProvider') {
      if (e.provider === null) return '恢复企业默认模型路由'
      if (e.provider) return '应用模型路由设为 ' + e.provider
    }
    return actions[e.action] ?? e.action
  }
  function routeDetail(e) {
    if (e.action !== 'smartRoute') return ''
    if (e.routePolicy === null || e.provider === null) return '已清除智能路由'
    if (!e.routePolicy) return e.provider ? '主路由 · ' + e.provider : ''
    const { primary, backup, mode } = e.routePolicy
    return ['主路由 · ' + primary, '备用路由 · ' + backup, mode === 'economy' ? '低费率优先' : '主路由优先'].join(' · ')
  }
  main.append(heading(title, '按发生时间从新到旧排列，时间显示为浏览器本地时间。'))
  listing(main, '搜索操作人、动作、对象、路由或请求 ID', { all: '全部操作', ...actions }, (matches, action) =>
    table(
      ['操作时间', '操作人', '动作', '对象'],
      latest()
        .filter(
          (e) =>
            matches(
              e.actor,
              nameOf(e.actor),
              e.action,
              actions[e.action],
              actionLabel(e),
              e.target,
              e.provider,
              routeDetail(e),
              e.requestId,
              e.promptApp,
              e.keyId ?? '', e.keyUser ?? '', e.keyApp ?? '',
              e.at,
              stamp(e.at),
            ) &&
            (action === 'all' || e.action === action),
        )
        .map((e) => [
          stamp(e.at),
          identity(nameOf(e.actor), e.actor),
          div('title', actionLabel(e), e.revision ? small([
            e.action === 'rollback' && e.sourceRevision && '从 v' + e.sourceRevision + ' 回滚至',
            ['promptRestore', 'promptApply'].includes(e.action) && e.sourceRevision && '来源 v' + e.sourceRevision + ' ·',
            'v' + e.revision, e.percent && '· ' + e.percent + '%',
          ].filter(Boolean).join(' ')) : e.recipient ? small((e.enabled ? '分发至 ' : '撤回于 ') + e.recipient)
            : e.pluginVersion ? small('v' + e.pluginVersion + (e.locked == null ? '' : e.locked ? ' · 已锁定' : ' · 已解锁')) : null),
          div('title', node('code', '', e.target),
            e.promptApp ? small('应用 ID · ' + e.promptApp +
              (Number.isInteger(e.promptIndex) ? ` · 第 ${e.promptIndex + 1} 个节点` : '')) : null,
            e.keyId ? small('Key ID · ' + e.keyId) : e.keyUser ? small(e.keyUser + ' · ' + e.keyApp) : null,
            e.action === 'smartRoute' ? small(routeDetail(e)) : null,
            e.action === 'capabilityNotify' && e.capabilityNotify ? small([
              e.capabilityNotify.ok ? '成功' : '失败',
              e.capabilityNotify.channels.join('/') || '无通道',
              e.capabilityNotify.failed ? '失败 ' + e.capabilityNotify.failed : null,
              e.capabilityNotify.app ? '应用 ' + e.capabilityNotify.app : null,
              e.capabilityNotify.code ?? null,
            ].filter(Boolean).join(' · ')) : null,
            e.action === 'capabilityPolicy' && e.capabilityPolicy ? small([
              '版本 ' + e.capabilityPolicy.revision.slice(0, 12) + '…',
              '租户 ' + (e.capabilityPolicy.tenants.length ? e.capabilityPolicy.tenants.join(', ') : '无'),
              '允许 ' + e.capabilityPolicy.allow,
              '拒绝 ' + e.capabilityPolicy.deny,
              '审批 ' + e.capabilityPolicy.approval,
            ].join(' · ')) : null,
            e.requestId ? small((['evaluate', 'evaluateDone', 'score'].includes(e.action) ? '评测批次 ID · ' : '请求 ID · ') + e.requestId) : null),
        ]),
    ),
  )
}
const metrics = {
  concurrent: '并发',
  p95Ms: 'P95（毫秒）',
  cases: '样本',
  correct: '符合预期',
  estimatedMicrounits: '估算费用（微单位）',
}
const capabilityState = (state) => state === 'ready' ? 'approved' : state === 'degraded' ? 'pending' : 'failed'
function capabilityPanel(title, ...children) {
  return node('section', 'panel', div('section-title', node('h2', '', title)), ...children)
}
function capabilityAuditDetail(event) {
  if (event.action === 'capabilityPolicy' && event.capabilityPolicy) {
    const detail = event.capabilityPolicy
    return ('revision ' + detail.revision + ' · tenants ' + (detail.tenants.length ? detail.tenants.join(', ') : 'none') +
      ' · allow ' + detail.allow + ' · deny ' + detail.deny + ' · approval ' + detail.approval).slice(0, 240)
  }
  if (event.action === 'capabilityNotify' && event.capabilityNotify) {
    const detail = event.capabilityNotify
    return ([detail.ok ? 'ok' : 'failed',
      'channels ' + (detail.channels.length ? detail.channels.join('/') : 'none'),
      'failed ' + detail.failed,
      detail.app ? 'app ' + detail.app : null,
      detail.code ?? null].filter(Boolean).join(' · ')).slice(0, 240)
  }
  return '—'
}
function capabilities(main, title) {
  const current = session
  const credential = token
  const view = ++capabilityView
  const description = 'Capability providers, tools, policy editor, notifications and tenant audit.'
  const header = () => heading(title, description)
  async function refreshConsoleState() {
    try {
      // Audit writes advance the console state version; refresh it so later
      // versioned Studio actions do not race a stale snapshot.
      const latest = await request(credential, undefined, '/api/state')
      if (current !== session) return
      if (!latest || latest.tenant !== state.tenant || latest.actor !== state.actor)
        return logout('会话身份已变化，请重新登录。')
      if (Number.isSafeInteger(latest.version) && latest.version >= state.version) state = latest
    } catch (error) {
      if (current !== session) return
      if (error.message === 'LOGIN') return logout('登录已失效，请重新登录。')
      // State refresh is best effort; the action result is already durable.
    }
  }
  async function sendTestNotification() {
    let result
    try {
      result = await request(credential, {}, '/api/capabilities/notifications/test')
    } catch (error) {
      if (current !== session) return
      if (error.message === 'LOGIN') return logout('登录已失效，请重新登录。')
      flash(error.message === 'NOT_CONFIGURED'
        ? 'No notification channel is configured. Set NOTIFY_WEBHOOK_URL or FEISHU_WEBHOOK_URL on the Studio server.'
        : error.message === 'DENIED'
          ? 'The test notification was denied. Check the admin role and outbound destination policy.'
          : 'Unable to send the test notification: ' + error.message, true)
      return
    }
    if (current !== session) return
    await refreshConsoleState()
    if (current !== session) return
    flash(result.ok ? 'Test notification sent.' : 'Test notification finished with channel failures.', !result.ok)
    if (current === session && view === capabilityView && location.hash.slice(1) === 'capabilities')
      void reload()
  }
  async function reload() {
    let caps, notes, audit
    try {
      [caps, notes, audit] = await Promise.all([
        request(credential, undefined, '/api/capabilities'),
        request(credential, undefined, '/api/capabilities/notifications'),
        request(credential, undefined, '/api/capabilities/audit?limit=50'),
      ])
    } catch (error) {
      if (current !== session || view !== capabilityView) return
      if (error.message === 'LOGIN') return logout('登录已失效，请重新登录。')
      main.replaceChildren(header(), empty('Unable to load capabilities: ' + error.message))
      return
    }
    let policy
    let policyError = ''
    try {
      policy = await request(credential, undefined, '/api/capabilities/policy')
    } catch (error) {
      if (current !== session) return
      if (error.message === 'LOGIN') return logout('登录已失效，请重新登录。')
      policyError = error.message
    }
    if (current !== session || view !== capabilityView) return
    const send = button('Send test notification', async () => {
      if (current !== session || view !== capabilityView) return
      send.disabled = true
      await sendTestNotification()
      if (current === session && view === capabilityView) send.disabled = false
    }, 'primary', 'plus')
    send.disabled = !notes.configured
    const channels = notes.configured
      ? notes.channels.map((channel) => channel.name + ' (' + channel.kind + ')').join(', ')
      : 'None configured. Set NOTIFY_WEBHOOK_URL or FEISHU_WEBHOOK_URL on the Studio server.'
    const providerRows = caps.providers.map((provider) => [
      node('code', '', provider.id),
      provider.source,
      provider.version,
      span('badge ' + capabilityState(provider.health.state), provider.health.state),
      provider.blocked.length
        ? provider.blocked.map((item) => item.name + ': ' + item.reason).join(', ')
        : '—',
      String(provider.tools.length),
    ])
    const toolRows = caps.tools.map((tool) => [
      div('title', node('code', '', tool.name),
        tool.originalName && tool.originalName !== tool.name ? small('Original name: ' + tool.originalName) : null),
      tool.provider,
      tool.source,
      tool.readOnly ? 'yes' : 'no',
      span('badge ' + (tool.allowed ? 'approved' : 'failed'), tool.allowed ? 'allowed' : 'denied'),
      tool.description || '—',
    ])
    const recentRows = notes.recent.map((entry) => [
      stamp(entry.at),
      node('code', '', entry.type),
      span('badge ' + (entry.ok ? 'approved' : 'failed'), entry.ok ? 'ok' : 'failed'),
      entry.results.length
        ? entry.results.map((result) => result.channel + ' (' + result.kind + '): ' +
            (result.ok ? 'ok' : 'failed') +
            (result.status !== undefined ? ' HTTP ' + result.status : '') +
            (result.error ? ' · ' + result.error : '')).join(', ')
        : '—',
    ])
    const policyInfo = div('title',
      node('strong', '', 'Policy file'),
      small(caps.policy.file + (caps.policy.present
        ? ' · loaded (version ' + caps.policy.version + ')'
        : ' · missing (empty policy)')),
      small('Registry manifest: ' + caps.manifest.file + (caps.manifest.present ? ' · present' : ' · missing')),
      small('App scope: ' + (caps.app ?? 'default') + ' · Tenant: ' + caps.tenant),
      caps.truncated ? small('Output truncated to stay bounded.') : null,
    )
    const editor = node('textarea', 'capability-policy')
    editor.rows = 16
    editor.spellcheck = false
    editor.setAttribute('wrap', 'off')
    editor.setAttribute('aria-label', 'Capability policy JSON')
    editor.value = policy ? JSON.stringify(policy.policy, null, 2) : ''
    const save = button('Save policy', async () => {
      if (current !== session || view !== capabilityView || !policy) return
      let parsed
      try {
        parsed = JSON.parse(editor.value)
      } catch {
        flash('The policy editor contains invalid JSON. Fix the JSON and try again.', true)
        return
      }
      save.disabled = true
      try {
        await request(credential, { expectedRevision: policy.revision, policy: parsed }, '/api/capabilities/policy')
        if (current !== session) return
        flash('Capability policy saved.', false)
        await refreshConsoleState()
        if (current === session && view === capabilityView && location.hash.slice(1) === 'capabilities')
          void reload()
      } catch (error) {
        if (current !== session) return
        if (error.message === 'LOGIN') return logout('登录已失效，请重新登录。')
        if (error.message === 'REVISION_CONFLICT') {
          flash('The capability policy changed since it was loaded. Reloading the latest policy.', true)
          if (current === session && view === capabilityView && location.hash.slice(1) === 'capabilities')
            void reload()
          return
        }
        flash(error.message === 'DENIED'
          ? 'Saving the capability policy was denied. Check the admin role and request origin.'
          : error.message === 'INVALID_INPUT'
            ? 'The capability policy was rejected. Check the version, tool names, tenants and app scopes.'
            : 'Unable to save the capability policy: ' + error.message, true)
      } finally {
        if (current === session && view === capabilityView) save.disabled = false
      }
    }, 'primary', 'plus')
    if (!policy) save.disabled = true
    const policyEditor = policy
      ? capabilityPanel('Policy editor',
          div('title',
            small('File: ' + policy.file + (policy.present ? ' · present' : ' · missing (empty policy)') +
              ' · Revision: ' + (policy.revision ?? 'none')),
            small('Saving validates the policy and writes it with optimistic revision CAS. Editing the file outside Studio makes the next save conflict.'),
          ),
          editor,
          div('actions', save),
        )
      : capabilityPanel('Policy editor', empty('Unable to load the capability policy: ' + policyError))
    const auditRows = audit.events.map((event) => [
      stamp(event.at),
      identity(nameOf(event.actor), event.actor),
      ({ capabilityNotify: 'Send test notification', capabilityPolicy: 'Update capability policy' })[event.action] ?? event.action,
      node('code', '', event.target),
      capabilityAuditDetail(event),
    ])
    main.replaceChildren(
      header(),
      div('panel stats',
        div('stat', span('stat-title', 'Providers'), node('strong', 'numeric', String(caps.counts.providers)), small('Capability providers')),
        div('stat', span('stat-title', 'Tools'), node('strong', 'numeric', String(caps.counts.tools)), small('Declared tools')),
        div('stat', span('stat-title', 'Allowed'), node('strong', 'numeric', String(caps.counts.allowed)), small('Allowed for this scope')),
        div('stat', span('stat-title', 'Blocked'), node('strong', 'numeric', String(caps.counts.blocked)), small('Blocked tools')),
      ),
      capabilityPanel('Policy', policyInfo),
      policyEditor,
      capabilityPanel('Providers', table(['Provider', 'Source', 'Version', 'Health', 'Blocked', 'Tools'], providerRows)),
      capabilityPanel('Tools', table(['Tool', 'Provider', 'Source', 'Read only', 'Allowed', 'Description'], toolRows)),
      capabilityPanel('Notifications',
        div('title', small('Channels: ' + channels), small('Recent results are stored per tenant when the console store is available, otherwise in memory (last ' + notes.retention + ').')),
        send,
        table(['Time', 'Event', 'Result', 'Channels'], recentRows),
      ),
      capabilityPanel('Capability audit',
        div('title', small('Recent capabilityNotify and capabilityPolicy audit events for this tenant, newest first (up to ' + audit.limit + ').')),
        table(['Time', 'Actor', 'Action', 'Target', 'Details'], auditRows),
      ),
    )
  }
  main.append(header(), empty('Loading capabilities...'))
  void reload()
}
function report(main, title) {
  main.append(
    heading(
      title,
      '导入记录不代表可信线上凭证。请同步核对目标环境与原始回执。',
      admin() ? button('导入报告', importReport, 'primary', 'upload') : undefined,
    ),
  )
  const r = state.report
  if (!r)
    return main.append(
      div('panel', empty('暂无验收结果，请导入企业验收命令生成的 report.json 文件。')),
    )
  const counts = (status) => r.checks.filter((row) => row.status === status).length
  main.append(
    div(
      'summary',
      node('strong', '', r.complete ? '全部检查通过' : r.ok ? '目标环境待验' : '未达到要求'),
      span('muted', stamp(r.checkedAt)),
      badge('passed'),
      String(counts('passed')),
      badge('failed'),
      String(counts('failed')),
      badge('waiting'),
      String(counts('pending')),
    ),
  )
  listing(
    main,
    '搜索检查项或 ID',
    {
      all: '全部检查',
      target: '目标环境',
      local: '本地',
      pending: '待验',
      failed: '失败',
      passed: '通过',
    },
    (matches, filter) =>
      table(
        ['检查项', '范围', '状态', '耗时', '指标'],
        r.checks
          .filter((c) => matches(c.id, labels[c.id]) && ['all', c.status, c.scope].includes(filter))
          .map((c) => [
            div('title', labels[c.id] ?? c.id, small(c.id)),
            c.scope === 'local' ? '本地' : '目标环境',
            badge(c.status === 'pending' ? 'waiting' : c.status),
            c.status === 'pending' ? '—' : c.durationMs + ' ms',
            Object.entries(c.metrics ?? c.evidence ?? {})
              .map(([key, v]) => (metrics[key] ?? key) + ' ' + v)
              .join(' · ') || '—',
          ]),
      ),
  )
}

function edit(title, fields, payload, submit = '保存', version = renderedVersion) {
  if (pending) return
  const heading = node('h2', '', title)
  heading.id = 'dialog-title'
  const close = button('', () => editor.close(), 'plain', 'close')
  close.setAttribute('aria-label', '关闭')
  const error = div('error')
  error.id = 'form-error'
  error.role = 'alert'
  const save = node('button', 'primary', submit)
  save.type = 'submit'
  const form = node(
    'form',
    'sheet',
    div('section-title', heading, close),
    ...fields,
    error,
    div(
      'actions',
      button(payload ? '取消' : '关闭', () => editor.close()),
      payload ? save : null,
    ),
  )
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (pending || !payload) return
    const current = session
    try {
      const data = await payload()
      if (current !== session || !editor.open || !form.isConnected) return
      if (data) await load(token, { version, ...data })
    } catch (e) {
      error.textContent = e.message
    }
  }
  editor.replaceChildren(form)
  editor.showModal()
}
function field(label, input, help) {
  return node('label', 'field', label, input, help ? small(help) : undefined)
}
function textInput(value = '', readonly = false) {
  const input = node('input', '')
  input.type = 'text'
  input.value = value
  input.required = true
  input.maxLength = 100
  input.readOnly = readonly
  return input
}
function idInput(item) {
  const id = textInput(item?.id, !!item)
  id.pattern = '[a-zA-Z0-9_\\-]{1,64}'
  id.maxLength = 64
  return id
}
function toggle(label, initial, disabled = false) {
  const input = node('input', '')
  input.type = 'checkbox'
  input.checked = initial
  input.disabled = disabled
  return { input, field: node('label', 'toggle', label, input) }
}
function editMember(item) {
  const id = idInput(item)
  const self = item?.id === state.actor
  const name = textInput(item?.name)
  const department = textInput(item?.department)
  const role = node('select', '')
  for (const [key, label] of Object.entries(roles)) role.add(new Option(label, key))
  role.value = item?.role ?? 'member'
  role.disabled = self
  const active = toggle('启用成员', item?.active ?? true, self)
  edit(
    item ? '编辑成员' : '新增成员',
    [
      field('成员 ID', id, item ? '' : '1 至 64 位字母、数字、下划线或短横线'),
      field('姓名', name),
      field('部门', department),
      field('角色', role, self ? '不可停用自己或更改自己的角色。' : ''),
      active.field,
    ],
    () => {
      if (!item && state.members.some((row) => row.id === id.value))
        throw Error('成员 ID 已存在，请改用编辑。')
      return {
        type: 'member',
        id: id.value,
        name: name.value.trim(),
        department: department.value.trim(),
        role: role.value,
        active: active.input.checked,
      }
    },
  )
}
function editApp(item) {
  const id = idInput(item)
  const name = textInput(item?.name)
  const budget = textInput(item ? money(item.budget).slice(1).replaceAll(',', '') : '')
  budget.inputMode = 'decimal'
  budget.placeholder = '0.00'
  const enabled = toggle('允许访问应用', item?.enabled ?? false)
  edit(
    item ? '配置应用' : '新增应用',
    [
      field('应用 ID', id, item ? '' : '1 至 64 位字母、数字、下划线或短横线'),
      field('应用名称', name),
      field(
        '预算上限（元）',
        budget,
        item ? '已用及预占 ' + money(item.spent + item.held) : '支持最多六位小数',
      ),
      enabled.field,
    ],
    () => {
      if (!item && state.apps.some((row) => row.id === id.value))
        throw Error('应用 ID 已存在，请改用配置。')
      const amount = toUnits(budget.value.trim())
      if (amount === null) throw Error('请输入有效金额，最多六位小数。')
      if (item && item.budget !== amount && amount < item.spent + item.held)
        throw Error('请核对企业席位、应用数和总预算上限。应用预算不能低于已用和预占之和。')
      return {
        type: 'app',
        id: id.value,
        name: name.value.trim(),
        enabled: enabled.input.checked,
        budget: amount,
      }
    },
  )
}
function executionTarget(target, undo, stage) {
  const live = state.connectorVault?.find(item => item.id === target.connector)?.live
  const config = live?.revision === target.revision ? live.config : undefined
  const title = '阶段 ' + stage + (undo ? ' 失败补偿' : ' 逐条写入')
  const source = undo ? '本阶段回执' : stage > 1 ? '上阶段回执' : '查询结果'
  const params = config?.plan?.request.params ?? []
  return div('exec-target',
    node('strong', '', title + ' · ' + target.app + ' · v' + target.release),
    node('code', '', target.method + ' ' + (config?.baseURL ?? '') + target.path),
    small('连接器 ' + target.connector + ' · 版本 ' + target.revision),
    ...target.bindings.map(b => div('', source + '.' + b.field + ' → ' + b.param)),
    !config ? small('连接器已下线或版本已变化，请核对原申请。') : null,
    params.length ? node('details', '', node('summary', '', '请求参数和固定值'),
      ...params.map(p => small(p.in + '.' + p.name + ' ← ' + p.from + (p.value ? ' · ' + p.value : '')))) : null)
}
function executionDetails(row) {
  const exec = row.execution
  const note = row.status === 'pending' ? earlyReview(row) ? '不同人依次审批。当前为前置审批，本次通过不触发写入。'
    : '需由未参与前置审批的管理员终审。批准后开始写入。'
    : row.status === 'rejected' ? '已驳回，未执行业务写入。'
    : exec.phase === 'partially_compensated' ? '部分操作未配置补偿，请核对仍然生效的记录。'
    : row.recovery?.manual ? '自动恢复已停止。请先核对权限及业务回执，原审批管理员可继续。'
    : unfinished(row) && exec.autoResume ? '已授权系统按原审批内容自动查回并继续。请勿另开新单。'
    : exec.phase === 'waiting_receipt' ? '执行结果待核对。原审批管理员可查回原回执，确认后再继续。请勿另开新单。'
    : unfinished(row) ? '流程尚未结束。请先刷新核对进度，只有原审批管理员可以继续。'
    : exec.phase === 'compensation_failed' ? '补偿失败，请根据回执人工核对仍然生效的记录。'
    : exec.phase === 'failed' ? '写入已经停止，请核对已成功的记录。'
    : exec.phase === 'compensated' ? '写入失败，之前成功的记录已逆序补偿。' : '所有记录均已写入。'
  const body = div('exec-review', approvalState(row), small(note))
  for (const [i, entry] of (row.signoffs ?? []).entries()) {
    body.append(small('第 ' + (i + 1) + ' 级 · ' + nameOf(entry.user) + ' 通过 · ' + stamp(entry.at)))
  }
  if (row.recovery) body.append(small('自动恢复已尝试 ' + row.recovery.attempts + ' 次' +
    (row.recovery.code ? ' · ' + row.recovery.code : '') +
    (row.recovery.manual ? '。请先核对授权、原版本和回执，再手动继续。' : '')))
  if (!exec.items) {
    for (const stage of exec.stages ?? [exec]) body.append(div('', '写入应用 · ' + stage.app +
      (stage.compensationApp ? ' · 失败补偿 ' + stage.compensationApp : ' · 未配置补偿')))
    if (exec.autoResume) body.append(small('终审通过后允许按原单自动恢复。'))
    return body
  }
  const receiptLine = (label, receipt) => {
    if (!receipt) return null
    const status = { running: '待核对', completed: '已完成', failed: '已失败' }[receipt.status]
    return small(label + status + ' · ' + receipt.runId)
  }
  const stages = [exec, ...(exec.next ?? [])]
  for (const [i, stage] of stages.entries()) {
    body.append(executionTarget(stage.action, false, i + 1))
    body.append(stage.compensate ? executionTarget(stage.compensate, true, i + 1)
      : small('阶段 ' + (i + 1) + ' 未配置补偿。后续失败时将保留这一步的成功写入。'))
  }
  body.append(node('strong', '', '首步业务输入与各阶段回执 · ' + exec.items.length + ' 条'),
    div('exec-items', ...exec.items.map((item, i) => div('',
      node('strong', '', '第 ' + (i + 1) + ' 条' + (row.flow.references[i] ? ' · ' + row.flow.references[i] : '')),
      node('code', '', item.input),
      ...stages.flatMap(stage => [
        receiptLine(stage.action.app + ' 写入', stage.items[i].result),
        receiptLine((stage.compensate?.app ?? '') + ' 补偿', stage.items[i].undo),
      ])))))
  return body
}
function review(row, defaultDecision) {
  const reviewing = canReview(row)
  const continuing = canContinue(row)
  const execution = row.execution
  const reserveAdmin = earlyReview(row) && !state.members.some(m => m.active && m.role === 'admin' &&
    m.id !== state.actor && !row.signoffs?.some(s => s.user === m.id))
  const canApprove = !alreadySigned(row) && !reserveAdmin &&
    state.apps.some((a) => a.id === row.app && a.enabled) &&
    state.members.some((m) => m.id === row.applicant && m.active)
  const decision = node('select', '')
  decision.add(new Option('请选择审批决定', ''))
  if (canApprove) decision.add(new Option('通过', 'approve'))
  decision.add(new Option('驳回', 'reject'))
  if (defaultDecision === 'approve' && canApprove) decision.value = 'approve'
  else if (defaultDecision === 'reject') decision.value = 'reject'
  decision.required = true
  const confirm = node('input', '')
  confirm.type = 'checkbox'
  const consent = node('label', 'exec-consent', confirm, continuing
    ? '我已核对原单和进度，同意核对已有回执并按原批准内容继续执行。'
    : (earlyReview(row) ? '我已核对业务范围，同意转交下一级审批。' :
        '我已核对各阶段目标、参数和版本，同意按顺序写入。明确失败时仅对有补偿的操作逆序撤销。') +
        (execution?.autoResume ? '同意终审通过后按原单自动恢复。' : ''))
  decision.onchange = () => {
    confirm.checked = false
    confirm.required = !!execution && (continuing || decision.value === 'approve')
    consent.hidden = !confirm.required
  }
  decision.onchange()
  edit(
    reviewing ? '处理审批' : continuing ? '核对并继续执行' : '执行详情',
    [
      div(
        'detail',
        node('strong', '', row.summary),
        small('编号 ' + row.id),
        div('', nameOf(row.applicant) + ' · ' + appName(row.app)),
        row.flow ? div('',
          small('来自连接器 ' + row.flow.connector + ' · 应用版本 v' + row.flow.revision),
          div('', '匹配 ' + row.flow.count + ' 条 · 过滤 ' + row.flow.filtered + ' 条 · 超出循环上限 ' + row.flow.omitted + ' 条'),
          div('', row.flow.references.length ? '记录编号 ' + row.flow.references.join('、') : '该批次未提供可显示的记录编号'),
          !execution ? small('此审批只记录决定，不会调用外部写接口。原版本失效后仅可驳回。') : null)
          : node('strong', 'numeric', money(row.amount)),
      ),
      execution ? executionDetails(row) : null,
      reviewing ? field(
        '审批决定',
        decision,
        canApprove ? '同一人仅可通过一级。' : alreadySigned(row) ? '你已完成前置审批，请交由其他人审核。'
          : reserveAdmin ? '需保留一名管理员终审，请先由其他审批员处理。' : '申请人或应用已停用，当前仅可驳回。',
      ) : null,
      execution && (reviewing || continuing) ? consent : null,
    ],
    !reviewing && !continuing ? null : () => {
      const execute = !!execution && (continuing || decision.value === 'approve')
      if (execute && !confirm.checked) throw Error('请先核对并确认本次业务执行。')
      if (continuing) return { type: 'continueFlow', id: row.id, confirmExecution: true }
      return { type: 'review', id: row.id, decision: decision.value, ...(execute && { confirmExecution: true }) }
    },
    continuing ? '按原单继续' : '确认提交',
  )
}
function importReport() {
  const input = node('input', '')
  input.type = 'file'
  input.accept = '.json,application/json'
  input.required = true
  edit(
    '导入验收报告',
    [
      field('报告文件', input, '选择 verify --enterprise 输出的 report.json，最大 64 KiB。'),
      small('导入后将替换当前验收记录。仅使用已核对来源且不含敏感数据的报告。'),
    ],
    async () => {
      const file = input.files[0]
      if (!file || file.size > 65536) throw Error('文件过大或未选择。')
      let report
      try {
        report = JSON.parse(await file.text())
      } catch {
        throw Error('无法读取 JSON 报告。')
      }
      if (!Array.isArray(report?.checks) || report.schemaVersion !== 1)
        throw Error('请选择版本 1 的企业验收报告。')
      return { type: 'report', report }
    },
    '确认导入',
  )
}
editor.oncancel = (event) => {
  if (pending) event.preventDefault()
}
function canLeave() {
  return !el('main').querySelector('[data-unsaved]') || window.confirm('当前编排尚未保存，放弃修改并继续？')
}
window.addEventListener('beforeunload', event => {
  if (el('main').querySelector('[data-unsaved]')) {
    event.preventDefault()
    event.returnValue = true
  }
})
window.addEventListener('hashchange', event => {
  const regressionTarget = pendingRegressionTarget
  pendingRegressionTarget = undefined
  if (!canLeave()) {
    history.replaceState(null, '', event.oldURL)
    return
  }
  if (editor.open && !pending) editor.close()
  render(true, regressionTarget)
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeMenu()
})
el('menu').append(icon('menu'))
el('menu').onclick = () => {
  if (!el('shade').hidden) return closeMenu()
  el('sidebar').classList.add('open')
  el('shade').hidden = false
  el('menu').setAttribute('aria-expanded', 'true')
}
el('shade').onclick = closeMenu
el('logout').append(icon('logout'))
el('logout').onclick = () => canLeave() && signOutSso(token, logout)
el('refresh').prepend(icon('refresh'))
el('refresh').onclick = () => canLeave() && load(token)
el('login').onsubmit = (e) => {
  e.preventDefault()
  const credential = el('token').value.trim()
  el('token').value = ''
  if (!credential) {
    el('login-error').textContent = '请输入访问令牌。'
    return
  }
  load(credential)
}
fetch('/api/info', {
  cache: 'no-store',
  credentials: 'same-origin',
  redirect: 'error',
  signal: AbortSignal.timeout(8000),
})
  .then((res) => (res.ok ? res.json() : null))
  .then((info) => {
    if (info?.sso) return mountSso(info.sso, load)
    if (info?.demo !== true) return
    demo = true
    el('demos').hidden = false
    el('login-hint').textContent = '演示环境使用合成数据。请选择一个角色体验。'
    for (const role of ['admin', 'reviewer', 'auditor']) {
      el('demo-' + role).onclick = () => load((el('demo-org').value === 'north' ? 'demo-north-' : 'demo-') + role)
    }
    document.querySelector('#login button').className = ''
    el('environment').textContent = '演示环境'
  })
  .catch(() => {})
