import { connectorDesigner } from './connector-designer.js'
import { mountPreview } from './connector-preview.js'

const marks = { openapi: 'API', demo: 'A41', expense: '报', order: '单', feishu: '飞', dingtalk: '钉', wecom: '企', gitea: 'Git', http: 'GET', postgres: 'PG' }
const samples = { expense: 'BX-2026-001', order: 'SO-2026-001', feishu: 'REPLACE_THIS_WITH_DOCX_ID', dingtalk: 'zhangsan', wecom: '8', http: 'A41', gitea: '42' }
const instructions = {
  openapi: '在企业项目中运行 npm run connectors，导入 OpenAPI 3.0 / 3.1 的 JSON 或 YAML。选择 GET 接口、身份映射和返回字段，核对样例，再填写受限凭据并部署。',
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

export function connectors({ state, admin, node, button, edit, textInput, field, idInput, designConnector }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  if (!admin() || !state.connectors) return box('panel empty', '连接器市场仅向企业管理员开放。')
  const { grants, installed, plugins } = state.studio
  const entries = state.connectors.map(row => {
    const plugin = row.binding && plugins.find(p => p.id === row.binding.plugin && p.available)
    const status = !plugin ? '待接入' : grants.includes(plugin.id) ? '已批准' : '待批准'
    const uses = steps => plugin && steps?.some(step => (step.plugin ?? step.lookup) === plugin.id)
    const affected = installed.filter(app => uses(app.publishedSteps) || uses(app.canary?.steps))
    return { ...row, plugin, status, affected }
  })
  const root = box('cx-market')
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
  function design() {
    const dialog = node('dialog', 'cx-designer')
    dialog.setAttribute('aria-label', 'OpenAPI 连接器设计器')
    const builder = box('')
    const preview = box('cx-preview')
    const context = () => ({ tenant: state.tenant, user: 'employee', app: 'tickets' })
    const request = async (method, payload) => {
      try { return await designConnector({ method, ...payload }) }
      catch (error) {
        if (method === 'preview') throw Error('样例未通过。请核对返回字段、企业与员工归属、单号和接口约束。')
        throw error
      }
    }
    const designer = connectorDesigner({ root: builder, context, request })
    mountPreview({ root: preview, builder, context, request, designer })
    const message = node('p', 'hint')
    const download = button('导出映射草稿', () => {
      try {
        const mapping = designer.read()
        const inputs = mapping.inputs.map(({ name, from }) => ({ name, from }))
        const json = JSON.stringify({ format: 'dsh.connector/1', ...mapping, inputs }, null, 2)
        const link = node('a')
        link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
        link.download = mapping.operationId + '.connector.json'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1500)
        message.textContent = '已生成草稿。请在部署主机运行 npm run connectors，导入此文件并填写凭据、固定值和授权范围。'
      } catch (error) { message.textContent = error.message }
    }, 'primary')
    const close = button('关闭', () => dialog.close(), 'compact')
    dialog.append(box('sheet',
      box('cx-header', node('h2', '', 'OpenAPI 连接器设计器'), close),
      node('p', 'hint', '用脱敏文档配置单条 GET 查询。预览使用当前企业和模拟员工 employee，不会访问业务系统。'),
      builder, preview,
      hint('草稿包含接口路径、字段与映射规则。请按内部资料保管。服务地址、凭据、固定值和员工授权需在部署主机填写。'),
      message, box('actions', download)))
    root.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
  }
  root.append(box('panel cx-intro', box('', node('strong', '', '接入已有业务系统'),
    hint('导入 OpenAPI，映射身份与输出字段，先用样例核对结果。')), button('设计连接器', design, 'primary')))
  root.append(box('cx-tools', tabs, box('cx-filters', search, filter)), box('cx-summary', count,
    hint('仅支持只读查询。连接凭据由服务端保管。')), results)

  function mappingDetail(binding) {
    const spec = binding.mapping
    if (!spec) return
    const from = { id: '查询单号', tenant: '当前企业', user: '当前员工', constant: '固定值' }
    return box('detail', node('strong', '', 'GET · ' + spec.operationId),
      hint('参数 · ' + spec.inputs.map(input => input.name + ' ← ' + from[input.from]).join('、')),
      hint('归属核对 · ' + [spec.owner.tenant, spec.owner.user, spec.owner.id].join(' / ')),
      hint('可见字段 · ' + spec.outputs.map(item => item.field === item.alias ? item.field : item.field + ' → ' + item.alias).join('、')))
  }

  function install(binding, available) {
    const id = available.length ? node('select', '', ...available.map(value => new Option(value, value))) : idInput()
    if (!available.length) id.value = 'ticket'
    const name = textInput(binding.name)
    edit('创建查询应用', [
      field('应用 ID', id), field('应用名称', name), mappingDetail(binding),
      hint('自动生成单个只读查询节点。员工输入单号即可查询，不调用模型。仍需在编排中确认发布。'),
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
      node('p', '', enabled ? '批准后，应用可通过插件节点查询数据。执行时仍会核对成员的资源权限。'
        : '撤销会下线使用该连接器的正式版本。仅灰度版本使用时撤回灰度。草稿保留。'),
      affected.length ? box('detail', '涉及 ' + affected.length + ' 个应用',
        ...affected.map(item => hint(item.name + ' · ' + item.id))) : undefined,
    ], () => ({ type: 'grant', id: plugin.id, pin: plugin.pin, enabled }), '确认' + verb)
  }

  function details(row) {
    const { kind, binding } = row
    const target = kind === 'postgres' ? 'createEnterpriseConsole 的 connectors 数组'
      : '.studio/sessions.json 的 connectors 数组'
    const dialog = node('dialog', 'cx-dialog')
    dialog.setAttribute('aria-label', row.title)
    dialog.append(box('sheet', node('h2', '', row.title), node('p', '', instructions[kind]),
      binding ? box('detail', node('strong', '', binding.name), hint('插件 ID · ' + binding.plugin),
        hint('适用应用 · ' + (binding.apps.join('、') || '本机演示应用')),
        hint('输出字段 · ' + row.output.join('、'))) : undefined,
      binding && mappingDetail(binding),
      !['demo', 'openapi'].includes(kind) ? node('p', '', '在 ' + target + ' 中新增一条。示例使用占位值，需替换应用、权限和凭据。') : undefined,
      node('pre', '', sample(kind)),
      kind !== 'demo' ? hint('在服务端更新配置后重新部署，核对版本与输出字段再批准。') : undefined,
      box('actions', button('关闭', () => dialog.close()))))
    root.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
  }

  function card(row) {
    const { kind, title, binding, status, plugin } = row
    const active = status === '已批准'
    const badge = node('span', 'badge ' + (active ? 'enabled' : plugin ? 'waiting' : 'disabled'), status)
    const actions = box('cx-actions', button(kind === 'demo' ? '体验步骤' : '接入说明', () => details(row), 'compact'))
    if (plugin) {
      const action = button(active ? '撤销授权' : '批准使用', () => confirm(row), active ? 'compact cx-revoke' : 'primary')
      action.disabled = !active && state.policy.paused
      if (action.disabled) action.title = '请先恢复企业业务'
      actions.append(action)
    }
    if (active) {
      const available = binding.apps.filter(id => !state.apps.some(app => app.id === id))
      if ((['openapi', 'expense', 'order'].includes(kind) && available.length) || kind === 'demo') {
        const create = button('创建查询应用', () => install(binding, available), 'primary')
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
      box('cx-meta', hint('输入 · ' + row.input), hint('输出 · ' + (row.output.join('、') || '服务端指定字段')),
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
