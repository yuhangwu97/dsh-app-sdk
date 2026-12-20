import { routeSummary, serviceFields } from './http-services.js'
import { openHttpAssist } from './http-assist.js'
import { authFields, authLabel } from './http-auth.js'
import { pendingActions, actionCredentials, writeApplication, sandboxReport } from './http-bundle.js'
import { groupDialog } from './http-group.js'
import { trialPanel } from './http-trial.js'
import { httpStaging } from './http-staging.js'
import { openHttpDebug } from './http-debug.js'
import { httpDialogue } from './http-dialogue.js'
import { httpDesigner } from './http-designer.js'
import { httpTemplates } from './http-templates.js'
import { openHttpMarket } from './http-market.js'
import { afterSummary, httpReview, probeFields } from './connector-review.js'
import { connectorDesigner } from './connector-designer.js'
import { mountPreview } from './connector-preview.js'

const marks = { openapi: 'API', demo: 'A41', expense: '报', order: '单', feishu: '飞', dingtalk: '钉', wecom: '企', gitea: 'Git', http: 'GET', postgres: 'PG' }
const samples = { expense: 'BX-2026-001', order: 'SO-2026-001', feishu: 'REPLACE_THIS_WITH_DOCX_ID', dingtalk: 'zhangsan', wecom: '8', http: 'A41', gitea: '42' }
const instructions = {
  openapi: '点击「新建连接器」，导入 OpenAPI 3.0 / 3.1，或用脱敏响应手动生成接口。选择 GET、映射字段、配置凭据和数据范围，核验草稿后在线发布。首次部署可运行 npm run connectors。',
  demo: '先批准，再到应用市场安装「单据状态查询」。发布后用员工身份输入 A41，仅读取本机示例单据。',
  expense: '使用财务系统的只读凭据。按成员授权单号，财务接口还须返回匹配的企业、员工和单号。可在受保护知识问答中选用。',
  order: '按成员授权订单号。订单系统须核对实际归属，返回 tenant、user、orderId、status、revision 和 reference。批准后可在受保护知识问答中选用。',
  feishu: '向应用授予文档读取权限，并确认可访问指定新版文档。填写文档的 document_id，知识库节点需先换取文档编号。',
  dingtalk: '使用具备成员信息读权限的企业应用。输入普通账号的 userId。请在出口与链路追踪中屏蔽 access_token。',
  wecom: '使用可查看目标部门的企业应用凭据。输入数字部门 ID。请在出口与链路追踪中屏蔽 access_token。',
  gitea: '绑定仓库所有者、仓库名称与最小只读凭据。只接受当前仓库的工单编号。',
  http: '目标必须支持按 ID 查询单条记录，返回含同名字符串 id 的 JSON 对象。请限制网络出口，仅允许审核过的服务。',
  postgres: '通过自建宿主传入只读连接池与资源授权回调。视图须提供文本列 tenant_id、reader_id、id 及批准的输出字段。',
}

const demoOrigin = 'https://example.invalid'
const scopeNames = { self: '获权用户本人', users: '指定成员', records: '指定成员及单号', members: '按部门和角色授权' }
const sources = { id: '查询单号', tenant: '当前企业', user: '当前员工', constant: '固定值', page: '页码', offset: '起始位置', size: '每页条数', filter: '筛选词' }
const versions = [['draft', '草稿'], ['live', '在线'], ['previous', '上一版']]
const activationHint = '发布时可一并批准并更新应用，也可分步审核。无需重启。'
const withdrawalHint = '当前授权将撤销。使用此连接器的正式版本会下线，仅灰度使用时会撤回灰度。'
const demoHint = '内存演示使用合成工单，无需令牌。点击「载入示例」配置 getTicket，或点击「载入列表示例」配置 listTickets。'
const manageErrors = {
  __proto__: null,
  DENIED: '核对管理员权限、成员授权及返回记录的归属。',
  INVALID_INPUT: '请核对配置、查询输入及宿主许可的服务地址。',
  INVALID_OUTPUT: '接口返回的数据未通过映射和归属校验。',
  REVISION_CONFLICT: '版本冲突。请刷新并核对连接器、成员权限与应用发布状态后再操作。',
  NOT_CONFIGURED: '请联系服务管理员核对在线连接器配置。',
  QUOTA_EXCEEDED: '连接器配置超出容量限制。',
  MISSING_RECEIPT: '还有业务流程或回执待核对。请到「审批收件箱」继续原流程，独立写入请到「写入审批与回执」查回。',
  TOOL_FAILED: '请核对接口状态和读取权限。',
  ABORTED: '请求超时，请刷新并核对结果后再操作。',
}

export function sameConnectorContext(before, after) {
  const snapshot = ({ tenant, actor, role, members, policy, apps, studio, connectors, connectorVault, connectorHosts, connectorDocumentOrigins, connectorSources, connectorIssuers, connectorStagingSources, connectorReleases }) =>
    JSON.stringify([tenant, actor, role, members, policy, apps.map(({ held, spent, ...app }) => app),
      studio, connectors, connectorVault, connectorHosts, connectorDocumentOrigins, connectorSources, connectorIssuers, connectorStagingSources,
      // Ignore changing counters and polling times, but never replace another
      // administrator's monitor or canary under a stale dialog.
      connectorReleases?.filter(r => r.watch || r.canary || r.observation).map(r => [r.id, r.owner, r.watch, r.canary?.revision, !!r.observation])])
  return before.role === 'admin' && after.role === 'admin' && snapshot(before) === snapshot(after)
}

function endpointLabel(config) {
  const req = config.plan?.request
  return req ? req.method + ' ' + req.path : 'GET ' + Object.keys(config.spec.paths)[0]
}
function isWrite(config) { return !!config?.plan && config.plan.request.method !== 'GET' }
const preSteps = plan => plan?.steps ?? (plan?.before ? [plan.before] : [])
function isList(config) {
  if (config.plan) return [...preSteps(config.plan), config.plan.request].some(s => s.list || s.when && !s.when.otherwise)
  if (config.array === true || config.pageSize !== undefined) return true
  let schema = Object.values(config.spec?.paths ?? {})[0]?.get?.responses?.['200']?.content?.['application/json']?.schema
  while (schema?.type === 'object') {
    const properties = Object.values(schema.properties ?? {})
    if (properties.length !== 1) return false
    schema = properties[0]
  }
  return schema?.type === 'array'
}

function mappingOf(designer) {
  const { spec, operationId, inputs, owner, outputs, pageSize } = designer.read()
  return { spec, operationId, inputs, owner, outputs, ...(pageSize !== undefined && { pageSize }) }
}

function outputNames(mapping) {
  return mapping.outputs.map(({ field, alias }) => field === alias ? field : field + ' → ' + alias)
}

function sample(kind) {
  if (kind === 'openapi') return 'npm run connectors'
  if (kind === 'demo') return 'A41 → {"id":"A41","category":"差旅报销","status":"已提交"}'
  if (kind === 'postgres') return [
    "{ kind: 'postgres', id: 'claims', name: '报销状态',",
    "  revision: '1', apps: ['claims'], reader: readPool,",
    "  schema: 'reporting', view: 'claims', fields: ['status'],",
    "  authorize: (who, id) => grants.canRead(who, id) }",
  ].join('\n')
  const record = kind === 'expense' ? { name: '本人报销进度', app: 'claims', baseURL: 'https://finance.example.org/api' }
    : kind === 'order' ? { name: '本人订单状态', app: 'support', baseURL: 'https://orders.example.org/api' } : null
  const extra = record ? { baseURL: record.baseURL }
    : kind === 'http' ? { baseURL: 'https://api.example.org', path: '/claims/{id}', fields: ['status'] }
    : kind === 'gitea' ? { baseURL: 'https://git.example.org', owner: 'company', repo: 'support' } : {}
  return JSON.stringify({
    kind, id: record ? kind : 'lookup', name: record?.name ?? '企业查询',
    revision: '1', apps: [record?.app ?? 'my-app'],
    grants: [{ user: 'employee', ids: [samples[kind]] }], token: '<仅在服务端填写>', ...extra,
  }, null, 2)
}

export function connectors({ state, admin, node, button, edit, textInput, field, idInput, designConnector, manageConnector, probeSaved, demoStep, refresh, flash, roles }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const online = Array.isArray(state.connectorVault)
  if (!admin() || (!state.connectors && !online)) return box('panel empty', '连接器市场仅向企业管理员开放。')
  const { grants, installed, plugins } = state.studio
  const entries = (state.connectors ?? []).map(row => {
    const plugin = row.binding && plugins.find(p => p.id === row.binding.plugin && p.available)
    const status = !plugin ? '待接入' : grants.includes(plugin.id) ? '已批准' : '待批准'
    const uses = steps => plugin && steps?.some(step => (step.plugin ?? step.lookup) === plugin.id)
    const affected = installed.filter(app => uses(app.publishedSteps) || uses(app.canary?.steps))
    return { ...row, plugin, status, affected }
  })
  // Offer only independent, live, approved write actions. Bind by app identifier,
  // never by URL or draft connector. The server rechecks access and pins releases.
  const publishedWrites = installed.flatMap(app => {
    const plugin = app.publishedSteps?.length === 1 && app.publishedSteps[0].plugin
    if (!app.published || app.canary || !plugin || !grants.includes(plugin) ||
        !state.apps.some(item => item.id === app.id && item.enabled)) return []
    const config = state.connectorVault?.find(row => 'connector-' + row.id === plugin)?.live?.config
    const step = config?.plan?.request
    if (!step || step.method === 'GET' || !config.plan.receiptPath || !config.apps.includes(app.id)) return []
    return [writeApplication(config, app.id)]
  })
  const writeApps = publishedWrites.filter(r => !r.flowOwner)
  const root = box('cx-market')
  const liveFeedback = node('p', 'cx-live-feedback')
  liveFeedback.setAttribute('role', 'status')
  const roleName = role => roles?.[role] ?? role
  const search = node('input')
  search.type = 'search'
  search.placeholder = '搜索名称、类型或字段'
  search.setAttribute('aria-label', search.placeholder)
  const filter = node('select')
  filter.setAttribute('aria-label', '连接器状态')
  filter.add(new Option('全部状态', ''))
  for (const label of ['已批准', '待批准', '待接入']) filter.add(new Option(label, label))
  const tabs = box('cx-tabs')
  let category = ''
  const count = hint('')
  count.setAttribute('aria-live', 'polite')
  const results = box('cx-grid')
  const tabItems = ['', ...new Set(entries.map(item => item.category))]
  for (const id of tabItems) {
    const tab = button(id || '全部', () => { category = id; draw() })
    tabs.append(tab)
  }
  function showDialog(dialog) {
    root.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
  }

  function managedSubmit({ dialog, controls, close, submit, message, payload, success, retryProbe }) {
    let busy = false
    let accepted = false
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
    submit.onclick = async () => {
      if (busy || accepted) return
      message.classList.remove('error')
      message.textContent = ''
      let action
      try { action = payload() }
      catch (error) {
        message.classList.add('error')
        message.textContent = error.message
        return
      }
      busy = controls.disabled = close.disabled = submit.disabled = true
      message.textContent = action.type === 'probe' ? '正在核验已保存的草稿…' : '正在提交…'
      let receipt
      const check = retryProbe?.()
      try {
        const result = await manageConnector({ ...action, version: state.version })
        if (result?.ok === false || (action.type === 'probe' &&
            (result?.ok !== true || !Number.isSafeInteger(result.count) || result.count < 0))) throw Error()
        receipt = success(result)
        accepted = true
        if (check) {
          message.textContent = '已保存，正在复验第 ' + check.debugStep + ' 步及上游依赖…'
          try {
            const report = await probeSaved(check, result.version)
            const skipped = report.trace.reduce((n, item) => n + (item.skippedErrors ?? 0), 0)
            const count = report.trace.reduce((n, item) => n + item.calls, 0)
            receipt = '修复草稿已保存。第 ' + check.debugStep + ' 步复验返回 ' + report.count + ' 条，共调用 ' + count + ' 次。' +
              (skipped ? '跳过异常 ' + skipped + ' 条，请继续核对。' : '发布前仍需核验完整流程。')
          } catch (error) {
            receipt = '修复草稿已保存。' + (error.message === 'REVISION_CONFLICT' ? '版本已变化，未确认复验结果。' :
              (error.step ? '第 ' + error.step + ' 步未通过复验。' : '未确认复验结果。')) + '请打开逐节点调试检查。'
          }
        }
        message.textContent = '操作已完成，正在刷新配置…'
        await refresh()
        const stale = root.isConnected
        if (stale) receipt += ' 请刷新页面并核对最新版本。'
        liveFeedback.textContent = receipt
        flash?.(receipt, stale)
        if (dialog.open) dialog.close()
      } catch (error) {
        const fallback = action.type === 'probe' ? '请核对成员权限、输入及接口状态。' : '请先刷新并核对最新配置后再操作。'
        const code = error?.code ?? error?.message
        const reason = error?.trace?.some(t => t.responseDrift) ? '未找到唯一可信的响应层级，请核对新版文档与记录归属。' :
          manageErrors[code] ?? fallback
        message.classList.add('error')
        message.textContent = accepted ? receipt + ' 请关闭窗口并刷新页面。'
          : code === 'REVISION_CONFLICT' ? reason
          : (action.type === 'probe' ? (error.step ? '第 ' + error.step + ' 步核验未通过。' : '核验未通过。') : manageErrors[code] && code !== 'ABORTED' ? '操作未完成。' : '未能确认操作结果。') + reason
      } finally {
        busy = controls.disabled = close.disabled = false
        submit.disabled = accepted
      }
    }
  }

  function liveFields(saved, template, http = false) {
    const config = (saved?.draft ?? saved?.live ?? saved?.previous)?.config
    const prior = (saved?.draft ?? saved?.live)?.config
    const hosts = state.connectorHosts ?? []
    const demo = hosts.includes(demoOrigin)
    const id = node('input')
    id.maxLength = 48
    id.value = saved?.id ?? template?.id ?? (http ? '' : demo ? 'tickets' : '')
    id.readOnly = Boolean(saved)
    const name = textInput(config?.name ?? template?.name ?? (http ? '' : demo ? '工单查询' : ''))
    name.maxLength = 60
    const apps = node('input')
    apps.value = config?.apps.join('、') ?? template?.app ?? (http ? '' : demo ? 'ticket' : '')
    const base = node('input')
    base.type = 'url'
    base.maxLength = 2048
    base.placeholder = 'https://api.example.org'
    base.value = config?.baseURL ?? template?.systems?.main?.baseURL ?? (demo ? demoOrigin : hosts.length === 1 ? hosts[0] : '')
    const auth = authFields({ node, field, button, config, prior, base, id, http, demo, grants: state.connectorSources, issuers: state.connectorIssuers })
    const mode = node('select', '', ...Object.entries(scopeNames).map(([value, label]) => new Option(label, value)))
    mode.value = config?.access.mode ?? 'self'
    const users = node('textarea')
    users.rows = 2
    users.value = config?.access.users?.join('\n') ?? ''
    const ids = node('textarea')
    ids.rows = 2
    ids.value = config?.access.ids?.join('\n') ?? ''
    const userField = field('成员 ID', users, '使用成员管理中的 ID，多个值用逗号或换行分隔。')
    const idField = field('允许查询的单号', ids, '列表内每个单号都必须获准，任意一条未获准将拒绝整页。')
    const members = state.members ?? []
    const selectedRoles = config?.access.roles ?? []
    const memberRoles = [...new Set([...members.map(member => member.role), ...selectedRoles])].filter(role => role !== 'auditor').sort()
    const roleScope = box('cx-role-picker', node('strong', '', '允许查询的 Studio 角色'),
      memberRoles.length ? undefined : hint('成员管理中暂无可选角色。'))
    const roleChecks = memberRoles.map(role => {
      const check = node('input')
      check.type = 'checkbox'
      check.checked = selectedRoles.includes(role)
      check.value = role
      const count = members.filter(member => member.role === role && member.active !== false).length
      roleScope.append(node('label', '', check, roleName(role) + ' · ' + count + ' 位启用成员'))
      return check
    })
    const selectedDepartments = config?.access.departments ?? []
    roleScope.append(node('strong', '', '允许查询的部门'), hint('至少选择一项。两组同时选择时，员工必须同时满足角色和部门条件。'))
    const departmentChecks = [...new Set([...members.map(member => member.department), ...selectedDepartments])].filter(Boolean).map(department => {
      const check = node('input')
      check.type = 'checkbox'
      check.checked = selectedDepartments.includes(department)
      check.value = department
      roleScope.append(node('label', '', check, department))
      return check
    })
    const values = text => [...new Set(text.trim().split(/[\s,，、]+/u).filter(Boolean))]
    const originOf = value => URL.canParse(value) ? new URL(value).origin : ''
    function sync() {
      userField.hidden = !['users', 'records'].includes(mode.value)
      idField.hidden = mode.value !== 'records'
      roleScope.hidden = mode.value !== 'members'
    }
    mode.onchange = sync
    sync()
    const fields = node('section', 'cx-live-fields', node('h3', '', http ? '主系统 · 在线接入配置' : '在线接入配置'),
      box('cx-live-form-grid', field('连接器 ID', id), field('名称', name),
        field('应用 ID', apps, '多个应用 ID 用逗号或空格分隔。'), field('服务地址', base, '只接受宿主许可的 HTTPS 地址。')),
      auth.fields,
      hosts.length ? hint('宿主许可来源 · ' + hosts.join('、')) : hint('宿主尚未配置许可来源。'),
      demo ? node('p', 'hint', http ? '本机演示仅处理合成记录，不发送网络请求。' : demoHint) : undefined,
      field('数据授权范围', mode), userField, idField, roleScope)
    function draft(mapping, preview = false) {
      const connectorId = id.value.trim()
      if (!/^[a-z][a-z0-9_]{0,47}$/.test(connectorId) || connectorId === 'demo')
        throw Error('连接器 ID 须以小写字母开头，只能包含小写字母、数字和下划线，最多 48 位。')
      if (!saved && state.connectorVault.some(row => row.id === connectorId)) throw Error('此连接器 ID 已存在，请在在线列表中编辑。')
      const title = name.value.trim()
      if (!title) throw Error('请填写连接器名称。')
      const appIds = values(preview && !apps.value.trim() ? connectorId : apps.value)
      if (!appIds.length || appIds.some(value => !/^[a-zA-Z0-9_-]{1,64}$/.test(value))) throw Error('请填写有效的应用 ID。')
      const baseURL = preview ? '' : base.value.trim()
      const origin = originOf(baseURL)
      if (!preview && (!/^https:\/\/[^\\\s@?#]+$/.test(baseURL) || !hosts.includes(origin))) throw Error('请填写宿主许可的 HTTPS 地址。')
      const example = origin === demoOrigin
      if (!preview && example && (baseURL !== demoOrigin || !mapping.plan && !['getTicket', 'listTickets'].includes(mapping.operationId)))
        throw Error('请使用 ' + demoOrigin + ' 和内置样例 getTicket 或 listTickets。')
      if (mode.value === 'records' && mapping.plan?.request.method === 'POST')
        throw Error('新建记录没有已有单号，请按成员或部门授权。')
      const access = { mode: mode.value }
      if (!userField.hidden) {
        access.users = values(users.value)
        if (!access.users.length || access.users.some(value => !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(value)))
          throw Error('请填写有效的成员 ID。')
      }
      if (mode.value === 'records') {
        access.ids = values(ids.value)
        if (!access.ids.length || access.ids.some(value => !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(value)))
          throw Error('请填写有效的授权单号。')
      }
      if (mode.value === 'members') {
        const roleIds = roleChecks.filter(check => check.checked).map(check => check.value)
        const departments = departmentChecks.filter(check => check.checked).map(check => check.value)
        if (!roleIds.length && !departments.length) throw Error('请至少选择一个角色或部门。')
        if (roleIds.length) access.roles = roleIds
        if (departments.length) access.departments = departments
      }
      // A staging preview reads only the public plan and its access policy.
      // Production endpoints and every credential control stay untouched.
      if (preview) return { kind: 'openapi', id: connectorId, name: title, apps: appIds, ...mapping, access }
      const { token: credential, metadata } = auth.read()
      return { type: 'draft', id: connectorId,
        config: { kind: 'openapi', id: connectorId, name: title, apps: appIds, baseURL, ...mapping, access, ...metadata,
          ...(config?.flowOwner && { flowOwner: config.flowOwner }) },
        ...(credential && { token: credential }) }
    }
    return { fields, config, prior, id, base, draft, auth, app: () => values(apps.value)[0] }
  }

  function design(saved) {
    const dialog = node('dialog', 'cx-designer')
    const title = saved ? '编辑在线连接器' : online ? '新建在线连接器' : 'OpenAPI 连接器设计器'
    dialog.setAttribute('aria-label', title)
    const builder = box('')
    const preview = box('cx-preview')
    const live = online ? liveFields(saved) : undefined
    const context = () => ({ tenant: state.tenant, user: 'employee', app: live?.app() ?? 'tickets' })
    const request = async (method, payload) => {
      try { return await designConnector({ method, ...payload }) }
      catch (error) {
        if (method === 'preview') throw Error('样例未通过。请核对返回字段、企业与员工归属、单号和接口约束。')
        throw error
      }
    }
    const designer = connectorDesigner({ root: builder, context, request })
    mountPreview({ root: preview, builder, context, request, designer })
    const message = node('p', 'hint cx-live-message')
    message.setAttribute('role', 'status')
    const download = button('导出映射草稿', () => {
      try {
        const mapping = mappingOf(designer)
        const inputs = mapping.inputs.map(({ name, from }) => ({ name, from }))
        const json = JSON.stringify({ format: 'dsh.connector/1', ...mapping, inputs }, null, 2)
        const link = node('a')
        link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
        link.download = mapping.operationId + '.connector.json'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1500)
        message.classList.remove('error')
        message.textContent = '已导出映射。请在部署主机运行 npm run connectors，导入此文件并填写凭据、固定值和授权范围。'
      } catch (error) {
        message.classList.add('error')
        message.textContent = error.message
      }
    }, online ? '' : 'primary')
    const close = button('关闭', () => dialog.close(), 'compact')
    const save = live ? button('保存草稿', null, 'primary') : undefined
    const controls = node('fieldset', 'cx-live-controls', live?.fields, builder, preview,
      hint('导出文件包含接口路径、字段与映射规则，请按内部资料保管。'),
      live ? hint('保存只更新草稿。核对后可在线发布。' + activationHint)
        : hint('服务地址、凭据、固定值和员工授权需在部署主机填写。'),
      box('actions', download, save))
    dialog.append(box('sheet',
      box('cx-header', node('h2', '', title), close),
      node('p', 'hint', '请使用脱敏的 OpenAPI 文档配置只读 GET。样例预览使用模拟员工 employee。'), controls, message))
    if (live) managedSubmit({ dialog, controls, close, submit: save, message,
      payload: () => live.draft(mappingOf(designer)), success: () => '草稿已保存，可核验并在线发布。' + activationHint })
    showDialog(dialog)
    if (live?.config) {
      controls.disabled = true
      Promise.resolve().then(() => designer.loadPreset({ format: 'dsh.connector/1', ...live.config }))
        .then(result => { if (result === false) throw Error() })
        .catch(() => {
          message.classList.add('error')
          message.textContent = '未能载入已保存的映射。请关闭窗口重试，或重新导入 OpenAPI 文档并核对映射。'
        }).finally(() => { controls.disabled = false })
    }
  }
  const trials = trialPanel({ state, node, button, field, showDialog, manageConnector, refresh, probeMember })
  const staging = httpStaging({ state, node, button, field, showDialog, manageConnector, designConnector, refresh, flash, probeMember })
  function designHttp(saved, template, focusAuth = false, focusStep, check) {
    const dialog = node('dialog', 'cx-designer cx-http')
    const title = saved ? '编辑 HTTP 连接器' : '新建 HTTP 连接器'
    dialog.setAttribute('aria-label', title)
    const close = button('关闭', () => dialog.close(), 'compact')
    const live = liveFields(saved, template, true)
    if (template?.auth) live.auth.applyRecommendation(template.auth.selection)
    const builder = box('')
    const save = button('保存草稿', null, 'primary')
    const message = node('p', 'hint cx-live-message')
    message.setAttribute('role', 'status')
    const systems = serviceFields({ state, node, field, button, live, template })
    const jump = button('配置系统与认证', () => live.fields.scrollIntoView({ block: 'start' }), 'compact')
    const drafts = template?.drafts ?? []
    const related = saved ? state.connectorVault.flatMap(r =>
      r.draft?.config.flowOwner === saved.id && !r.live && !r.previous ? [writeApplication(r.draft.config, r.id)] : []) : []
    const writeApps = [...publishedWrites.filter(a => !a.flowOwner || a.flowOwner === saved?.id), ...related, ...drafts]
    const credentials = actionCredentials({ state, node, field, button, drafts })
    const previewTest = button('测试环境联调', () => {
      try {
        const config = live.draft({ plan: editor.read() }, true)
        staging.preview(config, editor)
      } catch (error) {
        message.classList.add('error')
        message.textContent = error.message
      }
    }, 'compact')
    let sandbox
    const rehearse = button('流程沙箱', () => sandbox.panel.scrollIntoView({ block: 'center' }), 'compact')
    function reset() {
      message.textContent = ''
      if (!sandbox) return
      const current = editor.snapshot()
      credentials.sync(current)
      previewTest.hidden = current.request.method !== 'GET'
      rehearse.hidden = !current.review?.after
      sandbox.invalidate(!rehearse.hidden)
    }
    const editor = httpDesigner({ root: builder, writeApps, services: systems.services, primaryLabel: systems.primaryLabel,
      onServicesChange: systems.onServicesChange, plan: live.config?.plan ?? template?.plan,
      onChange: reset, onDocument: systems.onDocument })
    sandbox = sandboxReport({ node, button, designConnector, apps: writeApps, read: editor.read, snapshot: editor.snapshot })
    reset()
    systems.bind(editor)
    const controls = node('fieldset', 'cx-live-controls',
      template?.auth ? node('p', 'hint', '来自文档 · ' + Object.values(template.systems).map(s => s.label + ' / ' + s.auth.label).join('，') +
        '。请核对实际服务地址、认证和授权应用。' + (template.auth.warnings.join(' '))) : null,
      httpDialogue({ state, writeApps, node, button, field, editor, designConnector }),
      builder, sandbox.panel, live.fields, systems.panel, credentials.panel,
      hint('保存不会调用上游。写操作发布后，员工提交申请，企业管理员逐笔审批。'))
    const rerun = Object.assign(node('input'), { type: 'checkbox' })
    if (check) {
      rerun.onchange = () => { save.textContent = rerun.checked ? '保存并复验' : '保存草稿' }
    }
    dialog.append(box('sheet', box('cx-header', node('h2', '', title), box('actions', previewTest, rehearse, jump, close)), controls,
      box('cx-http-footer', box('', check ? node('label', 'cx-repair-consent', rerun,
        '用 ' + check.user + ' 的原调试参数复验第 ' + check.debugStep + ' 步和上游接口，仅调用 GET，不提审或发布。') : null, message), save)))
    managedSubmit({ dialog, controls, close, submit: save, message,
      retryProbe: () => rerun.checked ? check : undefined,
      payload: () => credentials.complete(systems.complete(live.draft({ plan: editor.read() }))),
      success: result => result.prepared?.length ? '已保存主流程和 ' + result.prepared.length +
        ' 项专用操作。请选择「核验并发布整组」。' : 'HTTP 草稿已保存。请先核验，再批准发布。' })
    showDialog(dialog)
    if (!sandbox.panel.hidden) sandbox.execute()
    if (focusAuth) live.auth.focus()
    else if (focusStep !== undefined) editor.selectStep(focusStep)
  }
  const review = httpReview({ state, node, button, showDialog, manageConnector, refresh, flash })
  // An opt-in shortcut for the in-memory Studio only. Each step uses the
  // normal versioned admin command. Never replace an existing app or draft.
  const sampleActions = demoStep && state.connectorHosts?.includes(demoOrigin) && !state.policy.paused
    ? httpTemplates.filter(t => ['create_ticket', 'cancel_ticket', 'create_task', 'cancel_task'].includes(t.id) &&
      !state.connectorVault?.some(row => row.id === t.id) && !state.apps.some(app => app.id === t.app)) : []
  function prepareExample() {
    const dialog = node('dialog', 'cx-dialog')
    const close = button('取消', () => dialog.close())
    const status = node('p', 'hint', '仅在当前演示租户创建、批准并发布下列独立应用。不会访问外部系统，不会发出工单。')
    const submit = button('确认创建并发布', async () => {
      if (submit.disabled) return
      submit.disabled = close.disabled = true
      let version = state.version, failed = false
      async function step(path, data) {
        const result = await demoStep(path, { ...data, version })
        if (result.version !== version + 1) throw Error('REVISION_CONFLICT')
        version = result.version
        return result
      }
      try {
        for (const { id, name, plan } of sampleActions) {
          status.textContent = '正在配置演示应用 · ' + name
          await step('/api/connectors', { type: 'draft', id, config: {
            kind: 'openapi', id, name, apps: [id], baseURL: demoOrigin, access: { mode: 'self' }, plan,
          } })
          await step('/api/connectors', { type: 'publish', id, activate: true })
          const saved = await step('/api/action', { type: 'install', id, template: 'connector-lookup',
            connector: 'connector-' + id, name, budget: 0 })
          const app = saved.studio.installed.find(a => a.id === id)
          await step('/api/action', { type: 'flow', id, steps: app.steps, publish: true })
        }
      } catch { failed = true }
      dialog.close()
      await refresh()
      flash(failed ? '演示配置未全部完成，请核对已保存的草稿和应用。' :
        '演示操作已发布。请点「从文档生成 → 载入多文档示例 → 填入审批续跑示例」。', failed)
    }, 'primary')
    dialog.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault() })
    dialog.append(box('sheet', node('h2', '', '准备审批续跑示例'), status,
      ...sampleActions.map(t => node('p', '', t.name + ' · ' + t.plan.request.method + ' · ' + t.app)),
      box('actions', close, submit)))
    showDialog(dialog)
  }
  const generate = () => openHttpAssist({ state, writeApps, node, field, button, showDialog, designConnector,
    apply: template => designHttp(undefined, template) })
  const market = privateId => openHttpMarket({ node, button, showDialog, designConnector, privateId,
    vault: state.connectorVault, apply: template => designHttp(undefined, template) })
  if (online) root.append(liveList())
  else root.append(box('panel cx-intro', box('', node('strong', '', '接入已有业务系统'),
    hint('导入 OpenAPI，映射身份与输出字段，先用样例核对结果。')), button('设计连接器', () => design(), 'primary')))
  root.append(box('cx-tools', tabs, box('cx-filters', search, filter)), box('cx-summary', count,
    hint('服务端保管凭据。业务写入需逐笔审批。')), results)

  function versionSummary(snapshot) {
    if (!snapshot.time) return snapshot.revision + ' · 首次部署配置，在线发布后在此管理'
    return [snapshot.revision, snapshot.actor, new Date(snapshot.time).toLocaleString('zh-CN')].join(' · ')
  }

  function accessSummary({ mode, users, ids, roles, departments }) {
    return [scopeNames[mode], users?.join('、'), ids?.join('、'), roles?.map(roleName).join('、'), departments?.join('、')].filter(Boolean).join(' · ')
  }

  function showDiff(row) {
    const title = '配置差异 · ' + row.id
    const dialog = node('dialog', 'cx-dialog cx-diff')
    dialog.setAttribute('aria-label', title)
    const snapshots = versions.filter(([slot]) => row[slot]).map(([slot, label]) => ({ label, ...row[slot] }))
    const visible = value => value || '—'
    const mappingInputs = (inputs, index) => inputs.map(p => (p.in ? p.in + ' · ' : '') + p.name + ' ← ' +
      (p.from === 'previous' ? '第 ' + (p.sourceStep ?? index) + ' 步' : sources[p.from] ?? (p.from === 'input' ? '员工输入' : p.from)) +
      (['input', 'previous'].includes(p.from) ? ' ' + p.value : '')).join('、')
    const attributes = [
      ['名称', config => config.name],
      ['应用', config => config.apps.join('、')],
      ['服务地址', config => config.baseURL],
      ['接口认证', authLabel],
      ['跨系统调用', c => routeSummary(c).join('；'), c => [c.services, routeSummary(c)]],
      ['目标接口', endpointLabel],
      ['前置查询', c => preSteps(c.plan).map((s, i) =>
        '第 ' + (i + 1) + ' 步' + (s.independent ? '（独立起点）' : '') + ' · ' + s.path).join('；'), c => preSteps(c.plan)],
      ['条件分支', c => c.plan && [...preSteps(c.plan), c.plan.request].map(({ when }, i) =>
        when && ('第 ' + (i + 1) + ' 步 · ' + [when, ...(when.extra ?? [])].map(r => r.field + ' / ' + r.op)
          .join(when.mode === 'any' ? ' 或 ' : ' 且 ') + ' · ' + (when.otherwise || '过滤'))).filter(Boolean).join('、'),
        c => c.plan && [...preSteps(c.plan), c.plan.request].map(s => s.when)],
      ['逐条处理', c => c.plan && [...preSteps(c.plan), c.plan.request].map((s, i) =>
        (s.eachLimit || s.onError) && ('第 ' + (i + 1) + ' 步 · ' + (s.eachLimit ? '前 ' + s.eachLimit + ' 条' : '全部') +
          (s.onError ? ' · 跳过 500 / 502 / 503' : ' · 异常终止'))).filter(Boolean).join('、')],
      ['异常重试', c => c.plan && [...preSteps(c.plan), c.plan.request].flatMap((s, i) =>
        s.retry ? ['第 ' + (i + 1) + ' 步 · 最多重试 ' + s.retry + ' 次'] : []).join('、')],
      ['审批标题', c => c.plan?.review?.label],
      ['批准后执行', c => c.plan?.review?.after && JSON.stringify(c.plan.review.after)],
      ['回执查回', c => c.plan?.receiptPath],
      ['业务类型', config => isWrite(config) ? '审批后执行' : isList(config) ? '列表查询' + (config.pageSize ? ' · 每页 ' + config.pageSize + ' 条' : '') : '单条查询'],
      ['参数映射', c => c.plan ? [...preSteps(c.plan), c.plan.request].map((s, i) =>
        '第 ' + (i + 1) + ' 步 · ' + mappingInputs(s.params, i)).join('；') : mappingInputs(c.inputs),
        c => c.plan ? [...preSteps(c.plan), c.plan.request].map(s => s.params) : c.inputs],
      ['归属核对', c => Object.values(c.plan?.request.owner ?? c.owner).join(' / ')],
      ['可见字段', c => c.plan ? c.plan.request.outputs.map(p => p.field + ' → ' + p.alias + ' · ' + p.transform).join('、') : outputNames(c).join('、')],
      ['授权范围', config => accessSummary(config.access)],
      ['接口文档', c => c.plan ? 'HTTP · ' + (c.plan.request.responsePath || '响应根节点') : 'OpenAPI ' + c.spec.openapi, c => c.plan ?? c.spec],
    ]
    const column = (tag, scope, ...content) => {
      const cell = node(tag, '', ...content)
      if (scope) cell.scope = scope
      return cell
    }
    const body = node('tbody', '', ...attributes.map(([label, display, compare = display]) => {
      const changed = new Set(snapshots.map(({ config }) => JSON.stringify(compare(config)))).size > 1
      return node('tr', changed ? 'cx-diff-changed' : '',
        column('th', 'row', label + (changed ? ' · 有变化' : '')),
        ...snapshots.map(({ config }) => column('td', null, visible(display(config)))))
    }))
    const table = node('table', '', node('thead', '', node('tr', '', column('th', 'col', '配置项'),
      ...snapshots.map(snapshot => column('th', 'col', node('strong', '', snapshot.label), hint(versionSummary(snapshot)))))), body)
    dialog.append(box('sheet', node('h2', '', title),
      node('p', 'hint', '可核对接口、映射和授权范围。固定值仅标记差异，令牌由服务端保管。'),
      box('cx-diff-table', table), box('actions', button('关闭', () => dialog.close()))))
    showDialog(dialog)
  }

  function probeMember(draft) {
    const members = (state.members ?? []).filter(member => member.active !== false && (isWrite(draft) || draft.plan?.review ? member.role === 'member' : member.role !== 'auditor'))
    const candidates = members.filter(member => draft.access.users ? draft.access.users.includes(member.id)
      : draft.access.roles ? draft.access.roles.includes(member.role) : true)
    return candidates.find(item => item.role === 'member' && (!draft.access.departments || draft.access.departments.includes(item.department))) ?? candidates[0]
  }

  function liveAction(row, type) {
    const draft = row.draft?.config
    const verbs = { publish: '发布', rollback: '回滚', disable: '停用', discard: '丢弃草稿', probe: '核验已保存草稿' }
    const impacts = {
      publish: '草稿将成为在线版本。' + (row.live ? '当前在线版本将留作上一版。' + withdrawalHint : '') + activationHint,
      rollback: '上一版将成为新的在线版本。' + (row.live ? withdrawalHint : '') + activationHint,
      disable: '停止此连接器的在线调用。' + withdrawalHint + (row.draft ? '已保存的草稿会保留。处理草稿后，可回滚恢复当前配置。' : '当前在线配置可通过回滚恢复。'),
      discard: '删除已保存的草稿及其待发布配置。' + (row.live || row.previous ? '其余已保存版本仍可在列表中查看。' : '此连接器将从在线列表移除。'),
      probe: (state.connectorHosts?.includes(demoOrigin) ? '以指定成员身份使用内存合成记录核验已保存的草稿。'
        : '以指定成员身份对已保存的草稿发起一次只读 GET。请确认允许访问该接口。') + '通过后仅显示通过归属校验的记录条数。',
    }
    if (isWrite(draft)) impacts.probe = '仅核对成员与业务参数，不发送写请求，不会创建审批单。'
    else if (preSteps(draft?.plan).length && !state.connectorHosts?.includes(demoOrigin)) impacts.probe = '将执行 ' + (preSteps(draft.plan).length + 1) + ' 步查询，含列表展开时最多发起 24 次 GET。仅返回执行统计。'
    const unsettled = state.connectorWrites?.some(item => item.id === row.id && item.status === 'running')
    if (unsettled && ['publish', 'rollback', 'disable'].includes(type)) {
      flash('请先到「写入审批与回执」核对当前版本的未决请求，再切换版本。', true)
      return
    }
    const receipts = {
      publish: '连接器已发布。' + activationHint,
      rollback: '连接器已回滚。' + activationHint,
      disable: '连接器已停用。',
      discard: '已丢弃草稿。',
    }
    const title = verbs[type] + ' · ' + row.id
    const target = { publish: row.draft, probe: row.draft, discard: row.draft, rollback: row.previous, disable: row.live }[type]
    const apps = entries.find(item => item.binding?.plugin === 'connector-' + row.id)?.affected ?? []
    const dialog = node('dialog', 'cx-dialog cx-live-action')
    dialog.setAttribute('aria-label', title)
    const message = node('p', 'cx-live-message')
    message.setAttribute('role', 'status')
    const submit = button(type === 'probe' ? '确认并核验' : '确认' + verbs[type], null, 'primary')
    const close = button('取消', () => dialog.close())
    const controls = node('fieldset', 'cx-live-controls', node('p', '', impacts[type]),
      hint('目标版本 · ' + versionSummary(target)), hint('配置应用 · ' + target.config.apps.join('、')),
      ...routeSummary(target.config).map(hint),
      target.config.plan?.review ? hint('人工审批 · ' + target.config.plan.review.label +
        (target.config.plan.review.after ? '。核验只检查映射。员工提交并通过审批后执行。' +
          afterSummary(target.config.plan.review.after)
          : '。核验不发起审批。发布后员工须确认送审，审批只记录决定，不会写入外部系统。')) : undefined,
      type === 'probe' && !target.config.services?.length ? hint('目标接口 · ' + target.config.baseURL + ' · ' + endpointLabel(target.config)) : undefined,
      ['publish', 'rollback', 'disable'].includes(type) && apps.length ? box('detail', node('strong', '', '涉及已发布或灰度的应用'),
        ...apps.map(app => hint(app.name + ' · ' + app.id))) : undefined)
    const pending = type === 'probe' ? pendingActions(state, row.id, draft?.plan) : []
    const bundled = pending.length > 0
    if (target.config.plan?.autoRepairResponse) controls.append(hint('已启用 GET 响应层级自动适配，原始配置保持不变。'))
    if (bundled) controls.append(box('detail', node('strong', '', '同时核验以下专用操作 · ' + pending.length + ' 项'),
      hint('将先在内存沙箱演练原单查回和逆序补偿。仅在确认发布后与主流程一起生效，禁止员工单独调用。'),
      ...pending.flatMap(({ draft: { config: c } }) => [
        hint(c.name + ' · ' + c.id + ' · ' + authLabel(c) + ' · ' + accessSummary(c.access)),
        hint(c.plan.request.method + ' ' + c.baseURL + c.plan.request.path),
        hint('查回 · GET ' + c.plan.receiptPath),
      ])))
    const activate = node('input')
    activate.type = 'checkbox'
    const create = Object.assign(node('input'), { type: 'checkbox' })
    const combined = type === 'probe' && !unsettled && draft?.plan && !isWrite(draft)
    if (type === 'publish' || type === 'rollback' || combined) {
      const targetConfig = target.config
      controls.append(box('detail', node('strong', '', '确认授权范围'),
        targetConfig.services?.length ? hint('请核对以上每一步的地址、认证和数据流向。') :
          hint(endpointLabel(targetConfig) + ' · ' + targetConfig.baseURL),
        isWrite(targetConfig) ? hint('写操作需逐笔审批。回执 GET ' + targetConfig.plan.receiptPath) : undefined,
        hint(accessSummary(targetConfig.access)), hint('返回字段 · ' + (targetConfig.plan?.request.outputs ?? targetConfig.outputs).map(out => out.alias).join('、'))))
      const eligible = apps.every(app => !app.canary && targetConfig.apps.includes(app.id))
      activate.disabled = !eligible
      const choice = node('label', '', activate, combined ? '核验通过后立即发布、批准并更新已发布的应用' : '同时批准该版本并更新已发布的应用')
      const first = combined && eligible && targetConfig.apps.length === 1 && !state.apps.some(a => a.id === targetConfig.apps[0])
      const newApp = box('cx-role-picker', node('label', '', create,
        '同时创建并发布查询应用「' + targetConfig.name + '」 · ' + targetConfig.apps[0]),
        hint('直接开放员工表单和 API。使用已配置的成员访问范围，不授予新的员工权限。'))
      newApp.hidden = true
      const impact = controls.querySelector('p')
      activate.onchange = () => {
        if (combined) {
          newApp.hidden = !first || !activate.checked
          if (newApp.hidden) create.checked = false
          submit.textContent = activate.checked ? '确认核验并发布' : '确认并核验'
          return
        }
        impact.textContent = activate.checked
          ? '立即切换已发布应用的连接器版本。应用草稿保留，正在执行的旧请求可能中止。'
          : impacts[type]
      }
      if (combined && apps.length) controls.append(hint('涉及已发布的应用 · ' + apps.map(a => a.name + ' · ' + a.id).join('、')))
      controls.append(box('cx-role-picker', choice), hint(eligible
        ? combined ? '每步主路径须查到数据，走备用路径或跳过异常的批次无法直接发布。勾选后将同步切换正式应用，在途请求可能中止。未勾选只核验。'
          : '不勾选时，依赖旧配置的应用会下线，需要重新批准和发布。'
        : '存在灰度版本或授权范围缩小，请先处理相关应用。'))
      if (first) controls.append(newApp)
      if (bundled && eligible) {
        activate.checked = true
        activate.onchange()
        if (first) create.checked = true
      }
    }
    let user, query
    if (type === 'probe') {
      const member = probeMember(draft)
      const list = isList(draft)
      user = textInput(member?.id ?? '')
      controls.append(field('核验成员 ID', user, '填写当前租户获权成员的 ID。'))
      if (draft.plan) query = probeFields(draft.plan, controls, { node, field })
      else {
        const mapped = source => draft.inputs.find(entry => entry.from === source)?.name
        const id = textInput(draft.baseURL === demoOrigin ? 'T-1001' : '')
        id.maxLength = 128
        if (mapped('id')) controls.append(field('单号', id))
        const page = node('input')
        page.type = 'number'
        page.min = '1'
        page.max = '1000000'
        page.value = '1'
        if (mapped('page') || mapped('offset')) controls.append(field('页码', page))
        const filter = textInput('')
        filter.maxLength = 512
        if (mapped('filter')) controls.append(field('筛选值 · ' + mapped('filter'), filter))
        query = () => {
          if (mapped('id') && !id.value.trim()) throw Error('请填写获准查询的单号。')
          if (!list) return id.value.trim()
          if (!page.value || !page.checkValidity()) throw Error('请填写 1–1000000 的整数页码。')
          return JSON.stringify({ page: Number(page.value), ...(mapped('id') && { id: id.value.trim() }),
            ...(filter.value.trim() && { filter: filter.value.trim() }) })
        }
      }
    }
    managedSubmit({ dialog, controls, close, submit, message,
      payload: () => {
        const action = { type, id: row.id }
        if (activate.checked && combined) {
          action.publishAndActivate = true
          if (bundled) action.publishActions = pending.map(r => ({ id: r.id, revision: r.draft.revision }))
          if (create.checked) action.createApp = draft.apps[0]
        }
        else if (activate.checked) action.activate = true
        if (type === 'probe') {
          action.user = user.value.trim()
          action.input = query()
          if (!/^[a-zA-Z0-9_-]{1,64}$/.test(action.user)) throw Error('请填写有效的核验成员 ID。')
          if (!action.input) throw Error('请填写查询输入。')
        }
        return action
      },
      success: result => result.dryRun ? '参数与成员核验通过。未执行写入。' : type === 'probe' ?
          (result.publishedActions?.length ? '沙箱通过，已同步发布 ' + result.publishedActions.length + ' 项专用操作。' : '') +
          (result.createdApp ? '核验通过，已发布连接器和查询应用 ' + result.createdApp + ' · ' :
            result.activated ? '核验通过，已发布并批准。' + (apps.length ? '正式应用已同步' : '尚未关联正式应用，请创建或发布业务应用') + ' · ' :
            result.activated === false ? '主路径未全部查到数据，保留草稿，未发布 · ' : '核验通过 · ') + result.count + ' 条记录' +
          (result.trace?.length ? '。' + result.trace.map(t => '第 ' + t.step + ' 步' + (t.service ? '（系统 ' + t.service.slice(-1) + '）' : ' ') + t.calls + ' 次查询，' + t.records +
            ' 条' + (t.responseRepair ? '，自动适配到 ' + t.responseRepair : t.responseDrift ? '，响应结构需核对' : '') + (t.retries ? '，重试 ' + t.retries + ' 次' : '') + (t.filtered ? '，过滤 ' + t.filtered + ' 条' : '') + (t.omitted ? '，超出上限 ' + t.omitted + ' 条' : '') + (t.skippedErrors ? '，跳过异常 ' + t.skippedErrors + ' 条' : '') +
            (t.alternate ? '，备用路径 ' + t.alternate + ' 次' : '')).join('。') : '')
        : activate.checked ? '已切换并批准新版本，已发布应用同步更新。' : receipts[type],
    })
    dialog.append(box('sheet', node('h2', '', title), controls, message, box('actions', close, submit)))
    showDialog(dialog)
  }

  function authCenter() {
    const dialog = node('dialog', 'cx-dialog cx-designer')
    dialog.setAttribute('aria-label', '企业认证')
    const entries = state.connectorVault.filter(row => (row.draft ?? row.live ?? row.previous).config.plan)
    const rows = entries.map(row => {
      const { config } = row.draft ?? row.live ?? row.previous
      return box('cx-order-item', box('cx-meta', node('strong', '', config.name + ' · ' + row.id),
        hint('主系统 · ' + config.baseURL + ' · ' + authLabel(config)),
        ...(config.services ?? []).map(s => hint('系统 ' + s.id.slice(-1) + ' · ' + s.baseURL + ' · ' + authLabel(s))),
        hint(row.draft ? '草稿待发布' : row.live ? '在线' : '已停用')),
        button('管理认证', () => { dialog.close(); designHttp(row, undefined, true) }, 'compact'))
    })
    dialog.append(box('sheet', box('cx-header', node('h2', '', '企业认证'), button('关闭', () => dialog.close(), 'compact')),
      node('p', 'hint', '管理 HTTP 接口的认证方式。修改后先核验草稿，再在线发布。凭据不会返回浏览器。'),
      ...rows, rows.length ? undefined : hint('还没有 HTTP 连接器，从模板或接口文档开始配置。'),
      box('actions', button('新建 HTTP 连接器', () => { dialog.close(); designHttp(undefined, undefined, true) }, 'primary'))))
    showDialog(dialog)
  }

  function liveList() {
    const rows = state.connectorVault.map(row => {
      const { id, live, draft, previous } = row
      const config = (live ?? draft ?? previous).config
      const actions = box('cx-actions', button('查看配置差异', () => showDiff(row), 'compact'),
        button(draft ? '编辑草稿' : '编辑配置', () => config.plan ? designHttp(row) : design(row), 'compact'))
      const action = (label, type, cls = 'compact') => button(label, () => liveAction(row, type), cls)
      if (draft?.config.plan?.request.method === 'GET' || live?.config.plan?.request.method === 'GET')
        actions.append(button(live ? '联调与灰度' : '测试环境联调', () => staging.open(row), 'compact'))
      const trial = trials.action(row)
      if (trial) actions.append(trial)
      if (draft?.config.plan?.request.method === 'GET')
        actions.append(button('逐节点调试', () => openHttpDebug({
          row, state, designConnector, node, button, field, showDialog, manageConnector,
          editPlan: (plan, index, check) => designHttp({ ...row, draft: { ...draft, config: { ...draft.config, plan } } }, undefined, false, index, check),
          member: probeMember(draft.config),
          verify: () => liveAction(row, 'probe'), edit: index => designHttp(row, undefined, false, index),
        }), 'compact'))
      if (draft) {
        if (pendingActions(state, row.id, draft.config.plan).length)
          actions.append(action('核验并发布整组', 'probe', 'primary'))
        else if (draft.config.flowOwner && !live && !previous)
          actions.append(hint('随 ' + draft.config.flowOwner + ' 核验并发布'))
        else actions.append(action('核验草稿', 'probe'), action('发布草稿', 'publish', 'primary'))
        actions.append(action('丢弃草稿', 'discard'))
      }
      if (live?.config.plan) {
        actions.append(button('核对新版文档', async () => {
          try {
            const { reviewChanges } = await import('./http-maintenance.js')
            if (root.isConnected) reviewChanges({ row, state, node, button, field, showDialog, designConnector,
              editPlan: (plan, index) => designHttp({ ...row, live: { ...live, config: { ...live.config, plan } } }, undefined, false, index),
            })
          } catch { flash('未能打开文档对比，请刷新后重试。', true) }
        }, 'compact'))
        actions.append(button('复用在线模板', () => market(id), 'compact'))
        const entry = entries.find(item => item.binding?.plugin === 'connector-' + id)
        if (live.config.flowOwner) actions.append(hint('仅供流程 ' + live.config.flowOwner + ' 使用'))
        else if (entry?.status === '已批准') {
          const available = entry.binding.apps.filter(key => !state.apps.some(app => app.id === key))
          if (available.length && !state.policy.paused)
            actions.append(button('创建业务应用', () => install(entry.binding, available), 'primary'))
          else actions.append(button('调用 API', () => review.api(entry.binding), 'compact'))
        }
      }
      if (live) actions.append(action('停用', 'disable', 'compact cx-revoke'))
      if (previous) {
        const rollback = action('回滚', 'rollback')
        rollback.disabled = Boolean(draft)
        if (draft) rollback.title = '回滚前请先处理已保存的草稿'
        actions.append(rollback)
      }
      const badge = node('span', 'badge ' + (live ? 'enabled' : draft ? 'waiting' : 'disabled'), live ? '在线' : draft ? '待发布' : '已停用')
      return node('article', 'cx-live-row', box('cx-header', box('cx-name', node('h3', '', config.name), hint(id)), badge),
        box('cx-meta', hint(endpointLabel(config)),
          config.plan ? hint((config.services?.length ? (config.services.length + 1) + ' 个系统 · 独立认证' : authLabel(config)) + ' · ' + (preSteps(config.plan).length + 1) + ' 步') : undefined,
          hint('应用 · ' + config.apps.join('、')),
          ...versions.filter(([slot]) => row[slot]).map(([slot, label]) => hint(label + ' · ' + versionSummary(row[slot]))),
          previous && draft ? hint('发布或丢弃草稿后可回滚。') : undefined), staging.summary(id), actions)
    })
    return node('section', 'panel cx-live', box('cx-intro', box('', node('h2', '', '在线连接器'),
      hint('修改配置后在线发布，写入前需核对审批范围。')),
      box('cx-actions', button('写入审批与回执' + (review.count ? ' · ' + review.count : ''), review.list),
        trials.history, button('整组发布', () => groupDialog({ state, node, button, field, showDialog, manageConnector, refresh })),
        button('企业认证', authCenter), button('OpenAPI 查询', () => design()), button('模板市场', () => market()),
        button('新建 HTTP 连接器', () => designHttp()), button('从文档生成', generate, 'primary'))),
      sampleActions.length ? box('cx-actions', button('准备审批续跑示例', prepareExample, 'compact'),
        hint('一键准备演示写入和补偿应用，已有同名配置不受影响。')) : null,
      liveFeedback, rows.length ? box('cx-live-grid', ...rows) : node('p', 'hint', '从模板市场选择业务场景，或新建 HTTP 连接器。需要分页和样例预览时，可使用 OpenAPI 查询。'))
  }

  function mappingDetail(binding) {
    if (binding.http) return box('detail', node('strong', '', binding.http.method + ' ' + binding.http.path),
      hint(binding.http.fields.length ? '员工填写 · ' + binding.http.fields.join('、') : '自动绑定身份，无需额外输入'),
      hint(binding.http.method === 'GET' ? '按员工授权查询' : '管理员批准后执行。未确认时仅查原回执。'))
    const spec = binding.mapping
    if (!spec) return
    const list = spec.array === true
    return box('detail', node('strong', '', 'GET · ' + spec.operationId + ' · ' + (list ? '列表查询' : '单条查询')),
      hint('参数 · ' + (spec.inputs.map(input => input.name + ' ← ' + sources[input.from]).join('、') || '无')),
      list && spec.pageSize ? hint('每页 · ' + spec.pageSize + ' 条') : undefined,
      hint('归属核对 · ' + [spec.owner.tenant, spec.owner.user, spec.owner.id].join(' / ')),
      hint('可见字段 · ' + outputNames(spec).join('、')))
  }

  function install(binding, available) {
    const id = available.length ? node('select', '', ...available.map(value => new Option(value, value))) : idInput()
    if (!available.length) id.value = 'ticket'
    const name = textInput(binding.name)
    edit(binding.http ? '创建业务应用' : '创建查询应用', [
      field('应用 ID', id), field('应用名称', name), mappingDetail(binding),
      binding.http ? hint('自动创建独立应用草稿。确认发布后即可通过接口或员工表单调用。') :
      hint((binding.mapping?.array === true ? '自动生成列表查询节点，员工可输入页码查询。' : '自动生成单条查询节点，员工可输入单号查询。') +
        '只执行数据查询。仍需在编排中确认发布。'),
    ], () => {
      if (state.apps.some(app => app.id === id.value)) throw Error('此应用已存在，请到编排中选用该连接器。')
      return { type: 'install', template: 'connector-lookup', connector: binding.plugin, id: id.value, name: name.value.trim(), budget: 0 }
    }, '创建草稿')
  }

  function confirm(row) {
    const { plugin, status, binding, affected } = row
    const enabled = status !== '已批准'
    const verb = enabled ? '批准' : '撤销'
    edit(verb + '连接器授权', [
      box('detail', node('strong', '', binding.name + ' · ' + row.title),
        hint('当前企业 · ' + (state.tenantName || state.tenant)), hint('配置版本 · ' + binding.revision),
        hint('可用应用 · ' + (binding.apps.join('、') || '本机演示应用')),
        hint('输出字段 · ' + row.output.join('、')),
        node('details', '', node('summary', '', '批准摘要'), node('code', '', plugin.pin))),
      mappingDetail(binding),
      node('p', '', enabled ? '批准后应用可使用该连接器，执行时仍会核对成员权限。写操作还需逐笔审批。'
        : '撤销会下线使用该连接器的正式版本。仅灰度版本使用时撤回灰度。草稿保留。'),
      affected.length ? box('detail', '涉及 ' + affected.length + ' 个应用',
        ...affected.map(item => hint(item.name + ' · ' + item.id))) : undefined,
    ], () => ({ type: 'grant', id: plugin.id, pin: plugin.pin, enabled }), '确认' + verb)
  }

  function details(row) {
    const { kind, binding } = row
    const onlineOpenApi = online && kind === 'openapi'
    const target = kind === 'postgres' ? 'createEnterpriseConsole 的 connectors 数组'
      : '.studio/sessions.json 的 connectors 数组'
    const dialog = node('dialog', 'cx-dialog')
    dialog.setAttribute('aria-label', row.title)
    dialog.append(box('sheet', node('h2', '', row.title), node('p', '', onlineOpenApi
      ? '在「在线连接器」新建配置，导入 OpenAPI 文档并映射字段，然后保存草稿、核验并发布。' : instructions[kind]),
      binding ? box('detail', node('strong', '', binding.name), hint('插件 ID · ' + binding.plugin),
        hint('适用应用 · ' + (binding.apps.join('、') || '本机演示应用')),
        hint('输出字段 · ' + row.output.join('、'))) : undefined,
      binding && mappingDetail(binding),
      !['demo', 'openapi'].includes(kind) ? node('p', '', '在 ' + target + ' 中新增一条。示例使用占位值，需替换应用、权限和凭据。') : undefined,
      node('pre', '', sample(kind)),
      onlineOpenApi ? hint(activationHint)
        : kind !== 'demo' ? hint('在服务端更新配置后重新部署，核对版本与输出字段再批准。') : undefined,
      box('actions', button('关闭', () => dialog.close()))))
    root.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
  }

  function card(row) {
    const { kind, title, binding, status, plugin } = row
    const active = status === '已批准'
    const badge = node('span', 'badge ' + (active ? 'enabled' : plugin ? 'waiting' : 'disabled'), status)
    const actions = box('cx-actions', binding?.http
      ? button('调用 API', () => review.api(binding), 'compact')
      : button(kind === 'demo' ? '体验步骤' : '接入说明', () => details(row), 'compact'))
    if (plugin) {
      const action = button(active ? '撤销授权' : '批准使用', () => confirm(row), active ? 'compact cx-revoke' : 'primary')
      action.disabled = !active && state.policy.paused
      if (action.disabled) action.title = '请先恢复企业业务'
      actions.append(action)
    }
    if (active) {
      const available = binding.apps.filter(id => !state.apps.some(app => app.id === id))
      if ((['openapi', 'expense', 'order'].includes(kind) && available.length) || kind === 'demo') {
        const create = button(binding.http ? '创建业务应用' : '创建查询应用', () => install(binding, available), 'primary')
        create.disabled = state.policy.paused
        actions.append(create)
      }
      const demo = kind === 'demo' && !installed.some(item => item.template === 'connector-lookup')
      const link = node('a', '', demo ? '应用市场 →' : '前往编排 →')
      link.href = demo ? '#market' : '#designer'
      actions.append(link)
    }
    return node('article', 'panel cx-card',
      box('cx-header', node('span', 'cx-mark cx-' + kind, marks[kind]),
        box('cx-name', node('h2', '', binding?.name || title),
          hint(binding ? kind === 'demo' ? row.category : title + ' · ' + binding.revision : row.category)), badge),
      node('p', '', row.summary),
      box('cx-meta', hint('输入 · ' + (binding?.mapping?.array === true ? '页码或列表筛选' : row.input)),
        hint('输出 · ' + (row.output.join('、') || '服务端指定字段')),
        binding && hint('应用 · ' + (binding.apps.join('、') || '本机演示应用'))), actions)
  }

  function draw() {
    Array.from(tabs.children).forEach((tab, i) => tab.setAttribute('aria-pressed', String(category === tabItems[i])))
    const term = search.value.trim().toLowerCase()
    const found = entries.filter(row => (!category || row.category === category) && (!filter.value || row.status === filter.value)
      && [row.title, row.kind, row.category, row.summary, row.binding?.name, row.binding?.plugin, row.binding?.mapping?.operationId, ...row.output,
        ...(row.binding?.apps ?? [])].join(' ').toLowerCase().includes(term))
    count.textContent = '显示 ' + found.length + ' / ' + entries.length + ' 项 · 已批准 ' + entries.filter(row => row.status === '已批准').length
    results.replaceChildren(...(found.length ? found.map(card) : [box('panel empty', '没有匹配的连接器，请更换关键词或筛选条件。')]))
  }
  search.oninput = filter.onchange = draw
  draw()
  return root
}
