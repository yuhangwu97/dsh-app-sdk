const stamp = time => new Date(time).toLocaleString('zh-CN', { hour12: false })
const count = value => value == null ? '—' : value.toLocaleString('zh-CN')
const ms = value => value == null ? '—' : count(value) + ' ms'
const percent = value => value == null ? '—' : value + '%'
const failureAlert = (sample, threshold) => sample?.failed > 0 && sample.failed * 100 >= threshold * sample.total
const labels = {
  errorRate: '失败率', slow: 'P95 耗时', backlog: '等待与重试', overdue: '超时积压',
  dead: '死信与待核查', notifications: '投递异常', schedules: '定时任务异常', unknownResults: '运行结果未知',
}
const releaseLabels = {
  published: '已发布', unpublished: '待发布', needsReview: '发布配置待核查', uninstalled: '未安装编排',
  paused: '租户暂停', disabled: '应用停用',
}
const approvalLabels = { approved: '已批准', unapproved: '未批准', unavailable: '插件不可用' }
export function operations({ state, node, button, field, table, runLink, observe, refresh, select }) {
  const box = (cls, ...items) => node('div', cls, ...items)
  const hint = text => node('small', '', text)
  const title = text => node('h2', '', text)
  const panel = (name, aside, content) => box('panel', box('ops-head', title(name), hint(aside)), content)
  const root = box('ops-center')
  const body = box('ops-body')
  const picker = (label, options, selected) => {
    const select = node('select')
    select.setAttribute('aria-label', label)
    for (const [id, value] of options) select.add(new Option(value, id))
    select.value = selected
    return select
  }
  const app = picker('应用', [['', '全部应用'], ...state.apps.map(a => [a.id, a.name + ' · ' + a.id])], '')
  const range = picker('时间范围', [['1h','最近 1 小时'],['24h','最近 24 小时'],['7d','最近 7 天']], '24h')
  const number = (initial, min, max) => {
    const el = node('input')
    Object.assign(el, { type: 'number', min, max, value: initial, required: true })
    return el
  }
  const rate = number(10, 0, 100)
  rate.step = 'any'
  const slow = number(5000, 1, 3600000)
  const filters = node('form', 'panel ops-controls', app, range, field('失败率阈值 %', rate), field('慢请求 ms', slow),
    node('button', 'primary', '更新指标'))
  const name = id => state.apps.find(a => a.id === id)?.name || id
  const metric = (label, value, note) => box('panel ops-stat', hint(label), node('b', '', value), hint(note))
  const pill = (text, tone) => node('span', 'ops-pill ops-' + tone, text)
  const link = (label, href, onClick) => {
    const anchor = node('a', 'ops-link', label)
    anchor.href = href
    if (onClick) anchor.addEventListener('click', onClick)
    return anchor
  }
  let latest = 0
  async function load() {
    if (!filters.reportValidity()) return
    const sequence = ++latest
    body.replaceChildren(box('panel empty', '正在汇总运行记录…'))
    try {
      const data = await observe({ window: range.value, ...(app.value && { app: app.value }),
        slowMs: Number(slow.value), errorRate: Number(rate.value) })
      if (sequence !== latest) return
      if (data.tenant !== state.tenant || state.version !== data.version) {
        body.replaceChildren(box('panel empty', '运行记录已更新。', button('刷新工作台', refresh, 'compact')))
        return
      }
      draw(data)
    } catch {
      if (sequence === latest) body.replaceChildren(box('panel empty', '数据已变化或暂时无法读取指标。', button('刷新工作台', refresh, 'compact')))
    }
  }
  function appPanel(data) {
    const { apps, appHealth, issues, thresholds } = data
    const byApp = new Map(apps.map(row => [row.id, row]))
    const unknown = new Set(issues.filter(row => row.unknown).map(row => row.app))
    const ordered = appHealth.toSorted((a, b) => (byApp.get(b.id)?.failed ?? 0) - (byApp.get(a.id)?.failed ?? 0)
      || (byApp.get(b.id)?.total ?? 0) - (byApp.get(a.id)?.total ?? 0))
    return panel('应用运行健康', stamp(data.from) + ' 至 ' + stamp(data.now),
      table(['应用', '发布状态', '运行 / 暂停', '成功率 / 失败', 'P95 耗时', '运行告警', '最近请求'], ordered.map(row => {
        const usage = byApp.get(row.id)
        const flags = []
        if (failureAlert(usage, thresholds.errorRate)) flags.push('失败率达阈值')
        if (usage?.p95 != null && usage.p95 >= thresholds.slowMs) flags.push('P95 达阈值')
        if (unknown.has(row.id)) flags.push('结果未知')
        return [box('ops-cell', node('strong', '', name(row.id)), hint(row.id)),
          box('ops-cell', pill(releaseLabels[row.status], row.status === 'published' ? 'good' : row.status === 'needsReview' ? 'warn' : 'neutral'),
            row.revision == null ? null : hint('v' + row.revision + (row.canaryPercent != null ? ' · 灰度 ' + row.canaryPercent + '%' : '')),
            row.status === 'uninstalled' ? null : link('发布中心', '#releases', () => select?.(row.id))),
          count(usage?.total ?? 0) + ' / ' + count(usage?.paused ?? 0),
          percent(usage?.successRate) + ' / ' + count(usage?.failed ?? 0), ms(usage?.p95),
          flags.length ? box('ops-tags', ...flags.map(flag => pill(flag, 'warn'))) : '—',
          usage ? runLink(row.id, usage.requestId) : '—']
      })))
  }
  function connectorPanel(connectors, thresholds) {
    const pending = connectors.filter(row => row.approval !== 'approved').length
    const abnormal = connectors.filter(row => row.runtime?.failed || row.runtime?.slow).length
    return panel('连接器运行健康', '授权取自当前配置，节点样本取自所选时间范围',
      box('', box('ops-panel-tools', box('ops-tags',
        pill('已批准 ' + (connectors.length - pending), 'good'),
        pill('待处理 ' + pending, pending ? 'warn' : 'neutral'),
        pill('节点异常 ' + abnormal, abnormal ? 'warn' : 'neutral')),
      link('前往连接器市场', '#connectors')),
      connectors.length ? table(['连接器', '授权状态', '连接器节点样本', '运行记录来源'], connectors.map(row => {
        const sample = row.runtime
        const source = sample?.source
        return [box('ops-cell', node('strong', '', row.name), hint(row.title + ' · ' + row.kind + ' · 配置 ' + row.revision),
          hint(row.plugin), row.operationId && hint('操作 · ' + row.operationId)),
        pill(approvalLabels[row.approval], row.approval === 'approved' ? 'good' : 'warn'),
        sample ? box('ops-cell', node('strong', '', count(sample.total) + ' 个样本 · P95 ' + ms(sample.p95)),
          hint('失败 ' + sample.failed + ' · 慢节点 ' + sample.slow),
          box('ops-tags', failureAlert(sample, thresholds.errorRate) ? pill('失败率达阈值', 'warn') : null,
            sample.p95 >= thresholds.slowMs ? pill('P95 达阈值', 'warn') : null)) : '无可归因样本',
        source ? box('ops-cell', runLink(source.app, source.requestId),
          hint(name(source.app) + ' · v' + source.revision + ' · ' + source.node),
          hint(stamp(source.at) + ' · ' + ms(source.durationMs) + (source.code ? ' · ' + source.code : ''))) : '—']
      })) : box('empty', '当前应用范围内没有已配置的连接器。'),
      node('p', 'ops-note', '节点状态反映 SDK 执行记录。下游连通性未探测。')))
  }
  function draw(data) {
    const { summary: s, trend, alerts, costs, health, issues, thresholds } = data
    const high = Math.max(...trend.map(b => b.total), 1)
    const chart = box('ops-chart')
    const detail = box('ops-caption')
    const show = b => { detail.textContent = stamp(b.at) + ' 起 · 成功 ' + (b.total - b.failed) +
      ' 次 · 失败 ' + b.failed + ' 次 · 暂停 ' + b.paused + ' 次 · P95 ' + ms(b.p95) }
    for (const b of trend) {
      const bar = button('', () => show(b), 'ops-bar')
      const label = new Date(b.at).toLocaleString('zh-CN', data.window === '7d'
        ? { month: 'numeric', day: 'numeric' } : { hour: '2-digit', minute: '2-digit', hour12: false })
      const shape = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      shape.setAttribute('viewBox', '0 0 30 100')
      shape.setAttribute('preserveAspectRatio', 'none')
      const rect = (y, height, color) => {
        const el = document.createElementNS(shape.namespaceURI, 'rect')
        for (const [k, v] of Object.entries({ x: 3, y, width: 24, height, fill: color })) el.setAttribute(k, v)
        shape.append(el)
      }
      rect(0, 100, '#eef4f2')
      rect(100 - b.total / high * 100, b.failed / high * 100, '#d96947')
      rect(100 - (b.total - b.failed) / high * 100, (b.total - b.failed) / high * 100, '#008967')
      bar.setAttribute('aria-label', stamp(b.at) + ' 起 ' + b.total + ' 次，失败 ' + b.failed + ' 次')
      bar.onfocus = bar.onmouseenter = () => show(b)
      bar.append(node('b', '', String(b.total)), shape, hint(label))
      chart.append(bar)
    }
    show(trend.at(-1))
    const signals = box('ops-signals')
    signals.append(node('p', 'ops-note', '告警阈值 · 失败率 ' + percent(thresholds.errorRate) + ' · 慢请求 ' + ms(thresholds.slowMs)))
    for (const a of alerts) {
      const format = a.kind === 'errorRate' ? percent : a.kind === 'slow' ? ms : count
      signals.append(box('ops-alert', node('strong', '', labels[a.kind]), format(a.value) + ' ≥ ' + format(a.threshold)))
    }
    if (!alerts.length) signals.append(box('ops-ok', s.total ? '当前指标未触发告警' : '暂无完成或失败的运行样本'))
    for (const [kind, value] of Object.entries(health)) {
      if (value == null) continue
      const link = node('a', 'ops-line', labels[kind], node('strong', '', count(value)))
      link.href = '#' + (kind === 'notifications' ? 'webhooks' : kind === 'schedules' ? 'schedules' : 'queue')
      signals.append(link)
    }
    body.replaceChildren(
      box('ops-grid',
        metric('运行次数', count(s.total), '暂停另计 ' + s.paused + ' 次'),
        metric('成功率', percent(s.successRate), '失败 ' + s.failed + ' 次'),
        metric('P95 耗时', ms(s.p95), '中位数 ' + ms(s.p50)),
        metric('Token 用量', costs.samples > costs.unknownUsage ? count(costs.tokens) : '—',
          '用量未知 ' + costs.unknownUsage + ' 条'),
        metric('模型预估费用', costs.samples > costs.unpriced ? '¥' + costs.estimate.toFixed(6) : '—',
          costs.samples + ' 条回执 · 未定价 ' + costs.unpriced)),
      box('ops-split', panel('执行趋势', '绿色为成功 · 橙色为失败', box('', chart, detail)),
        panel('告警与积压', '队列与投递为当前快照', signals)),
      panel('异常运行', '来自运行记录 · 点击请求号回放节点', issues.length
        ? table(['发生时间', '应用 / 版本', '节点', '异常', '耗时', '请求号'], issues.map(r =>
          [stamp(r.at), name(r.app) + ' · v' + r.revision, r.node || '—',
            box('ops-cell', box('ops-tags', r.failed ? pill('失败', 'warn') : null, r.unknown ? pill('结果未知', 'warn') : null,
              r.slow ? pill('慢请求', 'warn') : null), hint(r.code)), ms(r.durationMs), runLink(r.app, r.requestId)]))
        : box('empty', '当前范围内没有失败、结果未知或慢请求。')),
      appPanel(data),
      state.role === 'admin' && data.connectors ? connectorPanel(data.connectors, thresholds) : document.createDocumentFragment(),
      hint('按最近 100 条运行和 500 条模型回执分别统计。' +
        (data.capped.runs || data.capped.receipts ? '已达到保留上限，所选时间范围可能不完整。' : '') +
        '费用仅汇总已定价的回执。阈值仅用于本次查看。'))
  }
  filters.onsubmit = event => { event.preventDefault(); load() }
  app.onchange = range.onchange = load
  root.append(filters, body)
  load()
  return root
}
