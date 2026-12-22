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
const http = lookupType === 'http'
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
  if ((!single && !list && !http) || result.trace?.length !== 1 || result.trace[0].kind !== 'plugin') return
  let record
  try { record = JSON.parse(result.output) } catch { return }
  showRecord(record)
}
function showRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return
  if ((http || (list && Number.isInteger(record.page))) && Array.isArray(record.items)) {
    const rows = record.items
    if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return
    const scroll = document.createElement('div')
    scroll.className = 'list-scroll'
    const table = document.createElement('table')
    table.createCaption().textContent = (http ? '' : '第 ' + record.page + ' 页 · ') +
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
    id: '单号', title: '标题', amount: '金额', ticketId: '工单号', orderId: '订单号', expenseId: '报销单号',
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
  data.textContent = output.textContent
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
  if (http) resetHttp()
  else setMode('')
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
  if (http) {
    if (!httpForm) byId('run').requestSubmit()
    else (checking ? byId('submit') : byId('http-fields').querySelector('input,select') ?? byId('submit')).focus()
  } else if (list) (queryFields.values().next().value ?? byId('submit')).focus()
  else input.focus()
}
input.oninput = () => {
  byId('length').textContent = input.value.length + ' / ' + input.maxLength
  if ((single || !lookup.hidden) && output.classList.contains('ready')) clearResult()
}
lookupId.oninput = () => { if (output.classList.contains('ready')) clearResult() }
window.addEventListener('pagehide', reset)

let httpForm
let checking = false
let generation = 0
const httpFields = byId('http-fields')
const httpRequest = byId('http-request')
const confirmWrite = byId('http-confirm')
const submit = byId('submit')
const writeStates = new Map([
  ['pending_approval', ['待审批', '已提交申请，业务操作尚未执行。管理员审批后可按原请求号查询结果。']],
  ['running', ['核对中', '操作已批准，正在核对执行状态。请勿重复提交，需要时联系审批人查验回执。']],
  ['completed', ['已完成', '业务系统已确认执行结果。']],
  ['failed', ['未完成', '申请执行失败，请联系管理员核对原请求。']],
  ['rejected', ['已拒绝', '管理员已拒绝申请，未执行业务操作。']],
])

function resetHttp() {
  generation++
  httpForm = undefined
  checking = false
  httpRequest.value = ''
  confirmWrite.checked = false
  httpFields.replaceChildren()
  for (const id of ['http-editor', 'http-lookup']) byId(id).disabled = byId(id).hidden = true
  byId('http-refresh').hidden = byId('http-tabs').hidden = true
  byId('http-help').textContent = ''
  byId('http-version').textContent = '验证身份后加载当前已发布的表单'
  submit.textContent = '加载业务表单'
  controls.disabled = false
  byId('app').textContent = app
  document.title = app + ' · 企业应用'
}

function httpMode(history) {
  const write = httpForm.method !== 'GET' || !!httpForm.review
  const after = httpForm.review?.after
  const stages = after ? [after, ...(after.next ?? [])] : []
  byId('http-consent').querySelector('span').textContent = after
    ? '确认提交「' + httpForm.review.label + '」。' + (after.levels ?? 1) + ' 级审批，管理员终审通过后依次写入，每批最多 10 条。' +
      stages.map(stage => stage.app + (stage.compensate ? '（失败补偿 ' + stage.compensate.app + '）' : '（无补偿）')).join(' → ') +
      '。明确失败后按相反顺序处理已配置的补偿。' + (after.autoResume ? '中断后允许系统按原单自动恢复。' : '')
    : httpForm.review
    ? '确认将符合条件的记录合并提交「' + httpForm.review.label + '」。审批人可核对条数和已输出的记录编号。通过后只记录决定，不会写入业务系统。'
    : '已核对以上内容，确认提交审批。另一位管理员批准后才会执行业务操作。'
  checking = history
  byId('http-tabs').hidden = !write
  byId('http-editor').disabled = byId('http-editor').hidden = history
  byId('http-lookup').disabled = byId('http-lookup').hidden = !history
  byId('http-edit').setAttribute('aria-pressed', String(!history))
  byId('http-history').setAttribute('aria-pressed', String(history))
  byId('http-consent').hidden = !write
  confirmWrite.required = write && !history
  confirmWrite.checked = false
  byId('http-help').textContent = ''
  submit.textContent = history ? '查询审批进度' : httpForm.review ? '查询并提交审批' : write ? '提交审批申请' : '查询记录'
}
function renderHttpForm(form) {
  if (!form?.name || !Number.isSafeInteger(form.revision) || form.revision < 1 ||
      !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(form.method) ||
      !Array.isArray(form.fields) || form.fields.length > 32) throw Error()
  const fragment = document.createDocumentFragment()
  const types = new Map([['integer', '整数'], ['number', '数值'], ['string', '文本'], ['boolean', '是或否']])
  const labels = new Map(Object.entries({
    id: '单号', title: '标题', priority: '优先级', status: '状态', reason: '事由',
    amount: '金额', customerId: '客户编号', description: '说明', page: '页码', size: '每页条数',
  }))
  for (const { name, type, required } of form.fields) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(name) || !types.has(type) || typeof required !== 'boolean') throw Error()
    const label = document.createElement('label')
    const field = document.createElement(type === 'boolean' ? 'select' : 'input')
    label.htmlFor = field.id = 'http-field-' + name
    label.textContent = labels.has(name) ? labels.get(name) + ' · ' + name : name
    const hint = document.createElement('small')
    hint.textContent = (required ? '必填' : '选填') + ' · ' + types.get(type)
    label.append(hint)
    field.required = required
    if (type === 'boolean') field.append(new Option('请选择', ''), new Option('是', 'true'), new Option('否', 'false'))
    else if (type === 'string') {
      field.maxLength = 2000
      field.spellcheck = false
      if (required) field.pattern = '.*\\S.*'
    } else {
      field.type = 'number'
      field.step = type === 'integer' ? '1' : 'any'
      if (type === 'integer') {
        field.min = String(Number.MIN_SAFE_INTEGER)
        field.max = String(Number.MAX_SAFE_INTEGER)
      }
    }
    fragment.append(label, field)
  }
  if (!form.fields.length) fragment.append('此操作无需填写参数。')
  httpFields.replaceChildren(fragment)
  httpForm = form
  byId('app').textContent = form.name
  document.title = form.name + ' · 企业应用'
  byId('http-version').textContent = form.method + ' · ' + app + ' · 版本 v' + form.revision
  byId('http-refresh').hidden = false
  httpMode((form.method !== 'GET' || !!form.review) && !!httpRequest.value)
}

const executionPhases = {
  ready: ['待启动', '管理员已批准，尚未确认写入进度。请按原申请查询。'],
  running: ['写入待完成', '部分记录尚未确认结果。请保留请求号，稍后查询。'],
  waiting_receipt: ['待查原回执', '业务系统尚未确认结果。请联系原审批管理员核对回执，勿重复提交。'],
  compensating: ['正在补偿', '写入失败，正在逆序处理已成功的记录。请按原申请查询。'],
  completed: ['写入完成', '已收到全部记录的成功回执。'],
  failed: ['写入失败', '后续写入已停止，请联系管理员核对结果。'],
  compensated: ['已补偿', '写入失败，先前已成功的记录均已补偿。'],
  partially_compensated: ['部分补偿', '部分操作没有配置补偿。请联系管理员核对仍然生效的记录。'],
  compensation_failed: ['补偿失败', '部分已写入记录未能成功补偿，请联系管理员处理。'],
}
function showDecision(data, requestId) {
  const names = { pending: '待审批', approved: '已通过', rejected: '已驳回' }
  if (data.requestId !== requestId || data.approvalId !== requestId || !Object.hasOwn(names, data.status)) throw Error()
  status.textContent = names[data.status]
  status.className = data.status === 'pending' ? 'pending' : data.status === 'rejected' ? 'error' : ''
  output.className = 'ready'
  const exec = data.execution
  const title = '应用版本 v' + data.revision + ' · ' + data.count + ' 条记录'
  if (exec && data.status === 'approved') {
    const [phase, detail] = executionPhases[exec.phase]
    status.textContent = phase
    status.className = ['failed', 'compensation_failed', 'partially_compensated'].includes(exec.phase) ? 'error' : exec.phase === 'completed' ? '' : 'pending'
    output.textContent = ['审批已通过 · ' + title,
      ...(exec.stages ?? [exec]).map((stage, i) => '阶段 ' + (i + 1) + ' · ' + stage.app + ' 已写入 ' +
        stage.completed + '/' + stage.total + (stage.compensationApp ? ' · ' + stage.compensationApp + ' 已补偿 ' + stage.compensated : '')),
      exec.autoResume && ['waiting_receipt', 'ready', 'running', 'compensating'].includes(exec.phase)
        ? '已授权按原单自动恢复。请稍后按原号查回，若一直未完成请联系管理员，勿重复提交。' : detail].join('\n')
  } else if (exec) {
    output.textContent = title + '。' + (data.status === 'pending' ? '等待第 ' + ((data.approvedLevels ?? 0) + 1) + '/' + (exec.levels ?? 1) + ' 级审批，尚未写入。' : '申请已驳回，未写入业务系统。')
  } else output.textContent = title + '。审批决定不会触发外部写入。'
  review.textContent = '审批单号 ' + requestId
  review.hidden = false
  showReceipt(requestId, data.revision)
}

function showBatch(result) {
  const batch = result.httpOutcome
  if (!batch) return
  const details = []
  if (batch.omitted) details.push('达到循环上限，另有 ' + batch.omitted + ' 条未处理')
  if (batch.skippedErrors) {
    details.push('上游异常跳过 ' + batch.skippedErrors + ' 条，本次为部分结果')
    status.textContent = '部分完成'
    status.className = 'pending'
  }
  if (httpForm.review) {
    if (result.approvalId) {
      details.push('已提交「' + httpForm.review.label + '」，审批单号 ' + result.approvalId)
      if (httpForm.review.after) details.push('尚未写入，请按原请求号查询审批和执行进度')
      status.textContent = '待审批'
      status.className = 'pending'
    } else {
      details.push(batch.skippedErrors ? '结果不完整，未发起审批' : '没有匹配记录，未发起审批')
      httpRequest.value = ''
      httpMode(false)
    }
  }
  review.textContent = details.join('。')
  review.hidden = !details.length
}

function showWrite(data, requestId) {
  if (data?.requestId !== requestId || !writeStates.has(data.status) || typeof data.runId !== 'string') throw Error()
  const [label, message] = writeStates.get(data.status)
  status.textContent = label
  status.className = ['failed', 'rejected'].includes(data.status) ? 'error' : data.status === 'completed' ? '' : 'pending'
  output.className = 'ready'
  output.textContent = message
  if (data.status === 'completed' && data.result) {
    output.textContent = JSON.stringify(data.result)
    showRecord(data.result)
  }
  review.textContent = '审批单号 ' + data.runId
  review.hidden = false
}

async function httpCall(action) {
  if (controls.disabled || submit.disabled || !tenant.reportValidity()) return
  const session = ssoToken() || token.value.trim()
  if (!session) return token.focus()
  const turn = ++generation
  const requestId = action === 'form' ? undefined : action === 'status' ? httpRequest.value : crypto.randomUUID()
  const write = action === 'run' && (httpForm.method !== 'GET' || !!httpForm.review)
  const body = { requestId }
  if (action === 'run') {
    if (write && (checking || !confirmWrite.checked)) return
    const values = Object.create(null)
    for (const { name, type } of httpForm.fields) {
      const raw = byId('http-field-' + name).value.trim()
      if (raw) values[name] = type === 'string' ? raw : type === 'boolean' ? raw === 'true' : Number(raw)
    }
    body.input = JSON.stringify(values)
    if (body.input.length > 2000) {
      byId('http-help').textContent = '表单内容过长，请精简后再提交。'
      return
    }
    body.expectedRevision = httpForm.revision
    if (httpForm.review) body.confirmReview = true
    if (httpForm.review?.after) body.confirmExecution = true
  }
  // Keep only the request ID for follow-up. Even if the response is lost,
  // pressing Enter again can only ask for progress, never repeat the write.
  if (write) {
    httpRequest.value = requestId
    httpMode(true)
    for (const field of httpFields.querySelectorAll('input,select')) field.value = ''
  }
  token.value = ''
  controls.disabled = true
  clearResult()
  byId('http-help').textContent = ''
  if (requestId) showReceipt(requestId)
  status.textContent = action === 'form' ? '加载中' : write ? '提交中' : '查询中'
  output.textContent = action === 'form' ? '正在读取当前可用字段…' : write ? '正在提交审批申请…' : '正在查询…'
  try {
    const response = await post(action, session, body)
    const result = await response.json()
    if (turn !== generation) return
    if (!response.ok) {
      const hints = {
        INVALID_INPUT: '请核对字段类型、必填项和请求号格式。',
        REVISION_CONFLICT: '发布版本或请求号冲突，请核对原申请后刷新表单。',
        MISSING_RECEIPT: '尚未确认业务回执，请按原请求号查询。',
        INVALID_OUTPUT: '业务接口返回的内容未通过校验，请联系管理员。',
        ABORTED: '请求已中止，请按原请求号核对处理状态。',
        QUOTA_EXCEEDED: httpForm?.review?.after
          ? '请缩小处理范围。每批最多 10 条，且流程不能超出调用上限。' : messages.QUOTA_EXCEEDED,
      }
      status.className = 'error'
      status.textContent = '未完成'
      output.textContent = response.status === 401 ? (ssoToken() ? '请刷新并重新登录。' : '请重新输入有效令牌。')
        : hints[result.code] || messages[result.code] || '暂时无法完成请求，请联系管理员。'
      if (write) output.textContent += ' 请先查询原申请，避免重复提交。'
      return
    }
    if (action === 'form') {
      renderHttpForm(result)
      status.textContent = '表单已加载'
      output.textContent = checking ? '使用原请求号查询审批进度。'
        : result.review ? '只在查询有匹配记录且没有跳过异常时提交审批。' : result.method === 'GET' ? '查询后在这里查看业务数据。' : '提交后在这里查看原请求号和审批进度。'
    } else if (action === 'status') {
      if (httpForm.review) showDecision(result, requestId)
      else showWrite(result, requestId)
    }
    else {
      if (result.requestId !== requestId || result.revision !== httpForm.revision) throw Error()
      if (write && !httpForm.review) showWrite(JSON.parse(result.output), requestId)
      else {
        status.textContent = '已完成'
        output.className = 'ready'
        showOutput(result)
        showBatch(result)
      }
      showReceipt(requestId, result.revision)
    }
  } catch {
    if (turn !== generation) return
    status.className = 'error'
    status.textContent = write ? '结果未知' : '未完成'
    output.textContent = write ? '请保留原请求号，先查询审批进度，勿重复提交。' : '未能读取结果，请核对授权及网络连接后重试。'
  } finally {
    if (turn === generation) {
      controls.disabled = false
      if (action !== 'form' && matchMedia('(max-width: 720px)').matches) status.scrollIntoView({ block: 'start' })
    }
  }
}

if (http) {
  input.required = false
  input.hidden = input.previousElementSibling.hidden = document.querySelector('.checkpoint').hidden = true
  byId('http').hidden = false
  resetHttp()
  byId('http-refresh').onclick = () => httpCall('form')
  byId('http-edit').onclick = () => {
    if (!checking) return
    httpMode(false)
    if (httpRequest.value) byId('http-help').textContent = '新申请会产生新的请求号。请先确认原申请状态。'
  }
  byId('http-history').onclick = () => {
    httpMode(true)
    httpRequest.focus()
  }
  httpFields.oninput = () => {
    confirmWrite.checked = false
    byId('http-help').textContent = ''
    if (httpForm.method === 'GET' && output.classList.contains('ready')) clearResult()
  }
  httpRequest.oninput = clearResult
  window.addEventListener('studio-employee-logout', reset)
}

function post(action, session, body) {
  return fetch('/api/apps/' + app + '/' + action, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(65000),
    headers: {
      Authorization: 'Bearer ' + session, 'X-Console-Tenant': tenant.value,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

fetch('/api/info', { cache: 'no-store', credentials: 'same-origin', redirect: 'error' })
  .then(response => response.ok ? response.json() : null)
  .then(info => {
    if (info?.sso) {
      mountSso(info.sso)
      if (http && ssoToken() && !byId('submit').disabled) return httpCall('form')
      return
    }
    if (info?.demo !== true) return
    demo = true
    byId('demo').hidden = false
    byId('notice').textContent = http ? '演示使用合成数据。每次请求前可点「使用演示成员」填写一次性令牌。'
      : '仅使用合成数据。演示企业 ID 为 demo 或 north。'
    if (!tenant.value) tenant.value = 'demo'
    offerExample()
  }).catch(() => {})

byId('run').onsubmit = async event => {
  event.preventDefault()
  if (controls.disabled) return
  if (http) return httpCall(!httpForm ? 'form' : checking ? 'status' : 'run')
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
    const response = await post('run', session, {
      input: input.value, requestId, ...(checkpoint && { checkpoint }),
      ...(!lookup.hidden && lookupId.value && { lookupId: lookupId.value }),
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
