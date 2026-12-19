import { modelCatalog } from './model-catalog.js'
import { modelHealth } from './model-health.js'
import { modelEstimate } from './model-estimate.js'
import { allowsRoute, previewDecision, routeReasons, routingRate } from './smart-routing.js'

const count = n => n == null ? '未知' : n.toLocaleString('zh-CN')
const amount = n => n == null ? '未知' : n > 0 && n < 0.000001 ? '< ¥0.000001' : '¥' + n.toFixed(6)
const protocolLabels = new Map([
  ['deepseek', 'DeepSeek'], ['openai', 'OpenAI 兼容'], ['anthropic', 'Anthropic'],
  ['gemini', 'Gemini'], ['zhipu', '智谱'],
])
const modelKinds = new Set(['agent', 'team', 'knowledgeAnswer'])
const protectedKinds = new Set(['knowledgeAnswer'])
const hasStep = (steps, kinds) => steps.some(step => step.kind === 'subflow'
  ? hasStep(step.steps, kinds) : kinds.has(step.kind))

export function costs({ state, admin, node, button, edit, field, table, icon, loadBudget, demo, manageModel, refresh, flash }) {
  const { providers, provider, receipts, disabled = [], overrides = [], strategies = [],
    unhealthy = [], decisions = [] } = state.models
  const routes = new Map(providers.map(route => [route.id, route]))
  const disabledIds = new Set(disabled)
  const appRoutes = new Map(overrides.map(row => [row.app, row.provider]))
  const appStrategies = new Map(strategies.map(row => [row.app, row]))
  const appDecisions = new Map(decisions.map(row => [row.app, row]))
  const unhealthyIds = new Set(unhealthy)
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
  const routeLabel = id => routes.has(id) ? routeName(routes.get(id)) : id
  const appName = id => (apps.get(id) || id) + ' · ' + id
  const configured = app => appRoutes.get(app) ?? provider

  function routeIssue(id, app, enabled = !disabledIds.has(id)) {
    if (!id) return '尚未设置企业默认模型'
    const route = routes.get(id)
    if (!route) return '路由已从服务端移除'
    if (!enabled) return '路由已停用'
    if (app !== undefined && !allowsRoute(route, app)) return '此应用未获路由授权'
    return ''
  }

  function ordinarySelection(id, app, enabled) {
    const managed = state.modelCatalog?.routes ?? []
    const host = !id && legacy && !managed.length
    const unavailable = !routes.has(id) && managed.some(route => route.id === id)
    return { host, issue: unavailable ? '目录路由当前不可用' : host ? '' : routeIssue(id, app, enabled) }
  }

  function strategyCandidate(label, id, app, off = disabledIds, failed = unhealthyIds) {
    const route = routes.get(id)
    const issues = [
      !route ? '路由配置不可用' : !allowsRoute(route, app) ? '应用未获路由授权' : '',
      off.has(id) ? '路由已停用' : '',
      failed.has(id) ? '路由探测确认故障' : '',
    ].filter(Boolean)
    const group = route ? [route.demo ? '模拟' : '真实'] : []
    return [label, routeLabel(id), ...group, ...issues].join(' · ')
  }

  function strategySelection(app, policy, off = disabledIds, failed = unhealthyIds) {
    const decision = previewDecision(policy, app, routes, off, failed)
    const reason = routeReasons.get(decision.reason)
    return {
      issue: decision.provider ? '' : reason,
      details: [
        strategyCandidate('主路由', policy.primary, app, off, failed),
        strategyCandidate('备用路由', policy.backup, app, off, failed),
        decision.provider ? '预计生效 · ' + routeLabel(decision.provider) + ' · ' + reason : '预计受阻 · ' + reason,
      ],
    }
  }

  function impactPreview(affected, selection, { id, enabled, issue: targetIssue } = {}) {
    const health = id ? modelHealth(state, id) : undefined
    const rows = affected.map(app => {
      const { issue, host, details = [] } = selection(app.id)
      const releases = [['正式版', app.publishedSteps, app.revision], ['灰度版', app.canary?.steps, app.canary?.revision]]
        .filter(([, steps]) => steps)
        .map(([label, steps, revision]) => {
          const republish = hasStep(steps, protectedKinds)
          const model = republish || hasStep(steps, modelKinds)
          const blocked = host && republish ? '缺少受保护知识所需的路由' : model ? issue : ''
          return { label: label + (revision ? ' v' + revision : ''), model, republish, issue: blocked }
        })
      return { app, host, details, releases, risk: releases.some(release => release.issue || release.republish) }
    })
    const risks = rows.filter(row => row.risk)
    const reasons = [...new Set([targetIssue, ...risks.flatMap(row => row.releases.map(release => release.issue))].filter(Boolean))]
    const republish = risks.filter(row => row.releases.some(release => release.republish)).length
    const ordered = [...risks, ...rows.filter(row => !row.risk)]
    const list = node('ul', '', ...ordered.map(({ app, details, releases }) => {
      const versions = releases.map(release => node('div', '',
        release.label + (release.model ? ' · 含模型节点' : ' · 无模型节点') +
        (release.issue ? ' · 受阻：' + release.issue : '') +
        (release.republish ? ' · 受保护知识问答需重新发布' : '')))
      return node('li', '', node('strong', '', app.name + ' · ' + app.id),
        ...details.map(text => node('div', '', text)),
        ...(versions.length ? versions : [' · 仅草稿']))
    }))
    if (rows.length > 3) list.tabIndex = 0
    return node('section', 'detail', node('strong', '', '变更影响'),
      node('p', risks.length ? 'cost-unavailable' : '',
        '涉及 ' + rows.length + ' 个已安装应用 · 变更后 ' + risks.length + ' 个应用有已发布版本受阻'),
      reasons.length ? hint(reasons.join(' · ')) : undefined,
      republish ? hint(republish + ' 个应用需使用支持受保护知识的可用路由重新发布问答版本。') : undefined,
      rows.some(row => row.host) ? hint('普通模型节点可继续使用宿主已配置的 studio.agent。') : undefined,
      health ? hint('探测状态 · ' + [health.label, health.detail].filter(Boolean).join(' · ')) : undefined,
      health?.status === 'success' && enabled === false ? hint('重新启用后可在模型目录手动探测。') : undefined,
      rows.length > 3 ? node('details', 'cost-scope', node('summary', '', '查看应用明细（' + rows.length + '）'), list)
        : rows.length ? box('cost-scope', list) : undefined,
      rows.some(row => row.releases.some(release => release.model))
        ? hint('在途执行可能中止，已发出的模型请求仍可能计费。') : undefined)
  }

  function routeImpact(affected, id, enabled) {
    return impactPreview(affected, app => ordinarySelection(id, app, enabled),
      { id, enabled, issue: ordinarySelection(id, undefined, enabled).issue })
  }

  function scope(route) {
    if (route.apps === undefined) return hint('可用范围 · 本企业所有应用')
    if (!route.apps.length) return hint('可用范围 · 无授权应用')
    return node('details', 'cost-scope',
      node('summary', '', '可用范围 · 限 ' + route.apps.length + ' 个应用'),
      node('ul', '', ...route.apps.map(id => node('li', '', apps.has(id) ? appName(id) : id))))
  }

  function confirmDefault(route) {
    const inheriting = installed.filter(app => !appRoutes.has(app.id) && !appStrategies.has(app.id))
    edit('切换企业默认模型', [
      node('p', '', '将企业默认模型设为 ' + routeName(route) + '。'),
      appStrategies.size ? hint('已启用智能路由的应用继续使用各自策略。') : undefined,
      routeImpact(inheriting, route.id),
    ], () => ({ type: 'provider', id: route.id }), '确认切换')
  }

  function confirmToggle(route, enabled) {
    const action = enabled ? '启用' : '停用'
    const affected = installed.filter(app => {
      const policy = appStrategies.get(app.id)
      return policy ? policy.primary === route.id || policy.backup === route.id : configured(app.id) === route.id
    })
    const nextDisabled = new Set(disabledIds)
    if (enabled) nextDisabled.delete(route.id)
    else nextDisabled.add(route.id)
    edit(action + '模型路由', [
      node('p', '', '确认' + action + ' ' + routeName(route) + '？'),
      route.id === provider ? node('p', 'cost-edit-note', '此路由是当前企业默认。') : undefined,
      impactPreview(affected, app => {
        const policy = appStrategies.get(app)
        return policy ? strategySelection(app, policy, nextDisabled) : ordinarySelection(route.id, app, enabled)
      }, { id: route.id, enabled, issue: ordinarySelection(route.id, undefined, enabled).issue }),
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
    const preview = box('')
    preview.setAttribute('aria-live', 'polite')
    const update = () => preview.replaceChildren(select.value ? routeImpact([app], select.value)
      : box('detail', node('strong', '', '变更影响'), hint('选择路由后查看影响。')))
    select.onchange = update
    update()
    edit('指定应用模型路由', [
      node('p', '', app.name + ' · ' + app.id),
      field('模型路由', select, '此应用将使用所选路由。恢复继承后，应用随企业默认模型变更。'),
      preview,
    ], () => ({ type: 'appProvider', app: app.id, id: select.value }), '确认指定')
  }

  function inherit(app) {
    const route = routes.get(provider)
    edit('恢复继承企业默认', [
      node('p', '', app.name + ' · ' + app.id + ' 将恢复继承企业默认配置。'),
      provider ? node('p', 'cost-edit-note', '企业默认模型 · ' + (route ? routeName(route) : provider)) : undefined,
      routeImpact([app], provider),
    ], () => ({ type: 'appProvider', app: app.id, id: null }), '确认恢复')
  }

  function editStrategy(app, policy) {
    const choices = providers.filter(route => !routeIssue(route.id, app.id))
    const allowed = new Set(choices.map(route => route.id))
    const demoCount = choices.filter(route => route.demo).length
    const enough = Math.max(demoCount, choices.length - demoCount) >= 2
    const select = (options, value) => {
      const control = node('select', '', ...options.map(([id, label]) => {
        const option = node('option', '', label)
        option.value = id
        return option
      }))
      control.value = value
      return control
    }
    const routeOptions = [['', '请选择路由'], ...choices.map(route => [route.id, routeName(route) +
      (route.demo ? ' · 模拟' : ' · 真实') + ' · 等量费率 ¥' + routingRate(route)])]
    const routeSelect = id => select(id && !allowed.has(id)
      ? [...routeOptions, [id, '当前引用待替换 · ' + routeLabel(id)]] : routeOptions, id ?? '')
    const primary = routeSelect(policy?.primary)
    const backup = routeSelect(policy?.backup)
    const mode = select([['priority', '主路由优先'], ['economy', '成本优先']], policy?.mode ?? 'priority')
    const swap = button('互换主备', () => {
      const first = primary.value
      primary.value = backup.value
      backup.value = first
      update()
    }, 'compact')
    const preview = box('smart-route-preview')
    preview.setAttribute('aria-live', 'polite')
    const read = () => ({ primary: primary.value, backup: backup.value, mode: mode.value })
    const unchanged = next => !!policy && next.primary === policy.primary && next.backup === policy.backup && next.mode === policy.mode
    function problem(next) {
      if (!enough) return '至少需要两条同为真实或同为模拟、已启用且已授权给此应用的路由。请先补充或恢复可用路由。' +
        (policy ? '也可从应用列表清除当前策略。' : '')
      if (!next.primary || !next.backup) return '请选择主路由和备用路由。'
      if (!allowed.has(next.primary) || !allowed.has(next.backup)) return '当前引用已失效，请替换该路由或清除策略。'
      if (next.primary === next.backup) return '主路由和备用路由须选择不同路由。'
      if (Boolean(routes.get(next.primary).demo) !== Boolean(routes.get(next.backup).demo))
        return '两条路由须同为真实路由或同为模拟路由。'
      return ''
    }
    function update() {
      const next = read()
      const issue = problem(next)
      const same = unchanged(next)
      swap.disabled = !!issue
      const submit = preview.closest('form')?.querySelector('button[type="submit"]')
      if (submit) submit.disabled = !!issue || same
      preview.replaceChildren(issue ? box('detail', hint(issue)) : same
        ? box('detail', hint('调整配置后可查看预计生效路由与知识版本影响。'))
        : impactPreview([app], id => strategySelection(id, next)))
    }
    primary.onchange = backup.onchange = mode.onchange = update
    edit('配置智能路由', [
      node('p', '', appName(app.id)),
      field('路由策略', mode, '主备两条候选都须保有有效配置和应用授权。优先候选停用或探测确认故障时，服务端在派发前选择可用候选。'),
      box('smart-route-candidates', field('主路由', primary), field('备用路由', backup)),
      box('cost-actions', swap),
      node('p', 'cost-edit-note',
        '成本优先按各一百万输入和输出 Token 的费率之和排序，输入按未命中缓存计价，持平选主路由。实际输入、输出与缓存用量会变化，无法保证实际支出降低。'),
      preview,
    ], () => {
      const next = read()
      const issue = problem(next)
      if (issue || unchanged(next)) throw Error(issue || '请先修改策略。')
      return { type: 'smartRoute', app: app.id, policy: next }
    }, '保存策略')
    update()
  }

  function clearStrategy(app) {
    const override = appRoutes.get(app.id)
    const id = configured(app.id)
    edit('清除智能路由', [
      node('p', '', appName(app.id) + ' 将恢复' + (override ? '原应用指定路由' : '继承企业默认路由') +
        (id ? ' · ' + routeLabel(id) : '') + '。'),
      routeImpact([app], id),
    ], () => ({ type: 'smartRoute', app: app.id, policy: null }), '确认清除')
  }

  const metric = (label, value, note) => box('', hint(label), node('strong', '', value), hint(note))
  const root = box('cost-center')
  if (canManage) root.append(modelCatalog({ state, manageModel, refresh, node, button, field, flash, icon }))
  if ((providers.length || strategies.length) && (canManage || state.role === 'auditor'))
    root.append(modelEstimate({ state, node, button, field, icon }))
  if (canManage && state.hasBudget) {
    const money = units => amount(units / 1_000_000)
    const body = box('')
    const reload = button('刷新预算', update, 'compact')
    const label = hint('')
    const budget = box('panel', box('cost-line cost-head',
      box('', title(demo ? '模拟模型预算' : '模型预算'), label), reload), body)
    root.append(budget)
    function ledger(period) {
      const status = node('select')
      const app = node('select', '', new Option('全部应用', ''))
      const labels = { all: '全部状态', pending: '未决', estimated: '已估算未对账', billed: '已核账' }
      for (const [value, label] of Object.entries(labels)) status.add(new Option(label, value))
      for (const [id, name] of apps) app.add(new Option(name + ' · ' + id, id))
      const results = box('')
      const detail = node('details', 'cost-head', node('summary', '', '按调用查看账期明细'),
        hint('优先列出未决调用，同组按预占顺序从新到旧。结算或新调用可能改变分页顺序。'),
        box('cost-actions', field('费用状态', status), field('应用', app)), results)
      const limit = 20
      let version = 0
      async function read(offset = 0) {
        const request = ++version
        results.replaceChildren(hint('正在读取费用明细…'))
        try {
          const data = await loadBudget({ page: { status: status.value, app: app.value || undefined, offset, limit } })
          if (request !== version || !results.isConnected) return
          if (data.period !== period || !Array.isArray(data.rows)) throw Error()
          const value = cost => cost === null ? '—' : money(cost)
          const back = button('上一页', () => read(offset - limit), 'compact')
          const next = button('下一页', () => read(offset + limit), 'compact')
          back.disabled = offset === 0
          next.disabled = offset + limit >= data.total
          results.replaceChildren(data.rows.length ? table(['应用', '路由', '状态', '初始预占', '估算金额', '账单金额'],
            data.rows.map(row => [apps.get(row.app) || row.app, routes.get(row.model)?.name || row.model,
              labels[row.status], money(row.reserve), value(row.estimated), value(row.billed)])) : hint('当前筛选范围暂无明细。'),
            box('cost-footer', hint('共 ' + count(data.total) + ' 笔 · 第 ' + (offset / limit + 1) + ' 页'), back, next))
        } catch {
          if (request === version) results.replaceChildren(hint('明细暂不可用。请刷新账期并确认服务已启用分页查询。'))
        }
      }
      status.onchange = app.onchange = () => read()
      detail.ontoggle = () => { if (detail.open) read() }
      return detail
    }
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
        body.append(ledger(b.period))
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
    const policy = appStrategies.get(app.id)
    const decision = appDecisions.get(app.id)
    const id = configured(app.id)
    const route = routes.get(id)
    const issue = routeIssue(id, app.id)
    const routeDetail = route && !issue ? route.name + ' · ' + route.id
      : id ? '配置路由 · ' + (route ? routeName(route) : id) : ''
    const actions = box('cost-actions')
    if (canManage) {
      if (!policy) {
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
      const smart = button('智能路由', () => editStrategy(app, policy), 'compact')
      smart.disabled = paused
      actions.append(smart)
      if (policy) {
        const clear = button('清除策略', () => clearStrategy(app), 'compact')
        clear.disabled = paused
        actions.append(clear)
      }
    }
    const effective = policy ? box('cost-effective',
      hint('智能路由 · ' + (policy.mode === 'economy' ? '成本优先' : '主路由优先')),
      decision?.provider ? node('strong', '', '当前生效 · ' + routeLabel(decision.provider))
        : node('strong', 'cost-unavailable', decision ? '当前无可用路由' : '暂无服务端路由决策'),
      decision ? hint('原因 · ' + (routeReasons.get(decision.reason) ?? '未知')) : undefined,
      hint(strategyCandidate('主路由', policy.primary, app.id)),
      hint(strategyCandidate('备用路由', policy.backup, app.id)))
      : box('cost-effective', hint(override ? '应用指定' : '继承企业默认'),
        legacy && !id ? node('strong', '', '未注册模型 · 可使用已有的 studio.agent')
          : issue ? node('strong', 'cost-unavailable', '不可用 · ' + issue)
          : node('strong', '', '有效模型 · ' + route.model),
        routeDetail ? hint(routeDetail) : undefined)
    appList.append(box('cost-app',
      box('', node('strong', '', app.name), hint(app.id)),
      effective,
      canManage ? actions : undefined))
  }
  const evaluations = canManage ? node('a', 'link', '模型评测', icon('next')) : undefined
  if (evaluations) evaluations.href = '#evaluations'
  root.append(node('section', 'panel',
    box('cost-line cost-head', box('', title('应用模型路由'),
      hint('智能路由在派发前处理停用与明确探测故障；应用调用仍须满足路由授权。')), evaluations),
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
    body.append(table(['时间 / 请求号', '应用 / 节点', '模型 / 供应商', '路由原因', '输入', '缓存读取', '输出', '预估费用'],
      rows.slice(page * size, (page + 1) * size).map(r => [
        box('title', new Date(r.at).toLocaleString('zh-CN', { hour12: false }), hint(r.requestId)),
        isProbe(r)
          ? box('title', '模型连通性探测', hint(r.app === 'catalog-probe' ? '后台管理' : r.app))
          : box('title', (apps.get(r.app) || r.app) + ' · v' + r.revision, hint(r.nodeId)),
        box('title', r.model, hint(r.provider + (r.demo ? ' · 模拟' : ''))),
        routeReasons.get(r.routeReason) ?? '—',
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
