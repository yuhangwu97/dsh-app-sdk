import { mountSso, ssoToken } from '/sso.js'
// Public shell. No token is read from the URL or persisted across calls.
const byId = id => document.getElementById(id)
const app = location.pathname.split('/').at(-1)
const tenant = byId('tenant')
const token = byId('token')
const input = byId('input')
const lookup = byId('lookup')
const lookupId = byId('lookup-id')
// The URL only controls presentation. The server checks the active release and member grants.
const lookupType = new URLSearchParams(location.search).get('lookup')
const single = lookupType === 'single'
const list = /^listp?f?i?$/.test(lookupType)
const queryFields = new Map()
if (list) {
  const area = byId('list-inputs')
  area.hidden = false
  input.required = false
  input.hidden = input.previousElementSibling.hidden = true
  function add(name, title, maxLength) {
    const label = document.createElement('label')
    const field = document.createElement('input')
    label.textContent = title
    label.htmlFor = field.id = 'list-' + name
    field.maxLength = maxLength
    field.spellcheck = false
    field.oninput = () => { if (output.classList.contains('ready')) clearResult() }
    area.append(label, field)
    queryFields.set(name, field)
    return field
  }
  const flags = lookupType.slice(4)
  if (flags.includes('i')) add('id', '限定单号', 128).required = true
  if (flags.includes('f')) add('filter', '筛选值', 512).placeholder = '按管理员配置的条件筛选'
  if (flags.includes('p')) {
    const control = add('page', '页码', 7)
    control.type = 'number'
    control.min = '1'
    control.max = '1000000'
    control.value = '1'
    control.required = true
  }
  if (!queryFields.size) area.textContent = '查询当前用户有权读取的记录。'
}
function listQuery() {
  const query = {}
  for (const [key, control] of queryFields)
    if (control.value.trim()) query[key] = key === 'page' ? Number(control.value) : control.value.trim()
  return JSON.stringify(query)
}
if (single) {
  document.querySelector('label[for="input"]').textContent = '查询单号'
  input.rows = 1
  input.className = 'single'
  input.maxLength = 128
  input.spellcheck = false
  input.placeholder = '输入已获授权的单号'
  byId('length').textContent = '0 / ' + input.maxLength
}
lookup.hidden = !['order', 'expense', 'record'].includes(lookupType)
if (!lookup.hidden && lookupType !== 'expense')
  document.querySelector('label[for="lookup-id"]').textContent =
    lookupType === 'order' ? '本人订单号（可选）' : '本人单号（可选）'
function showBusiness(row) {
  byId('business').hidden = !row
  if (row && lookupType === 'record') {
    document.querySelector('#business h3').textContent = '本人业务查询结果'
    byId('business-status').textContent = Object.entries(row).map(([field, value]) => field + ' ' + (value ?? '—')).join(' · ')
    return
  }
  if (row) document.querySelector('#business h3').textContent = row.orderId ? '本人订单状态' : '本人报销进度'
  byId('business-status').textContent = row ? [
    '单号 ' + (row.orderId ?? row.expenseId ?? row.id), row.status,
    row.revision && '版本 ' + row.revision, row.reference && '回执 ' + row.reference,
  ].filter(Boolean).join(' · ') : ''
}
const output = byId('output')
// Render only the scalar values already returned to this employee.
function showOutput(result) {
  output.textContent = result.output
  if ((!single && !list) || result.trace?.length !== 1 || result.trace[0].kind !== 'plugin') return
  let record
  try { record = JSON.parse(result.output) } catch { return }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return
  if (list && Array.isArray(record.items) && Number.isInteger(record.page)) {
    const rows = record.items
    if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return
    const scroll = document.createElement('div')
    scroll.className = 'list-scroll'
    const table = document.createElement('table')
    table.createCaption().textContent = '第 ' + record.page + ' 页 · ' +
      (rows.length ? rows.length + ' 条记录' : '没有符合条件的记录')
    if (rows.length) {
      const keys = Object.keys(rows[0])
      const head = table.createTHead().insertRow()
      for (const key of keys) {
        const cell = document.createElement('th')
        cell.scope = 'col'
        cell.textContent = key
        head.append(cell)
      }
      const body = table.createTBody()
      for (const item of rows) {
        const row = body.insertRow()
        for (const key of keys) row.insertCell().textContent = item[key] ?? '—'
      }
    }
    scroll.append(table)
    output.replaceChildren(scroll)
    return
  }
  const entries = Object.entries(record)
  if (!entries.length || entries.some(([, value]) => value !== null && typeof value === 'object')) return
  const labels = new Map(Object.entries({
    id: '单号', ticketId: '工单号', expenseId: '报销单号', orderId: '订单号',
    category: '类别', status: '状态', progress: '进度', priority: '优先级',
    updatedAt: '更新时间', revision: '版本', reference: '回执',
  }))
  const fields = document.createElement('dl')
  for (const [key, value] of entries) {
    const name = document.createElement('dt')
    name.textContent = labels.get(key) ?? key
    const text = document.createElement('dd')
    text.textContent = value ?? '—'
    fields.append(name, text)
  }
  const raw = document.createElement('details')
  const title = document.createElement('summary')
  title.textContent = '查看返回的 JSON'
  const data = document.createElement('pre')
  data.textContent = result.output
  raw.append(title, data)
  output.replaceChildren(fields, raw)
}
const status = byId('status')
const receipt = byId('receipt')
const citations = byId('citations')
const citationList = byId('citation-list')
function showCitations(entries) {
  citationList.replaceChildren()
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (typeof entry?.id !== 'string' || !entry.id.trim() ||
          typeof entry.revision !== 'string' || !entry.revision.trim()) continue
      const row = document.createElement('li')
      const id = document.createElement('bdi')
      const revision = document.createElement('bdi')
      id.textContent = entry.id
      revision.textContent = entry.revision
      row.append(id, ' · 资料版本 ', revision)
      citationList.append(row)
    }
  }
  citations.hidden = !citationList.childElementCount
}
function showReceipt(requestId, revision) {
  const id = document.createElement('code')
  id.textContent = requestId
  receipt.replaceChildren((revision ? '版本 v' + revision + ' · ' : '') + '请求号 ', id)
}
const trace = byId('trace')
const review = byId('review')
const controls = document.querySelector('fieldset')
const example = byId('example')
const mode = byId('mode')
const original = byId('request-id')
const modes = {
  '': ['运行应用 →', '断点需由企业启用。普通运行不会保存进度。'],
  start: ['保存断点并运行 →', '加密保存中间结果。请保留请求号和原始输入，以便在 24 小时内恢复。'],
  pause: ['执行首层并暂停 →', '首层完成后保存断点。只有一层的应用会直接完成。'],
  status: ['查询进度', '请使用原凭据、原请求号与相同输入。查询不会执行节点。'],
  resume: ['继续执行 →', '将复用已保存的模型和插件结果，重新检查资料。后续步骤可能产生费用。'],
}
function setMode(value) {
  mode.value = value
  const existing = value === 'status' || value === 'resume'
  byId('original').hidden = original.disabled = !existing
  original.required = existing
  byId('submit').textContent = modes[value][0]
  byId('mode-hint').textContent = modes[value][1]
}
mode.onchange = () => setMode(mode.value)
setMode('')
const states = {
  paused: ['已暂停', '首层已完成。保留原输入和请求号，使用原凭据继续执行。'],
  ready: ['可恢复', '上次保存的步骤可复用。如原运行仍在进行，请等待它结束。'],
  unknown: ['等待核对', '步骤仍在执行或结果未知。请稍后查询，持续未确认时请联系管理员核对，勿重新提交。'],
  complete: ['已完成', '原运行已提交。本次查询不返回原输出，请按请求号核对业务结果。'],
  expired: ['断点已过期', '该断点无法继续。请先联系管理员核对已执行的外部操作。'],
}
const messages = {
  INVALID_INPUT: list ? '请检查页码、必填筛选值和单号格式。' : '请检查输入内容和企业 ID。使用 Dify 知识库时，请把问题缩短到 250 个字符以内。',
  DENIED: '请核对企业、应用、资料和单据的访问权限，以及当前发布版本。',
  REVISION_CONFLICT: '本次请求与已有记录冲突，请先按请求号确认原结果。',
  NOT_CONFIGURED: '该应用缺少服务端配置，请联系企业管理员。',
  INSUFFICIENT_EVIDENCE: '没有检索到可用资料，请尝试更明确的关键词。',
  QUOTA_EXCEEDED: '可用额度不足，请联系企业管理员。',
  TENANT_BUSY: '当前并发已满，请先按请求号核对已执行步骤。',
  MODEL_LIMIT: '模型请求受限或输出超长，请核对供应商限制和输出上限。',
  MODEL_UNAVAILABLE: '模型服务未正常响应，请联系管理员核对路由和服务状态。',
  INVALID_OUTPUT: '模型或工具返回的内容未通过校验，请联系管理员核对运行记录。',
  MISSING_RECEIPT: '模型缺少用量回执，可能已计费。请先按请求号核对，勿重复提交。',
  ABORTED: '调用超时或中止，已发出的请求仍可能计费。请先按请求号核对。',
}
const kinds = { map: '变量映射', agent: 'Agent', plugin: '插件', retrieve: '检索', knowledgeAnswer: '受保护知识问答', branch: '分支', team: '多 Agent', subflow: '子流程', review: '人工复核' }

byId('app').textContent = app
document.title = app + ' · 企业应用'
tenant.value = new URLSearchParams(location.search).get('tenant') || ''
let demo = false
function clearResult() {
  status.textContent = '等待输入'
  status.className = ''
  output.textContent = '提交后在这里查看输出和执行步骤。'
  output.className = ''
  receipt.textContent = review.textContent = ''
  review.hidden = true
  showCitations()
  showBusiness()
  trace.replaceChildren()
}
function reset() {
  clearResult()
  token.value = input.value = lookupId.value = original.value = ''
  for (const [key, field] of queryFields) field.value = key === 'page' ? '1' : ''
  setMode('')
  byId('length').textContent = '0 / ' + input.maxLength
}
const demoUsers = new Map([['demo', 'demo-member'], ['north', 'demo-north-member']])
function offerExample() {
  example.hidden = !demo || !demoUsers.has(tenant.value)
}
tenant.oninput = () => {
  reset()
  offerExample()
}
example.onclick = () => {
  token.value = demoUsers.get(tenant.value) || ''
  if (list) (queryFields.values().next().value ?? byId('submit')).focus()
  else input.focus()
}
input.oninput = () => {
  byId('length').textContent = input.value.length + ' / ' + input.maxLength
  if ((single || !lookup.hidden) && output.classList.contains('ready')) clearResult()
}
lookupId.oninput = () => { if (output.classList.contains('ready')) clearResult() }
window.addEventListener('pagehide', reset)

fetch('/api/info', { cache: 'no-store', credentials: 'same-origin', redirect: 'error' })
  .then(response => response.ok ? response.json() : null)
  .then(info => {
    if (info?.sso) return mountSso(info.sso)
    if (info?.demo !== true) return
    demo = true
    byId('demo').hidden = false
    byId('notice').textContent = '仅使用合成数据。演示企业 ID 为 demo 或 north。'
    if (!tenant.value) tenant.value = 'demo'
    offerExample()
  }).catch(() => {})

byId('run').onsubmit = async event => {
  event.preventDefault()
  if (controls.disabled) return
  if (list) input.value = listQuery()
  if (!input.value.trim()) return input.focus()
  const session = ssoToken() || token.value.trim()
  if (!session) return token.focus()
  const checkpoint = mode.value
  const requestId = checkpoint === 'status' || checkpoint === 'resume' ? original.value : crypto.randomUUID()
  if (checkpoint) original.value = requestId
  token.value = ''
  controls.disabled = true
  status.className = output.className = ''
  status.textContent = checkpoint === 'status' ? '查询中' : '运行中'
  output.textContent = checkpoint === 'status' ? '正在读取断点…' : '正在执行当前发布版本…'
  review.hidden = true
  showCitations()
  showBusiness()
  trace.replaceChildren()
  showReceipt(requestId)
  try {
    const response = await fetch('/api/apps/' + app + '/run', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(65000),
      headers: {
        Authorization: 'Bearer ' + session, 'X-Console-Tenant': tenant.value,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ input: input.value, requestId, ...(checkpoint && { checkpoint }),
        ...(!lookup.hidden && lookupId.value && { lookupId: lookupId.value }) }),
    })
    const result = await response.json()
    if (!response.ok) {
      status.className = 'error'
      status.textContent = '未完成'
      if (checkpoint) setMode('status')
      output.textContent = response.status === 401 ? (ssoToken() ? '会话已过期，请刷新并重新登录。' : '令牌无效或已过期，请重新获取令牌。')
        : checkpoint && result.code === 'INSUFFICIENT_EVIDENCE'
          ? '没有检索到可用资料。请用原输入查询断点，再联系管理员核对资料及阅读权限。'
          : messages[result.code] || '未取得执行结果，请先按请求号核实业务状态。'
      return
    }
    if (result.requestId !== requestId) throw Error()
    const progress = result.checkpoint
    if (progress && (checkpoint === 'status' || progress.status !== 'complete')) {
      const [label, hint] = states[progress.status]
      const resumable = progress.status === 'paused' || progress.status === 'ready'
      status.textContent = label
      const expires = resumable ? ' · 有效至 ' + new Date(progress.expiresAt).toLocaleString('zh-CN') : ''
      output.textContent = hint + '\n已保存 ' + progress.completed.length + ' 步' + expires +
        (progress.pending ? '\n待确认步骤 ' + progress.pending : '')
      trace.replaceChildren(...progress.completed.map(id => {
        const li = document.createElement('li')
        li.textContent = id + ' · 已完成'
        return li
      }))
      showReceipt(requestId, result.revision)
      setMode(resumable ? 'resume' : 'status')
      return
    }
    if (checkpoint) setMode('status')
    status.textContent = result.approvalId ? '待复核' : '已完成'
    output.className = 'ready'
    try { showOutput(result) }
    catch { output.textContent = result.output }
    trace.replaceChildren(...result.trace.map(step => {
      const li = document.createElement('li')
      const kind = kinds[step.kind] || step.kind
      li.textContent = step.label === kind ? kind : step.label + ' · ' + kind
      return li
    }))
    if (result.approvalId) {
      review.textContent = '当前输出为草稿，等待人工复核。审批单号 ' + result.approvalId
      review.hidden = false
    }
    showReceipt(requestId, result.revision)
    showCitations(result.citations)
    showBusiness(result.businessReceipt)
  } catch {
    status.className = 'error'
    status.textContent = '结果未知'
    if (checkpoint) setMode('status')
    output.textContent = '连接中断或响应超时，请先按请求号核实原记录，再决定是否重试。'
  } finally {
    controls.disabled = false
    if (matchMedia('(max-width: 720px)').matches) status.scrollIntoView({ block: 'start' })
  }
}
