import { connectorDesigner } from './designer.js'
import { mountPreview } from './preview.js'
import { managePanel } from './manage.js'
import { knowledgePanel } from './knowledge.js'
import { modelsPanel } from './models.js'

const by = id => document.getElementById(id)
const value = id => by(id).value.trim()
const node = (tag, text) => {
  const el = document.createElement(tag)
  if (text) el.textContent = text
  return el
}
let key = location.hash.slice(1)
history.replaceState(null, '', '/')
const fail = message => { throw new Error(message) }
async function request(path, payload = {}) {
  const response = await fetch('/api/' + path, {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    signal: AbortSignal.timeout(65000), body: JSON.stringify(['knowledge', 'business'].includes(path) ? { tenant: value('tenant'), ...payload } : payload),
  }).catch(() => fail('无法连接向导。请核对本机终端和链接有效期，保存超时时先检查 .studio。'))
  const data = await response.json()
  if (!response.ok) fail(data.error || '请求未完成。')
  return data
}
const steps = [
  ['企业与应用', '选择使用范围', '绑定管理账号、首位员工和应用。稍后可以为其他应用新增配置。'],
  ['知识库', '连接现有知识库', '文档、分块和索引继续保留在知识平台。可以先做只读核验。'],
  ['模型与预算', '选择模型路由', '费率按供应商合同填写。配置阶段不会发起模型调用。'],
  ['业务查询', '添加只读业务查询', '可选。按当前员工身份查询单据，回执不进入模型。'],
  ['确认保存', '核对接入范围', '保存后仍需部署，并在 Studio 审核、绑定和发布应用。'],
  ['', '本机配置已保存', '请从当前企业项目目录继续部署。'],
]
const ids = ['instance', 'knowledge', 'models', 'tools', 'review', 'done']
const slug = /^[a-zA-Z0-9_-]{1,64}$/
let index = 0, info, knowledge, models, designer, clearPreview, checkedDraft, busy = false
const connectorOnly = () => value('journey') === 'connector'
const order = () => connectorOnly() ? [0, 3, 4] : [0, 1, 2, 3, 4]
const context = () => ({ ...info, tenant: value('tenant'), app: value('app'), user: value('user') })
const required = (id, label) => value(id) || fail('请填写' + label + '。')
function profile() {
  const { tenant, app, user } = context()
  const admin = value('admin')
  if (![tenant, app, user, admin].every(id => slug.test(id))) fail('ID 须为 1–64 位字母、数字、下划线或短横线。')
  if (admin === user || admin === 'employee') fail('管理员必须与员工区分，且不能使用保留 ID employee。')
  if (!info.fresh) return
  const port = Number(value('port')), appPort = Number(value('appPort')), mode = value('mode')
  if (port === appPort || ![port, appPort].every(n => Number.isInteger(n) && n >= 1024 && n <= 65535))
    fail('请填写两个不同的本机端口，范围为 1024–65535。')
  const connectorOrigins = [...new Set(value('connectorOrigins').split(/\s+/).filter(Boolean))]
  if (connectorOrigins.length > 64 || connectorOrigins.some(url => !url.startsWith('https://') ||
      URL.parse(url)?.origin !== url || /(^|\.)example\.invalid\.?$/.test(new URL(url).hostname)))
    fail('请填写最多 64 个 HTTPS 来源，不含路径、末尾斜杠或演示域名。')
  const connectorDocumentOrigins = [...new Set(value('connectorDocumentOrigins').split(/\s+/).filter(Boolean))]
  if (connectorDocumentOrigins.length > 64 || connectorDocumentOrigins.some(url =>
      !url.startsWith('https://') || URL.parse(url)?.origin !== url || url.length > 2048))
    fail('文档站点最多 64 个，请填写 HTTPS 来源，不含路径或末尾斜杠。')
  const connectorIssuers = value('connectorIssuers').split(/\r?\n/).filter(s => s.trim()).map(line => {
    const [origin, endpoint, extra] = line.trim().split(/\s+/)
    const parsed = endpoint && URL.parse(endpoint)
    if (extra || !origin.startsWith('https://') || URL.parse(origin)?.origin !== origin || !parsed ||
        parsed.protocol !== 'https:' || parsed.origin + parsed.pathname !== endpoint || endpoint.length > 1024 ||
        !parsed.pathname.slice(1).split('/').every(p => /^[\w-][\w.-]{0,127}$/.test(p)))
      fail('每行请填写业务来源和完整 HTTPS 令牌地址，其中不能含参数。')
    return { origin, endpoint }
  })
  if (connectorIssuers.length > 64) fail('最多允许 64 个换票地址。')
  const data = { mode, port, appPort, tenant, admin, origin: '', publishOrigin: '', connectorOrigins, connectorDocumentOrigins, connectorIssuers }
  if (mode === 'production') {
    data.origin = value('origin')
    data.publishOrigin = value('publishOrigin')
    const valid = url => URL.parse(url)?.origin === url && url.startsWith('https://')
    if (![data.origin, data.publishOrigin].every(valid) || URL.parse(data.origin).hostname === URL.parse(data.publishOrigin).hostname)
      fail('管理端与员工端须为两个不同的 HTTPS 域名，请去掉末尾斜线。')
    const client = prefix => ({
      clientId: required(prefix + 'Id', 'Client ID'), clientSecret: required(prefix + 'Secret', 'Client Secret'),
      subject: required(prefix + 'Subject', '身份标识'),
    })
    data.sso = { console: client('console'), app: client('app') }
    if (data.sso.console.clientId === data.sso.app.clientId) fail('请为两个入口使用不同的 Client ID。')
    for (const name of ['issuer', 'authorizationEndpoint', 'tokenEndpoint', 'jwksUri']) {
      const url = URL.parse(value(name))
      if (!url || url.protocol !== 'https:' || url.search || url.hash || url.username || url.password)
        fail('请补全 HTTPS 身份源地址，去掉查询参数和账号信息。')
      data.sso[name] = value(name)
    }
  }
  return data
}
function addStaging() {
  const rows = by('staging-rows')
  if (rows.children.length + (info.stagingAliases?.length ?? 0) >= 64)
    return error('最多配置 64 个测试系统。')
  error()
  const row = by('staging-row').content.firstElementChild.cloneNode(true)
  const app = value('app')
  if (/^[a-z][a-z0-9_]{0,47}$/.test(app) && app !== 'demo') row.querySelector('[name="connectors"]').value = app
  const purpose = row.querySelector('[name="purpose"]')
  purpose.onchange = () => {
    const write = purpose.value === 'write'
    row.querySelector('[data-write-guidance]').hidden = !write
    row.querySelector('[data-token-name]').textContent = write ? '创建与清理专用测试令牌' : '只读测试令牌'
    const ids = row.querySelector('[name="connectors"]')
    ids.placeholder = write ? 'create_ticket, cancel_ticket' : 'customer_care'
    ids.value = write || !/^[a-z][a-z0-9_]{0,47}$/.test(app) || app === 'demo' ? '' : app
    row.querySelector('[name="token"]').value = ''
  }
  row.querySelector('button').onclick = () => {
    row.querySelector('[name="token"]').value = ''
    row.remove()
    error()
  }
  rows.append(row)
  row.querySelector('input').focus()
}
function stagingCredentials() {
  if (value('kind') !== 'online') return
  const aliases = new Set(info.stagingAliases)
  const rows = Array.from(by('staging-rows').children, (row, index) => {
    const field = name => row.querySelector('[name="' + name + '"]').value.trim()
    const prefix = '第 ' + (index + 1) + ' 个测试系统'
    const alias = field('alias'), baseURL = field('baseURL'), token = field('token'), authHeader = field('authHeader')
    if (!slug.test(alias) || aliases.has(alias)) fail(prefix + '需要未占用的凭据别名，可使用 1–64 位字母、数字、下划线或短横线。')
    aliases.add(alias)
    const connectors = [...new Set(field('connectors').split(/[\s,，]+/).filter(Boolean))]
    if (!connectors.length || connectors.length > 48 ||
        connectors.some(id => !/^[a-z][a-z0-9_]{0,47}$/.test(id) || id === 'demo'))
      fail(prefix + '需要 1–48 个连接器 ID，以小写字母开头，最多 48 位小写字母、数字或下划线。')
    const trialWrite = field('purpose') === 'write'
    if (trialWrite && connectors.length < 2) fail(prefix + '需同时授权创建和清理的子连接器 ID。')
    const url = URL.parse(baseURL)
    if (!url || !/^https:\/\/(?!\/)[^\\\s@?#\p{C}]+$/u.test(baseURL) ||
        value('connectorOrigins').split(/\s+/).includes(url.origin))
      fail(prefix + '需要与正式来源隔离的 HTTPS 服务地址，不能带账号、参数或锚点。')
    if (!(authHeader ? /^[!-~]+$/ : /^[a-zA-Z0-9._~+/-]+=*$/).test(token))
      fail(prefix + '需要有效测试凭据，去掉空格和 Bearer 前缀。')
    return { alias, baseURL, connectors, token, ...(trialWrite && { trialWrite }), ...(authHeader && { authHeader }) }
  })
  if (rows.some(row => row.trialWrite && rows.some(other => !other.trialWrite && other.token === row.token)))
    fail('请分别配置只读账号和创建清理专用账号，两者不能共用令牌。')
  if (!rows.length && (!info.fresh || !value('connectorOrigins')))
    fail('请添加测试系统。首次配置正式服务时，也可以返回上一步填写可信业务来源。')
  return rows.length ? rows : undefined
}
function business() {
  const kind = value('kind')
  if (kind === 'online') {
    if (!connectorOnly()) fail('请选择「只接业务系统」。')
    return
  }
  if (!kind) {
    if (connectorOnly()) fail('请选择业务连接方式。')
    return
  }
  const { app, user } = context()
  const id = value('toolId'), baseURL = value('baseURL')
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(id) || id === 'demo' || info.connectors?.includes(id))
    fail('请使用未占用的连接器 ID，以小写字母开头，最多 48 位小写字母、数字或下划线。')
  if (URL.parse(baseURL)?.protocol !== 'https:' || /[\\@?#]/.test(baseURL)) fail('请填写业务系统的 HTTPS 根地址。')
  const records = [...new Set(value('ids').split('\n').map(s => s.trim()).filter(Boolean))]
  if (!records.length || records.length > 1000 || records.some(s => !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}$/.test(s)))
    fail('请逐行填写 1–1000 个有效单号，最多 128 字符。')
  const token = required('token', '只读访问令牌')
  const authHeader = kind === 'openapi' && value('authHeader')
  if (authHeader ? !/^[!-~]+$/.test(token) : !/^[a-zA-Z0-9._~+/-]+=*$/.test(token))
    fail('请填写不含空格和 Bearer 前缀的只读访问令牌。')
  return { kind, id, name: required('toolName', '连接器名称'), apps: [app], revision: '1', baseURL,
    grants: [{ user, ids: records }], token, ...(authHeader && { authHeader }), ...(kind === 'openapi' && designer.read()) }
}
function draft() {
  const { app, user } = context()
  const resources = connectorOnly() ? {} : { source: knowledge.read(), ...models.read() }
  return { app, user, profile: profile(), ...resources, connector: business(),
    ...(value('kind') === 'online' && { onlineOnly: true, stagingCredentials: stagingCredentials() }) }
}
function error(message = '') {
  by('error').textContent = message
  by('error').hidden = !message
}
function show(step) {
  error()
  index = step
  if (step !== 4) checkedDraft = undefined
  const flow = order()
  by('progress').textContent = step === 5 ? '配置已写入' : '步骤 ' + (flow.indexOf(step) + 1) + ' / ' + flow.length
  document.querySelector('h1').textContent = step === 3 ? '业务连接器设计器' : steps[step][1]
  by('intro').textContent = step === 3 ? '选择在线设计，或在本机预先配置单条或列表查询。' : steps[step][2]
  by('journey').disabled = step !== 0
  by('connector-intro').hidden = !connectorOnly()
  by('manage').hidden = true
  ids.forEach((id, i) => { by(id).hidden = step !== i })
  Array.from(document.querySelector('nav').children).forEach((btn, i) => {
    btn.hidden = !flow.includes(i)
    btn.disabled = i >= step
    if (i === step) btn.setAttribute('aria-current', 'step')
    else btn.removeAttribute('aria-current')
    btn.firstChild.textContent = step > i ? '✓' : flow.indexOf(i) + 1
  })
  if (step === 1) knowledge.refresh()
  if (step === 2) models.refresh()
  if (step === 3 && value('kind') === 'openapi') designer.refresh()
  by('prev').hidden = step === 0
  by('next').textContent = step === 4 ? '保存到本机' : step === 3 ? '校验配置并预览' : '下一步 →'
  document.querySelector('footer').hidden = step === 5
  window.scrollTo(0, 0)
}
function review(data, { source, route, connector, budget, stagingCredentials = [] }) {
  const selected = route ?? info.routes.find(row => row.id === data.route)
  const rates = selected?.rates
  const money = micros => '¥' + (micros / 1e6).toFixed(6).replace(/\.?0+$/, '')
  const list = document.querySelector('#review dl')
  list.replaceChildren()
  for (const [label, detail] of [
    ['部署方式', value('mode') === 'local' ? '本机私有' : '企业生产 · OIDC'],
    data.stagingOnly ? ['企业', data.tenant] : ['企业 / 应用', data.tenant + ' / ' + data.app],
    !data.stagingOnly && ['授权员工', data.user],
    source && ['知识来源', knowledge.summary() + ' · ' + data.ref],
    source && ['知识库', source.baseURL + ' · ' + source.datasetId +
      (source.scope === 'documents' ? ' · ' + source.grants[0].documents.length + ' 份文档' : '')],
    !source && !data.stagingOnly && ['应用类型', '独立业务查询 · 不调用模型'],
    source && ['模型路由', models.summary() + ' · ' + data.route],
    selected && ['模型 ID', selected.model + (selected.baseURL ? ' · ' + selected.baseURL : '')],
    rates && ['每百万 Token', '输入 ¥' + rates.inputPerMillion + ' · 输出 ¥' + rates.outputPerMillion +
      (rates.cachedInputPerMillion === undefined ? '' : ' · 缓存 ¥' + rates.cachedInputPerMillion)],
    budget && ['账期预算', budget.period + ' · 总额 ' + money(budget.ceiling) + ' · 单次预占 ' + money(budget.reserve) +
      (budget.limits ? ' · 应用限额 ' + money(budget.limits[0].max) : '')],
    ['业务接入', data.stagingOnly ? '仅追加测试系统，员工与应用授权保持不变' : data.onlineOnly ? '部署后在线配置认证和业务接口' : connector ? connector.name + ' · connector-' + connector.id + ' · ' + connector.grants[0].ids.length + ' 张授权单据' : '未启用'],
    ...stagingCredentials.map(({ alias, baseURL, connectors, authHeader, trialWrite }) =>
      [(trialWrite ? '测试创建与清理 · ' : '只读测试凭据 · ') + alias, baseURL + ' · ' + (authHeader || 'Bearer') + ' · ' + connectors.join('、')]),
    connector && ['业务系统', connector.baseURL + ' · ' + (connector.authHeader || 'Bearer')],
    data.hosts?.length && ['在线连接器许可来源', data.hosts.join('、')],
    data.documentHosts?.length && ['文档网址许可来源', data.documentHosts.join('、')],
    data.issuers?.length && ['独立令牌服务', data.issuers.map(r => r.origin + ' → ' + r.endpoint).join('、')],
    connector?.operationId && ['读取接口', 'GET ' + Object.keys(connector.spec.paths)[0] + ' · ' + connector.operationId],
    connector?.owner && ['归属字段', '企业 ' + connector.owner.tenant + ' · 员工 ' + connector.owner.user + ' · 单号 ' + connector.owner.id],
    connector?.outputs && ['员工可见字段', connector.outputs.map(row => row.field === row.alias ? row.alias : row.field + ' → ' + row.alias).join('、')],
    ['保存方式', info.fresh ? '新建 .studio 部署目录' : '备份现有配置并追加资源，保留原授权'],
  ].filter(Boolean)) list.append(node('dt', label), node('dd', detail))
  by('approved').checked = false
}
function finish(data) {
  key = ''
  const staged = !!checkedDraft?.stagingCredentials?.length
  const list = node('ol')
  for (const text of [
    !data.liveStaging && !data.liveKnowledge && '运行 npm run deploy。仅在确认目标环境、数据库与配置后部署。',
    data.liveKnowledge && '撤权已写入实时授权文件。使用被撤权员工和其他获权员工分别测试同一链接。',
    data.liveStaging && (data.operation === 'restore'
      ? '已还原所选测试凭据。只有宿主启动时已加载的相同授权会在下次读取时生效。'
      : '本次轮换或移除已保存，无需重启。宿主下一次读取时使用新配置，请复核联调和巡检状态。'),
    data.impact && data.impact.configuredApps.length > 0 &&
      '配置涉及的应用：' + data.impact.configuredApps.join('、') + '。实际受影响的已发布版本请在重新部署后的发布中心确认。',
    data.impact && (!data.impact.requiresRepublish ? '同等权限的密钥轮换无需重新发布应用。请先确认新密钥生效，再在上游停用旧密钥。'
      : data.impact.requiresRebind ? '已删除的来源须先换绑。只重新发布发布中心标出受影响的应用。'
      : '只重新发布发布中心标为知识源变更的应用。撤权员工不得继续使用旧链接。'),
    data.saved && !data.impact && !data.liveStaging && !data.liveKnowledge && (data.kind === 'staging' ? '更新宿主配置后请复核测试别名 ' + data.id + ' 的联调与巡检状态。'
      : '本次只更新了资源 ' + data.id + '。重新部署后请复核受影响应用的授权与版本。'),
    !data.saved && !data.stagingOnly && (data.mode === 'local' ? '在 .studio/sessions.json 查看管理端 console 和员工端 app 令牌。' : '在管理端使用已绑定的企业账号登录，确认员工 ' + data.user + ' 已激活。'),
    staged && '在「连接器市场」导入接口文档，核对主流程连接器 ID，在测试联调时按系统选择已授权的凭据别名。',
    checkedDraft?.stagingCredentials?.some(row => row.trialWrite) && '在主流程点击「测试写入与清理」。请确认测试成员已获所需应用授权，逐项核对创建与清理范围。',
    data.onlineOnly && '在「连接器市场」选择模板或新建 HTTP 连接器，填入应用 ID ' + data.app + '，配置认证、请求、返回字段和成员范围。',
    data.onlineOnly && !data.hosts?.length && '当前只配置了测试系统。发布前仍需由宿主许可正式来源并配置独立的正式凭据。',
    data.onlineOnly && data.hosts?.length && '核验并发布连接器，选择同时批准该版本，在已批准卡片上创建业务应用。',
    data.ref && '在应用市场安装「制度问答」，填写应用 ID ' + data.app + '。已有同名应用时直接打开。',
    data.ref && '安装窗口选择知识来源 ' + data.ref + ' 和模型路由 ' + data.route + '。已安装的应用可在「Agent 编排」和「模型与成本」调整。',
    data.connector && '到连接器市场批准 connector-' + data.connector +
      (data.ref ? '，在附加查询中选择它。' : '，点击「创建查询应用」，选择应用 ID ' + data.app + '。已有同名应用可在编排中添加对应插件节点。'),
    !data.impact && !data.liveKnowledge && data.kind !== 'staging' && !data.stagingOnly && (!data.onlineOnly || data.hosts?.length) && '保存草稿，到发布中心核对配置，再发布并用员工身份核验。',
    data.connector && 'OpenAPI 接口可在连接器市场在线编辑。发布在线版本后，请以在线配置为准。'
  ].filter(Boolean)) list.append(node('li', text))
  by('done').append(list)
  show(5)
  if (data.liveStaging) by('intro').textContent = '仅更新了测试凭据 ' + data.id + '。已发出的请求不受影响。'
  for (const id of [...ids.slice(0, 5), 'manage']) by(id).replaceChildren()
  document.querySelector('nav').hidden = false
  document.querySelector('footer').hidden = true
  for (const btn of document.querySelector('nav').children) btn.disabled = true
}

async function advance() {
  if (busy) return
  error()
  try {
    if (index === 0) {
      const p = profile()
      if (connectorOnly() && p?.connectorOrigins.length && !by('kind').dataset.chosen) {
        by('kind').value = 'online'
        chooseBusiness()
      }
    }
    else if (index === 1) {
      const source = knowledge.read()
      if (info.refs?.includes(source.ref)) fail('此来源引用已存在，请更换引用。')
    } else if (index === 2) models.read()
    else {
      if (index === 4 && !by('approved').checked) fail('请先确认上述接入范围和计费设置。')
      const body = index === 4 ? checkedDraft : draft()
      busy = true
      by('next').disabled = true
      const result = await request(index === 3 ? 'check' : 'save', body)
      if (index === 4) return finish(result)
      review(result, body)
      checkedDraft = body
    }
    show(order()[order().indexOf(index) + 1])
  } catch (e) { error(e.message) }
  finally { busy = false; by('next').disabled = false }
}

function setup() {
  const local = value('mode') === 'local'
  by('identity').hidden = !info.fresh || local
  by('ports').hidden = !info.fresh
  by('local-note').hidden = !local
  if (info.fresh) {
    by('user').disabled = local
    if (local) by('user').value = 'employee'
  }
  by('workspace-name').textContent = (info.fresh ? '新建' : '追加配置') + ' · ' + (local ? '本机私有' : '企业生产')
}
function chooseBusiness() {
  const type = value('kind')
  const order = type === 'order'
  clearPreview?.()
  by('online-note').hidden = type !== 'online'
  by('staging').hidden = type !== 'online'
  by('read-note').hidden = type === 'online'
  by('business').hidden = !type || type === 'online'
  by('mapping').hidden = type !== 'openapi'
  by('contract').hidden = type === 'openapi'
  if (type === 'openapi') {
    by('toolId').value = 'ticket'
    by('toolName').value = '本人工单查询'
    by('token').value = by('ids').value = by('baseURL').value = ''
    by('ids').placeholder = 'T-1001'
    designer?.refresh()
    return
  }
  by('toolName').value = order ? '本人订单状态' : '本人报销进度'
  by('toolId').value = type
  by('token').value = by('ids').value = by('baseURL').value = ''
  by('ids').placeholder = order ? 'SO-2026-001' : 'BX-2026-001'
  by('contract').textContent = 'GET /tenants/{tenant}/users/{user}/' + (order ? 'orders/{orderId}' : 'expenses/{expenseId}') +
    '。响应须包含实际归属 tenant、user、' + (order ? 'orderId' : 'expenseId') + ' 以及 status、revision、reference。'
}
let probeVersion = 0
async function probe() {
  if (busy) return
  const version = ++probeVersion
  const message = by('probe-result')
  try {
    const connector = business()
    if (!confirm(connector.pageSize
      ? '将向所填业务地址发送只读凭据并读取列表第一页，核对每条记录的归属和权限。确认请求？'
      : '将向所填业务地址发送只读凭据和第一张单号，核对当前员工及单据归属。确认请求？')) return
    busy = true
    by('probe').disabled = true
    message.textContent = '正在核验…'
    const { user } = context()
    await request('business', { connector, user, id: connector.grants[0].ids[0] })
    if (version !== probeVersion) return
    message.textContent = '已通过本次归属与字段核验，单据内容未返回浏览器。'
    message.className = 'ok'
  } catch (e) {
    if (version === probeVersion) { message.textContent = e.message; message.className = 'error' }
  }
  finally { busy = false; by('probe').disabled = false }
}
async function changeJourney() {
  const manage = value('journey') === 'manage'
  document.querySelector('nav').hidden = manage
  by('manage').hidden = !manage
  if (manage) {
    error()
    by('instance').hidden = true
    document.querySelector('footer').hidden = true
    by('progress').textContent = '配置维护'
    document.querySelector('h1').textContent = '管理已有资源'
    by('intro').textContent = '轮换访问凭据、撤销权限或恢复某项资源。已保存的密钥不会显示。'
    await managePanel({ root: by('manage'), request, done: finish })
    return
  }
  by('manage').replaceChildren()
  by('kind').options[0].disabled = connectorOnly()
  const online = by('kind').querySelector('option[value="online"]')
  online.disabled = online.hidden = !(info.fresh || info.canStage) || !connectorOnly()
  if (online.disabled && value('kind') === 'online') {
    by('kind').value = ''
    chooseBusiness()
  }
  by('trusted').open = info.fresh && connectorOnly()
  if (connectorOnly() && !value('kind')) {
    by('kind').value = 'openapi'
    chooseBusiness()
  }
  show(0)
}
try {
  info = await request('info')
  by('trusted').hidden = !info.fresh
  if (!info.fresh) {
    by('connector-intro').textContent = info.canStage ? '新增测试系统时，下一步选择「在线设计」。此操作只授权测试凭据，不新增员工应用访问权限。'
      : '此实例尚未启用在线连接器，添加测试系统前请先配置宿主密钥。'
    by('online-note').textContent = '本次仅追加测试系统。员工、应用和正式来源授权均保持不变。'
    const manage = by('journey').options[2]
    manage.disabled = manage.hidden = false
    for (const name of ['tenant', 'admin', 'mode']) {
      by(name).value = info[name]
      by(name).disabled = true
    }
    const select = node('select')
    for (const user of info.users) select.append(new Option(user, user))
    select.id = 'user'
    by('user').replaceWith(select)
  }
  steps.slice(0, 5).forEach(([label], i) => {
    const button = node('button')
    button.append(node('b'), label)
    button.onclick = () => { if (!busy && i < index) show(i) }
    document.querySelector('nav').append(button)
  })
  by('journey').onchange = changeJourney
  by('mode').onchange = setup
  by('kind').onchange = () => { by('kind').dataset.chosen = 'yes'; chooseBusiness() }
  by('tools').oninput = by('instance').oninput = () => {
    probeVersion++
    if (!by('instance').hidden) clearPreview?.()
    by('probe-result').textContent = ''
    by('probe-result').className = ''
  }
  by('probe').onclick = probe
  by('add-staging').onclick = addStaging
  by('prev').onclick = () => { if (!busy) show(order()[order().indexOf(index) - 1]) }
  by('next').onclick = advance
  setup()
  knowledge = knowledgePanel({ root: by('knowledge'), context, request })
  models = modelsPanel({ root: by('models'), context, request })
  const builder = by('builder')
  designer = connectorDesigner({ root: builder, context, request })
  clearPreview = mountPreview({ root: by('preview'), builder, context, request, designer })
  if (info.connectorOnly) {
    by('journey').value = 'connector'
    by('app').value = 'tickets'
  }
  by('loading').hidden = true
  by('workspace').hidden = false
  await changeJourney()
} catch (e) { by('loading').textContent = e.message }
window.addEventListener('pagehide', () => {
  key = ''
  checkedDraft = undefined
  for (const input of document.querySelectorAll('input[type="password"]')) input.value = ''
})
