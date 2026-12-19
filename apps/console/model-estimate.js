import { routeReasons } from './smart-routing.js'

const windowSize = 500
const safeCount = value => Number.isSafeInteger(value) && value >= 0
const countFormat = new Intl.NumberFormat('zh-CN')
const moneyFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const count = value => countFormat.format(value)
const groupName = demo => demo ? '模拟路由' : '真实路由'

function money(value) {
  if (value > 0 && value < 0.000001) return '< ¥0.000001'
  return '¥' + (value >= 1e12 ? value.toExponential(6) : moneyFormat.format(value))
}

function tokenRates(route) {
  const { inputPerMillion: input, outputPerMillion: output, cachedInputPerMillion: cache = input } = route.rates ?? {}
  if ([input, output, cache].every(value => Number.isFinite(value) && value >= 0)) return { input, output, cache }
}

function quote(usage, rates) {
  const { input, output, cache } = rates
  const inputPrice = cache === input ? usage.input / 1e6 * input
    : (usage.input - usage.cache) / 1e6 * input + usage.cache / 1e6 * cache
  const price = inputPrice + usage.output / 1e6 * output
  return Number.isFinite(price) ? price : null
}

function validUsage(usage) {
  return usage && [usage.inputTokens, usage.outputTokens, usage.totalTokens, usage.cacheReadTokens ?? 0].every(safeCount) &&
    usage.inputTokens + usage.outputTokens === usage.totalTokens && (usage.cacheReadTokens ?? 0) <= usage.inputTokens
}

function fromReceipts(receipts, app, demo, needsCache) {
  const samples = receipts.filter(row => row.app === app && row.demo === demo)
  const usage = { calls: 0, input: 0, output: 0, cache: 0 }
  let missingUsage = 0
  let missingCache = 0
  let cacheKnown = true
  for (const row of samples) {
    const data = row.usage
    if (!validUsage(data)) { missingUsage++; continue }
    if (needsCache && data.cacheReadTokens == null) { missingCache++; continue }
    usage.calls++
    usage.input += data.inputTokens
    usage.output += data.outputTokens
    if (data.cacheReadTokens == null) cacheKnown = false
    else usage.cache += data.cacheReadTokens
  }
  const missing = missingUsage + missingCache
  const note = `最近 ${windowSize} 条回执窗口 · 匹配 ${count(samples.length)} 条 · 有效 ${count(usage.calls)} 条 · 缺失 ${count(missing)} 条` +
    (missing ? `（用量缺失或无效 ${count(missingUsage)}，缓存未知 ${count(missingCache)}）` : '')
  if (!samples.length) return { note, issue: '所选应用在本组暂无业务回执。' }
  if (!usage.calls) return { note, issue: '暂无共同可估算样本。' }
  if (!safeCount(usage.input + usage.output)) return { note, issue: '有效样本的 Token 合计超出安全整数范围，无法估算。' }
  if (!cacheKnown) usage.cache = null
  return { note, usage }
}

export function modelEstimate({ state, node, button, field, icon }) {
  const section = node('section', 'panel model-estimate')
  if (state.role !== 'admin' && state.role !== 'auditor') {
    section.hidden = true
    return section
  }

  const { providers, receipts, disabled = [], overrides = [], provider,
    strategies = [], decisions = [], unhealthy = [] } = state.models
  const { installed } = state.studio
  const routes = new Map(providers.map(route => [route.id, route]))
  const appRoutes = new Map(overrides.map(row => [row.app, row.provider]))
  const strategyApps = new Set(strategies.map(row => row.app))
  const appDecisions = new Map(decisions.map(row => [row.app, row]))
  const unhealthyIds = new Set(unhealthy)
  const disabledIds = new Set(disabled)
  const businessReceipts = receipts.slice(0, windowSize).filter(row => row.nodeId !== 'catalog-probe')
  const box = (cls, ...items) => node('div', cls, ...items)
  const name = route => `${route.name} · ${route.model} · ${route.id}`

  function select(options) {
    return node('select', '', ...options.map(([value, label]) => {
      const option = node('option', '', label)
      option.value = value
      return option
    }))
  }

  function exclusion(route, app) {
    if (appDecisions.get(app)?.provider === route.id) return ''
    if (disabledIds.has(route.id)) return '路由已停用'
    if (strategyApps.has(app) && unhealthyIds.has(route.id)) return '路由探测确认故障'
    if (route.apps === undefined) return ''
    if (!route.apps.length) return '路由无授权应用'
    if (!app) return '仅限指定应用，通用试算不可用'
    return route.apps.includes(app) ? '' : '所选应用未获授权'
  }

  const appSelect = select(installed.length ? installed.map(app => [app.id, `${app.name} · ${app.id}`]) : [['', '通用试算']])
  appSelect.disabled = !installed.length
  const groupSelect = select([['real', groupName(false)], ['demo', groupName(true)]])
  const modeSelect = select([['manual', '手填用量'], ['history', '按业务回执重算']])
  modeSelect.options[1].disabled = !installed.length

  function reference(app) {
    const decision = appDecisions.get(app)
    if (decision || strategyApps.has(app)) {
      const id = decision?.provider
      const route = routes.get(id)
      const reason = routeReasons.get(decision?.reason)
      const issue = route ? '' : id ? '路由未出现在当前目录' : reason ?? '暂无服务端路由决策'
      return { id, route, source: '智能路由', reason: route ? reason : undefined, issue }
    }
    const override = appRoutes.get(app)
    const id = override ?? provider
    const route = routes.get(id)
    const source = override !== undefined ? '应用指定' : app ? '继承企业默认' : '企业默认'
    const issue = route ? exclusion(route, app) : id ? '路由已从目录移除' : '尚未设置企业默认路由'
    return { id, route, source, issue }
  }

  function chooseGroup() {
    const app = appSelect.value
    const current = reference(app)
    const available = providers.filter(route => !exclusion(route, app))
    const preferred = available.find(route => Boolean(route.demo) === Boolean(current.route?.demo)) ??
      available[0] ?? current.route
    groupSelect.value = preferred?.demo ? 'demo' : 'real'
  }

  const example = [100, 2000, 500, 1000]
  const labels = ['调用次数', '每次输入 Token', '每次输出 Token', '每次缓存读取 Token']
  const inputs = example.map(value => {
    const input = node('input', '')
    input.type = 'text'
    input.inputMode = 'numeric'
    input.value = String(value)
    input.oninput = render
    return input
  })
  const reset = button('恢复示例', () => {
    inputs.forEach((input, index) => { input.value = String(example[index]) })
    render()
  }, 'compact')
  const manual = box('me-manual',
    box('me-controls', ...inputs.map((input, index) => field(labels[index], input))),
    box('me-manual-note', node('small', '', '示例可编辑，修改后即重算。缓存读取属于输入量，按缓存费率计入一次。'), reset))
  const history = node('p', 'me-note', '仅计所选应用、所选组的业务回执，排除目录探测。一条回执可包含多次模型调用。各路由按同一批用量和当前费率重算。')
  const referenceLine = box('me-reference')
  const status = box('me-status')
  status.setAttribute('role', 'status')
  const result = box('me-result')
  const details = node('details', '', node('summary', '', node('span', 'me-title', icon('costs'), '模型费用试算')))
  details.open = true
  details.append(box('me-body',
    node('p', 'me-note', '按当前配置费率模拟相同用量，金额单位为人民币。模拟组无实际扣费。'),
    box('me-controls', field('应用范围', appSelect), field('路由分组', groupSelect), field('用量来源', modeSelect)),
    !installed.length ? node('p', 'me-note', '暂无已安装应用。通用试算只纳入全企业可用路由，业务回执重算需要选择已安装应用。') : undefined,
    referenceLine, manual, history, status, result))
  section.append(details)

  function fromInputs() {
    const values = inputs.map(input => {
      input.removeAttribute('aria-invalid')
      const value = input.value.trim()
      return /^\d+$/.test(value) ? Number(value) : NaN
    })
    const invalid = values.findIndex((value, index) => !safeCount(value) || (index === 0 && value === 0))
    if (invalid !== -1) {
      inputs[invalid].setAttribute('aria-invalid', 'true')
      const range = `${invalid === 0 ? '1' : '0'} 至 ${count(Number.MAX_SAFE_INTEGER)}`
      return { issue: `${labels[invalid]}请输入 ${range} 的整数。` }
    }
    const [calls, input, output, cache] = values
    if (cache > input) {
      inputs[3].setAttribute('aria-invalid', 'true')
      return { issue: '每次缓存读取 Token 不能超过每次输入 Token。' }
    }
    if (!safeCount((input + output) * calls)) return { issue: '批量 Token 合计超出安全整数范围，请减少调用次数或单次用量。' }
    return { usage: { calls, input: input * calls, output: output * calls, cache: cache * calls } }
  }

  function renderPrices(rows, usage, currentId) {
    const priced = rows.map(({ route, rates }) => ({ route, rates, price: usage && rates ? quote(usage, rates) : null }))
    const base = priced.find(row => row.route.id === currentId)?.price
    const headings = ['路由', '费率 / 百万 Token', '试算费用', '较当前参照']
    const head = node('tr', '', ...headings.map(label => {
      const th = node('th', '', label)
      th.scope = 'col'
      return th
    }))
    const body = priced.map(({ route, rates, price }) => {
      const current = route.id === currentId
      const delta = price == null || base == null || current ? null : price - base
      let difference = '—'
      if (delta === 0) difference = money(0)
      else if (delta != null) {
        const size = Math.abs(delta)
        difference = size < 0.000001 ? (delta > 0 ? '增加不足' : '减少不足') + ' ¥0.000001'
          : (delta > 0 ? '+' : '−') + money(size)
      }
      return node('tr', current ? 'me-current' : '',
        node('td', '', node('strong', '', route.name), node('small', '', `${route.model} · ${route.id}`),
          current ? node('small', 'me-basis', '当前参照') : undefined),
        node('td', '', rates ? box('me-rates',
          node('span', '', `输入 ¥${rates.input}`), node('span', '', `输出 ¥${rates.output}`), node('span', '', `缓存 ¥${rates.cache}`)) : '费率无效'),
        node('td', 'me-money', price == null ? (usage ? '不可估算' : '—') : money(price),
          usage && rates && price == null ? node('small', '', '金额超出可表示范围') : undefined),
        node('td', 'me-money', difference))
    })
    const scroll = box('me-scroll', node('table', '', node('thead', '', head), node('tbody', '', ...body)))
    scroll.tabIndex = 0
    scroll.setAttribute('role', 'region')
    scroll.setAttribute('aria-label', '同组路由费用比较')
    return scroll
  }

  function render() {
    const app = appSelect.value
    const demo = groupSelect.value === 'demo'
    const byHistory = modeSelect.value === 'history'
    const current = reference(app)
    const sameGroup = current.route && Boolean(current.route.demo) === demo
    const currentId = sameGroup && !current.issue ? current.id : undefined
    const rows = []
    const excluded = []
    for (const route of providers) {
      if (Boolean(route.demo) !== demo) continue
      const issue = exclusion(route, app)
      if (issue) excluded.push(node('li', '', name(route), ' · ', issue))
      else rows.push({ route, rates: tokenRates(route) })
    }
    const needsCache = rows.some(({ rates }) => rates && rates.input !== rates.cache)
    const { usage, note, issue } = byHistory ? fromReceipts(businessReceipts, app, demo, needsCache) : fromInputs()
    const currentRate = rows.find(({ route }) => route.id === currentId)?.rates
    const basisNote = current.issue ? `${current.issue}，无法计算差额。`
      : !sameGroup ? `参照属于${groupName(Boolean(current.route.demo))}，差额仅在参照组内显示。`
      : !currentRate ? '参照费率无效，无法计算差额。'
      : usage && quote(usage, currentRate) === null ? '参照试算金额超出可表示范围，无法计算差额。'
      : '差额按各路由试算费用减去当前参照费用。'
    const identity = current.route ? `${name(current.route)}（${groupName(Boolean(current.route.demo))}）` : current.id
    referenceLine.replaceChildren(node('strong', '', `当前参照 · ${current.source}${identity ? ' · ' + identity : ''}`),
      node('small', '', current.reason ? current.reason + '。' + basisNote : basisNote))

    manual.hidden = byHistory
    history.hidden = !byHistory
    status.replaceChildren(...[
      note ? node('p', 'me-note', note) : undefined,
      byHistory && needsCache ? node('p', 'me-note', '本组存在区分缓存读取的费率，共同比较仅纳入缓存用量已知的记录。') : undefined,
      issue ? node('p', 'me-issue', icon('alert'), issue) : undefined,
      usage ? node('p', 'me-note', `${count(usage.calls)} ${byHistory ? '条业务回执' : '次模型调用'} · 输入 ${count(usage.input)} · 输出 ${count(usage.output)} · ` +
        (usage.cache == null ? '缓存读取量部分未知' : `缓存读取 ${count(usage.cache)}`) + '（用量单位为 Token）') : undefined,
    ].filter(Boolean))
    result.replaceChildren(rows.length ? renderPrices(rows, usage, currentId) :
      node('p', 'me-empty', providers.length ? `暂无适用的${groupName(demo)}。` : '模型目录为空。'))
    if (excluded.length) result.append(node('details', 'me-excluded',
      node('summary', '', `查看本组 ${count(excluded.length)} 条不可用路由`), node('ul', '', ...excluded)))
  }

  appSelect.onchange = () => { chooseGroup(); render() }
  groupSelect.onchange = modeSelect.onchange = render
  chooseGroup()
  render()
  return section
}
