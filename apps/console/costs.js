import { modelCatalog } from './model-catalog.js'

const count = n => n == null ? '未知' : n.toLocaleString('zh-CN')
const amount = n => n == null ? '未知' : n > 0 && n < 0.000001 ? '< ¥0.000001' : '¥' + n.toFixed(6)
const protocolLabels = new Map([
  ['deepseek', 'DeepSeek'], ['openai', 'OpenAI 兼容'], ['anthropic', 'Anthropic'],
  ['gemini', 'Gemini'], ['zhipu', '智谱'],
])

export function costs({ state, admin, node, button, edit, field, table, icon, loadBudget, demo, manageModel, refresh, flash }) {
  const { providers, provider, receipts, disabled = [], overrides = [] } = state.models
  const routes = new Map(providers.map(route => [route.id, route]))
  const disabledIds = new Set(disabled)
  const appRoutes = new Map(overrides.map(row => [row.app, row.provider]))
  const apps = new Map(state.apps.map(app => [app.id, app.name]))
  const { installed } = state.studio
  const paused = state.policy.paused
  const canManage = admin()
  const legacy = !providers.length && !provider
  const box = (cls, ...items) => node('div', cls, ...items)
  const title = text => node('h2', '', text)
  const hint = text => node('small', '', text)
  const message = text => box('panel cost-message', icon('alert'), text)
  const routeName = route => route.name + ' · ' + route.model + ' · ' + route.id
  const appName = id => (apps.get(id) || id) + ' · ' + id
  const allows = (route, app) => route.apps === undefined || route.apps.includes(app)
  const configured = app => appRoutes.get(app) ?? provider
  const impactNote = () => node('p', 'muted cost-edit-note',
    '受影响应用的在途执行可能中止，已发出的请求仍可能计费。受保护知识问答可能需要重新发布。')

  function routeIssue(id, app) {
    if (!id) return '尚未设置企业默认模型'
    const route = routes.get(id)
    if (!route) return '路由已从服务端移除'
    if (disabledIds.has(id)) return '路由已停用'
    if (app !== undefined && !allows(route, app)) return '此应用未获路由授权'
    return ''
  }

  function scope(route) {
    if (route.apps === undefined) return hint('可用范围 · 本企业所有应用')
    if (!route.apps.length) return hint('可用范围 · 无授权应用')
    return node('details', 'cost-scope',
      node('summary', '', '可用范围 · 限 ' + route.apps.length + ' 个应用'),
      node('ul', '', ...route.apps.map(id => node('li', '', apps.has(id) ? appName(id) : id))))
  }

  function confirmDefault(route) {
    const inheriting = installed.filter(app => !appRoutes.has(app.id))
    const denied = inheriting.filter(app => !allows(route, app.id)).length
    edit('切换企业默认模型', [
      node('p', '', '将企业默认模型设为 ' + routeName(route) + '。目前有 ' + inheriting.length + ' 个已安装应用继承企业默认。'),
      denied ? node('p', 'cost-edit-note', '其中 ' + denied + ' 个应用未获新路由授权，其 Agent 步骤将无法执行。') : undefined,
      impactNote(),
    ], () => ({ type: 'provider', id: route.id }), '确认切换')
  }

  function confirmToggle(route, enabled) {
    const action = enabled ? '启用' : '停用'
    const affected = installed.filter(app => configured(app.id) === route.id).length
    edit(action + '模型路由', [
      node('p', '', '确认' + action + ' ' + routeName(route) + '？'),
      route.id === provider ? node('p', 'cost-edit-note', '此路由是当前企业默认。') : undefined,
      !enabled && affected ? node('p', 'cost-edit-note', '有 ' + affected + ' 个已安装应用配置了此路由。停用后，这些应用的 Agent 步骤将无法执行，直至此路由恢复可用或改用其他已授权的路由。') : undefined,
      impactNote(),
    ], () => ({ type: 'providerToggle', id: route.id, enabled }), '确认' + action)
  }

  function editAppRoute(app, choices) {
    const placeholder = node('option', '', '请选择已启用且已授权的路由')
    placeholder.value = ''
    const select = node('select', '', placeholder, ...choices.map(route => {
      const option = node('option', '', routeName(route))
      option.value = route.id
      return option
    }))
    select.required = true
    edit('指定应用模型路由', [
      node('p', '', app.name + ' · ' + app.id),
      field('模型路由', select, '此应用将使用所选路由。恢复继承后，应用随企业默认模型变更。'),
      impactNote(),
    ], () => ({ type: 'appProvider', app: app.id, id: select.value }), '确认指定')
  }

  function inherit(app) {
    const route = routes.get(provider)
    const issue = routeIssue(provider, app.id)
    const result = legacy ? '尚未在服务端注册模型，恢复后可继续使用已有的 studio.agent。'
      : issue ? issue + '，恢复后此应用的 Agent 步骤将无法执行。'
      : '当前企业默认模型为 ' + routeName(route) + '。'
    edit('恢复继承企业默认', [
      node('p', '', app.name + ' · ' + app.id + ' 将恢复继承企业默认配置。'),
      node('p', 'cost-edit-note', result),
      impactNote(),
    ], () => ({ type: 'appProvider', app: app.id, id: null }), '确认恢复')
  }

  const metric = (label, value, note) => box('', hint(label), node('strong', '', value), hint(note))
  const root = box('cost-center')
  if (canManage) root.append(modelCatalog({ state, manageModel, refresh, node, button, field, flash, icon }))
  if (canManage && state.hasBudget) {
    const money = units => amount(units / 1_000_000)
    const body = box('')
    const reload = button('刷新预算', update, 'compact')
    const label = hint('')
    const budget = box('panel', box('cost-line cost-head',
      box('', title(demo ? '模拟模型预算' : '模型预算'), label), reload), body)
    root.append(budget)
    async function update() {
      reload.disabled = true
      body.replaceChildren()
      label.textContent = '正在读取当前账期…'
      try {
        const b = await loadBudget({})
        if (!budget.isConnected) return
        label.textContent = '账期 ' + b.period + ' · 单次预占 ' + money(b.reserve) +
          (demo ? ' · 按字符模拟，不产生实际费用' : ' · 含估算费用，已对账的调用按账单计入')
        body.append(box('cost-metrics',
          metric('可用余额', money(b.remaining), '总预算 ' + money(b.ceiling)),
          metric('已计费用', money(b.spent), '估算或已对账'),
          metric('已预占', money(b.held), '未决 ' + count(b.pending) + ' 笔'),
          metric('本期剩余笔数', count(b.slotsRemaining), '已用 ' + count(b.count) + ' / ' + count(b.capacity))))
        const notes = {
          budget_low: '可用余额已不超过总预算的 10%。', budget_blocked: '余额不足下次模型预占。',
          capacity_low: '本期账本容量仅剩 10% 或更少，请规划新账期。', capacity_full: '本期账本已满，无法继续预占。',
          pending: '未决金额可能仍在执行，请先查供应商账单，避免重复提交。',
        }
        if (b.warnings.length) body.append(message(b.warnings.map(key => notes[key]).join(' ')))
        if (b.allocations.length) {
          const detail = node('details', 'cost-head', node('summary', '', '按应用和模型查看费用'))
          detail.append(hint('两个维度分别汇总同一批调用，请勿相加。'),
            table(['维度', '名称', '已计费用', '预占金额'], b.allocations.map(row => [
              row.by === 'application' ? '应用' : '模型路由',
              (row.by === 'application' ? apps.get(row.value) : routes.get(row.value)?.name) || row.value,
              money(row.spent), money(row.held),
            ])))
          body.append(detail)
        }
      } catch {
        label.textContent = '预算暂不可用，请核对管理权限与账期配置后重试。'
      } finally { reload.disabled = false }
    }
    queueMicrotask(update)
  }
  if (paused) root.append(message(canManage ? '企业业务已暂停。暂停期间可停用模型路由。' : '企业业务已暂停。'))
  if (provider && !routes.has(provider)) root.append(message('企业默认路由 ' + provider + ' 已从服务端移除。请设置新的默认模型。'))
  else if (disabledIds.has(provider)) root.append(message('企业默认路由 ' + provider + ' 已停用。请重新启用或设置新的默认模型。'))
  else if (legacy) root.append(message('尚未在服务端注册模型。继承企业默认的应用可继续使用已有的 studio.agent，这部分用量无法汇总。'))
  else if (!provider) root.append(message('尚未设置企业默认模型。'))

  const cards = box('cost-routes')
  for (const p of providers) {
    const { inputPerMillion, outputPerMillion, cachedInputPerMillion } = p.rates
    const isDefault = p.id === provider
    const off = disabledIds.has(p.id)
    const protocol = protocolLabels.get(p.protocol) ?? (p.protocol || (p.demo ? '本机模拟' : '未标注'))
    const actions = box('cost-actions')
    if (canManage) {
      if (!isDefault) {
        const select = button('设为默认', () => confirmDefault(p), 'compact')
        select.disabled = paused || off
        actions.append(select)
      }
      const toggle = button(off ? '启用' : '停用', () => confirmToggle(p, off), 'compact')
      toggle.disabled = paused && off
      actions.append(toggle)
    }
    cards.append(box('panel cost-route' + (isDefault ? ' chosen' : ''),
      box('cost-line', node('h3', '', p.name), box('cost-status',
        isDefault ? node('strong', 'cost-default', icon('check'), '企业默认') : undefined,
        node('span', 'badge' + (off ? ' disabled' : ''), off ? '已停用' : '已启用'))),
      node('code', '', p.model + ' · ' + p.id),
      box('cost-route-meta', hint('协议 · ' + protocol), scope(p)),
      box('cost-rates', ...[['输入', inputPerMillion], ['输出', outputPerMillion],
        ['缓存读取', cachedInputPerMillion ?? inputPerMillion]].map(([label, value]) =>
          box('', hint(label), node('b', '', '¥' + value)))),
      hint((p.demo ? '本机模拟费率' : '企业配置费率') + ' · 每百万 Token'), canManage ? actions : undefined))
  }
  if (providers.length) root.append(node('section', 'cost-section', title('模型路由'), cards))

  const appList = box(installed.length > 4 ? 'cost-apps-scroll' : '')
  if (installed.length > 4) {
    appList.tabIndex = 0
    appList.setAttribute('aria-label', '已安装应用的模型路由')
    appList.setAttribute('role', 'region')
  }
  for (const app of installed) {
    const override = appRoutes.get(app.id)
    const id = configured(app.id)
    const route = routes.get(id)
    const issue = routeIssue(id, app.id)
    const routeDetail = route && !issue ? route.name + ' · ' + route.id
      : id ? '配置路由 · ' + (route ? routeName(route) : id) : ''
    const actions = box('cost-actions')
    if (canManage) {
      const choices = providers.filter(p => p.id !== override && !routeIssue(p.id, app.id))
      const assign = button(override ? '更换路由' : '指定路由', () => editAppRoute(app, choices), 'compact')
      assign.disabled = paused || !choices.length
      actions.append(assign)
      if (override) {
        const reset = button('恢复继承', () => inherit(app), 'compact')
        reset.disabled = paused
        actions.append(reset)
      }
      if (!paused && !choices.length) actions.append(hint('暂无其他已启用且已授权的路由'))
    }
    appList.append(box('cost-app',
      box('', node('strong', '', app.name), hint(app.id)),
      box('cost-effective', hint(override ? '应用指定' : '继承企业默认'),
        legacy && !id ? node('strong', '', '未注册模型 · 可使用已有的 studio.agent')
          : issue ? node('strong', 'cost-unavailable', '不可用 · ' + issue)
          : node('strong', '', '有效模型 · ' + route.model),
        routeDetail ? hint(routeDetail) : undefined),
      canManage ? actions : undefined))
  }
  root.append(node('section', 'panel',
    box('cost-head', title('应用模型路由'), hint('配置的路由停用、移除或失去授权时，应用的 Agent 步骤将无法执行。')),
    installed.length ? appList : box('cost-app-empty', '暂无已安装的应用。')))

  const filters = box('cost-filters')
  function filter(label, values, name) {
    const select = node('select', '', node('option', '', label))
    select.firstChild.value = ''
    select.setAttribute('aria-label', label)
    for (const id of new Set(values)) {
      const option = node('option', '', name(id))
      option.value = id
      select.append(option)
    }
    select.onchange = () => { page = 0; render() }
    filters.append(select)
    return select
  }
  const byApp = filter('全部应用', receipts.map(r => r.app), appName)
  const byProvider = filter('全部路由', receipts.map(r => r.provider), id => id)
  const body = box('cost-detail')
  const isProbe = r => r.nodeId === 'catalog-probe'
  let page = 0
  const size = 12
  function render() {
    const rows = receipts.filter(r => (!byApp.value || byApp.value === r.app) &&
      (!byProvider.value || byProvider.value === r.provider))
    const probes = rows.filter(isProbe).length
    const simulated = rows.filter(r => r.demo).length
    const known = rows.filter(r => r.usage)
    const priced = rows.filter(r => r.estimate != null)
    const sum = (list, get) => list.reduce((n, r) => n + get(r), 0)
    const tokens = key => known.length ? count(sum(known, r => r.usage[key])) : '—'
    const cost = demo => {
      const subset = priced.filter(r => r.demo === demo)
      return subset.length ? amount(sum(subset, r => r.estimate)) : '—'
    }
    const metrics = box('cost-metrics',
      metric(probes ? '模型调用次数' : 'Agent 执行次数', count(rows.length),
        probes ? `其中探测 ${probes} 次 · 模拟 ${simulated} 次` : `含模拟 ${simulated} 次`),
      metric('已知 Token', tokens('totalTokens'), '输入 ' + tokens('inputTokens') + ' · 输出 ' + tokens('outputTokens')),
      metric('预估费用', cost(false), '仅含可估算的真实用量'),
      metric('模拟费用', cost(true), '本机按字符计数，不扣费'))
    body.replaceChildren(metrics)
    if (!rows.length) {
      body.append(box('cost-empty', icon('costs'), '暂无执行记录', hint('请从员工页运行含 Agent 的已发布应用，返回此页并刷新。画布试运行不计入。')))
      return
    }
    if (priced.length < rows.length) body.append(box('cost-message', icon('alert'),
      (rows.length - priced.length) + ' 次缺少用量或缓存数据，未纳入费用估算。'))
    body.append(table(['时间 / 请求号', '应用 / 节点', '模型 / 供应商', '输入', '缓存读取', '输出', '预估费用'],
      rows.slice(page * size, (page + 1) * size).map(r => [
        box('title', new Date(r.at).toLocaleString('zh-CN', { hour12: false }), hint(r.requestId)),
        isProbe(r)
          ? box('title', '模型连通性探测', hint(r.app === 'catalog-probe' ? '后台管理' : r.app))
          : box('title', (apps.get(r.app) || r.app) + ' · v' + r.revision, hint(r.nodeId)),
        box('title', r.model, hint(r.provider + (r.demo ? ' · 模拟' : ''))),
        count(r.usage?.inputTokens), count(r.usage?.cacheReadTokens), count(r.usage?.outputTokens), amount(r.estimate),
      ])))
    const back = button('上一页', () => { page--; render() }, 'compact')
    const next = button('下一页', () => { page++; render() }, 'compact')
    back.disabled = page === 0
    next.disabled = (page + 1) * size >= rows.length
    body.append(box('cost-footer', hint('第 ' + (page + 1) + ' / ' + Math.ceil(rows.length / size) + ' 页'), back, next))
  }
  render()
  root.append(box('panel', box('cost-line cost-head',
    box('', title('用量明细'), hint('最近 500 条已成功入账的执行记录，按调用时的费率估算。结算以供应商账单为准。')), filters), body))
  return root
}
