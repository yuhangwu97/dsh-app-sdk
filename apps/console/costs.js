const count = n => n == null ? '未知' : n.toLocaleString('zh-CN')
const amount = n => n == null ? '未知' : n > 0 && n < 0.000001 ? '< ¥0.000001' : '¥' + n.toFixed(6)

export function costs({ state, admin, node, button, edit, table, icon }) {
  const { providers, provider, receipts } = state.models
  const box = (cls, ...items) => node('div', cls, ...items)
  const title = text => node('h2', '', text)
  const hint = text => node('small', '', text)
  const cards = box('cost-routes')
  const active = providers.find(p => p.id === provider)
  const root = box('cost-center')
  if (!active) root.append(box('panel cost-message', icon('alert'),
    provider ? '当前模型已从服务端移除，请选择新的默认模型。' :
      providers.length ? '请先选择本企业的默认模型。' : '尚未注册模型。请在服务端配置 providers，已有 studio.agent 可继续使用，但无法汇总用量。'))
  for (const p of providers) {
    const { inputPerMillion, outputPerMillion, cachedInputPerMillion } = p.rates
    const select = button('设为默认', () => edit('切换企业默认模型', [
      node('p', '', '将本企业所有已发布应用的 Agent 步骤切换到 ' + p.name + ' · ' + p.model + '。未获此路由授权的应用将无法执行 Agent 步骤。'),
      node('p', 'muted', '切换将中止在途应用的后续执行。已发出的模型请求仍可能计费。受保护知识问答需要重新发布后才能使用新模型。'),
    ], () => ({ type: 'provider', id: p.id }), '确认切换'), 'compact')
    select.disabled = state.policy.paused
    cards.append(box('panel cost-route' + (p === active ? ' chosen' : ''),
      box('cost-line', title(p.name), p === active ? node('strong', '', icon('check'), '当前默认') : admin() ? select : hint('可用')),
      node('code', '', p.model + ' · ' + p.id),
      box('cost-rates', ...[['输入', inputPerMillion], ['输出', outputPerMillion],
        ['缓存读取', cachedInputPerMillion ?? inputPerMillion]].map(([label, value]) =>
          box('', hint(label), node('b', '', '¥' + value)))),
      hint((p.demo ? '本机模拟费率' : '企业配置费率') + ' · 每百万 Token')))
  }
  if (providers.length) root.append(cards)
  const apps = new Map(state.apps.map(a => [a.id, a.name]))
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
  const byApp = filter('全部应用', receipts.map(r => r.app), id => (apps.get(id) || id) + ' · ' + id)
  const byProvider = filter('全部供应商', receipts.map(r => r.provider), id => id)
  const body = box('cost-detail')
  let page = 0
  const size = 12
  const metric = (label, value, note) => box('', hint(label), node('strong', '', value), hint(note))
  function render() {
    const rows = receipts.filter(r => (!byApp.value || byApp.value === r.app) &&
      (!byProvider.value || byProvider.value === r.provider))
    const known = rows.filter(r => r.usage)
    const priced = rows.filter(r => r.estimate != null)
    const sum = (list, get) => list.reduce((n, r) => n + get(r), 0)
    const tokens = key => known.length ? count(sum(known, r => r.usage[key])) : '—'
    const cost = demo => {
      const subset = priced.filter(r => r.demo === demo)
      return subset.length ? amount(sum(subset, r => r.estimate)) : '—'
    }
    const metrics = box('cost-metrics',
      metric('Agent 执行次数', count(rows.length), '含模拟 ' + rows.filter(r => r.demo).length + ' 次'),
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
        box('title', (apps.get(r.app) || r.app) + ' · v' + r.revision, hint(r.nodeId)),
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
