import { mountSso, ssoToken } from '/sso.js'
// Public shell. No token is read from the URL or persisted across calls.
const byId = id => document.getElementById(id)
const app = location.pathname.split('/').at(-1)
const tenant = byId('tenant')
const token = byId('token')
const input = byId('input')
const output = byId('output')
const status = byId('status')
const receipt = byId('receipt')
const trace = byId('trace')
const review = byId('review')
const controls = document.querySelector('fieldset')
const example = byId('example')
const messages = {
  INVALID_INPUT: '请检查输入内容和企业 ID。',
  DENIED: '请确认账号可访问该企业和应用，且企业、应用和发布版本均可用。',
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
const kinds = { agent: 'Agent', plugin: '插件', retrieve: '检索', branch: '分支', team: '多 Agent', subflow: '子流程', review: '人工复核' }

byId('app').textContent = app
document.title = app + ' · 企业应用'
tenant.value = new URLSearchParams(location.search).get('tenant') || ''
let demo = false
function reset() {
  status.textContent = '等待输入'
  status.className = ''
  output.textContent = '提交后在这里查看输出和执行步骤。'
  output.className = ''
  receipt.textContent = review.textContent = ''
  review.hidden = true
  trace.replaceChildren()
  token.value = input.value = ''
  byId('length').textContent = '0 / 2000'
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
  input.focus()
}
input.oninput = () => { byId('length').textContent = input.value.length + ' / 2000' }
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
  if (!input.value.trim()) return input.focus()
  const session = ssoToken() || token.value.trim()
  if (!session) return token.focus()
  const requestId = crypto.randomUUID()
  token.value = ''
  controls.disabled = true
  status.className = output.className = ''
  status.textContent = '运行中'
  output.textContent = '正在执行当前发布版本…'
  review.hidden = true
  trace.replaceChildren()
  receipt.textContent = '请求号 ' + requestId
  try {
    const response = await fetch('/api/apps/' + app + '/run', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(65000),
      headers: {
        Authorization: 'Bearer ' + session, 'X-Console-Tenant': tenant.value,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ input: input.value, requestId }),
    })
    const result = await response.json()
    if (!response.ok) {
      status.className = 'error'
      status.textContent = '未完成'
      output.textContent = response.status === 401 ? (ssoToken() ? '会话已过期，请刷新并重新登录。' : '令牌无效或已过期，请重新获取令牌。')
        : messages[result.code] || '未取得执行结果，请先按请求号核实业务状态。'
      return
    }
    if (result.requestId !== requestId) throw Error()
    status.textContent = result.approvalId ? '待复核' : '已完成'
    output.className = 'ready'
    output.textContent = result.output
    trace.replaceChildren(...result.trace.map(step => {
      const li = document.createElement('li')
      li.textContent = step.label + ' · ' + (kinds[step.kind] || step.kind)
      return li
    }))
    if (result.approvalId) {
      review.textContent = '当前输出为草稿，等待人工复核。审批单号 ' + result.approvalId
      review.hidden = false
    }
    receipt.textContent = '版本 v' + result.revision + ' · 请求号 ' + requestId
  } catch {
    status.className = 'error'
    status.textContent = '结果未知'
    output.textContent = '连接中断或响应超时，请先按请求号核实原记录，再决定是否重试。'
  } finally {
    controls.disabled = false
    if (matchMedia('(max-width: 720px)').matches) status.scrollIntoView({ block: 'start' })
  }
}
